// SPDX-License-Identifier: GPL-3.0-or-later
//! Android BLE KeyLinker transport: one notify subscription per transaction.

#![cfg(target_os = "android")]

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::{mpsc, Mutex as TokioMutex};
use uuid::Uuid;

use crate::commands::AppState;
use tauri::State;

pub async fn get_ble_handler() -> Result<&'static tauri_plugin_blec::Handler, String> {
    for _ in 0..100 {
        if let Ok(handler) = tauri_plugin_blec::get_handler() {
            return Ok(handler);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Err("Bluetooth service did not initialize. Close and reopen the app, then try again.".into())
}

pub fn nonce_from_clock() -> u8 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| (d.as_nanos() as u8).wrapping_add(0x5D))
        .unwrap_or(0x42)
}

fn next_nonce(state: &mut u64) -> u8 {
    if *state == 0 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x5EED_CAFE);
        *state = nanos ^ 0x9E37_79B9_7F4A_7C15;
    }
    let mut x = *state;
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *state = x;
    (x & 0xFF) as u8
}

/// Combined battery result for the status commands. `percent` is an exact
/// value only when the standard GATT battery service answered; the KeyLinker
/// power reply itself is a four-step gauge (`level` 1..=4), not a percentage.
#[derive(Debug, Default, Clone, Copy)]
pub struct BatteryStatus {
    pub percent: Option<u8>,
    pub level: Option<u8>,
    pub charging: Option<bool>,
}

/// Reads battery state on an already identity-verified X20 Pro connection:
/// first the standard GATT battery service (exact %), then the verified
/// KeyLinker power query (four-step level + charging), which is the path
/// that works on pads that do not expose `0x180F` on the config connection.
pub async fn read_battery(
    handler: &'static tauri_plugin_blec::Handler,
    address: &str,
) -> BatteryStatus {
    let percent = read_gatt_battery_percent(handler, address).await;
    let power = read_keylinker_power(handler, address).await;
    BatteryStatus {
        percent,
        level: power.map(|p| p.level),
        charging: power.map(|p| p.charging),
    }
}

async fn read_gatt_battery_percent(
    handler: &'static tauri_plugin_blec::Handler,
    address: &str,
) -> Option<u8> {
    use tauri_plugin_blec::SubscriptionHandler;
    use tokio::{sync::mpsc, time::timeout};
    let service = Uuid::parse_str(easyfk_android_core::BATTERY_SERVICE_UUID).ok()?;
    let level = Uuid::parse_str(easyfk_android_core::BATTERY_LEVEL_UUID).ok()?;
    // 1) Direct GATT read of the standard Battery Level characteristic.
    if let Ok(raw) = handler.recv_data_from(address, level, Some(service)).await {
        if let Some(value) = raw.first().copied() {
            return Some(value.min(100));
        }
    }
    // 2) Some pads only expose the level via notifications: subscribe briefly
    //    and take the first value the controller sends.
    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(4);
    handler
        .subscribe_to(
            address,
            level,
            Some(service),
            SubscriptionHandler::from_async(move |value| {
                let tx = tx.clone();
                async move {
                    let _ = tx.try_send(value);
                }
            }),
        )
        .await
        .ok()?;
    let received = timeout(Duration::from_millis(1500), rx.recv()).await;
    let _ = handler
        .unsubscribe_from(address, level, Some(service))
        .await;
    match received {
        Ok(Some(raw)) => raw.first().copied().map(|v| v.min(100)),
        _ => None,
    }
}

async fn send_with_fallback(
    handler: &'static tauri_plugin_blec::Handler,
    address: &str,
    write: Uuid,
    service: Uuid,
    packet: &[u8],
) -> bool {
    use tauri_plugin_blec::models::WriteType;
    if handler
        .send_data_to(
            address,
            write,
            Some(service),
            packet,
            WriteType::WithResponse,
        )
        .await
        .is_ok()
    {
        return true;
    }
    handler
        .send_data_to(
            address,
            write,
            Some(service),
            packet,
            WriteType::WithoutResponse,
        )
        .await
        .is_ok()
}

