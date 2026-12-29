// SPDX-License-Identifier: GPL-3.0-or-later
//! Narrow Flydigi Vader 5 Pro identity framing, based on OpenFlydigi's CC0
//! protocol notes and MIT-licensed identity field reference (see THIRD_PARTY.md).
//! This module deliberately implements identification only; it does not enable
//! configuration or firmware writes.

use std::collections::BTreeMap;

const REPORT_LEN: usize = 32;
const LEGACY_OUT_ID: u8 = 0x03;
const LEGACY_IN_ID: u8 = 0x04;
const GPA6_MAGIC: [u8; 2] = [0x5A, 0xA5];
const FIRMWARE_COMPONENTS: [&str; 7] = [
    "Main", "Receiver", "Switch", "Trigger", "Screen", "ADC", "NearLink",
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaderIdentity {
    pub device_type: u8,
    pub model: String,
    pub protocol: String,
    pub connect_type: String,
    pub battery_level: u8,
    pub charging: bool,
    pub firmware: BTreeMap<String, Option<String>>,
    pub features_raw: Option<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    InvalidReport,
    InvalidGpa6Checksum,
    UnsupportedDeviceType(u8),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidReport => f.write_str("Flydigi identity reply has an invalid shape"),
            Self::InvalidGpa6Checksum => f.write_str("GPA6 identity reply checksum failed"),
            Self::UnsupportedDeviceType(t) => {
                write!(f, "DeviceType {t} is not a Vader 5 Pro edition")
            }
        }
    }
}
impl std::error::Error for Error {}

fn bcd_version(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() || bytes.iter().all(|b| *b == 0) {
        return None;
    }
    let mut digits = Vec::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let hi = byte >> 4;
        let lo = byte & 0x0f;
        if hi > 9 || lo > 9 {
            return None;
        }
        digits.push(hi.to_string());
        digits.push(lo.to_string());
    }
    Some(digits.join("."))
}

fn model_name(device_type: u8) -> Result<&'static str, Error> {
    match device_type {
        130 => Ok("Flydigi Vader 5 Pro"),
        144 => Ok("Flydigi Vader 5 Pro · Dragon Ball Z"),
        145 => Ok("Flydigi Vader 5 Pro · Elysia Elite"),
        t => Err(Error::UnsupportedDeviceType(t)),
    }
}

/// Build the harmless legacy command-1 identify request. For the unnumbered
/// receiver, transport code removes byte 0 and sends the remaining 31 bytes.
pub fn build_legacy_info_query() -> [u8; REPORT_LEN] {
    let mut report = [0u8; REPORT_LEN];
    report[0] = LEGACY_OUT_ID;
    report[1] = 0x5a;
    report[2] = 0xa5;
    report[3] = 0x01;
    report[4] = 0x02;
    report[5] = report[3].wrapping_add(report[4]);
    report
}

/// Parse a legacy command-1 response. `unnumbered` means the USB receiver
/// returned the 32-byte body without HID report-id byte; direct cable replies
/// carry input report id 0x04.
pub fn parse_legacy_info_reply(raw: &[u8], unnumbered: bool) -> Result<VaderIdentity, Error> {
    let mut normalized = Vec::with_capacity(raw.len() + usize::from(unnumbered));
    if unnumbered {
        normalized.push(LEGACY_IN_ID);
    }
    normalized.extend_from_slice(raw);
    let data = normalized.as_slice();
    if data.len() < 30 || data[0] != LEGACY_IN_ID || data[3] != 0x01 {
        return Err(Error::InvalidReport);
    }
    let device_type = data[6];
    let model = model_name(device_type)?.to_string();
    let firmware = FIRMWARE_COMPONENTS
        .iter()
        .enumerate()
        .map(|(i, name)| {
            (
                (*name).to_string(),
                bcd_version(&data[16 + i * 2..18 + i * 2]),
            )
        })
        .collect();
    let raw_battery = data[12];
    let charging = raw_battery >> 4 == 1;
    Ok(VaderIdentity {
        device_type,
        model,
        protocol: "legacy-7.1".into(),
        connect_type: if data[7] == 1 {
            "USB cable"
        } else {
            "2.4 GHz receiver"
        }
        .into(),
        battery_level: (raw_battery & 0x0f).min(6),
        charging,
        firmware,
        features_raw: None,
    })
}

/// Build a checksummed 32-byte GPA6 identity frame. The report ID wrapping is
/// handled by the USB-HID transport after it has parsed the device descriptor.
pub fn build_gpa6_info_frame() -> [u8; REPORT_LEN] {
    let mut frame = [0u8; REPORT_LEN];
    frame[0] = GPA6_MAGIC[0];
    frame[1] = GPA6_MAGIC[1];
    frame[2] = 1;
    frame[3] = 2;
    frame[31] = frame[2..31]
        .iter()
        .fold(0u8, |sum, byte| sum.wrapping_add(*byte));
    frame
}

