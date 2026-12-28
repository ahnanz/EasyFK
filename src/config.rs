// SPDX-License-Identifier: GPL-3.0-or-later
//! X20 Pro configuration record codecs (curves, motors, ChangeKey, lighting).
//! Adapted from Voltgeist's GPL-3.0-or-later protocol research.

use std::collections::BTreeMap;

pub const CHANNEL_SIZE: usize = 7;
pub const STICK_MAX_PROGRESS: u8 = 100;
pub const TRIGGER_MAX_PROGRESS: u8 = 200;
pub const CURVE_AXIS_MAX: u8 = 255;

pub const FLAG_INVERT_X: u8 = 0x01;
pub const FLAG_INVERT_Y: u8 = 0x02;
pub const FLAG_SWAP: u8 = 0x04;

pub const X20_PRO_LIGHTING_RECORD_LEN: usize = 24;
pub const LIGHT_MODE_OFF: u8 = 0;
pub const LIGHT_MODE_RAINBOW: u8 = 1;
pub const LIGHT_MODE_SOLID: u8 = 2;
pub const LIGHT_MODE_BREATHE: u8 = 3;
pub const LIGHT_MODE_CYCLE: u8 = 4;

const SHUTDOWN_OFFSET: usize = 4;
const SHUTDOWN_WIDTH: usize = 4;
const SHUTDOWN_NEVER: [u8; 4] = [0xFF, 0xFF, 0xFF, 0xFF];
const TICKS_PER_MINUTE: u32 = 12_000;
const MAX_SHUTDOWN_MINUTES: u32 = 30;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CurveChannel {
    pub inner_deadzone: u8,
    pub outer_raw: u8,
    pub p1x: u8,
    pub p1y: u8,
    pub p2x: u8,
    pub p2y: u8,
    pub flags: u8,
    pub max_progress: u8,
}

impl CurveChannel {
    pub fn from_ui_percent(
        inner_pct: u8,
        outer_full_pct: u8,
        p1x_pct: u8,
        p1y_pct: u8,
        p2x_pct: u8,
        p2y_pct: u8,
        invert_y: bool,
        swap_lr: bool,
        max_progress: u8,
    ) -> Self {
        let scale_prog =
            |pct: u8| -> u8 { ((u16::from(pct.min(100)) * u16::from(max_progress)) / 100) as u8 };
        let scale_axis =
            |pct: u8| -> u8 { ((u16::from(pct.min(100)) * u16::from(CURVE_AXIS_MAX)) / 100) as u8 };
        let outer_raw = scale_prog(100u8.saturating_sub(outer_full_pct.min(100)));
        let mut p1x = scale_axis(p1x_pct);
        let mut p2x = scale_axis(p2x_pct);
        if p1x > p2x {
            std::mem::swap(&mut p1x, &mut p2x);
        }
        let mut flags = 0u8;
        if invert_y {
            flags |= FLAG_INVERT_Y;
        }
        if swap_lr {
            flags |= FLAG_SWAP;
        }
        let inner = scale_prog(inner_pct);
        Self {
            inner_deadzone: inner.min(max_progress.saturating_sub(outer_raw).saturating_sub(1)),
            outer_raw,
            p1x,
            p1y: scale_axis(p1y_pct),
            p2x,
            p2y: scale_axis(p2y_pct),
            flags,
            max_progress,
        }
    }

    /// Returns (innerDeadzone%, outerFull%, p1x%, p1y%, p2x%, p2y%) for display.
    pub fn to_ui_percents(&self) -> (u8, u8, u8, u8, u8, u8) {
        let prog_pct = |v: u8| -> u8 {
            if self.max_progress == 0 {
                0
            } else {
                ((u16::from(v) * 100) / u16::from(self.max_progress)).min(100) as u8
            }
        };
        let axis_pct = |v: u8| -> u8 { ((u16::from(v) * 100) / 255).min(100) as u8 };
        (
            prog_pct(self.inner_deadzone),
            100u8.saturating_sub(prog_pct(self.outer_raw)),
            axis_pct(self.p1x),
            axis_pct(self.p1y),
            axis_pct(self.p2x),
            axis_pct(self.p2y),
        )
    }

