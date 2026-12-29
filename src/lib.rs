// SPDX-License-Identifier: GPL-3.0-or-later
// X20 Pro KeyLinker packet core, informed by Voltgeist's GPL-3.0-or-later
// implementation: https://github.com/AmjadAAYD/Voltgeist

//! Android-independent EasySMX X20 Pro KeyLinker protocol primitives.
//!
//! This crate deliberately contains no transport code. Android BLE scanning, permission
//! handling, GATT connection lifecycle, and notifications belong in the Android adapter;
//! all protocol framing, payload encoding/decoding, and validation stays here in Rust.

use std::fmt;

pub mod config;
pub mod flydigi;
pub mod macro_codec;
pub mod screen;

pub use config::{
    apply_lighting_to_24byte_record, changekey_is_default, changekey_matches, clamp_turbo_speed_hz,
    decode_changekey_payload, decode_curves_record, decode_lighting_record, decode_motor_record,
    decode_rle_key_list, decode_turbo_key_lists, decode_turbo_record, encode_changekey_payload,
    encode_lighting_record, lighting_brightness_pct, lighting_mode_byte, lighting_mode_label,
    patch_curves_record, patch_motor_record, patch_turbo_record, CurveChannel, MotorSettings,
    TurboMode, FLAG_INVERT_X, FLAG_INVERT_Y, FLAG_SWAP, LIGHT_MODE_BREATHE, LIGHT_MODE_CYCLE,
    LIGHT_MODE_OFF, LIGHT_MODE_RAINBOW, LIGHT_MODE_SOLID, STICK_MAX_PROGRESS, TRIGGER_MAX_PROGRESS,
    TURBO_DEFAULT_SUPPORTED, X20_PRO_LIGHTING_RECORD_LEN,
};
pub use macro_codec::{
    decode_macro_host_record, decode_macro_record_auto, encode_macro_payload,
    macro_mask_for_labels, macro_programs_match, macro_record_matches,
    macro_trigger_from_loop_interval, macro_trigger_from_wire, macro_trigger_to_wire,
    normalize_macro_program, MacroProgram, MacroStep, MaskLayout, MACRO_STEP_SIZE,
    MAX_MACRO_ENTRIES,
};

pub const CONFIG_SERVICE_UUID: &str = "d7f010e0-660d-46e9-96c3-19c4148bdab5";
pub const CONFIG_WRITE_UUID: &str = "d7f010e1-660d-46e9-96c3-19c4148bdab5";
pub const CONFIG_NOTIFY_UUID: &str = "d7f010e2-660d-46e9-96c3-19c4148bdab5";
pub const BATTERY_SERVICE_UUID: &str = "0000180f-0000-1000-8000-00805f9b34fb";
pub const BATTERY_LEVEL_UUID: &str = "00002a19-0000-1000-8000-00805f9b34fb";
pub const OTA_SERVICE_UUID: &str = "2de516f0-50f5-45d5-a1b2-c3565de543ae";

pub const MAX_PACKET_LEN: usize = 20;
pub const FRAME_OVERHEAD: usize = 5;
pub const MAX_PAYLOAD_LEN: usize = MAX_PACKET_LEN - FRAME_OVERHEAD;
pub const MAX_RECORD_CHUNKS: usize = 16;
pub const RECORD_CHUNK_SIZE: usize = 15;
const CRC_POLY: u8 = 0xEB;

pub const KEYLINKER_ACK_OK: [u8; 3] = [0x02, 0xDF, 0xAA];

/// The one permitted `0x1D`/`0x1E` payload: the read-only power (battery)
/// query. `0x1D` with this payload asks the pad for its power reply and
/// starts the `0x1F` input stream; `0x1E` with the same payload returns the
/// pad to normal mode and must always follow a power query. Every other
/// `0x1D` payload is a calibration/firmware-mode command and stays blocked
/// (see EasyGamepad's `docs/keylinker.md` and Voltgeist's power poll).
pub const POWER_QUERY_PAYLOAD: [u8; 3] = [0x02, 0xDF, 0xAB];

/// Default ChangeKey source order used by the X20 Pro when the on-pad list is unavailable.
pub const CHANGEKEY_DEFAULT_SOURCES: [u8; 16] =
    [1, 2, 3, 4, 5, 6, 7, 8, 13, 14, 15, 16, 11, 12, 93, 94];