/// The verified KeyLinker power query: `0x1D` with the exact
/// `[0x02, 0xDF, 0xAB]` payload (the only permitted `0x1D` frame), followed
/// unconditionally by `0x1E` NormalMode with the same payload. The query
/// starts the `0x1F` input stream on the notify characteristic, so stream
/// frames arriving during the wait are ignored until the matching `0x19`
/// reply (or the deadline). Callers must only invoke this after the exact
/// X20 Pro identity has been verified (both status commands do).
async fn read_keylinker_power(
    handler: &'static tauri_plugin_blec::Handler,
    address: &str,
) -> Option<easyfk_android_core::BatteryReading> {
    use tauri_plugin_blec::SubscriptionHandler;
    use tokio::{sync::mpsc, time::timeout};

    let service = Uuid::parse_str(easyfk_android_core::CONFIG_SERVICE_UUID).ok()?;
    let write = Uuid::parse_str(easyfk_android_core::CONFIG_WRITE_UUID).ok()?;
    let notify = Uuid::parse_str(easyfk_android_core::CONFIG_NOTIFY_UUID).ok()?;

    let base_serial = nonce_from_clock().wrapping_add(1);
    let query_serial = base_serial;
    let normal_serial = base_serial.wrapping_add(1);
    let query_packet =
        easyfk_android_core::build_power_query(query_serial, nonce_from_clock()).ok()?;
    let normal_packet =
        easyfk_android_core::build_normal_mode(normal_serial, nonce_from_clock()).ok()?;

    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(64);
    handler
        .subscribe_to(
            address,
            notify,
            Some(service),
            SubscriptionHandler::from_async(move |value| {
                let tx = tx.clone();
                async move {
                    let _ = tx.try_send(value);
                }
            }),
        )
        .await
        .ok()?;

    let write_ok = send_with_fallback(handler, address, write, service, &query_packet).await;

    let mut reading = None;
    if write_ok {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(2500);
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            match timeout(remaining, rx.recv()).await {
                Ok(Some(raw)) => {
                    if let Ok(payload) = easyfk_android_core::parse_response(&raw, query_serial) {
                        reading = easyfk_android_core::parse_keylinker_power_payload(&payload);
                        break;
                    }
                    // `0x1F` stream frames and other serials: keep waiting.
                }
                Ok(None) | Err(_) => break,
            }
        }
    }

    // Always return the pad to normal mode, even if the reply was lost, and
    // briefly drain its acknowledgement so it cannot be mistaken for a later
    // transaction's reply.
    let normal_ok = send_with_fallback(handler, address, write, service, &normal_packet).await;
    if write_ok && normal_ok {
        let deadline = tokio::time::Instant::now() + Duration::from_millis(600);
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            match timeout(remaining, rx.recv()).await {
                Ok(Some(raw)) => {
                    if easyfk_android_core::parse_response(&raw, normal_serial).is_ok() {
                        break;
                    }
                }
                Ok(None) | Err(_) => break,
            }
        }
    }
    let _ = handler
        .unsubscribe_from(address, notify, Some(service))
        .await;
    reading
}

fn uuid(config_uuid: &str) -> Result<Uuid, String> {
    Uuid::parse_str(config_uuid).map_err(|e| e.to_string())
}

pub fn active_address(state: &State<'_, AppState>) -> Result<String, String> {
    state
        .active_address
        .lock()
        .map_err(|_| "Controller state lock failed".to_string())?
        .clone()
        .ok_or_else(|| {
            "No X20 Pro is connected. Connect first, then read or apply Studio settings."
                .to_string()
        })
}

pub fn clear_active(state: &State<'_, AppState>) {
    if let Ok(mut guard) = state.active_address.lock() {
        *guard = None;
    }
}

