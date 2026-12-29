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
    /// Stored/UI trigger semantics: `0` = Once, `1` = Hold to loop.
    ///
    /// The X20 Pro does not carry the mode in the header's active trigger bit:
    /// both Once and Hold write wire bit 0. Instead, the header's 12-bit loop
    /// interval selects the mode (0 ms = Once, positive = Hold to loop), as in
    /// GoLinker's `parseMacroRaw`/`encodeMacro` and EasyGamepad's codec.
    pub trigger: u8,
}

/// The X20 macro header's active trigger bit is always 0 for both modes.
/// Loop interval (0 ms Once, positive Hold) encodes the mode.
pub fn macro_trigger_to_wire(_trigger: u8) -> u8 {
    0
}

/// Legacy header trigger-bit interpretation. The wire bit no longer carries
/// the mode; use [`macro_trigger_from_loop_interval`] after decoding header
/// bytes 1-2.
pub fn macro_trigger_from_wire(_wire_trigger: u8) -> u8 {
    0
}

/// Decodes the stored/UI trigger mode from the header loop interval:
/// 0 ms means Once (`0`), any positive interval means Hold to loop (`1`).
pub fn macro_trigger_from_loop_interval(loop_interval_ms: u16) -> u8 {
    u8::from(loop_interval_ms > 0)
}

/// Normalizes a macro before writing: once macros carry loop interval 0 ms and
/// Hold to loop keeps a positive loop interval. Steps, including explicit
/// pauses and their timing, are preserved exactly; never appends or truncates.
pub fn normalize_macro_program(program: &MacroProgram) -> Result<MacroProgram, String> {
    if program.steps.is_empty() {
        return Ok(program.clone());
    }
    if program.loop_interval_ms % 5 != 0 {
        return Err("macro loop interval must be a multiple of 5 ms".into());
    }
    let trigger = program.trigger & 1;
    let loop_interval_ms = if trigger == 0 {
        0
    } else {
        if program.loop_interval_ms == 0 {
            return Err("Hold to loop macro requires a positive loop interval".into());
        }
        program.loop_interval_ms
    };
    let loop_ticks = loop_interval_ms / 5;
    if usize::from(loop_ticks) >= (1 << 12) {
        return Err("macro loop interval exceeds 12-bit tick cap".into());
    }
    if program.steps.len() > MAX_MACRO_ENTRIES {
        return Err(format!(
            "macro has {} steps, max allowed is {MAX_MACRO_ENTRIES}",
            program.steps.len()
        ));
    }
    Ok(MacroProgram {
        steps: program.steps.clone(),
        loop_interval_ms,
        trigger,
    })
}

pub fn encode_macro_payload(program: &MacroProgram) -> Result<Vec<u8>, String> {
    if program.steps.is_empty() {
        return Ok(MACRO_CLEAR.to_vec());
    }
    let program = normalize_macro_program(program)?;
    let loop_ticks = program.loop_interval_ms / 5;
    let mut out = Vec::with_capacity(3 + program.steps.len() * MACRO_STEP_SIZE);
    out.push((program.steps.len() * MACRO_STEP_SIZE + 2) as u8);
    out.push((loop_ticks & 0xFF) as u8);
    // Bit 7 is always 0 for both modes; the interval selects Once vs Hold.
    out.push(((loop_ticks >> 8) as u8) & 0x0F);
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
    let loop_interval_ms = loop_ticks.saturating_mul(5);
    let trigger = macro_trigger_from_loop_interval(loop_interval_ms);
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
        loop_interval_ms,
        trigger,
    }))
}