    pub fn validate(&self) -> Result<(), String> {
        let outer_deadzone = self.max_progress.saturating_sub(self.outer_raw);
        if self.inner_deadzone > self.max_progress {
            return Err(format!(
                "inner deadzone {} outside 0..={}",
                self.inner_deadzone, self.max_progress
            ));
        }
        if self.outer_raw > self.max_progress {
            return Err(format!(
                "outer raw {} outside 0..={}",
                self.outer_raw, self.max_progress
            ));
        }
        if self.inner_deadzone >= outer_deadzone {
            return Err("inner deadzone must be below outer deadzone".into());
        }
        if self.p1x > self.p2x {
            return Err("curve point1.x must precede point2.x".into());
        }
        Ok(())
    }

    pub fn to_bytes(&self) -> [u8; CHANNEL_SIZE] {
        [
            self.inner_deadzone,
            self.outer_raw,
            self.p1x,
            self.p1y,
            self.p2x,
            self.p2y,
            self.flags,
        ]
    }

    pub fn parse(raw: &[u8], max_progress: u8) -> Result<Self, String> {
        if raw.len() != CHANNEL_SIZE {
            return Err(format!(
                "curve channel must be {CHANNEL_SIZE} bytes, got {}",
                raw.len()
            ));
        }
        Ok(Self {
            inner_deadzone: raw[0],
            outer_raw: raw[1],
            p1x: raw[2],
            p1y: raw[3],
            p2x: raw[4],
            p2y: raw[5],
            flags: raw[6],
            max_progress,
        })
    }
}

pub fn decode_curves_record(
    record_with_len: &[u8],
    max_progress: u8,
) -> Result<Vec<CurveChannel>, String> {
    if record_with_len.is_empty() {
        return Err("empty curve record".into());
    }
    let declared = record_with_len[0] as usize;
    let body = &record_with_len[1..];
    if body.len() < declared || declared % CHANNEL_SIZE != 0 {
        return Err(format!(
            "invalid curve record: declared={declared}, actual={}",
            body.len()
        ));
    }
    body[..declared]
        .chunks_exact(CHANNEL_SIZE)
        .map(|c| CurveChannel::parse(c, max_progress))
        .collect()
}