/// Legacy single-packet exchange used by scan/connect and status refresh.
pub async fn exchange_packet(
    handler: &'static tauri_plugin_blec::Handler,
    address: &str,
    service: Uuid,
    write: Uuid,
    notify: Uuid,
    packet: &[u8],
    expected_serial: u8,
) -> Result<Vec<u8>, String> {
    use tauri_plugin_blec::{models::WriteType, SubscriptionHandler};
    use tokio::time::timeout;

    let outbound = easyfk_android_core::Packet::parse(packet)
        .map_err(|e| format!("Refusing malformed KeyLinker request: {e}"))?;
    easyfk_android_core::validate_configuration_opcode(outbound.opcode)
        .map_err(|e| format!("Refusing unsafe KeyLinker request: {e}"))?;
    if outbound.opcode != easyfk_android_core::Op::ReadVidPidVersion as u8 {
        return Err("The Android connection flow currently permits identity reads only.".into());
    }

    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(16);
    handler
        .subscribe_to(
            address,
            notify,
            Some(service),
            SubscriptionHandler::from_async(move |value| {
                let tx = tx.clone();
                async move {
                    let _ = tx.try_send(value);
                }
            }),
        )
        .await
        .map_err(|e| format!("Could not subscribe to X20 Pro replies: {e}"))?;

    let send = handler
        .send_data_to(
            address,
            write,
            Some(service),
            packet,
            WriteType::WithResponse,
        )
        .await;
    if let Err(error) = send {
        let _ = handler
            .unsubscribe_from(address, notify, Some(service))
            .await;
        return Err(format!("KeyLinker request failed: {error}"));
    }

    let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
    let mut result = Err("The controller did not answer the identity request.".to_string());
    loop {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() {
            break;
        }
        match timeout(remaining, rx.recv()).await {
            Ok(Some(raw)) => {
                if let Ok(payload) = easyfk_android_core::parse_response(&raw, expected_serial) {
                    result = Ok(payload);
                    break;
                }
                // Some firmwares may echo with the request opcode; fall back to
                // serial+CRC validation only for the identity probe.
                if let Ok(reply) = easyfk_android_core::Packet::parse(&raw) {
                    if reply.serial == expected_serial {
                        result = Ok(reply.payload);
                        break;
                    }
                }
            }
            Ok(None) => {
                result = Err("The controller reply channel closed.".to_string());
                break;
            }
            Err(_) => break,
        }
    }
    let _ = handler
        .unsubscribe_from(address, notify, Some(service))
        .await;
    result
}

pub struct BleSession {
    handler: &'static tauri_plugin_blec::Handler,
    address: String,
    service: Uuid,
    write: Uuid,
    notify: Uuid,
    rx: TokioMutex<mpsc::Receiver<Vec<u8>>>,
    serial_ctr: u8,
    nonce_seed: u64,
    save_counter: u8,
}

impl BleSession {
    pub async fn open(state: &State<'_, AppState>) -> Result<Self, String> {
        let address = active_address(state)?;
        let handler = get_ble_handler().await?;
        if !handler.is_device_connected(&address) {
            clear_active(state);
            return Err("The controller disconnected. Scan to reconnect.".into());
        }
        let service = uuid(easyfk_android_core::CONFIG_SERVICE_UUID)?;
        let write = uuid(easyfk_android_core::CONFIG_WRITE_UUID)?;
        let notify = uuid(easyfk_android_core::CONFIG_NOTIFY_UUID)?;
        let (tx, rx) = mpsc::channel::<Vec<u8>>(64);
        {
            use tauri_plugin_blec::SubscriptionHandler;
            handler
                .subscribe_to(
                    address.as_str(),
                    notify,
                    Some(service),
                    SubscriptionHandler::from_async(move |value| {
                        let tx = tx.clone();
                        async move {
                            let _ = tx.try_send(value);
                        }
                    }),
                )
                .await
                .map_err(|e| format!("Could not subscribe to X20 Pro replies: {e}"))?;
        }
        let mut session = Self {
            handler,
            address,
            service,
            write,
            notify,
            rx: TokioMutex::new(rx),
            serial_ctr: 160,
            save_counter: 0,
            nonce_seed: 0,
        };
        // Verify exact X20 Pro identity before any configuration read/write.
        match session.verify_identity().await {
            Ok(()) => Ok(session),
            Err(e) => {
                let _ = session.close().await;
                Err(e)
            }
        }
    }