const SEND_DATA_KEY: [u8; 15] = [
    51, 99, 157, 121, 242, 219, 162, 26, 170, 33, 139, 232, 116, 211, 88,
];
const SERIAL_KEY: [u8; 40] = [
    161, 82, 213, 163, 245, 137, 246, 143, 240, 157, 72, 147, 234, 52, 49, 186, 195, 77, 198, 235,
    73, 96, 216, 163, 218, 42, 83, 141, 244, 97, 24, 191, 174, 215, 111, 81, 228, 160, 217, 146,
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProtocolError {
    PacketTooShort(usize),
    PacketTooLong(usize),
    InvalidCrc,
    UnsafeOpcode(u8),
    UnsafeWrite(u8),
    InvalidPayload(String),
    InvalidMacroSlot(u8),
}

impl fmt::Display for ProtocolError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::PacketTooShort(n) => write!(f, "packet is too short ({n} bytes)"),
            Self::PacketTooLong(n) => write!(f, "packet exceeds {MAX_PACKET_LEN} bytes ({n})"),
            Self::InvalidCrc => f.write_str("KeyLinker CRC check failed"),
            Self::UnsafeOpcode(op) => write!(f, "opcode 0x{op:02x} is blocked by safety policy"),
            Self::UnsafeWrite(op) => {
                write!(f, "write opcode 0x{op:02x} is blocked by safety policy")
            }
            Self::InvalidPayload(message) => write!(f, "invalid KeyLinker payload: {message}"),
            Self::InvalidMacroSlot(slot) => write!(f, "macro slot {slot} must be 0..=7"),
        }
    }
}

impl std::error::Error for ProtocolError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Op {
    Response = 0x19,
    SetMode = 0x1D,
    NormalMode = 0x1E,
    WriteStick = 0x31,
    WriteTrigger = 0x32,
    WriteMotor = 0x33,
    WriteTurbo = 0x34,
    WriteMacro = 0x35,
    WriteChangeKey = 0x36,
    WriteLighting = 0x37,
    ReadVidPidVersion = 0x91,
    HostMenu = 0xB0,
    HostStick = 0xB1,
    HostTrigger = 0xB2,
    HostMotor = 0xB3,
    HostTurbo = 0xB4,
    HostMacro = 0xB5,
    HostChangeKey = 0xB6,
    HostLighting = 0xB7,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum MenuKind {
    Menu = 1,
    RemapSources = 3,
    MacroLimits = 6,
    RemapSelectList = 7,
}

/// Key codes used by KeyLinker ChangeKey records. Labels match the X20 Pro UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u8)]
pub enum Key {
    A = 1,
    B = 2,
    X = 3,
    Y = 4,
    LB = 5,
    RB = 6,
    LT = 7,
    RT = 8,
    SelectLegacy = 9,
    StartLegacy = 10,
    L3 = 11,
    R3 = 12,
    DpadDown = 13,
    DpadUp = 14,
    DpadRight = 15,
    DpadLeft = 16,
    Home = 17,
    LStickAnalog = 18,
    RStickAnalog = 19,
    Select = 93,
    Start = 94,
    Capture = 95,
    Turbo = 96,
    MLeft = 97,
    M2 = 104,
}

impl Key {
    pub fn from_code(code: u8) -> Option<Self> {
        match code {
            1 => Some(Self::A),
            2 => Some(Self::B),
            3 => Some(Self::X),
            4 => Some(Self::Y),
            5 => Some(Self::LB),
            6 => Some(Self::RB),
            7 => Some(Self::LT),
            8 => Some(Self::RT),
            9 => Some(Self::SelectLegacy),
            10 => Some(Self::StartLegacy),
            11 => Some(Self::L3),
            12 => Some(Self::R3),
            13 => Some(Self::DpadDown),
            14 => Some(Self::DpadUp),
            15 => Some(Self::DpadRight),
            16 => Some(Self::DpadLeft),
            17 => Some(Self::Home),
            18 => Some(Self::LStickAnalog),
            19 => Some(Self::RStickAnalog),
            93 => Some(Self::Select),
            94 => Some(Self::Start),
            95 => Some(Self::Capture),
            96 => Some(Self::Turbo),
            97 => Some(Self::MLeft),
            104 => Some(Self::M2),
            _ => None,
        }
    }

