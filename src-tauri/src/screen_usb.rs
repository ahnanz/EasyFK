use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenUsbDevice {
    pub path: String,
    pub vendor_id: u16,
    pub product_id: u16,
    pub product_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenUploadReport {
    pub ok: bool,
    pub path: String,
    pub chip_magic: String,
    pub flash_id: String,
    pub bytes_uploaded: usize,
    pub crc_verified: bool,
    pub message: String,
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn list_screen_usb_devices(
    serial: tauri::State<'_, tauri_plugin_serialplugin::api::SerialPort<tauri::Wry>>,
) -> Result<Vec<ScreenUsbDevice>, String> {
    let ports = serial
        .available_ports(false)
        .map_err(|error| format!("Could not enumerate Android USB serial devices: {error}"))?;
    let mut devices = Vec::new();
    for (path, info) in ports {
        let vendor_id = info.get("vid").and_then(|value| parse_usb_id(value));
        let product_id = info.get("pid").and_then(|value| parse_usb_id(value));
        if vendor_id == Some(0xEEEF) && product_id == Some(0x268A) {
            devices.push(ScreenUsbDevice {
                path,
                vendor_id: 0xEEEF,
                product_id: 0x268A,
                product_name: info
                    .get("product")
                    .filter(|value| !value.trim().is_empty())
                    .cloned(),
            });
        }
    }
    devices.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(devices)
}

#[cfg(not(target_os = "android"))]
#[tauri::command]
pub async fn list_screen_usb_devices() -> Result<Vec<ScreenUsbDevice>, String> {
    Err(
        "X20 Pro screen transfer is available through Android USB host mode only in this build."
            .into(),
    )
}

#[cfg(target_os = "android")]
#[tauri::command(rename_all = "camelCase")]
pub async fn upload_x20_screen(
    device_path: String,
    frames: Vec<String>,
    delay: u32,
    serial: tauri::State<'_, tauri_plugin_serialplugin::api::SerialPort<tauri::Wry>>,
) -> Result<ScreenUploadReport, String> {
    if device_path.is_empty() || device_path.len() > 256 {
        return Err("Invalid USB device path".into());
    }
    if !(1..=122).contains(&frames.len()) || frames.iter().any(|s| s.len()!=68268) {
        return Err("Invalid LCD frames".into());
    }
    let serial = serial.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        static UPLOAD_LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
        let _guard = UPLOAD_LOCK
            .get_or_init(|| std::sync::Mutex::new(()))
            .lock()
            .map_err(|_| "Screen transfer is busy; close and reopen the app.".to_string())?;
        use base64::Engine;
        let decoded = frames.iter().map(|f| base64::engine::general_purpose::STANDARD.decode(f)
            .map_err(|_| "Invalid LCD frame".to_string())).collect::<Result<Vec<_>,_>>()?;
        upload_blocking(&serial, &device_path, &decoded, delay)
    })
    .await
    .map_err(|error| format!("Screen transfer task failed: {error}"))?
}

#[cfg(not(target_os = "android"))]
#[tauri::command(rename_all = "camelCase")]
pub async fn upload_x20_screen(
    device_path: String,
    frames: Vec<String>,
    delay: u32,
) -> Result<ScreenUploadReport, String> {
    let _ = (device_path, frames, delay);
    Err("X20 Pro screen transfer requires an Android phone with USB host/OTG support.".into())
}

#[cfg(target_os = "android")]
fn parse_usb_id(value: &str) -> Option<u16> {
    let value = value.trim();
    if let Some(hex) = value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
    {
        return u16::from_str_radix(hex, 16).ok();
    }
    value
        .parse::<u16>()
        .ok()
        .or_else(|| u16::from_str_radix(value, 16).ok())
}