    fn next_serial(&mut self) -> u8 {
        self.serial_ctr = self.serial_ctr.wrapping_add(1);
        self.serial_ctr
    }

    /// Session save counter (X20CTL countSaveButtons): incremented once per
    /// write operation; macro chunks use start, start+1, … as their serial
    /// counters.
    fn next_save(&mut self) -> u8 {
        self.save_counter = self.save_counter.wrapping_add(1);
        self.save_counter
    }

    fn next_nonce(&mut self) -> u8 {
        next_nonce(&mut self.nonce_seed)
    }

    async fn verify_identity(&mut self) -> Result<(), String> {
        let serial = self.next_serial();
        let nonce = self.next_nonce();
        let payload = self
            .exchange(
                easyfk_android_core::Op::ReadVidPidVersion as u8,
                &[],
                serial,
                Some(5),
                nonce,
            )
            .await?;
        if easyfk_android_core::parse_x20_pro_identity(&payload).is_none() {
            return Err(
                "Connected device does not verify as an EasySMX X20 Pro. No settings were changed."
                    .into(),
            );
        }
        Ok(())
    }

    async fn send_packet(&self, packet: &[u8]) -> Result<(), String> {
        use tauri_plugin_blec::models::WriteType;
        match self
            .handler
            .send_data_to(
                &self.address,
                self.write,
                Some(self.service),
                packet,
                WriteType::WithResponse,
            )
            .await
        {
            Ok(()) => Ok(()),
            Err(first) => self
                .handler
                .send_data_to(
                    &self.address,
                    self.write,
                    Some(self.service),
                    packet,
                    WriteType::WithoutResponse,
                )
                .await
                .map_err(|e| {
                    format!("KeyLinker write failed ({first}); fallback also failed: {e}")
                }),
        }
    }