/// Patch a 15-byte curve record (14 + 2x7) preserving unknown upper flag bits.
pub fn patch_curves_record(
    baseline: &[u8],
    first: &CurveChannel,
    second: &CurveChannel,
) -> Result<[u8; 15], String> {
    if baseline.len() != 15 || baseline[0] != 14 {
        return Err(format!(
            "expected 15-byte curve record starting with 14, got len={}",
            baseline.len()
        ));
    }
    first.validate()?;
    second.validate()?;
    let mut out = [0u8; 15];
    out.copy_from_slice(baseline);
    for (idx, ch) in [first, second].iter().enumerate() {
        let at = 1 + idx * CHANNEL_SIZE;
        let enc = ch.to_bytes();
        out[at..at + 6].copy_from_slice(&enc[0..6]);
        out[at + 6] = (out[at + 6] & !0x07) | (enc[6] & 0x07);
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MotorSettings {
    pub left_grip: u8,
    pub right_grip: u8,
    pub left_trigger: u8,
    pub right_trigger: u8,
    pub shutdown_minutes: Option<u32>,
}

pub fn scale_percent_to_byte(pct: u8) -> u8 {
    ((u32::from(pct.min(100)) * 255 + 50) / 100).min(255) as u8
}
pub fn scale_byte_to_percent(byte: u8) -> u8 {
    ((u16::from(byte) * 100 + 127) / 255).min(100) as u8
}

impl MotorSettings {
    pub fn from_percents(
        left_grip_pct: u8,
        right_grip_pct: u8,
        left_trigger_pct: u8,
        right_trigger_pct: u8,
        master_pct: u8,
        shutdown_minutes: Option<u32>,
    ) -> Self {
        let scale = |v: u8| -> u8 {
            if master_pct == 0 {
                0
            } else {
                scale_percent_to_byte(v)
            }
        };
        Self {
            left_grip: scale(left_grip_pct),
            right_grip: scale(right_grip_pct),
            left_trigger: scale(left_trigger_pct),
            right_trigger: scale(right_trigger_pct),
            shutdown_minutes: shutdown_minutes.map(|m| m.clamp(1, MAX_SHUTDOWN_MINUTES)),
        }
    }
    pub fn to_percents(&self) -> (u8, u8, u8, u8) {
        (
            scale_byte_to_percent(self.left_grip),
            scale_byte_to_percent(self.right_grip),
            scale_byte_to_percent(self.left_trigger),
            scale_byte_to_percent(self.right_trigger),
        )
    }
}

/// Decode a motor record. Accepts both the HostMotor record-with-length form
/// (`[len, lg, rg, lt, rt, shutdown...]`) and a bare payload body returned
/// reassembled by the transport (first byte is the declared length).
pub fn decode_motor_record(payload_with_len: &[u8]) -> Result<MotorSettings, String> {
    if payload_with_len.len() < 5 {
        return Err("motor record too short".into());
    }
    let body = &payload_with_len[1..];
    if body.len() < 4 {
        return Err("motor record needs at least 4 motor bytes".into());
    }
    let shutdown_minutes = if body.len() >= SHUTDOWN_OFFSET + SHUTDOWN_WIDTH {
        let raw: [u8; 4] = body[SHUTDOWN_OFFSET..SHUTDOWN_OFFSET + SHUTDOWN_WIDTH]
            .try_into()
            .unwrap();
        if raw == SHUTDOWN_NEVER {
            None
        } else {
            Some(u32::from_le_bytes(raw) / TICKS_PER_MINUTE)
        }
    } else {
        None
    };
    Ok(MotorSettings {
        left_grip: body[0],
        right_grip: body[1],
        left_trigger: body[2],
        right_trigger: body[3],
        shutdown_minutes,
    })
}

/// Patch motor channels and the idle shutdown timer in the on-pad record,
/// preserving record length and any trailing bytes. The shutdown field
/// (bytes 5..9, little-endian 12 000 ticks/minute, `FF FF FF FF` = never)
/// is only written when the baseline record actually carries it.
pub fn patch_motor_record(baseline: &[u8], motor: &MotorSettings) -> Result<Vec<u8>, String> {
    if baseline.len() < 5 || !(3..=15).contains(&baseline.len()) {
        return Err(format!("unexpected motor record length {}", baseline.len()));
    }
    let mut out = baseline.to_vec();
    out[1] = motor.left_grip;
    out[2] = motor.right_grip;
    if out.len() >= 5 {
        out[3] = motor.left_trigger;
        out[4] = motor.right_trigger;
    }
    if out.len() >= SHUTDOWN_OFFSET + 1 + SHUTDOWN_WIDTH {
        let bytes: [u8; 4] = match motor.shutdown_minutes {
            None => SHUTDOWN_NEVER,
            Some(mins) => (mins.clamp(1, MAX_SHUTDOWN_MINUTES) * TICKS_PER_MINUTE).to_le_bytes(),
        };
        out[SHUTDOWN_OFFSET + 1..SHUTDOWN_OFFSET + 1 + SHUTDOWN_WIDTH].copy_from_slice(&bytes);
    }
    Ok(out)
}

pub fn encode_motor_payload(motor: &MotorSettings) -> Vec<u8> {
    let mut out = Vec::with_capacity(9);
    out.push(8);
    out.extend_from_slice(&[
        motor.left_grip,
        motor.right_grip,
        motor.left_trigger,
        motor.right_trigger,
    ]);
    match motor.shutdown_minutes {
        None => out.extend_from_slice(&SHUTDOWN_NEVER),
        Some(mins) => out.extend_from_slice(
            &(mins.clamp(1, MAX_SHUTDOWN_MINUTES) * TICKS_PER_MINUTE).to_le_bytes(),
        ),
    }
    out
}

pub fn decode_rle_key_list(data: &[u8]) -> Result<Vec<u8>, String> {
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let expected = data[0] as usize;
    let mut keys: Vec<u8> = Vec::with_capacity(expected);
    for &byte in &data[1..] {
        if keys.len() >= expected {
            break;
        }
        if byte & 0x80 != 0 {
            let run = (byte & 0x7F) as usize;
            let last = *keys
                .last()
                .ok_or_else(|| "run-length marker with no preceding literal".to_string())?;
            for step in 1..run {
                keys.push(last.wrapping_add(step as u8));
            }
        } else {
            keys.push(byte);
        }
    }
    if keys.len() != expected {
        return Err(format!(
            "key list declared {expected} keys, decoded {}",
            keys.len()
        ));
    }
    Ok(keys)
}

/// Turbo mode for one button, from the 0xB4 turbo record bitmasks.
/// Layout decoded by GoLinker (operaodev/golinker, MIT): one shared speed
/// byte (Hz, 1..=30), a 24-bit manual-turbo mask at bytes 4..7 and a 24-bit
/// auto-turbo mask at bytes 7..10, indexed by position in the supported
/// button list from HostMenu kind 4.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurboMode {
    Off,
    Manual,
    Auto,
}

impl TurboMode {
    pub fn from_str(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "off" => Some(Self::Off),
            "manual" => Some(Self::Manual),
            "auto" => Some(Self::Auto),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Manual => "manual",
            Self::Auto => "auto",
        }
    }
}

