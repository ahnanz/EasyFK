// SPDX-License-Identifier: GPL-3.0-or-later
// X20 Pro LT165 protocol is based on Voltgeist's GPL-3.0-or-later implementation.

//! Safe, model-limited LT165 screen asset encoding and serial framing.
//!
//! The Android USB bridge transports these frames; this module owns image packing,
//! the white-flash handshake, flash-family checks, and read-back CRC validation.

use std::time::{SystemTime, UNIX_EPOCH};

pub const SCREEN_WIDTH: usize = 160;
pub const SCREEN_HEIGHT: usize = 80;
pub const SCREEN_ASSET_ADDRESS: u32 = 0x0041_0000;
pub const SCREEN_METADATA_ADDRESS: u32 = 0x0040_0000;
pub const SCREEN_MAX_UPLOAD_BYTES: usize = 3_145_728;
pub const SCREEN_X20_PRO_MAGIC: u32 = 0x1971_1650;

const SCREEN_KNOWN_CHIPS: &[u32] = &[
    0x1971_7589,
    0x1971_1650,
    0x1971_0680,
    0x1971_1630,
    0x1971_3630,
    0x1971_168a,
    0x1971_168b,
    0x1971_168c,
    0x1971_168d,
    0x1971_268a,
    0x1971_268b,
    0x1971_2690,
    0x1971_268c,
    0x1971_268d,
    0x1971_7689,
    0x1971_2650,
    0x1971_7790,
];

const SCREEN_SUPPORTED_FLASH: &[u32] = &[
    0xef4017, 0xba3217, 0xf83217, 0xef6017, 0x856017, 0x5e4017, 0x684017, 0xef4018, 0xef6018,
    0x856018, 0x5e4018, 0xc84018, 0x0b4018, 0x852018, 0x201985, 0x684018, 0x522217, 0x522118,
    0x1c7018, 0xef4019, 0xc84019, 0xef4020, 0x0b4019, 0xc22019,
];

pub fn screen_crc32(data: &[u8]) -> u32 {
    let mut crc = 0u32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ if crc & 1 != 0 { 0xEDB8_8320 } else { 0 };
        }
    }
    crc
}

pub fn screen_nonce_now() -> u32 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| (d.as_secs() as u32).wrapping_add(d.subsec_millis().wrapping_mul(26)))
        .unwrap_or(0x1234_5678)
}

fn rgb565_be(r: u8, g: u8, b: u8) -> [u8; 2] {
    let value = ((u16::from(r) & 0xF8) << 8) | ((u16::from(g) & 0xFC) << 3) | (u16::from(b) >> 3);
    value.to_be_bytes()
}

/// Encode one 160x80 RGBA image into the X20 Pro's still-image asset layout.
pub fn encode_still_asset(rgba: &[u8]) -> Result<Vec<u8>, String> {
    let expected = SCREEN_WIDTH * SCREEN_HEIGHT * 4;
    if rgba.len() != expected {
        return Err(format!(
            "Expected {expected} RGBA bytes for a 160x80 image, got {}",
            rgba.len()
        ));
    }
    let data_len = SCREEN_WIDTH * SCREEN_HEIGHT * 2;
    if data_len + 12 > SCREEN_MAX_UPLOAD_BYTES {
        return Err("Screen image exceeds the controller asset limit".into());
    }
    let mut output = vec![0u8; 12 + data_len];
    output[0..4].copy_from_slice(&12u32.to_le_bytes());
    output[4..6].copy_from_slice(&(SCREEN_HEIGHT as u16).to_le_bytes());
    output[6..8].copy_from_slice(&(SCREEN_WIDTH as u16).to_le_bytes());
    output[8] = (data_len & 0xff) as u8;
    output[9] = ((data_len >> 8) & 0xff) as u8;
    output[10] = ((data_len >> 16) & 0xff) as u8;

    // LT165 stores the image rotated into column-major order.
    let mut write_at = 12;
    for y in 0..SCREEN_WIDTH {
        for x in 0..SCREEN_HEIGHT {
            let index = (x * SCREEN_WIDTH + (SCREEN_WIDTH - 1 - y)) * 4;
            let pixel = rgb565_be(rgba[index], rgba[index + 1], rgba[index + 2]);
            output[write_at..write_at + 2].copy_from_slice(&pixel);
            write_at += 2;
        }
    }
    Ok(output)
}

pub fn encode_still_metadata(asset: &[u8]) -> Result<Vec<u8>, String> {
    if asset.is_empty() || asset.len() > SCREEN_MAX_UPLOAD_BYTES {
        return Err("Invalid screen asset length".into());
    }
    let mut metadata = vec![0xff; 4096];
    metadata[0..4].copy_from_slice(&[0x68, 0x45, 0x71, 0x19]);
    metadata[4..8].copy_from_slice(&3u32.to_le_bytes()); // still image
    metadata[8..12].copy_from_slice(&(asset.len() as u32).to_le_bytes());
    metadata[12..16].copy_from_slice(&screen_crc32(asset).to_le_bytes());
    let header_crc = screen_crc32(&metadata[0..16]);
    metadata[16..20].copy_from_slice(&header_crc.to_le_bytes());
    Ok(metadata)
}