/// Format-tolerant macro record decode for read-back verification.
///
/// The controller's HostMacro reply byte 0 is the entry count after a
/// MacroLimits query, but the wire write length (`steps*5+2`) after a write.
/// Both layouts share the loop header and 5-byte steps, and both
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
    let loop_ticks = u16::from(payload_with_len[1]) | (u16::from(payload_with_len[2] & 0x0F) << 8);
    let loop_interval_ms = loop_ticks.saturating_mul(5);
    let trigger = macro_trigger_from_loop_interval(loop_interval_ms);
    // Use the format-matching interpretation when one matches; otherwise
    // parse every complete step that arrived.
    let wanted = if wire_steps == Some(available) {
        available
    } else if declared == available {
        declared
    } else {
        available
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
        loop_interval_ms,
        trigger,
    }))
}

/// Checks that a controller read-back matches the desired program *and* uses
/// the canonical wire header (active trigger bit 0). Test2 wrote Once records
/// with bit 7 set; those silent records must compare different so Apply
/// rewrites them instead of skipping the slot as unchanged.
pub fn macro_record_matches(payload_with_len: &[u8], expected: &MacroProgram) -> bool {
    if payload_with_len.is_empty() || payload_with_len[0] == 0 {
        return expected.steps.is_empty();
    }
    if payload_with_len.len() < 3 || (payload_with_len[2] & 0x80) != 0 {
        return false;
    }
    match decode_macro_record_auto(payload_with_len) {
        Ok(Some(actual)) => macro_programs_match(&actual, expected),
        _ => false,
    }
}