pub const TURBO_RECORD_LEN: usize = 14;
pub const TURBO_SPEED_MIN_HZ: u8 = 1;
pub const TURBO_SPEED_MAX_HZ: u8 = 30;
pub const TURBO_DEFAULT_SPEED_HZ: u8 = 10;

/// X20 Pro turbo-supported buttons in pad order (fallback when the
/// HostMenu kind-4 list cannot be read): A B X Y LB RB LT RT D-pad Down/Up/Right/Left.
pub const TURBO_DEFAULT_SUPPORTED: [u8; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16];

pub fn clamp_turbo_speed_hz(hz: u32) -> u8 {
    if hz == 0 {
        TURBO_DEFAULT_SPEED_HZ
    } else {
        (hz.min(TURBO_SPEED_MAX_HZ as u32)) as u8
    }
}

fn decode_turbo_segment(data: &[u8], count: usize) -> Result<(Vec<u8>, usize), String> {
    let mut keys: Vec<u8> = Vec::with_capacity(count);
    let mut pos = 0usize;
    while keys.len() < count {
        let v = *data
            .get(pos)
            .ok_or_else(|| "truncated turbo key list".to_string())?;
        pos += 1;
        if v & 0x80 == 0 {
            keys.push(v);
        } else {
            let run = (v & 0x7F) as usize;
            if run == 0 {
                return Err("invalid turbo run-length byte 0x00".into());
            }
            let mut last = *keys
                .last()
                .ok_or_else(|| "run-length marker with no preceding literal".to_string())?;
            for _ in 1..run {
                if keys.len() >= count {
                    break;
                }
                last = last.wrapping_add(1);
                keys.push(last);
            }
        }
    }
    Ok((keys, pos))
}

/// Decodes a HostMenu kind-4 reply (with length prefix) into
/// (turbo-supported button codes, auto-turbo-capable codes). The auto list
/// may be absent, in which case it is returned empty.
pub fn decode_turbo_key_lists(payload_with_len: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    if payload_with_len.len() < 2 {
        return Err("turbo key list too short".into());
    }
    let data = &payload_with_len[1..];
    let count = data[0] as usize;
    let (supported, used) = decode_turbo_segment(&data[1..], count)?;
    let mut auto: Vec<u8> = Vec::new();
    let pos = 1 + used;
    if pos < data.len() {
        let auto_count = data[pos] as usize;
        if auto_count > 0 && pos + 1 < data.len() {
            auto = decode_turbo_segment(&data[pos + 1..], auto_count)?.0;
        }
    }
    Ok((supported, auto))
}

/// Decodes a 0xB4 turbo record (with length prefix, at least
/// [`TURBO_RECORD_LEN`] bytes) into the shared speed and the mode of each
/// supported button, in supported-list order.
pub fn decode_turbo_record(
    record: &[u8],
    supported: &[u8],
) -> Result<(u8, Vec<TurboMode>), String> {
    if record.len() < TURBO_RECORD_LEN {
        return Err(format!(
            "turbo record too short: {} bytes, want at least {TURBO_RECORD_LEN}",
            record.len()
        ));
    }
    let speed = clamp_turbo_speed_hz(record[1] as u32);
    let mut modes = Vec::with_capacity(supported.len());
    for index in 0..supported.len() {
        let mode = if index < 24 && record[7 + index / 8] & (1 << (index % 8)) != 0 {
            TurboMode::Auto
        } else if index < 24 && record[4 + index / 8] & (1 << (index % 8)) != 0 {
            TurboMode::Manual
        } else {
            TurboMode::Off
        };
        modes.push(mode);
    }
    Ok((speed, modes))
}