pub fn build_handshake(command: u8, nonce: u32, baud_index: u8, magic: u32) -> [u8; 64] {
    let mut packet = [0u8; 64];
    packet[0] = 0x4b;
    packet[1] = command;
    packet[2] = 0x4c;
    packet[3] = 0x54;
    packet[4..8].copy_from_slice(&nonce.to_le_bytes());
    packet[8..12].copy_from_slice(&magic.to_le_bytes());
    let first_crc = screen_crc32(&packet[0..12]);
    packet[8..12].copy_from_slice(&first_crc.to_le_bytes());
    packet[12..16].copy_from_slice(&0x17e8u32.to_le_bytes());
    packet[16] = baud_index;
    let packet_crc = screen_crc32(&packet[0..32]);
    packet[32..36].copy_from_slice(&packet_crc.to_le_bytes());
    packet
}

pub fn validate_handshake(request: &[u8], reply: &[u8], chip_magic: u32) -> bool {
    if request.len() < 16 || reply.len() < 32 || reply[0] != 0x4b {
        return false;
    }
    let mut expected = [0u8; 16];
    expected.copy_from_slice(&request[..16]);
    expected[8..12].copy_from_slice(&chip_magic.to_le_bytes());
    expected[12..16].copy_from_slice(&0x4c54_4f50u32.to_le_bytes());
    let received = u32::from_le_bytes([reply[1], reply[2], reply[3], reply[4]]);
    received == screen_crc32(&expected)
}

pub fn identify_x20_pro_chip(request: &[u8], reply: &[u8]) -> bool {
    SCREEN_KNOWN_CHIPS
        .iter()
        .any(|&magic| magic == SCREEN_X20_PRO_MAGIC && validate_handshake(request, reply, magic))
}

pub fn build_flash_query() -> [u8; 64] {
    let mut packet = [0u8; 64];
    packet[0] = 0x6d;
    packet[1] = 1;
    packet
}

pub fn supported_flash_id(id: u32) -> bool {
    SCREEN_SUPPORTED_FLASH.contains(&id)
}

pub fn build_data_packet(address: u32, payload: &[u8], mode: u8) -> Result<Vec<u8>, String> {
    if payload.is_empty() || payload.len() > 2048 || mode > 2 {
        return Err("Invalid screen data chunk".into());
    }
    let mut packet = vec![0u8; payload.len() + 12];
    packet[0] = 0x6c;
    packet[1..5].copy_from_slice(&address.to_le_bytes());
    packet[5] = mode;
    packet[6..8].copy_from_slice(&(payload.len() as u16).to_le_bytes());
    packet[8..8 + payload.len()].copy_from_slice(payload);
    let crc = screen_crc32(&packet[..packet.len() - 4]);
    let end = packet.len();
    packet[end - 4..].copy_from_slice(&crc.to_le_bytes());
    Ok(packet)
}

pub fn build_crc_query(address: u32, data: &[u8]) -> [u8; 64] {
    let mut packet = [0u8; 64];
    packet[0] = 0x6e;
    packet[1..5].copy_from_slice(&address.to_le_bytes());
    packet[5..9].copy_from_slice(&(data.len() as u32).to_le_bytes());
    packet[9..13].copy_from_slice(&screen_crc32(data).to_le_bytes());
    let header_crc = screen_crc32(&packet[..13]);
    packet[13..17].copy_from_slice(&header_crc.to_le_bytes());
    packet
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn still_image_metadata_and_dimensions_are_bounded() {
        let rgba = vec![0u8; SCREEN_WIDTH * SCREEN_HEIGHT * 4];
        let asset = encode_still_asset(&rgba).unwrap();
        assert_eq!(asset.len(), 25_612);
        assert_eq!(&asset[..4], &12u32.to_le_bytes());
        assert_eq!(&asset[4..6], &80u16.to_le_bytes());
        assert_eq!(&asset[6..8], &160u16.to_le_bytes());
        let metadata = encode_still_metadata(&asset).unwrap();
        assert_eq!(metadata.len(), 4096);
        assert_eq!(&metadata[4..8], &3u32.to_le_bytes());
        assert_eq!(
            encode_still_asset(&[0; 8]).unwrap_err(),
            "Expected 51200 RGBA bytes for a 160x80 image, got 8"
        );
    }

    #[test]
    fn handshake_validates_only_x20_pro_chip_and_flash_allowlist() {
        let request = build_handshake(0x30, 0x0102_0304, 9, SCREEN_X20_PRO_MAGIC);
        let mut reply = [0u8; 63];
        reply[0] = 0x4b;
        let mut data = [0u8; 16];
        data.copy_from_slice(&request[..16]);
        data[8..12].copy_from_slice(&SCREEN_X20_PRO_MAGIC.to_le_bytes());
        data[12..16].copy_from_slice(&0x4c54_4f50u32.to_le_bytes());
        reply[1..5].copy_from_slice(&screen_crc32(&data).to_le_bytes());
        assert!(identify_x20_pro_chip(&request, &reply));
        assert!(supported_flash_id(0x5e4017));
        assert!(!supported_flash_id(0x123456));
    }

    #[test]
    fn data_packets_are_chunk_bounded_and_crc_formed() {
        assert!(build_data_packet(SCREEN_ASSET_ADDRESS, &[0; 2049], 0).is_err());
        let data = [0xabu8; 64];
        let packet = build_data_packet(SCREEN_ASSET_ADDRESS, &data, 0).unwrap();
        assert_eq!(packet[0], 0x6c);
        assert_eq!(
            u32::from_le_bytes(packet[1..5].try_into().unwrap()),
            SCREEN_ASSET_ADDRESS
        );
        assert_eq!(u16::from_le_bytes(packet[6..8].try_into().unwrap()), 64);
        assert_eq!(
            &packet[packet.len() - 4..],
            &screen_crc32(&packet[..packet.len() - 4]).to_le_bytes()
        );
    }
}