    async fn exchange(
        &mut self,
        opcode: u8,
        payload: &[u8],
        serial: u8,
        length_field: Option<u8>,
        nonce: u8,
    ) -> Result<Vec<u8>, String> {
        let is_read = opcode == 0x91 || (0xB0..=0xB7).contains(&opcode);
        if is_read {
            easyfk_android_core::validate_configuration_opcode(opcode)
                .map_err(|e| format!("Refusing unsafe KeyLinker request: {e}"))?;
        } else {
            easyfk_android_core::validate_safe_write(opcode, payload)
                .map_err(|e| format!("Refusing unsafe KeyLinker write: {e}"))?;
        }
        let packet =
            easyfk_android_core::Packet::build(opcode, payload, serial, length_field, nonce)
                .map_err(|e| format!("Failed building KeyLinker frame 0x{opcode:02X}: {e}"))?;
        self.send_packet(&packet).await?;

        let deadline = tokio::time::Instant::now() + Duration::from_millis(3500);
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return Err(format!("Timed out waiting for controller reply to opcode 0x{opcode:02X}. Keep the controller nearby and awake, then retry."));
            }
            let raw_opt = {
                let mut rx = self.rx.lock().await;
                tokio::time::timeout(remaining, rx.recv()).await
            };
            match raw_opt {
                Ok(Some(raw)) => {
                    if let Ok(payload) = easyfk_android_core::parse_response(&raw, serial) {
                        return Ok(payload);
                    }
                }
                Ok(None) => return Err("The controller reply channel closed.".into()),
                Err(_) => {
                    return Err(format!("Timed out waiting for controller reply to opcode 0x{opcode:02X}. Keep the controller nearby and awake, then retry."));
                }
            }
        }
    }

    pub async fn read_record(
        &mut self,
        op: easyfk_android_core::Op,
        args: &[u8],
        expected_fn: impl Fn(&[u8]) -> usize,
    ) -> Result<Vec<u8>, String> {
        let serial = self.next_serial();
        let nonce = self.next_nonce();
        let first = self
            .exchange(op as u8, args, serial, Some((5 + args.len()) as u8), nonce)
            .await?;
        if first.is_empty() {
            return Err(format!(
                "Controller returned an empty record for 0x{:02X}.",
                op as u8
            ));
        }
        let expected = expected_fn(&first).max(1);
        let mut data = first;
        let mut index = 1u8;
        while data.len() < expected {
            if index as usize >= easyfk_android_core::MAX_RECORD_CHUNKS {
                return Err(format!(
                    "Controller record 0x{:02X} exceeded 16 chunks.",
                    op as u8
                ));
            }
            let mut next_args = vec![index];
            if args.len() > 1 {
                next_args.extend_from_slice(&args[1..]);
            }
            let serial = self.next_serial();
            let nonce = self.next_nonce();
            let more = self
                .exchange(
                    op as u8,
                    &next_args,
                    serial,
                    Some((5 + next_args.len()) as u8),
                    nonce,
                )
                .await?;
            if more.is_empty() {
                break;
            }
            data.extend_from_slice(&more);
            index += 1;
        }
        Ok(data)
    }

    /// Reads one macro slot record in wire format: byte 0 counts bytes
    /// (`expected = byte0 + 1`), fetching sequential chunks until complete.
    ///
    /// Deliberately does NOT query MacroLimits (HostMenu kind 6) first:
    /// asking for it switches the pad into entry-count reply mode where
    /// continuation chunks do not return reliably (X20CTL/EasyGamepad and
    /// GoLinker both read macros without it). If byte 0 is not a valid wire
    /// length, fall back to entry-count length so a pad already in that mode
    /// still reads completely.
    pub async fn read_macro_record(&mut self, slot: u8) -> Result<Vec<u8>, String> {
        use easyfk_android_core::Op;
        let args = [0u8, slot];
        let serial = self.next_serial();
        let nonce = self.next_nonce();
        let first = self
            .exchange(Op::HostMacro as u8, &args, serial, Some(7), nonce)
            .await?;
        if first.is_empty() {
            return Err("Controller returned an empty macro record.".into());
        }
        if first[0] == 0 {
            return Ok(vec![0]);
        }
        let header = usize::from(first[0]);
        let wire_valid = header >= 2 && (header - 2) % 5 == 0;
        let expected = if wire_valid {
            header + 1
        } else {
            3 + 5 * header
        };
        let mut data = first;
        let mut position = 1u8;
        while data.len() < expected
            && usize::from(position) < easyfk_android_core::MAX_RECORD_CHUNKS
        {
            let next_args = [position, slot];
            let serial = self.next_serial();
            let nonce = self.next_nonce();
            let more = self
                .exchange(Op::HostMacro as u8, &next_args, serial, Some(7), nonce)
                .await?;
            if more.is_empty() {
                break;
            }
            data.extend_from_slice(&more);
            position += 1;
        }
        data.truncate(expected.min(data.len()));
        Ok(data)
    }

    /// X20CTL-style macro write: slot in the length tag, chunk index in the
    /// serial slot bits, and serial counters continuing from the session
    /// save counter (start, start+1, …), with a 250 ms pause between chunks.
    pub async fn write_macro_record_alt(&mut self, record: &[u8], slot: u8) -> Result<(), String> {
        use easyfk_android_core::Op;
        let start = self.next_save();
        for (index, chunk) in record
            .chunks(easyfk_android_core::RECORD_CHUNK_SIZE)
            .enumerate()
        {
            if index > 0 {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            easyfk_android_core::validate_safe_write(Op::WriteMacro as u8, chunk)
                .map_err(|e| format!("Refusing unsafe KeyLinker write chunk: {e}"))?;
            let serial = easyfk_android_core::save_button_serial(
                index as u8,
                start.wrapping_add(index as u8),
            );
            let length = ((slot & 0x07) << 5) | (((chunk.len() + 5) & 0x1F) as u8);
            let nonce = self.next_nonce();
            let packet = easyfk_android_core::Packet::build(
                Op::WriteMacro as u8,
                chunk,
                serial,
                Some(length),
                nonce,
            )
            .map_err(|e| format!("Failed building macro chunk: {e}"))?;
            let ack = self
                .exchange_packet_bytes(&packet, serial, Op::WriteMacro)
                .await?;
            if !easyfk_android_core::is_ack_ok(&ack) {
                return Err(format!(
                    "Controller rejected macro chunk {index} with the alternate encoding."
                ));
            }
        }
        Ok(())
    }

    pub async fn write_record(
        &mut self,
        op: easyfk_android_core::Op,
        record: &[u8],
        gap_ms: u64,
        macro_slot: Option<u8>,
    ) -> Result<(), String> {
        // Keep the session save counter advancing once per write operation so
        // a later macro write starts from the sequence position the pad
        // expects (each planned record consumes one save step).
        let _ = self.next_save();
        let chunks: Vec<&[u8]> = record
            .chunks(easyfk_android_core::RECORD_CHUNK_SIZE)
            .collect();
        if chunks.len() > easyfk_android_core::MAX_RECORD_CHUNKS {
            return Err("Record is too large for the KeyLinker chunk limit.".into());
        }
        for (index, chunk) in chunks.iter().enumerate() {
            let nonce = self.next_nonce();
            let packet =
                easyfk_android_core::build_record_chunk(op, chunk, index as u8, macro_slot, nonce)
                    .map_err(|e| format!("Refusing unsafe KeyLinker write chunk: {e}"))?;
            let serial = easyfk_android_core::Packet::parse(&packet)
                .map_err(|e| e.to_string())?
                .serial;
            let ack = self.exchange_packet_bytes(&packet, serial, op).await?;
            if !easyfk_android_core::is_ack_ok(&ack) {
                return Err(format!(
                    "Controller rejected 0x{:02X} chunk {index} (ACK {}). No further sections were written.",
                    op as u8,
                    ack.iter().map(|b| format!("{b:02x}")).collect::<String>()
                ));
            }
            if gap_ms > 0 {
                tokio::time::sleep(Duration::from_millis(gap_ms)).await;
            }
        }
        Ok(())
    }

    async fn exchange_packet_bytes(
        &mut self,
        packet: &[u8],
        serial: u8,
        op: easyfk_android_core::Op,
    ) -> Result<Vec<u8>, String> {
        self.send_packet(packet).await?;
        let deadline = tokio::time::Instant::now() + Duration::from_millis(3500);
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                return Err(format!(
                    "Timed out waiting for acknowledgement to 0x{:02X}.",
                    op as u8
                ));
            }
            let raw_opt = {
                let mut rx = self.rx.lock().await;
                tokio::time::timeout(remaining, rx.recv()).await
            };
            match raw_opt {
                Ok(Some(raw)) => {
                    if let Ok(payload) = easyfk_android_core::parse_response(&raw, serial) {
                        return Ok(payload);
                    }
                }
                Ok(None) => return Err("The controller reply channel closed.".into()),
                Err(_) => {
                    return Err(format!(
                        "Timed out waiting for acknowledgement to 0x{:02X}.",
                        op as u8
                    ))
                }
            }
        }
    }

    pub async fn close(&mut self) -> Result<(), String> {
        self.handler
            .unsubscribe_from(&self.address, self.notify, Some(self.service))
            .await
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

pub fn arc_clone_address(state: &State<'_, AppState>) -> Arc<std::sync::Mutex<Option<String>>> {
    Arc::clone(&state.active_address)
}
