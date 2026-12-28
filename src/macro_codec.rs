// SPDX-License-Identifier: GPL-3.0-or-later
//! X20 Pro macro record codec, adapted from Voltgeist's GPL-3.0-or-later research.

use crate::Key;
use std::collections::BTreeMap;

pub const MACRO_CHUNK_SIZE: usize = 15;
pub const MAX_MACRO_CHUNKS: usize = 16;
pub const MAX_MACRO_PAYLOAD: usize = MAX_MACRO_CHUNKS * MACRO_CHUNK_SIZE;
pub const MACRO_STEP_SIZE: usize = 5;
pub const MAX_MACRO_ENTRIES: usize = (MAX_MACRO_PAYLOAD - 3) / MACRO_STEP_SIZE;
pub const ANALOG_IDLE_NIBBLE: u32 = 0b1000;
pub const MACRO_ANALOG_NEUTRAL: u32 = 0x88;
pub const MACRO_CLEAR: [u8; 1] = [0];

pub const X20_MACRO_KEYS: [u8; 18] = [
    18, 19, 13, 14, 15, 16, 1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 93, 94,
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaskLayout {
    pub digital_bits: BTreeMap<u8, u8>,
    pub analog_shifts: BTreeMap<u8, u8>,
}

impl MaskLayout {
    pub fn from_key_list(keys: &[u8]) -> Self {
        let mut digital_bits = BTreeMap::new();
        let mut analog_shifts = BTreeMap::new();
        let mut pos = 0u8;
        for &code in keys {
            if code == Key::LStickAnalog as u8 || code == Key::RStickAnalog as u8 {
                analog_shifts.insert(code, pos);
                pos += 4;
            } else {
                if Key::from_code(code).is_some() {
                    digital_bits.insert(code, pos);
                }
                pos += 1;
            }
        }
        Self {
            digital_bits,
            analog_shifts,
        }
    }

    pub fn x20_pro() -> Self {
        Self::from_key_list(&X20_MACRO_KEYS)
    }

    pub fn neutral_mask(&self) -> u32 {
        let mut mask = 0u32;
        for &shift in self.analog_shifts.values() {
            mask |= ANALOG_IDLE_NIBBLE << shift;
        }
        mask
    }

    pub fn mask_for_keys(&self, keys: &[Key]) -> u32 {
        let mut mask = self.neutral_mask();
        for &k in keys {
            if let Some(&bit) = self.digital_bits.get(&(k as u8)) {
                mask |= 1u32 << bit;
            }
        }
        mask
    }

    pub fn keys_for_mask(&self, mask: u32) -> Vec<Key> {
        let mut out = Vec::new();
        for (&code, &bit) in &self.digital_bits {
            if (mask & (1u32 << bit)) != 0 {
                if let Some(key) = Key::from_code(code) {
                    out.push(key);
                }
            }
        }
        out
    }

    pub fn decode_stick_labels(&self, mask: u32) -> Vec<String> {
        const DIRS: [&str; 8] = [
            "Up",
            "Up-Right",
            "Right",
            "Down-Right",
            "Down",
            "Down-Left",
            "Left",
            "Up-Left",
        ];
        let mut out = Vec::new();
        for (&code, &shift) in &self.analog_shifts {
            let nibble = (mask >> shift) & 0x0F;
            if nibble < 8 {
                let prefix = if code == Key::LStickAnalog as u8 {
                    "LS"
                } else {
                    "RS"
                };
                out.push(format!("{prefix} {}", DIRS[nibble as usize]));
            }
        }
        out
    }
}

pub fn macro_mask_for_labels(layout: &MaskLayout, labels: &[String]) -> Result<u32, String> {
    let mut keys = Vec::new();
    for label in labels {
        let key = Key::from_label(label).ok_or_else(|| format!("unknown macro key '{label}'"))?;
        if !layout.digital_bits.contains_key(&(key as u8)) {
            return Err(format!(
                "macro key '{label}' is not available in macro steps"
            ));
        }
        keys.push(key);
    }
    Ok(layout.mask_for_keys(&keys))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MacroStep {
    pub mask: u32,
    pub duration_ms: u16,
}

impl MacroStep {
    pub fn released(duration_ms: u16) -> Self {
        Self {
            mask: MACRO_ANALOG_NEUTRAL,
            duration_ms: duration_ms.max(5),
        }
    }
    pub fn to_bytes(&self) -> Result<[u8; MACRO_STEP_SIZE], String> {
        if self.duration_ms % 5 != 0 {
            return Err("macro duration must be a multiple of 5 ms".into());
        }
        if self.mask >= (1 << 24) {
            return Err("macro mask must fit in 24 bits".into());
        }
        let ticks = self.duration_ms / 5;
        Ok([
            (self.mask & 0xFF) as u8,
            ((self.mask >> 8) & 0xFF) as u8,
            ((self.mask >> 16) & 0xFF) as u8,
            (ticks & 0xFF) as u8,
            ((ticks >> 8) & 0xFF) as u8,
        ])
    }
    pub fn parse(raw: &[u8]) -> Result<Self, String> {
        if raw.len() != MACRO_STEP_SIZE {
            return Err(format!("macro step must be {MACRO_STEP_SIZE} bytes"));
        }
        let mask = u32::from(raw[0]) | (u32::from(raw[1]) << 8) | (u32::from(raw[2]) << 16);
        let ticks = u16::from(raw[3]) | (u16::from(raw[4]) << 8);
        Ok(Self {
            mask,
            duration_ms: ticks.saturating_mul(5),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MacroProgram {
    pub steps: Vec<MacroStep>,
    pub loop_interval_ms: u16,
    pub trigger: u8,
}

pub fn encode_macro_payload(program: &MacroProgram) -> Result<Vec<u8>, String> {
    if program.steps.is_empty() {
        return Ok(MACRO_CLEAR.to_vec());
    }
    if program.loop_interval_ms % 5 != 0 {
        return Err("macro loop interval must be a multiple of 5 ms".into());
    }
    let loop_ticks = program.loop_interval_ms / 5;
    if usize::from(loop_ticks) >= (1 << 12) {
        return Err("macro loop interval exceeds 12-bit tick cap".into());
    }
    if program.steps.len() > MAX_MACRO_ENTRIES {
        return Err(format!(
            "macro has {} steps, max allowed is {MAX_MACRO_ENTRIES}",
            program.steps.len()
        ));
    }
    let mut out = Vec::with_capacity(3 + program.steps.len() * MACRO_STEP_SIZE);
    out.push((program.steps.len() * MACRO_STEP_SIZE + 2) as u8);
    out.push((loop_ticks & 0xFF) as u8);
    out.push((((program.trigger & 1) << 7) | ((loop_ticks >> 8) as u8 & 0x0F)) as u8);
    for step in &program.steps {
        out.extend_from_slice(&step.to_bytes()?);
    }
    Ok(out)
}

/// Decodes a reassembled macro record. `count_entries` is true after the
/// HostMenu MacroLimits query (byte 0 = entry count); otherwise byte 0 holds
/// `steps*5+2` (wire write format).
pub fn decode_macro_host_record(
    payload_with_len: &[u8],
    count_entries: bool,
) -> Result<Option<MacroProgram>, String> {
    if payload_with_len.is_empty() || payload_with_len[0] == 0 {
        return Ok(None);
    }
    if payload_with_len.len() < 3 {
        return Err("macro payload too short".into());
    }
    let declared = payload_with_len[0] as usize;
    let loop_ticks = u16::from(payload_with_len[1]) | (u16::from(payload_with_len[2] & 0x0F) << 8);
    let trigger = (payload_with_len[2] >> 7) & 1;
    let step_bytes = if count_entries {
        declared.saturating_mul(MACRO_STEP_SIZE)
    } else {
        declared.saturating_sub(2)
    };
    let mut steps = Vec::new();
    let mut offset = 3usize;
    while offset + MACRO_STEP_SIZE <= payload_with_len.len()
        && steps.len() * MACRO_STEP_SIZE < step_bytes
    {
        steps.push(MacroStep::parse(
            &payload_with_len[offset..offset + MACRO_STEP_SIZE],
        )?);
        offset += MACRO_STEP_SIZE;
    }
    Ok(Some(MacroProgram {
        steps,
        loop_interval_ms: loop_ticks.saturating_mul(5),
        trigger,
    }))
}

/// Format-tolerant macro record decode for read-back verification.
///
/// The controller's HostMacro reply byte 0 is the entry count after a
/// MacroLimits query, but the wire write length (`steps*5+2`) after a write.
/// Both layouts share the loop/trigger header and 5-byte steps, and both
/// total `3 + 5*steps` bytes, so the step count implied by byte 0 under each
/// interpretation identifies the format. Falls back to parsing every complete
/// step present when neither interpretation matches exactly.
pub fn decode_macro_record_auto(payload_with_len: &[u8]) -> Result<Option<MacroProgram>, String> {
    if payload_with_len.is_empty() || payload_with_len[0] == 0 {
        return Ok(None);
    }
    if payload_with_len.len() < 3 {
        return Err("macro payload too short".into());
    }
    let available = (payload_with_len.len() - 3) / MACRO_STEP_SIZE;
    let declared = payload_with_len[0] as usize;
    let wire_steps = if declared >= 2 && (declared - 2) % MACRO_STEP_SIZE == 0 {
        Some((declared - 2) / MACRO_STEP_SIZE)
    } else {
        None
    };
    let count_entries = if wire_steps == Some(available) && declared != available {
        false
    } else {
        true
    };
    let _ = count_entries;
    let loop_ticks = u16::from(payload_with_len[1]) | (u16::from(payload_with_len[2] & 0x0F) << 8);
    let trigger = (payload_with_len[2] >> 7) & 1;
    // Use the format-matching interpretation when one matches; otherwise
    // parse every complete step that arrived.
    let wanted = match (wire_steps, declared == available) {
        (Some(w), true) if w == available => w,
        (Some(w), false) if w == available => w,
        (_, true) => declared,
        _ => available,
    };
    let mut steps = Vec::new();
    let mut offset = 3usize;
    while offset + MACRO_STEP_SIZE <= payload_with_len.len() && steps.len() < wanted {
        steps.push(MacroStep::parse(
            &payload_with_len[offset..offset + MACRO_STEP_SIZE],
        )?);
        offset += MACRO_STEP_SIZE;
    }
    Ok(Some(MacroProgram {
        steps,
        loop_interval_ms: loop_ticks.saturating_mul(5),
        trigger,
    }))
}

/// Semantic macro comparison for read-back verification: loop interval and
/// per-step mask/duration (durations snapped to the 5 ms wire resolution on
/// both sides so tick rounding cannot cause false mismatches). The trigger
/// byte is deliberately excluded: the pad may fill it in itself (matches the
/// X20CTL/EasyGamepad comparison).
pub fn macro_programs_match(a: &MacroProgram, b: &MacroProgram) -> bool {
    fn snap(ms: u16) -> u32 {
        (ms.max(5) as u32 + 2) / 5 * 5
    }
    snap(a.loop_interval_ms) == snap(b.loop_interval_ms)
        && a.steps.len() == b.steps.len()
        && a.steps
            .iter()
            .zip(b.steps.iter())
            .all(|(x, y)| x.mask == y.mask && snap(x.duration_ms) == snap(y.duration_ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn macro_round_trip_preserves_neutral_and_keys() {
        let layout = MaskLayout::x20_pro();
        let press = MacroStep {
            mask: layout.mask_for_keys(&[Key::A, Key::RT]),
            duration_ms: 80,
        };
        let prog = MacroProgram {
            steps: vec![press.clone(), MacroStep::released(25)],
            loop_interval_ms: 40,
            trigger: 1,
        };
        let encoded = encode_macro_payload(&prog).unwrap();
        let decoded = decode_macro_host_record(&encoded, false).unwrap().unwrap();
        assert_eq!(decoded, prog);
        assert_eq!(decoded.steps[1].mask, MACRO_ANALOG_NEUTRAL);
        let keys = layout.keys_for_mask(decoded.steps[0].mask);
        assert!(keys.contains(&Key::A) && keys.contains(&Key::RT));
    }

    #[test]
    fn auto_decode_handles_both_reply_formats() {
        let layout = MaskLayout::x20_pro();
        let prog = MacroProgram {
            steps: vec![
                MacroStep {
                    mask: layout.mask_for_keys(&[Key::A]),
                    duration_ms: 80,
                },
                MacroStep::released(50),
                MacroStep {
                    mask: layout.mask_for_keys(&[Key::B, Key::RT]),
                    duration_ms: 120,
                },
            ],
            loop_interval_ms: 40,
            trigger: 1,
        };
        // Wire format: byte0 = steps*5+2 = 17.
        let wire = encode_macro_payload(&prog).unwrap();
        assert_eq!(wire[0], 17);
        assert_eq!(
            decode_macro_record_auto(&wire).unwrap().as_ref(),
            Some(&prog)
        );
        // Entry-count format: byte0 = 3, same header/steps.
        let mut entry = wire.clone();
        entry[0] = 3;
        assert_eq!(
            decode_macro_record_auto(&entry).unwrap().as_ref(),
            Some(&prog)
        );
        assert!(macro_programs_match(&prog, &prog));
        let mut other = prog.clone();
        other.steps[0].duration_ms = 85;
        assert!(!macro_programs_match(&prog, &other));
    }

    #[test]
    fn unknown_macro_label_is_rejected() {
        let layout = MaskLayout::x20_pro();
        assert!(macro_mask_for_labels(&layout, &["Nope".into()]).is_err());
        assert!(macro_mask_for_labels(&layout, &["Home".into()]).is_err());
    }
}