/// Parse a GPA6 command-1 response after stripping its report ID, if any.
pub fn parse_gpa6_info_body(body: &[u8]) -> Result<VaderIdentity, Error> {
    if body.len() < REPORT_LEN
        || body[0..3] != [GPA6_MAGIC[0], GPA6_MAGIC[1], 1]
        || body[3] != 1
        || body[4] != 0
    {
        return Err(Error::InvalidReport);
    }
    let checksum = body[2..31]
        .iter()
        .fold(0u8, |sum, byte| sum.wrapping_add(*byte));
    if checksum != body[31] {
        return Err(Error::InvalidGpa6Checksum);
    }
    let payload = &body[5..30];
    let device_type = payload[0];
    let model = model_name(device_type)?.to_string();
    let connection_mode = payload[1];
    let firmware = FIRMWARE_COMPONENTS
        .iter()
        .enumerate()
        .map(|(i, name)| {
            let start = 10 + i * 2;
            ((*name).to_string(), bcd_version(&payload[start..start + 2]))
        })
        .collect();
    Ok(VaderIdentity {
        device_type,
        model,
        protocol: "gpa6-7.2".into(),
        connect_type: match connection_mode {
            0 => "USB cable",
            1 => "2.4 GHz receiver",
            _ => "Unknown transport",
        }
        .into(),
        battery_level: (payload[6] & 0x0f).min(15),
        charging: payload[6] >> 4 != 0,
        firmware,
        features_raw: Some(payload[24]),
    })
}

/// For GPA6 HID reports with a numbered input report, strip the ID that the
/// device descriptor advertises. An unnumbered report is passed through.
pub fn strip_input_report_id<'a>(raw: &'a [u8], report_ids: &[u8]) -> &'a [u8] {
    if raw.len() > REPORT_LEN && report_ids.contains(&raw[0]) {
        &raw[1..]
    } else {
        raw
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_probe_has_expected_read_only_frame() {
        let f = build_legacy_info_query();
        assert_eq!(&f[..6], &[0x03, 0x5a, 0xa5, 0x01, 0x02, 0x03]);
        assert!(f[6..].iter().all(|b| *b == 0));
    }

    #[test]
    fn parses_legacy_vader_identity_and_bcd_firmware() {
        let mut r = [0u8; 32];
        r[0] = 0x04;
        r[3] = 0x01;
        r[6] = 130;
        r[7] = 1;
        r[12] = 0x05;
        r[16] = 0x71;
        r[17] = 0x54;
        let id = parse_legacy_info_reply(&r, false).unwrap();
        assert_eq!(id.model, "Flydigi Vader 5 Pro");
        assert_eq!(id.connect_type, "USB cable");
        assert_eq!(id.firmware["Main"].as_deref(), Some("7.1.5.4"));
        assert_eq!(id.battery_level, 5);
        assert!(!id.charging);
    }

    #[test]
    fn parses_unnumbered_receiver_legacy_identity() {
        let mut r = [0u8; 32];
        r[2] = 0x01;
        r[5] = 144;
        r[6] = 2;
        r[15] = 0x71;
        r[16] = 0x54;
        let id = parse_legacy_info_reply(&r, true).unwrap();
        assert_eq!(id.model, "Flydigi Vader 5 Pro · Dragon Ball Z");
        assert_eq!(id.connect_type, "2.4 GHz receiver");
    }

    #[test]
    fn gpa6_probe_and_identity_are_checksum_guarded() {
        let query = build_gpa6_info_frame();
        assert_eq!(&query[..4], &[0x5a, 0xa5, 1, 2]);
        assert_eq!(
            query[31],
            query[2..31].iter().fold(0u8, |s, b| s.wrapping_add(*b))
        );
        let mut reply = [0u8; 32];
        reply[..5].copy_from_slice(&[0x5a, 0xa5, 1, 1, 0]);
        reply[5] = 130;
        reply[6] = 0;
        reply[15] = 0x72;
        reply[16] = 0x28;
        reply[29] = 0x27;
        reply[31] = reply[2..31].iter().fold(0u8, |s, b| s.wrapping_add(*b));
        let id = parse_gpa6_info_body(&reply).unwrap();
        assert_eq!(id.protocol, "gpa6-7.2");
        assert_eq!(id.firmware["Main"].as_deref(), Some("7.2.2.8"));
        assert_eq!(id.features_raw, Some(0x27));
        reply[31] ^= 1;
        assert_eq!(
            parse_gpa6_info_body(&reply),
            Err(Error::InvalidGpa6Checksum)
        );
    }

    #[test]
    fn unknown_devices_are_never_classified_as_vader() {
        let mut r = [0u8; 32];
        r[0] = 0x04;
        r[3] = 1;
        r[6] = 128;
        assert_eq!(
            parse_legacy_info_reply(&r, false),
            Err(Error::UnsupportedDeviceType(128))
        );
    }
}