/// Patches a 0xB4 turbo record (with length prefix) in place, preserving
/// undecoded bytes. Bytes 12..14 mirror bytes 10..12, as the pad expects.
pub fn patch_turbo_record(
    baseline: &[u8],
    supported: &[u8],
    modes: &[TurboMode],
    speed_hz: u8,
) -> Result<Vec<u8>, String> {
    if baseline.len() < TURBO_RECORD_LEN {
        return Err(format!(
            "turbo record too short: {} bytes, want at least {TURBO_RECORD_LEN}",
            baseline.len()
        ));
    }
    if modes.len() != supported.len() {
        return Err(format!(
            "turbo modes {} do not match supported buttons {}",
            modes.len(),
            supported.len()
        ));
    }
    let mut out = baseline[..TURBO_RECORD_LEN].to_vec();
    out[1] = clamp_turbo_speed_hz(speed_hz as u32);
    out[4] = 0;
    out[5] = 0;
    out[6] = 0;
    out[7] = 0;
    out[8] = 0;
    out[9] = 0;
    for (index, mode) in modes.iter().enumerate() {
        if index >= 24 {
            break;
        }
        match mode {
            TurboMode::Manual => out[4 + index / 8] |= 1 << (index % 8),
            TurboMode::Auto => out[7 + index / 8] |= 1 << (index % 8),
            TurboMode::Off => {}
        }
    }
    out[12] = out[10];
    out[13] = out[11];
    Ok(out)
}

pub fn encode_changekey_payload(sources: &[u8], targets: &[u8]) -> Result<Vec<u8>, String> {
    if sources.len() != targets.len() {
        return Err("sources and targets length mismatch".into());
    }
    if sources.is_empty() || sources.len() > 0xFF {
        return Err("changekey source list empty or too long".into());
    }
    let mut out = Vec::with_capacity(1 + sources.len());
    out.push(sources.len() as u8);
    for (&src, &tgt) in sources.iter().zip(targets.iter()) {
        out.push(if src == tgt { 0 } else { tgt });
    }
    Ok(out)
}

pub fn decode_changekey_payload(
    sources: &[u8],
    payload_with_len: &[u8],
) -> Result<BTreeMap<u8, u8>, String> {
    let mut map = BTreeMap::new();
    if payload_with_len.is_empty() || payload_with_len[0] == 0 {
        return Ok(map);
    }
    let body = &payload_with_len[1..];
    if body.len() < sources.len() {
        return Err(format!(
            "changekey payload has {} targets for {} sources",
            body.len(),
            sources.len()
        ));
    }
    for (idx, &src) in sources.iter().enumerate() {
        let tgt = body[idx];
        if tgt != 0 && tgt != src {
            map.insert(src, tgt);
        }
    }
    Ok(map)
}

pub fn changekey_is_default(record: &[u8]) -> bool {
    (record.len() == 1 && record[0] == 0)
        || (record.len() > 1 && record[1..].iter().all(|&b| b == 0))
}

pub fn changekey_matches(current: &[u8], wanted: &[u8]) -> bool {
    current == wanted || (changekey_is_default(current) && changekey_is_default(wanted))
}

pub fn lighting_mode_byte(mode_label: &str) -> u8 {
    let lower = mode_label.trim().to_ascii_lowercase();
    if lower == "off" || lower.contains("disabled") {
        LIGHT_MODE_OFF
    } else if lower.contains("rainbow") || lower.contains("prism") || lower.contains("wave") {
        LIGHT_MODE_RAINBOW
    } else if lower.contains("breath") || lower.contains("pulse") {
        LIGHT_MODE_BREATHE
    } else if lower.contains("cycle") || lower.contains("spectrum") {
        LIGHT_MODE_CYCLE
    } else {
        LIGHT_MODE_SOLID
    }
}