    pub fn from_label(label: &str) -> Option<Self> {
        let normalized = label.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match normalized.as_str() {
            "a" => Some(Self::A),
            "b" => Some(Self::B),
            "x" => Some(Self::X),
            "y" => Some(Self::Y),
            "lb" | "l1" => Some(Self::LB),
            "rb" | "r1" => Some(Self::RB),
            "lt" | "l2" => Some(Self::LT),
            "rt" | "r2" => Some(Self::RT),
            "l3" | "ls" => Some(Self::L3),
            "r3" | "rs" => Some(Self::R3),
            "d_pad_up" | "dpad_up" | "d_up" | "up" => Some(Self::DpadUp),
            "d_pad_down" | "dpad_down" | "d_down" | "d_dn" | "down" => Some(Self::DpadDown),
            "d_pad_left" | "dpad_left" | "d_left" | "d_l" | "left" => Some(Self::DpadLeft),
            "d_pad_right" | "dpad_right" | "d_right" | "d_r" | "right" => Some(Self::DpadRight),
            "view" | "select" | "back" => Some(Self::Select),
            "menu" | "start" => Some(Self::Start),
            "home" | "guide" => Some(Self::Home),
            "capture" | "c" => Some(Self::Capture),
            "turbo" | "t" => Some(Self::Turbo),
            "ml" => Some(Self::MLeft),
            "m2" => Some(Self::M2),
            _ => None,
        }
    }

    pub fn ui_label(self) -> &'static str {
        match self {
            Self::A => "A",
            Self::B => "B",
            Self::X => "X",
            Self::Y => "Y",
            Self::LB => "LB",
            Self::RB => "RB",
            Self::LT => "LT",
            Self::RT => "RT",
            Self::SelectLegacy | Self::Select => "View",
            Self::StartLegacy | Self::Start => "Menu",
            Self::L3 => "L3",
            Self::R3 => "R3",
            Self::DpadDown => "D-pad Down",
            Self::DpadUp => "D-pad Up",
            Self::DpadRight => "D-pad Right",
            Self::DpadLeft => "D-pad Left",
            Self::Home => "Home",
            Self::LStickAnalog => "L Stick",
            Self::RStickAnalog => "R Stick",
            Self::Capture => "Capture",
            Self::Turbo => "Turbo",
            Self::MLeft => "ML",
            Self::M2 => "M2",
        }
    }

    /// Conservative set of targets exposed for ChangeKey remaps on the X20 Pro.
    pub fn is_remap_target(self) -> bool {
        matches!(
            self,
            Self::A
                | Self::B
                | Self::X
                | Self::Y
                | Self::LB
                | Self::RB
                | Self::LT
                | Self::RT
                | Self::L3
                | Self::R3
                | Self::DpadDown
                | Self::DpadUp
                | Self::DpadRight
                | Self::DpadLeft
                | Self::Select
                | Self::Start
        )
    }
}