/// Semantic macro comparison for read-back verification: trigger mode, loop
/// interval and exact per-step mask/duration (durations snapped to the 5 ms
/// wire resolution on both sides so tick rounding cannot cause false
/// mismatches). Explicit pauses and user timing are never synthesized or
/// ignored. The wire trigger bit is checked separately by
/// [`macro_record_matches`], which rejects legacy bit-1 records.
pub fn macro_programs_match(a: &MacroProgram, b: &MacroProgram) -> bool {
    fn snap(ms: u16) -> u32 {
        if ms == 0 {
            0
        } else {
            (ms as u32 + 2) / 5 * 5
        }
    }
    let a_trigger = a.trigger & 1;
    let b_trigger = b.trigger & 1;
    let a_interval = if a_trigger == 0 { 0 } else { snap(a.loop_interval_ms) };
    let b_interval = if b_trigger == 0 { 0 } else { snap(b.loop_interval_ms) };
    if a_trigger != b_trigger || a_interval != b_interval {
        return false;
    }
    a.steps.len() == b.steps.len()
        && a.steps
            .iter()
            .zip(b.steps.iter())
            .all(|(x, y)| x.mask == y.mask && snap(x.duration_ms) == snap(y.duration_ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(layout: &MaskLayout, keys: &[Key], duration_ms: u16) -> MacroStep {
        MacroStep {
            mask: layout.mask_for_keys(keys),
            duration_ms,
        }
    }

    #[test]
    fn macro_round_trip_preserves_neutral_and_keys() {
        let layout = MaskLayout::x20_pro();
        let press = press(&layout, &[Key::A, Key::RT], 80);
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
                press(&layout, &[Key::A], 80),
                MacroStep::released(50),
                press(&layout, &[Key::B, Key::RT], 120),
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
        // A trigger-only change must not compare equal.
        let mut trigger_only = prog.clone();
        trigger_only.trigger = 0;
        assert!(!macro_programs_match(&prog, &trigger_only));
        // Once (loop interval 0) must not compare equal to a tiny repeat.
        let once = MacroProgram {
            steps: prog.steps.clone(),
            loop_interval_ms: 0,
            trigger: 0,
        };
        let mut repeating = once.clone();
        repeating.loop_interval_ms = 5;
        repeating.trigger = 1;
        assert!(!macro_programs_match(&once, &repeating));
        assert!(macro_programs_match(&once, &once));
    }

    #[test]
    fn wire_header_uses_interval_and_keeps_active_bit_clear() {
        let layout = MaskLayout::x20_pro();
        let steps = vec![
            press(&layout, &[Key::A], 50),
            MacroStep::released(25),
        ];
        let once = MacroProgram {
            steps: steps.clone(),
            loop_interval_ms: 0,
            trigger: 0, // stored/UI: Once
        };
        let hold = MacroProgram {
            steps: steps.clone(),
            loop_interval_ms: 40,
            trigger: 1, // stored/UI: Hold to loop
        };

        let once_wire = encode_macro_payload(&once).unwrap();
        let hold_wire = encode_macro_payload(&hold).unwrap();

        // Header: [declared length, loop ticks low, bit 7 = 0 | loop high nibble].
        // Both modes keep wire bit 0; interval (0 vs 8 ticks) selects the mode.
        assert_eq!(&once_wire[..3], &[12, 0x00, 0x00]);
        assert_eq!(&hold_wire[..3], &[12, 0x08, 0x00]);
        assert_eq!(macro_trigger_to_wire(0), 0);
        assert_eq!(macro_trigger_to_wire(1), 0);
        assert_eq!(macro_trigger_from_loop_interval(0), 0);
        assert_eq!(macro_trigger_from_loop_interval(5), 1);

        // Encoding and decoding never change the stored/UI semantics.
        assert_eq!(
            decode_macro_host_record(&once_wire, false).unwrap().unwrap(),
            once
        );
        assert_eq!(
            decode_macro_record_auto(&once_wire).unwrap().unwrap(),
            once
        );
        assert_eq!(
            decode_macro_host_record(&hold_wire, false).unwrap().unwrap(),
            hold
        );
        assert_eq!(
            decode_macro_record_auto(&hold_wire).unwrap().unwrap(),
            hold
        );
        assert!(macro_programs_match(&once, &once));
        assert!(macro_programs_match(&hold, &hold));
        assert!(!macro_programs_match(&once, &hold));
        assert_ne!(once_wire[1], hold_wire[1]);

        // Raw controller replies follow the same interval-derived mode in both
        // entry-count and write-length record formats.
        let step_bytes = steps[0].to_bytes().unwrap();
        let release_bytes = steps[1].to_bytes().unwrap();
        let mut raw_wire_once = vec![12u8, 0x00, 0x00];
        raw_wire_once.extend_from_slice(&step_bytes);
        raw_wire_once.extend_from_slice(&release_bytes);
        assert_eq!(
            decode_macro_record_auto(&raw_wire_once).unwrap().unwrap(),
            once
        );
        let mut raw_entry_once = raw_wire_once.clone();
        raw_entry_once[0] = 2;
        assert_eq!(
            decode_macro_host_record(&raw_entry_once, true).unwrap().unwrap(),
            once
        );

        let mut raw_wire_hold = vec![12u8, 0x08, 0x00];
        raw_wire_hold.extend_from_slice(&step_bytes);
        raw_wire_hold.extend_from_slice(&release_bytes);
        assert_eq!(
            decode_macro_record_auto(&raw_wire_hold).unwrap().unwrap(),
            hold
        );
        let mut raw_entry_hold = raw_wire_hold.clone();
        raw_entry_hold[0] = 2;
        assert_eq!(
            decode_macro_host_record(&raw_entry_hold, true).unwrap().unwrap(),
            hold
        );

        // Loop high bits occupy byte 2's low nibble; bit 7 stays clear.
        let long_hold = MacroProgram {
            steps: steps.clone(),
            loop_interval_ms: 1305, // 261 ticks = 0x105 -> high nibble 1
            trigger: 1,
        };
        let long_once = MacroProgram {
            steps: steps.clone(),
            loop_interval_ms: 1305, // Once normalizes its interval to 0
            trigger: 0,
        };
        let long_once_wire = encode_macro_payload(&long_once).unwrap();
        let long_hold_wire = encode_macro_payload(&long_hold).unwrap();
        assert_eq!(&long_once_wire[1..3], &[0x00, 0x00]);
        assert_eq!(&long_hold_wire[1..3], &[0x05, 0x01]);
        assert_eq!(
            decode_macro_host_record(&long_hold_wire, false).unwrap().unwrap(),
            long_hold
        );
        assert_eq!(
            decode_macro_host_record(&long_once_wire, false).unwrap().unwrap(),
            MacroProgram {
                loop_interval_ms: 0,
                ..long_once
            }
        );
    }

    #[test]
    fn encoding_preserves_steps_pauses_and_timings_without_adding_release() {
        let layout = MaskLayout::x20_pro();
        let press_a = press(&layout, &[Key::A], 50);
        let press_b = press(&layout, &[Key::B], 75);
        let pause = MacroStep::released(35); // explicit user pause

        // Once without a trailing pause: no phantom release step is appended.
        let once = MacroProgram {
            steps: vec![press_a.clone()],
            loop_interval_ms: 0,
            trigger: 0,
        };
        let encoded = encode_macro_payload(&once).unwrap();
        assert_eq!(&encoded[..3], &[7, 0, 0]);
        assert_eq!(encoded.len(), 3 + MACRO_STEP_SIZE);
        let decoded = decode_macro_record_auto(&encoded).unwrap().unwrap();
        assert_eq!(decoded, once);
        assert_eq!(decoded.steps.len(), 1);
        assert!(macro_programs_match(&once, &decoded));
        assert!(macro_record_matches(&encoded, &once));

        // Once with an explicit user pause keeps its order, mask and duration.
        let paused_once = MacroProgram {
            steps: vec![press_a.clone(), pause.clone(), press_b.clone()],
            loop_interval_ms: 0,
            trigger: 0,
        };
        let encoded = encode_macro_payload(&paused_once).unwrap();
        assert_eq!(&encoded[..3], &[17, 0, 0]);
        assert_eq!(encoded.len(), 3 + 3 * MACRO_STEP_SIZE);
        let decoded = decode_macro_record_auto(&encoded).unwrap().unwrap();
        assert_eq!(decoded, paused_once);
        assert_eq!(decoded.steps[1], pause);
        assert_eq!(decoded.steps[1].duration_ms, 35);
        assert!(macro_programs_match(&paused_once, &decoded));
        assert!(macro_record_matches(&encoded, &paused_once));

        // A missing or re-timed pause must not compare equal.
        let unpaused = MacroProgram {
            steps: vec![press_a.clone(), press_b.clone()],
            loop_interval_ms: 0,
            trigger: 0,
        };
        assert!(!macro_programs_match(&unpaused, &paused_once));
        let mut retimed = paused_once.clone();
        retimed.steps[1].duration_ms = 45;
        assert!(!macro_programs_match(&paused_once, &retimed));

        // Hold keeps the same supplied steps and explicit pause unchanged.
        let hold = MacroProgram {
            steps: vec![press_a, pause, press_b],
            loop_interval_ms: 40,
            trigger: 1,
        };
        let hold_wire = encode_macro_payload(&hold).unwrap();
        assert_eq!(&hold_wire[..3], &[17, 8, 0]);
        let hold_decoded = decode_macro_record_auto(&hold_wire).unwrap().unwrap();
        assert_eq!(hold_decoded, hold);
        assert!(macro_programs_match(&hold, &hold_decoded));
        assert!(macro_record_matches(&hold_wire, &hold));
    }

    #[test]
    fn full_once_macro_encodes_all_steps_without_extra_release() {
        let layout = MaskLayout::x20_pro();
        let active = press(&layout, &[Key::A], 50);

        // The absolute 47-step cap is usable as-is for Once: every step stays,
        // and no extra release step is inserted or truncated away.
        let mut steps = vec![active.clone(); MAX_MACRO_ENTRIES];
        steps[0] = press(&layout, &[Key::B], 75);
        let full_once = MacroProgram {
            steps: steps.clone(),
            loop_interval_ms: 0,
            trigger: 0,
        };
        let normalized = normalize_macro_program(&full_once).unwrap();
        assert_eq!(normalized, full_once);
        assert_eq!(normalized.steps.len(), MAX_MACRO_ENTRIES);
        let wire = encode_macro_payload(&full_once).unwrap();
        assert_eq!(
            &wire[..3],
            &[(MAX_MACRO_ENTRIES * MACRO_STEP_SIZE + 2) as u8, 0, 0]
        );
        assert_eq!(wire.len(), 3 + MAX_MACRO_ENTRIES * MACRO_STEP_SIZE);
        assert!(wire.len() <= MAX_MACRO_PAYLOAD);
        let decoded = decode_macro_record_auto(&wire).unwrap().unwrap();
        assert_eq!(decoded, full_once);
        assert!(macro_programs_match(&full_once, &decoded));

        // One below the cap also stays exactly that length.
        let shorter_once = MacroProgram {
            steps: steps[..MAX_MACRO_ENTRIES - 1].to_vec(),
            loop_interval_ms: 0,
            trigger: 0,
        };
        let shorter_wire = encode_macro_payload(&shorter_once).unwrap();
        assert_eq!(shorter_wire[0], ((MAX_MACRO_ENTRIES - 1) * MACRO_STEP_SIZE + 2) as u8);
        let shorter_decoded = decode_macro_record_auto(&shorter_wire).unwrap().unwrap();
        assert_eq!(shorter_decoded, shorter_once);

        // Hold at the same full size is untouched and still encodes.
        let full_hold = MacroProgram {
            steps: steps.clone(),
            loop_interval_ms: 40,
            trigger: 1,
        };
        let hold_wire = encode_macro_payload(&full_hold).unwrap();
        let hold_decoded = decode_macro_record_auto(&hold_wire).unwrap().unwrap();
        assert_eq!(hold_decoded, full_hold);

        // More than the entry cap is still rejected, not truncated.
        let too_many = MacroProgram {
            steps: vec![active; MAX_MACRO_ENTRIES + 1],
            loop_interval_ms: 0,
            trigger: 0,
        };
        assert!(normalize_macro_program(&too_many).is_err());
        assert!(encode_macro_payload(&too_many).is_err());
    }

    #[test]
    fn legacy_bit_one_once_record_is_detected_for_rewrite() {
        let layout = MaskLayout::x20_pro();
        let steps = vec![
            press(&layout, &[Key::A], 50),
            MacroStep::released(20),
        ];
        let once = MacroProgram {
            steps: steps.clone(),
            loop_interval_ms: 0,
            trigger: 0,
        };
        let canonical = encode_macro_payload(&once).unwrap();
        assert!(macro_record_matches(&canonical, &once));

        // Reproduce a test2 Once record: same steps/interval but bit 7 set.
        let mut legacy = canonical.clone();
        legacy[2] |= 0x80;
        // Decoding follows the interval (Once), so the UI still sees Once...
        assert_eq!(
            decode_macro_record_auto(&legacy).unwrap().unwrap(),
            once
        );
        // ...but read-back comparison rejects the silent bit-1 wire header so
        // Apply rewrites the slot instead of skipping it as unchanged.
        assert!(!macro_record_matches(&legacy, &once));

        let hold = MacroProgram {
            steps,
            loop_interval_ms: 40,
            trigger: 1,
        };
        let hold_wire = encode_macro_payload(&hold).unwrap();
        let mut legacy_hold = hold_wire.clone();
        legacy_hold[2] |= 0x80;
        assert!(!macro_record_matches(&legacy_hold, &hold));
        assert_eq!(decode_macro_record_auto(&legacy_hold).unwrap().unwrap(), hold);
    }

    #[test]
    fn unknown_macro_label_is_rejected() {
        let layout = MaskLayout::x20_pro();
        assert!(macro_mask_for_labels(&layout, &["Nope".into()]).is_err());
        assert!(macro_mask_for_labels(&layout, &["Home".into()]).is_err());
    }
}