pub fn lighting_mode_label(mode_byte: u8) -> &'static str {
    match mode_byte {
        LIGHT_MODE_OFF => "Off",
        LIGHT_MODE_RAINBOW => "Rainbow",
        LIGHT_MODE_SOLID => "Solid",
        LIGHT_MODE_BREATHE => "Breathe",
        LIGHT_MODE_CYCLE => "Cycle",
        _ => "Solid",
    }
}

pub fn lighting_brightness_pct(brightness_byte: u8) -> u8 {
    scale_byte_to_percent(brightness_byte)
}

/// Decode a HostLighting record-with-length into the 24-byte baseline.
pub fn decode_lighting_record(
    record_with_len: &[u8],
) -> Result<[u8; X20_PRO_LIGHTING_RECORD_LEN], String> {
    if record_with_len.len() != X20_PRO_LIGHTING_RECORD_LEN + 1
        || record_with_len[0] as usize != X20_PRO_LIGHTING_RECORD_LEN
    {
        return Err(format!(
            "unexpected lighting record length ({} bytes)",
            record_with_len.len()
        ));
    }
    let mut rec = [0u8; X20_PRO_LIGHTING_RECORD_LEN];
    rec.copy_from_slice(&record_with_len[1..]);
    Ok(rec)
}

pub fn encode_lighting_record(target24: &[u8; X20_PRO_LIGHTING_RECORD_LEN]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + X20_PRO_LIGHTING_RECORD_LEN);
    out.push(X20_PRO_LIGHTING_RECORD_LEN as u8);
    out.extend_from_slice(target24);
    out
}