pub fn remap_target_keys() -> Vec<Key> {
    vec![
        Key::A,
        Key::B,
        Key::X,
        Key::Y,
        Key::LB,
        Key::RB,
        Key::LT,
        Key::RT,
        Key::L3,
        Key::R3,
        Key::DpadDown,
        Key::DpadUp,
        Key::DpadRight,
        Key::DpadLeft,
        Key::Select,
        Key::Start,
    ]
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Packet {
    pub opcode: u8,
    pub length: u8,
    pub serial: u8,
    pub nonce: u8,
    pub payload: Vec<u8>,
    pub crc: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControllerIdentity {
    pub vendor_id: u16,
    pub product_id: u16,
    pub firmware_major: u8,
    pub firmware_minor: u8,
    pub model: &'static str,
}

impl Packet {
    pub fn build(
        opcode: u8,
        payload: &[u8],
        serial: u8,
        length: Option<u8>,
        nonce: u8,
    ) -> Result<Vec<u8>, ProtocolError> {
        let len = length.unwrap_or_else(|| {
            if payload.is_empty() {
                5
            } else {
                (payload.len() + FRAME_OVERHEAD) as u8
            }
        });
        let mut frame = Vec::with_capacity(FRAME_OVERHEAD + payload.len());
        frame.extend_from_slice(&[opcode, len, serial, nonce]);
        frame.extend_from_slice(payload);
        frame.push(crc8(&frame));
        scramble(&frame)
    }

    pub fn query(op: Op, index: u8, serial: u8, nonce: u8) -> Result<Vec<u8>, ProtocolError> {
        Self::build(op as u8, &[index], serial, None, nonce)
    }

    pub fn build_menu_query(
        position: u8,
        kind: MenuKind,
        serial: u8,
        nonce: u8,
    ) -> Result<Vec<u8>, ProtocolError> {
        Self::build(
            Op::HostMenu as u8,
            &[position, kind as u8],
            serial,
            None,
            nonce,
        )
    }

    pub fn parse(raw: &[u8]) -> Result<Self, ProtocolError> {
        let data = unscramble(raw)?;
        let packet = Self {
            opcode: data[0],
            length: data[1],
            serial: data[2],
            nonce: data[3],
            payload: data[4..data.len() - 1].to_vec(),
            crc: data[data.len() - 1],
        };
        let mut body = Vec::with_capacity(4 + packet.payload.len());
        body.extend_from_slice(&[packet.opcode, packet.length, packet.serial, packet.nonce]);
        body.extend_from_slice(&packet.payload);
        if crc8(&body) != packet.crc {
            return Err(ProtocolError::InvalidCrc);
        }
        Ok(packet)
    }

    pub fn declared_length(&self) -> u8 {
        self.length & 0x1F
    }
}

/// Validates a 0x19 response frame for the expected serial and declared length.
pub fn parse_response(raw: &[u8], expected_serial: u8) -> Result<Vec<u8>, ProtocolError> {
    let packet = Packet::parse(raw)?;
    if packet.opcode != Op::Response as u8 {
        return Err(ProtocolError::InvalidPayload(format!(
            "expected 0x19 response, got 0x{:02x}",
            packet.opcode
        )));
    }
    if usize::from(packet.declared_length()) != raw.len() {
        return Err(ProtocolError::InvalidPayload(format!(
            "declared length {} does not match {} bytes",
            packet.declared_length(),
            raw.len()
        )));
    }
    if packet.serial != expected_serial {
        return Err(ProtocolError::InvalidPayload(format!(
            "response serial {} does not match request serial {expected_serial}",
            packet.serial
        )));
    }
    Ok(packet.payload)
}

pub fn is_ack_ok(payload: &[u8]) -> bool {
    payload == KEYLINKER_ACK_OK
}

pub fn crc8(bytes: &[u8]) -> u8 {
    let mut crc = 0u8;
    for &byte in bytes {
        crc ^= byte;
        for _ in 0..8 {
            crc = if crc & 1 != 0 {
                (crc >> 1) ^ CRC_POLY
            } else {
                crc >> 1
            };
        }
    }
    crc
}

pub fn scramble(packet: &[u8]) -> Result<Vec<u8>, ProtocolError> {
    check_packet_size(packet.len())?;
    let mut out = vec![0u8; packet.len()];
    let b2 = packet[2];
    let b3 = packet[3];
    let sum = b2.wrapping_add(b3);
    out[0] = packet[0] ^ sum.wrapping_sub(154);
    out[1] = packet[1] ^ sum.wrapping_add(155);
    out[2] = b2.wrapping_sub(173) ^ b3;
    out[3] = b3.wrapping_add(191) ^ 219;
    for i in 4..packet.len() - 1 {
        out[i] = packet[i] ^ sum.wrapping_sub(SEND_DATA_KEY[i - 4]);
    }
    out[packet.len() - 1] = packet[packet.len() - 1];
    let offset = usize::from(out[3] & 2) * 10;
    for (i, byte) in out.iter_mut().enumerate() {
        *byte ^= SERIAL_KEY[offset + i];
    }
    Ok(out)
}

pub fn unscramble(packet: &[u8]) -> Result<Vec<u8>, ProtocolError> {
    check_packet_size(packet.len())?;
    let offset = if (packet[3] ^ SERIAL_KEY[3]) & 2 != 0 {
        20
    } else {
        0
    };
    let mut out: Vec<u8> = packet
        .iter()
        .enumerate()
        .map(|(i, b)| b ^ SERIAL_KEY[offset + i])
        .collect();
    let b3 = (out[3] ^ 219).wrapping_sub(191);
    out[3] = b3;
    let b2 = (out[2] ^ b3).wrapping_add(173);
    out[2] = b2;
    let sum = b2.wrapping_add(b3);
    out[1] ^= sum.wrapping_add(155);
    out[0] ^= sum.wrapping_sub(154);
    for i in 4..packet.len() - 1 {
        out[i] ^= sum.wrapping_sub(SEND_DATA_KEY[i - 4]);
    }
    Ok(out)
}

fn check_packet_size(n: usize) -> Result<(), ProtocolError> {
    if n < FRAME_OVERHEAD {
        return Err(ProtocolError::PacketTooShort(n));
    }
    if n > MAX_PACKET_LEN {
        return Err(ProtocolError::PacketTooLong(n));
    }
    Ok(())
}

/// Validates the decoded KeyLinker response to opcode 0x91.
/// X20 Pro is VID:PID 0x1020:0x2006. Other KeyLinker pads are rejected.
pub fn parse_x20_pro_identity(payload: &[u8]) -> Option<ControllerIdentity> {
    if payload.len() < 7 || payload[0] as usize != payload.len() - 1 {
        return None;
    }
    let vendor_id = u16::from_be_bytes([payload[1], payload[2]]);
    let product_id = u16::from_be_bytes([payload[3], payload[4]]);
    if (vendor_id, product_id) != (0x1020, 0x2006) {
        return None;
    }
    Some(ControllerIdentity {
        vendor_id,
        product_id,
        firmware_major: payload[5],
        firmware_minor: payload[6],
        model: "EasySMX X20 Pro",
    })
}

/// Decoded KeyLinker power reply (`0xDF 0xAA`): a four-step gauge, not a
/// percentage — the protocol has no exact percentage. Level is 1..=4 from
/// status bits 7/6/5 (highest set bit wins, so both one-hot `0x80/0x40/0x20`
/// and cumulative `0xE0/0x60` masks decode to the true tier); charging is
/// bit 4.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BatteryReading {
    pub level: u8,
    pub charging: bool,
    pub status: u8,
}

/// Parses a power reply payload as returned by [`parse_response`]:
/// `[length, 0xDF, 0xAA, ?, status, ...]`.
pub fn parse_keylinker_power_payload(payload: &[u8]) -> Option<BatteryReading> {
    if payload.len() < 5
        || usize::from(payload[0]) != payload.len() - 1
        || payload[1] != 0xDF
        || payload[2] != 0xAA
    {
        return None;
    }
    let status = payload[4];
    let level = if status & 0x80 != 0 {
        4
    } else if status & 0x40 != 0 {
        3
    } else if status & 0x20 != 0 {
        2
    } else {
        1
    };
    Some(BatteryReading {
        level,
        charging: status & 0x10 != 0,
        status,
    })
}

/// The narrow exception to the `0x1D` block: only the exact power-query
/// payload on `0x1D` (ask) or `0x1E` (return to normal mode) is permitted,
/// and only through the dedicated battery read path. All other `0x1D`
/// payloads remain refused by every caller.
pub fn validate_power_query(opcode: u8, payload: &[u8]) -> Result<(), ProtocolError> {
    let permitted = (opcode == Op::SetMode as u8 || opcode == Op::NormalMode as u8)
        && payload == POWER_QUERY_PAYLOAD;
    if permitted {
        Ok(())
    } else {
        Err(ProtocolError::UnsafeOpcode(opcode))
    }
}

/// Builds the `0x1D` power-query frame (plain length field: 3-byte payload + overhead).
pub fn build_power_query(serial: u8, nonce: u8) -> Result<Vec<u8>, ProtocolError> {
    validate_power_query(Op::SetMode as u8, &POWER_QUERY_PAYLOAD)?;
    Packet::build(
        Op::SetMode as u8,
        &POWER_QUERY_PAYLOAD,
        serial,
        Some(8),
        nonce,
    )
}

/// Builds the `0x1E` normal-mode frame that must follow every power query.
pub fn build_normal_mode(serial: u8, nonce: u8) -> Result<Vec<u8>, ProtocolError> {
    validate_power_query(Op::NormalMode as u8, &POWER_QUERY_PAYLOAD)?;
    Packet::build(
        Op::NormalMode as u8,
        &POWER_QUERY_PAYLOAD,
        serial,
        Some(8),
        nonce,
    )
}

/// Outbound operations are limited to identity and the known KeyLinker configuration channel.
/// Firmware/bootloader mode (0x1D) and unrecognized opcodes are never permitted through this API.
pub fn validate_configuration_opcode(opcode: u8) -> Result<(), ProtocolError> {
    match opcode {
        0x91 | 0xB0..=0xB7 => Ok(()),
        0x31..=0x37 => Ok(()),
        other => Err(ProtocolError::UnsafeOpcode(other)),
    }
}

/// Hard OTA safety guard applied to every configuration write chunk.
pub fn validate_safe_write(opcode: u8, payload: &[u8]) -> Result<(), ProtocolError> {
    if opcode == Op::SetMode as u8 {
        return Err(ProtocolError::UnsafeWrite(opcode));
    }
    match opcode {
        0x31..=0x37 => {
            if payload.is_empty() || payload.len() > MAX_PAYLOAD_LEN {
                return Err(ProtocolError::InvalidPayload(format!(
                    "write chunk must be 1..={MAX_PAYLOAD_LEN} bytes, got {}",
                    payload.len()
                )));
            }
            Ok(())
        }
        other => Err(ProtocolError::UnsafeWrite(other)),
    }
}

pub fn save_button_serial(slot: u8, counter: u8) -> u8 {
    ((counter & 1) << 7) | ((slot & 0x0F) << 3) | (counter & 0x07)
}

pub fn host_length(payload_len: usize, counter: u8) -> u8 {
    if payload_len == 0 {
        5
    } else {
        ((counter & 0x07) << 5) | (((payload_len + FRAME_OVERHEAD) & 0x1F) as u8)
    }
}

/// Builds one scrambled write chunk packet.
///
/// For normal records (ChangeKey, curves, vibration, lighting) the top three length bits carry
/// the rolling host counter. Macro writes instead carry the macro slot in those bits, matching
/// the X20 Pro KeyLinker parser.
pub fn build_record_chunk(
    opcode: Op,
    chunk: &[u8],
    index: u8,
    macro_slot: Option<u8>,
    nonce: u8,
) -> Result<Vec<u8>, ProtocolError> {
    validate_safe_write(opcode as u8, chunk)?;
    if index as usize >= MAX_RECORD_CHUNKS {
        return Err(ProtocolError::InvalidPayload(format!(
            "record exceeds {MAX_RECORD_CHUNKS} chunks"
        )));
    }
    let counter = index.wrapping_add(1);
    // Macro chunks use the transaction serial layout (chunk index in bits 3..6,
    // chunk parity in bit 7); other records use save_button_serial(index, counter).
    let serial = if opcode == Op::WriteMacro {
        ((index & 0x0F) << 3) | ((index & 1) << 7)
    } else {
        save_button_serial(index, counter)
    };
    let length = match macro_slot {
        Some(slot) => {
            if opcode != Op::WriteMacro {
                return Err(ProtocolError::InvalidPayload(
                    "macro slot length encoding is only valid for 0x35 writes".into(),
                ));
            }
            if slot > 7 {
                return Err(ProtocolError::InvalidMacroSlot(slot));
            }
            ((slot & 0x07) << 5) | (((chunk.len() + FRAME_OVERHEAD) & 0x1F) as u8)
        }
        None => {
            if opcode == Op::WriteMacro {
                return Err(ProtocolError::InvalidPayload(
                    "macro writes require an explicit slot".into(),
                ));
            }
            host_length(chunk.len(), counter)
        }
    };
    Packet::build(opcode as u8, chunk, serial, Some(length), nonce)
}

pub fn build_identity_packet(serial: u8, nonce: u8) -> Result<Vec<u8>, ProtocolError> {
    Packet::build(Op::ReadVidPidVersion as u8, &[], serial, Some(5), nonce)
}

pub fn build_identity_probe(nonce: u8) -> Result<Vec<u8>, ProtocolError> {
    build_identity_packet(1, nonce)
}

pub fn build_lighting_read(nonce: u8) -> Result<Vec<u8>, ProtocolError> {
    Packet::query(Op::HostLighting, 0, 2, nonce)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_golden_packet_matches_upstream_reference() {
        let mut body = vec![0xB0, 0x07, 0x01, 0x42, 0x00, 0x01];
        assert_eq!(crc8(&body), 0x99);
        body.push(0x99);
        assert_eq!(
            scramble(&body).unwrap(),
            [0x50, 0xB9, 0xCE, 0x79, 0xCA, 0xCB, 0xCA]
        );
        assert_eq!(
            Packet::build_menu_query(0, MenuKind::Menu, 1, 0x42).unwrap(),
            [0x50, 0xB9, 0xCE, 0x79, 0xCA, 0xCB, 0xCA]
        );
    }

    #[test]
    fn identity_query_round_trips() {
        let query = build_identity_probe(0x42).unwrap();
        let packet = Packet::parse(&query).unwrap();
        assert_eq!(packet.opcode, Op::ReadVidPidVersion as u8);
        assert_eq!(packet.payload, []);
        assert_eq!(packet.serial, 1);
    }

    #[test]
    fn identity_is_exact_model_only() {
        let payload = [6, 0x10, 0x20, 0x20, 0x06, 1, 0x2a];
        let id = parse_x20_pro_identity(&payload).unwrap();
        assert_eq!(id.model, "EasySMX X20 Pro");
        assert_eq!((id.firmware_major, id.firmware_minor), (1, 0x2a));
        let other_model = [6, 0x10, 0x13, 0x20, 0x09, 1, 0x01];
        assert!(parse_x20_pro_identity(&other_model).is_none());
    }

    #[test]
    fn firmware_modes_and_unknown_opcodes_are_blocked() {
        assert_eq!(
            validate_configuration_opcode(0x1D),
            Err(ProtocolError::UnsafeOpcode(0x1D))
        );
        assert_eq!(
            validate_configuration_opcode(0x99),
            Err(ProtocolError::UnsafeOpcode(0x99))
        );
        assert!(validate_configuration_opcode(Op::HostLighting as u8).is_ok());
        assert!(validate_configuration_opcode(Op::WriteLighting as u8).is_ok());
        assert_eq!(
            validate_safe_write(Op::SetMode as u8, &[0x02, 0xDF, 0xAB]),
            Err(ProtocolError::UnsafeWrite(0x1D))
        );
        assert!(validate_safe_write(Op::WriteMacro as u8, &[1, 2]).is_ok());
        assert!(validate_safe_write(Op::HostLighting as u8, &[0]).is_err());
    }

    #[test]
    fn rejects_bad_crc_and_invalid_sizes() {
        let mut encoded = build_identity_probe(0x42).unwrap();
        encoded[4] ^= 0x80;
        assert!(Packet::parse(&encoded).is_err());
        assert_eq!(unscramble(&[0; 4]), Err(ProtocolError::PacketTooShort(4)));
        assert_eq!(scramble(&[0; 21]), Err(ProtocolError::PacketTooLong(21)));
    }

    #[test]
    fn chunk_headers_match_upstream_write_record_layout() {
        // First 15-byte lighting chunk: serial 0x81, host length 0x34.
        let first = build_record_chunk(Op::WriteLighting, &[0xAA; 15], 0, None, 0x42).unwrap();
        let parsed = Packet::parse(&first).unwrap();
        assert_eq!(parsed.serial, 0x81);
        assert_eq!(parsed.length, 0x34);
        assert_eq!(parsed.declared_length(), 20);

        // Second 10-byte chunk: serial 0x0A, host length 0x4F.
        let second = build_record_chunk(Op::WriteLighting, &[0xAB; 10], 1, None, 0x43).unwrap();
        let parsed = Packet::parse(&second).unwrap();
        assert_eq!(parsed.serial, 0x0A);
        assert_eq!(parsed.length, 0x4F);
        assert_eq!(parsed.declared_length(), 15);

        // Macro chunk carries the slot in the top length bits.
        let macro_chunk =
            build_record_chunk(Op::WriteMacro, &[0xCC; 15], 0, Some(5), 0x44).unwrap();
        let parsed = Packet::parse(&macro_chunk).unwrap();
        assert_eq!(parsed.serial, 0x00);
        assert_eq!(parsed.length, (5 << 5) | 20);
        let macro_second =
            build_record_chunk(Op::WriteMacro, &[0xCC; 15], 1, Some(5), 0x45).unwrap();
        assert_eq!(Packet::parse(&macro_second).unwrap().serial, 0x88);
    }

    #[test]
    fn response_validation_requires_opcode_serial_and_length() {
        let frame = Packet::build(Op::Response as u8, &KEYLINKER_ACK_OK, 7, None, 0x22).unwrap();
        assert_eq!(parse_response(&frame, 7).unwrap(), KEYLINKER_ACK_OK);
        assert!(parse_response(&frame, 8).is_err());
        let wrong_op =
            Packet::build(Op::HostLighting as u8, &KEYLINKER_ACK_OK, 7, None, 0x22).unwrap();
        assert!(parse_response(&wrong_op, 7).is_err());
        assert!(is_ack_ok(&KEYLINKER_ACK_OK));
        assert!(!is_ack_ok(&[0x02, 0xDF, 0xAB]));
    }

    #[test]
    fn power_query_frame_matches_recorded_bytes() {
        // Byte-identical to X20CTL/EasyGamepad: SetMode + POWER_PAYLOAD, serial 2, nonce 0.
        let pkt = build_power_query(2, 0).unwrap();
        assert_eq!(pkt, [212, 199, 128, 199, 56, 201, 56, 230]);
        let parsed = Packet::parse(&pkt).unwrap();
        assert_eq!(parsed.opcode, Op::SetMode as u8);
        assert_eq!(parsed.payload, POWER_QUERY_PAYLOAD);
        assert_eq!(parsed.declared_length(), 8);
        // NormalMode uses the same payload on 0x1E.
        let normal = Packet::parse(&build_normal_mode(3, 0).unwrap()).unwrap();
        assert_eq!(normal.opcode, Op::NormalMode as u8);
        assert_eq!(normal.payload, POWER_QUERY_PAYLOAD);
    }

    #[test]
    fn recorded_power_reply_decodes_to_level_4_charging() {
        // Raw frame recorded from an X20 Pro (EasyGamepad KeyLinkerCodecTest fixture).
        let raw = [
            0x9D, 0x6D, 0xE8, 0x5C, 0xE7, 0xF1, 0x33, 0x0A, 0x11, 0x04, 0xDD, 0xF2, 0x13, 0xCF,
            0x7E,
        ];
        let payload = parse_response(&raw, 2).unwrap();
        assert_eq!(payload.len(), 10);
        assert_eq!(
            parse_keylinker_power_payload(&payload),
            Some(BatteryReading {
                level: 4,
                charging: true,
                status: 0x90,
            })
        );
    }

    #[test]
    fn power_level_decoding_covers_one_hot_and_cumulative_masks() {
        let parse = |status: u8| {
            parse_keylinker_power_payload(&[4, 0xDF, 0xAA, 0x00, status])
                .map(|b| (b.level, b.charging))
        };
        assert_eq!(parse(0x80), Some((4, false)));
        assert_eq!(parse(0x90), Some((4, true)));
        assert_eq!(parse(0x40), Some((3, false)));
        assert_eq!(parse(0x20), Some((2, false)));
        assert_eq!(parse(0x00), Some((1, false)));
        assert_eq!(parse(0xE0), Some((4, false)));
        assert_eq!(parse(0x70), Some((3, true)));
        assert_eq!(parse_keylinker_power_payload(&[3, 0xDF, 0xAA, 0x00]), None);
        assert_eq!(
            parse_keylinker_power_payload(&[4, 0xDF, 0xAB, 0x00, 0x80]),
            None
        );
    }

    #[test]
    fn only_the_exact_power_payload_is_permitted_on_set_mode() {
        assert!(validate_power_query(0x1D, &POWER_QUERY_PAYLOAD).is_ok());
        assert!(validate_power_query(0x1E, &POWER_QUERY_PAYLOAD).is_ok());
        // Any other 0x1D payload (calibration/firmware-mode) stays blocked everywhere.
        assert!(validate_power_query(0x1D, &[0x02, 0xDF, 0xAA]).is_err());
        assert!(validate_power_query(0x1D, &[0x01]).is_err());
        assert!(validate_power_query(0x1E, &[0x02, 0xDF, 0xAA]).is_err());
        assert!(validate_power_query(0x91, &POWER_QUERY_PAYLOAD).is_err());
        // The generic write/config paths still refuse 0x1D/0x1E outright.
        assert!(validate_safe_write(0x1D, &POWER_QUERY_PAYLOAD).is_err());
        assert!(validate_safe_write(0x1E, &POWER_QUERY_PAYLOAD).is_err());
        assert!(validate_configuration_opcode(0x1D).is_err());
        assert!(validate_configuration_opcode(0x1E).is_err());
    }

    #[test]
    fn remap_targets_exclude_macro_paddles() {
        let targets = remap_target_keys();
        assert_eq!(targets.len(), 16);
        assert!(targets.iter().all(|key| key.is_remap_target()));
        assert!(!Key::MLeft.is_remap_target());
        assert!(!Key::M2.is_remap_target());
        assert_eq!(Key::from_label("View"), Some(Key::Select));
        assert_eq!(Key::from_label("Menu"), Some(Key::Start));
        assert_eq!(Key::from_label("D-pad Up"), Some(Key::DpadUp));
    }
}