// LT165 raw animation layout from AmjadAAYD/Voltgeist, screen.rs (GPL-3.0+).
pub fn animation(frames: &[Vec<u8>], delay: u32) -> Result<(Vec<u8>,Vec<u8>),String> {
    const SIZE: usize = SCREEN_WIDTH * SCREEN_HEIGHT * 2;
    if !(2..=122).contains(&frames.len()) || !(20..=2550).contains(&delay) {
        return Err("Invalid animation length or timing".into());
    }
    let mut asset = vec![0; 2 + 16 * frames.len()];
    asset[..2].copy_from_slice(&(frames.len() as u16).to_le_bytes());
    for (i,frame) in frames.iter().enumerate() {
        let still = encode_still_asset(frame)?;
        let row = 2 + 16*i;
        let offset = asset.len() as u32;
        asset[row..row+4].copy_from_slice(&offset.to_le_bytes());
        asset[row+8..row+16].copy_from_slice(&still[4..12]);
        // Keep the exact RGB565 byte order produced by the known-good still
        // asset encoder; swapping the bytes turns blues/greens red (the GIF
        // green-tint bug).
        asset.reserve(SIZE);
        asset.extend_from_slice(&still[12..]);
    }
    let mut meta = encode_still_metadata(&asset)?;
    meta[4..8].copy_from_slice(&5u32.to_le_bytes());
    let crc = screen_crc32(&meta[..16]);
    meta[16..20].copy_from_slice(&crc.to_le_bytes());
    meta[20] = (delay / 10) as u8;
    Ok((asset,meta))
}

#[test]
fn animation_header_and_byte_order() {
    let mut first = vec![0;51200];
    first[159*4]=255;
    let still = encode_still_asset(&first).unwrap();
    let (data,meta)=animation(&[first,vec![0;51200]],80).unwrap();
    assert_eq!(&data[..6], &[2,0,34,0,0,0]);
    // RGB565 red is 0xF800, written big-endian like the still asset.
    assert_eq!(&data[34..36], &[248,0]);
    assert_eq!(&data[34..34+25600], &still[12..]);
    assert_eq!(&data[18..22], &25634u32.to_le_bytes());
    assert_eq!(meta[4],5);
    assert_eq!(meta[20],8);
    assert_eq!(&meta[12..16],&screen_crc32(&data).to_le_bytes());
    assert_eq!(&meta[16..20],&screen_crc32(&meta[..16]).to_le_bytes());
}

#[test]
fn animation_keeps_known_blue_color_byte_order() {
    // Regression for the GIF green-tint bug: #0E4572 must stay blue. Its
    // RGB565 big-endian bytes are 0x0A2E; the old per-pixel swap turned this
    // into 0x2E0A (green-dominant). Every raw animation pixel should match
    // the still encoder exactly.
    let mut frame = vec![0u8; 51200];
    for pixel in frame.chunks_exact_mut(4) {
        pixel[0] = 0x0E;
        pixel[1] = 0x45;
        pixel[2] = 0x72;
        pixel[3] = 0xFF;
    }
    let still = encode_still_asset(&frame).unwrap();
    let (data, _meta) = animation(&[frame.clone(), frame], 80).unwrap();
    assert_eq!(&still[12..14], &[0x0A, 0x2E]);
    assert_eq!(&data[34..36], &[0x0A, 0x2E]);
    assert_eq!(&data[34..34+25600], &still[12..]);
    assert!(data[34..34+2*25600].chunks_exact(2).all(|p| p == [0x0A, 0x2E]));
}