/// Patch a 24-byte baseline preserving byte 3 and bytes 7..24.
pub fn apply_lighting_to_24byte_record(
    baseline: &[u8],
    hex_color: &str,
    mode_label: &str,
    brightness_pct: u8,
) -> Result<[u8; X20_PRO_LIGHTING_RECORD_LEN], String> {
    if baseline.len() != X20_PRO_LIGHTING_RECORD_LEN {
        return Err(format!(
            "expected {X20_PRO_LIGHTING_RECORD_LEN}-byte lighting baseline, got {}",
            baseline.len()
        ));
    }
    let mut out = [0u8; X20_PRO_LIGHTING_RECORD_LEN];
    out.copy_from_slice(baseline);
    let cleaned = hex_color.trim().trim_start_matches('#');
    let parse = |s: &str, fb: u8| u8::from_str_radix(s, 16).unwrap_or(fb);
    let (r, g, b) = if cleaned.len() == 6 {
        (
            parse(&cleaned[0..2], 0x3D),
            parse(&cleaned[2..4], 0x8B),
            parse(&cleaned[4..6], 0xFF),
        )
    } else {
        return Err("RGB color must be a 6-digit hex value such as #3D8BFF".into());
    };
    out[0] = r;
    out[1] = g;
    out[2] = b;
    out[4] = 0;
    out[5] = scale_percent_to_byte(brightness_pct);
    out[6] = lighting_mode_byte(mode_label);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curve_round_trip_and_validation() {
        let ch =
            CurveChannel::from_ui_percent(5, 95, 22, 42, 56, 82, true, false, STICK_MAX_PROGRESS);
        let mut baseline = vec![14u8];
        baseline.extend_from_slice(&ch.to_bytes());
        baseline.extend_from_slice(&ch.to_bytes());
        let decoded = decode_curves_record(&baseline, STICK_MAX_PROGRESS).unwrap();
        assert_eq!(decoded[0], ch);
        let patched = patch_curves_record(&baseline, &ch, &ch).unwrap();
        assert_eq!(&patched[..], &baseline[..]);
        assert_eq!(ch.to_ui_percents().0, 5);
    }

    #[test]
    fn motor_patch_writes_channels_and_shutdown_timer() {
        let baseline = vec![8u8, 10, 20, 30, 40, 1, 2, 3, 4];
        // 10 minutes -> 10 * 12_000 ticks little-endian.
        let motor = MotorSettings::from_percents(100, 0, 50, 25, 100, Some(10));
        let patched = patch_motor_record(&baseline, &motor).unwrap();
        assert_eq!(patched.len(), baseline.len());
        assert_eq!(&patched[5..], &(10 * TICKS_PER_MINUTE).to_le_bytes()[..]);
        assert_eq!(patched[1], 255);
        let decoded = decode_motor_record(&patched).unwrap();
        assert_eq!(decoded.left_grip, 255);
        assert_eq!(decoded.shutdown_minutes, Some(10));
        // None means "never" (all-FF timer), matching encode_motor_payload.
        let never = MotorSettings::from_percents(100, 0, 50, 25, 100, None);
        let patched = patch_motor_record(&baseline, &never).unwrap();
        assert_eq!(&patched[5..], &[0xFF, 0xFF, 0xFF, 0xFF][..]);
        assert_eq!(
            decode_motor_record(&patched).unwrap().shutdown_minutes,
            None
        );
    }

    #[test]
    fn turbo_key_lists_decode_supported_and_auto_segments() {
        // X20 Pro kind-4 fixture shape: declared 10, count 12, RLE
        // 01 88 0d 84 -> [1..8, 13..16], repeated as the auto segment.
        let payload = [10u8, 12, 1, 0x88, 13, 0x84, 12, 1, 0x88, 13, 0x84];
        let (supported, auto) = decode_turbo_key_lists(&payload).unwrap();
        assert_eq!(supported, TURBO_DEFAULT_SUPPORTED.to_vec());
        assert_eq!(auto, TURBO_DEFAULT_SUPPORTED.to_vec());
        // Without the second segment the auto list is simply absent.
        let payload = [5u8, 12, 1, 0x88, 13, 0x84];
        let (supported, auto) = decode_turbo_key_lists(&payload).unwrap();
        assert_eq!(supported.len(), 12);
        assert!(auto.is_empty());
    }

    #[test]
    fn turbo_record_round_trips_modes_and_speed() {
        let supported = TURBO_DEFAULT_SUPPORTED;
        let mut baseline = [0u8; TURBO_RECORD_LEN];
        baseline[0] = 13;
        baseline[1] = 10;
        baseline[2] = 0xAB;
        baseline[3] = 0xCD;
        baseline[10] = 0x11;
        baseline[11] = 0x22;
        let mut modes = vec![TurboMode::Off; supported.len()];
        modes[1] = TurboMode::Manual; // B
        modes[3] = TurboMode::Auto; // Y
        modes[11] = TurboMode::Manual; // D-pad Left
        let patched = patch_turbo_record(&baseline, &supported, &modes, 20).unwrap();
        assert_eq!(patched.len(), TURBO_RECORD_LEN);
        assert_eq!(patched[1], 20);
        // Undecoded bytes preserved; tail mirrors bytes 10..12.
        assert_eq!(patched[2], 0xAB);
        assert_eq!(patched[3], 0xCD);
        assert_eq!(patched[12], 0x11);
        assert_eq!(patched[13], 0x22);
        let (speed, decoded) = decode_turbo_record(&patched, &supported).unwrap();
        assert_eq!(speed, 20);
        assert_eq!(decoded, modes);
        // Speed clamps into the 1..=30 Hz range, 0 means the default.
        assert_eq!(clamp_turbo_speed_hz(0), TURBO_DEFAULT_SPEED_HZ);
        assert_eq!(clamp_turbo_speed_hz(99), TURBO_SPEED_MAX_HZ);
        let clamped = patch_turbo_record(&baseline, &supported, &modes, 99).unwrap();
        assert_eq!(clamped[1], TURBO_SPEED_MAX_HZ);
    }

    #[test]
    fn changekey_default_matches() {
        assert!(changekey_is_default(&[0]));
        assert!(changekey_is_default(&[16, 0, 0]));
        assert!(changekey_matches(&[16, 0, 0], &[0]));
        assert!(!changekey_matches(&[16, 2, 0], &[16, 0, 0]));
    }

    #[test]
    fn lighting_patch_preserves_unknown_bytes() {
        let mut baseline = [7u8; 24];
        baseline[3] = 0xAB;
        let target = apply_lighting_to_24byte_record(&baseline, "#112233", "Off", 50).unwrap();
        assert_eq!(target[3], 0xAB);
        assert_eq!(&target[0..3], &[0x11, 0x22, 0x33][..]);
        assert_eq!(target[6], LIGHT_MODE_OFF);
        assert_eq!(encode_lighting_record(&target).len(), 25);
    }
}