#[cfg(target_os = "android")]
fn upload_blocking(
    serial: &tauri_plugin_serialplugin::api::SerialPort<tauri::Wry>,
    device_path: &str,
    frames: &[Vec<u8>],
    delay: u32,
) -> Result<ScreenUploadReport, String> {
    let ports = serial
        .available_ports(false)
        .map_err(|error| format!("Could not re-check USB device before write: {error}"))?;
    let info = ports.get(device_path).ok_or_else(|| {
        "The selected USB device is no longer attached. Reconnect it and scan again.".to_string()
    })?;
    let vid = info.get("vid").and_then(|value| parse_usb_id(value));
    let pid = info.get("pid").and_then(|value| parse_usb_id(value));
    if (vid, pid) != (Some(0xEEEF), Some(0x268A)) {
        return Err("Refusing screen write: selected USB device is not the X20 Pro white-flash interface (EEEF:268A).".into());
    }

    let (asset, metadata) = if frames.len() == 1 {
        let data = easyfk_android_core::screen::encode_still_asset(&frames[0])?;
        let meta = easyfk_android_core::screen::encode_still_metadata(&data)?;
        (data, meta)
    } else {
        easyfk_android_core::screen::animation(frames, delay)?
    };
    let chip_magic = open_and_negotiate(serial, device_path)?;
    if chip_magic != easyfk_android_core::screen::SCREEN_X20_PRO_MAGIC {
        let _ = serial.close(device_path.to_string());
        return Err(format!("Refusing screen write: the white-flash chip is not the X20 Pro LT165 target (0x{chip_magic:08X})."));
    }

    let transfer = (|| {
        let flash_id = transfer_segment(
            serial,
            device_path,
            chip_magic,
            easyfk_android_core::screen::SCREEN_ASSET_ADDRESS,
            &asset,
            None,
        )?;
        let metadata_flash_id = transfer_segment(
            serial,
            device_path,
            chip_magic,
            easyfk_android_core::screen::SCREEN_METADATA_ADDRESS,
            &metadata,
            Some(flash_id),
        )?;
        Ok::<u32, String>(metadata_flash_id)
    })();
    let close_result = serial
        .close(device_path.to_string())
        .map_err(|error| error.to_string());
    let flash_id = match (transfer, close_result) {
        (Ok(id), Ok(())) => id,
        (Err(error), _) => return Err(error),
        (Ok(_), Err(error)) => {
            return Err(format!("Transfer finished but USB close failed: {error}"))
        }
    };

    Ok(ScreenUploadReport {
        ok: true,
        path: device_path.to_string(),
        chip_magic: format!("0x{chip_magic:08X}"),
        flash_id: format!("0x{flash_id:06X}"),
        bytes_uploaded: asset.len() + metadata.len(),
        crc_verified: true,
        message: format!(
            "Screen image transferred and CRC-verified ({} bytes). Safely disconnect the controller to reboot its display.",
            asset.len() + metadata.len()
        ),
    })
}

#[cfg(target_os = "android")]
fn open_and_negotiate(
    serial: &tauri_plugin_serialplugin::api::SerialPort<tauri::Wry>,
    path: &str,
) -> Result<u32, String> {
    use std::time::Duration;
    use tauri_plugin_serialplugin::state::ModemLinesOnOpen;

    let mut last_error = "Screen white-flash handshake timed out".to_string();
    for attempt in 1..=4 {
        let fast_baud_first = attempt % 2 == 0;
        let dtr = attempt > 2;
        let baud = if fast_baud_first { 1_382_400 } else { 115_200 };
        if let Err(error) = serial.open_with_lines(
            path.to_string(),
            baud,
            None,
            None,
            None,
            None,
            Some(1500),
            ModemLinesOnOpen {
                dtr: Some(dtr),
                rts: None,
            },
        ) {
            last_error = format!("Could not open X20 Pro USB serial port: {error}");
            continue;
        }

        let chip = easyfk_android_core::screen::SCREEN_X20_PRO_MAGIC;
        let request = easyfk_android_core::screen::build_handshake(
            0x30,
            easyfk_android_core::screen::screen_nonce_now(),
            if fast_baud_first { 0x7F } else { 9 },
            chip,
        );
        let first = exchange(serial, path, &request, Duration::from_secs(5));
        let first_valid = first
            .as_ref()
            .is_ok_and(|reply| easyfk_android_core::screen::identify_x20_pro_chip(&request, reply));
        if !first_valid {
            last_error = first
                .err()
                .unwrap_or_else(|| "USB device did not verify as an X20 Pro LT165 screen".into());
            let _ = serial.close(path.to_string());
            continue;
        }

        if fast_baud_first {
            return Ok(chip);
        }
        match serial.set_baud_rate(path.to_string(), 1_382_400) {
            Ok(()) => {
                std::thread::sleep(Duration::from_millis(20));
                let fast = easyfk_android_core::screen::build_handshake(
                    0x30,
                    easyfk_android_core::screen::screen_nonce_now(),
                    0x7F,
                    chip,
                );
                match exchange(serial, path, &fast, Duration::from_secs(5)) {
                    Ok(reply)
                        if easyfk_android_core::screen::validate_handshake(&fast, &reply, chip) =>
                    {
                        return Ok(chip)
                    }
                    Ok(_) => last_error = "Fast-baud X20 Pro handshake validation failed".into(),
                    Err(error) => last_error = error,
                }
            }
            Err(error) => {
                last_error = format!("Could not switch X20 Pro to fast serial baud: {error}")
            }
        }
        let _ = serial.close(path.to_string());
    }
    Err(last_error)
}

#[cfg(target_os = "android")]
fn query_flash_id(
    serial: &tauri_plugin_serialplugin::api::SerialPort<tauri::Wry>,
    path: &str,
    timeout: std::time::Duration,
) -> Result<u32, String> {
    let reply = exchange(
        serial,
        path,
        &easyfk_android_core::screen::build_flash_query(),
        timeout,
    )?;
    if reply[0] != 0x7D {
        return Err("Invalid NOR flash identity reply".into());
    }
    Ok(u32::from_le_bytes([reply[1], reply[2], reply[3], reply[4]]))
}

#[cfg(target_os = "android")]
fn transfer_segment(
    serial: &tauri_plugin_serialplugin::api::SerialPort<tauri::Wry>,
    path: &str,
    chip_magic: u32,
    address: u32,
    data: &[u8],
    expected_flash_id: Option<u32>,
) -> Result<u32, String> {
    use std::time::Duration;

    if data.is_empty() || data.len() > easyfk_android_core::screen::SCREEN_MAX_UPLOAD_BYTES {
        return Err("Screen segment size is outside the safe transfer limit".into());
    }
    for command in [0x30u8, 0x32u8] {
        let request = easyfk_android_core::screen::build_handshake(
            command,
            easyfk_android_core::screen::screen_nonce_now(),
            0x7F,
            chip_magic,
        );
        let reply = exchange(serial, path, &request, Duration::from_secs(5))?;
        if !easyfk_android_core::screen::validate_handshake(&request, &reply, chip_magic) {
            return Err(format!("Screen handshake 0x{command:02X} was not verified"));
        }
    }

    let current_flash_id = query_flash_id(serial, path, Duration::from_secs(5))?;
    if !easyfk_android_core::screen::supported_flash_id(current_flash_id)
        || expected_flash_id.is_some_and(|expected| expected != current_flash_id)
    {
        return Err("NOR flash identity is unsupported or changed during the screen transfer; stopping before write.".into());
    }

    let mut offset = 0usize;
    while offset < data.len() {
        let end = (offset + 2048).min(data.len());
        let chunk = &data[offset..end];
        let chunk_address = address
            .checked_add(offset as u32)
            .ok_or_else(|| "Screen flash address overflow".to_string())?;
        let mode = if offset % 4096 == 0 { 0 } else { 1 };
        let packet = easyfk_android_core::screen::build_data_packet(chunk_address, chunk, mode)?;
        let ack = exchange(serial, path, &packet, Duration::from_secs(5))?;
        if ack[0] != 0x7C || ack[1] > 1 {
            return Err(format!(
                "Screen flash rejected chunk at 0x{chunk_address:06X}"
            ));
        }
        offset = end;
    }

    let crc_request = easyfk_android_core::screen::build_crc_query(address, data);
    let crc_timeout_secs = (((data.len() as f64 / 1_000_000.0).ceil() as u64) * 25).max(8);
    let crc_reply = exchange(
        serial,
        path,
        &crc_request,
        Duration::from_secs(crc_timeout_secs),
    )?;
    let observed_crc = u32::from_le_bytes([crc_reply[2], crc_reply[3], crc_reply[4], crc_reply[5]]);
    let expected_crc = easyfk_android_core::screen::screen_crc32(data);
    if crc_reply[0] != 0x7E || !matches!(crc_reply[1], 0x31 | 0x32) || observed_crc != expected_crc
    {
        return Err(format!(
            "Screen read-back CRC mismatch at 0x{address:06X} (expected 0x{expected_crc:08X}, got 0x{observed_crc:08X})"
        ));
    }
    Ok(current_flash_id)
}

#[cfg(target_os = "android")]
fn exchange(
    serial: &tauri_plugin_serialplugin::api::SerialPort<tauri::Wry>,
    path: &str,
    request: &[u8],
    timeout: std::time::Duration,
) -> Result<[u8; 63], String> {
    use std::time::Instant;

    if request.is_empty() || request.len() > 2060 {
        return Err("Invalid LT165 serial request length".into());
    }
    let written = serial
        .write_binary(path.to_string(), request.to_vec())
        .map_err(|error| format!("LT165 USB write failed: {error}"))?;
    if written != request.len() {
        return Err(format!(
            "Short LT165 USB write ({written}/{} bytes)",
            request.len()
        ));
    }
    let expected_head = if request[0] == 0x4B {
        0x4B
    } else {
        request[0].wrapping_add(0x10)
    };
    let deadline = Instant::now() + timeout;
    let mut pending = Vec::with_capacity(128);
    let mut progress_count = 0usize;

    loop {
        while pending.len() < 63 {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err("Timed out waiting for the X20 Pro screen controller".into());
            }
            let timeout_ms = remaining.as_millis().clamp(1, 60_000) as u64;
            match serial.read_binary(path.to_string(), Some(timeout_ms), Some(63 - pending.len())) {
                Ok(bytes) if !bytes.is_empty() => pending.extend_from_slice(&bytes),
                Ok(_) => continue,
                Err(error) if Instant::now() < deadline => {
                    let message = error.to_string();
                    let lower = message.to_ascii_lowercase();
                    if !lower.contains("timeout") && !lower.contains("timed out") {
                        return Err(format!("LT165 USB read failed: {message}"));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                Err(error) => return Err(format!("LT165 USB read failed: {error}")),
            }
            if pending.len() > 4096 {
                return Err("Excess data received from the screen interface".into());
            }
        }
        let mut reply = [0u8; 63];
        reply.copy_from_slice(&pending[..63]);
        pending.drain(..63);
        if reply[0] != expected_head {
            return Err(format!(
                "Unexpected LT165 reply 0x{:02X} (expected 0x{expected_head:02X})",
                reply[0]
            ));
        }
        if request[0] == 0x6E && reply[1] == 0x30 {
            progress_count += 1;
            if progress_count > 1024 {
                return Err("LT165 emitted too many CRC progress reports".into());
            }
            continue;
        }
        return Ok(reply);
    }
}
