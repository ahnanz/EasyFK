// SPDX-License-Identifier: GPL-3.0-or-later
//! Android implementations of EasyFK controller commands.

use std::collections::BTreeMap;
use std::time::Duration;
use tauri::State;

use crate::ble_transport::{
    exchange_packet, get_ble_handler, nonce_from_clock, read_battery, BatteryStatus, BleSession,
};

/// Percentage for display: exact GATT percentage when available, otherwise
/// the controller's four-step power gauge converted to percent (level × 25).
fn display_battery_percent(battery: &BatteryStatus) -> Option<u8> {
    battery
        .percent
        .or_else(|| battery.level.map(|level| level.min(4) * 25))
}
use crate::commands::{
    AppState, ApplyReport, ControllerConfig, ControllerStatus, CurveConfig, MacroSlotConfig,
    MacroStepConfig, StudioConfig,
};
use easyfk_android_core as core;

pub async fn disconnect_android(state: State<'_, AppState>) -> Result<(), String> {
    use uuid::Uuid;
    let address = state
        .active_address
        .lock()
        .map_err(|_| "Controller state lock failed".to_string())?
        .take();
    if let Some(address) = address {
        let handler = get_ble_handler().await?;
        if handler.is_device_connected(&address) {
            let service = Uuid::parse_str(core::CONFIG_SERVICE_UUID).map_err(|e| e.to_string())?;
            let notify = Uuid::parse_str(core::CONFIG_NOTIFY_UUID).map_err(|e| e.to_string())?;
            let _ = handler
                .unsubscribe_from(&address, notify, Some(service))
                .await;
            handler
                .disconnect_device(&address)
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub async fn scan_connect_android(state: State<'_, AppState>) -> Result<ControllerStatus, String> {
    use std::collections::BTreeMap as Map;
    use tauri_plugin_blec::{models::ScanFilter, OnDisconnectHandler};
    use tokio::{sync::mpsc, time::timeout};
    use uuid::Uuid;

    let handler = get_ble_handler().await?;
    if !tauri_plugin_blec::check_permissions(true)
        .await
        .map_err(|e| e.to_string())?
    {
        return Err("Bluetooth permission is required to find the X20 Pro.".into());
    }
    let service = Uuid::parse_str(core::CONFIG_SERVICE_UUID).map_err(|e| e.to_string())?;
    let (device_tx, mut device_rx) = mpsc::channel(8);
    handler
        .discover(Some(device_tx), 8_000, ScanFilter::None, false)
        .await
        .map_err(|e| format!("Could not start Bluetooth scan: {e}"))?;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(9);
    let mut candidates = Map::new();
    while tokio::time::Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        match timeout(remaining, device_rx.recv()).await {
            Ok(Some(devices)) => {
                for device in devices {
                    let name = device.name.to_ascii_lowercase();
                    let looks = ["xpert", "easysmx", "keylinker", "x20"]
                        .iter()
                        .any(|h| name.contains(h));
                    if device.services.contains(&service) || looks {
                        candidates.insert(device.address.clone(), device);
                    }
                }
            }
            _ => break,
        }
    }
    handler.stop_scan().await.ok();
    if candidates.is_empty() {
        return Err("No matching BLE device found. Turn on phone Bluetooth, switch the controller to Bluetooth mode, keep it nearby, and scan again.".into());
    }
    let write = Uuid::parse_str(core::CONFIG_WRITE_UUID).map_err(|e| e.to_string())?;
    let notify = Uuid::parse_str(core::CONFIG_NOTIFY_UUID).map_err(|e| e.to_string())?;

    for candidate in candidates.into_values() {
        let address = candidate.address.clone();
        let disconnect_address = address.clone();
        let disconnect_state = std::sync::Arc::clone(&state.active_address);
        let on_disconnect = OnDisconnectHandler::from_sync(move || {
            if let Ok(mut active) = disconnect_state.lock() {
                if active.as_deref() == Some(disconnect_address.as_str()) {
                    *active = None;
                }
            }
        });
        let connection = match handler.connect(&address, on_disconnect, false).await {
            Ok(c) => c,
            Err(_) => continue,
        };
        let probe = core::build_identity_probe(nonce_from_clock()).map_err(|e| e.to_string())?;
        if let Ok(payload) =
            exchange_packet(handler, &address, service, write, notify, &probe, 1).await
        {
            if let Some(identity) = core::parse_x20_pro_identity(&payload) {
                *state
                    .active_address
                    .lock()
                    .map_err(|_| "Controller state lock failed".to_string())? =
                    Some(address.clone());
                let battery = read_battery(handler, &address).await;
                drop(connection);
                return Ok(ControllerStatus {
                    connected: true,
                    model: Some(identity.model.into()),
                    address: Some(address),
                    firmware: Some(format!("{:x}.{:02x}", identity.firmware_major, identity.firmware_minor)),
                    battery_percent: display_battery_percent(&battery),
                    battery_level: battery.level,
                    charging: battery.charging,
                    message: "X20 Pro verified over Bluetooth Low Energy. Open Studio to read or apply settings.".into(),
                });
            }
        }
        let _ = handler.disconnect_device(&address).await;
        drop(connection);
    }
    Err("A BLE configuration device was found, but none identified itself as an EasySMX X20 Pro. No settings were changed.".into())
}

pub async fn read_status_android(state: State<'_, AppState>) -> Result<ControllerStatus, String> {
    let address = crate::ble_transport::active_address(&state)?;
    let handler = get_ble_handler().await?;
    if !handler.is_device_connected(&address) {
        crate::ble_transport::clear_active(&state);
        return Err("The controller disconnected. Scan to reconnect.".into());
    }
    let service = uuid::Uuid::parse_str(core::CONFIG_SERVICE_UUID).map_err(|e| e.to_string())?;
    let write = uuid::Uuid::parse_str(core::CONFIG_WRITE_UUID).map_err(|e| e.to_string())?;
    let notify = uuid::Uuid::parse_str(core::CONFIG_NOTIFY_UUID).map_err(|e| e.to_string())?;
    let probe = core::build_identity_probe(nonce_from_clock()).map_err(|e| e.to_string())?;
    let payload = exchange_packet(handler, &address, service, write, notify, &probe, 1).await?;
    let Some(identity) = core::parse_x20_pro_identity(&payload) else {
        crate::ble_transport::clear_active(&state);
        let _ = handler.disconnect_device(&address).await;
        return Err("Connected device no longer verifies as an EasySMX X20 Pro.".into());
    };
    let battery = read_battery(handler, &address).await;
    Ok(ControllerStatus {
        connected: true,
        model: Some(identity.model.into()),
        address: Some(address),
        firmware: Some(format!(
            "{:x}.{:02x}",
            identity.firmware_major, identity.firmware_minor
        )),
        battery_percent: display_battery_percent(&battery),
        battery_level: battery.level,
        charging: battery.charging,
        message: if battery.percent.is_some() {
            "Identity verified. Battery read from the standard BLE battery service.".into()
        } else if let Some(level) = battery.level {
            format!(
                "Identity verified. Battery about {}%{} from the controller’s power reply (the pad reports a four-step gauge, shown here as a percentage).",
                level.min(4) * 25,
                if battery.charging == Some(true) {
                    " · Charging"
                } else {
                    ""
                }
            )
        } else {
            "Identity verified. Battery level isn’t exposed over BLE by this pad right now (pad/firmware dependent) — this doesn’t affect Studio settings.".into()
        },
    })
}

// ---------- config helpers ----------

fn curve_output(ch: &core::CurveChannel) -> CurveConfig {
    let (inner, outer, p1x, p1y, p2x, p2y) = ch.to_ui_percents();
    CurveConfig {
        inner_deadzone: inner,
        outer_full: outer,
        p1x,
        p1y,
        p2x,
        p2y,
    }
}

fn curve_input(cfg: &CurveConfig, invert_y: bool, swap: bool, max: u8) -> core::CurveChannel {
    core::CurveChannel::from_ui_percent(
        cfg.inner_deadzone,
        cfg.outer_full,
        cfg.p1x,
        cfg.p1y,
        cfg.p2x,
        cfg.p2y,
        invert_y,
        swap,
        max,
    )
}

fn default_curve() -> CurveConfig {
    CurveConfig {
        inner_deadzone: 0,
        outer_full: 100,
        p1x: 33,
        p1y: 33,
        p2x: 67,
        p2y: 67,
    }
}

fn default_config() -> StudioConfig {
    let mut remaps = BTreeMap::new();
    for key in core::CHANGEKEY_DEFAULT_SOURCES {
        if let Some(k) = core::Key::from_code(key) {
            remaps.insert(k.ui_label().to_string(), k.ui_label().to_string());
        }
    }
    StudioConfig {
        remaps,
        left_stick: default_curve(),
        right_stick: default_curve(),
        left_trigger: default_curve(),
        right_trigger: default_curve(),
        invert_y: false,
        swap_sticks: false,
        master_intensity_pct: 100,
        left_grip_pct: 85,
        right_grip_pct: 85,
        left_trigger_pct: 75,
        right_trigger_pct: 75,
        idle_shutdown_minutes: None,
        turbo: BTreeMap::new(),
        turbo_speed_hz: 10,
        rgb_color_hex: "#3D8BFF".into(),
        rgb_mode: "Solid".into(),
        rgb_brightness: 70,
        macros: (1..=6)
            .map(|i| MacroSlotConfig {
                slot_name: format!("M{i}"),
                loop_interval_ms: 0,
                trigger_mode: 0,
                steps: vec![],
            })
            .collect(),
    }
}

const STICK_DIRS: [&str; 8] = [
    "Up",
    "Up-Right",
    "Right",
    "Down-Right",
    "Down",
    "Down-Left",
    "Left",
    "Up-Left",
];

fn encode_macro_step(
    layout: &core::MaskLayout,
    step: &MacroStepConfig,
) -> Result<core::MacroStep, String> {
    let snapped = ((step.duration_ms.max(5) as u32 + 2) / 5 * 5) as u16;
    if step.is_pause {
        return Ok(core::MacroStep::released(snapped));
    }
    let mut digital_labels: Vec<String> = Vec::new();
    let mut mask_extra: u32 = 0;
    for label in &step.keys {
        let trimmed = label.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(dir) = trimmed
            .strip_prefix("LS ")
            .or_else(|| trimmed.strip_prefix("RS "))
        {
            let is_left = trimmed.starts_with("LS");
            let code = if is_left {
                core::Key::LStickAnalog as u8
            } else {
                core::Key::RStickAnalog as u8
            };
            let shift = layout
                .analog_shifts
                .get(&code)
                .copied()
                .ok_or_else(|| format!("macro stick direction '{label}' is not supported"))?;
            let nibble = STICK_DIRS
                .iter()
                .position(|d| *d == dir)
                .ok_or_else(|| format!("unknown stick direction '{dir}'"))?
                as u32;
            mask_extra |= nibble << shift;
            // clear neutral nibble bits for that stick before setting direction
            mask_extra &= !(0xFu32 << shift);
            mask_extra |= nibble << shift;
        } else {
            digital_labels.push(trimmed.to_string());
        }
    }
    let mut mask = core::macro_mask_for_labels(layout, &digital_labels)?;
    // neutral mask already sets analog idle nibbles; apply directions over it
    for (&code, &shift) in &layout.analog_shifts {
        let d = mask_extra >> shift & 0xF;
        let has_dir = step.keys.iter().any(|l| {
            let t = l.trim();
            (code == core::Key::LStickAnalog as u8 && t.starts_with("LS "))
                || (code == core::Key::RStickAnalog as u8 && t.starts_with("RS "))
        });
        if has_dir {
            mask &= !(0xFu32 << shift);
            mask |= d << shift;
        }
    }
    let _ = mask_extra;
    Ok(core::MacroStep {
        mask,
        duration_ms: snapped,
    })
}

fn decode_macro_steps(
    layout: &core::MaskLayout,
    program: &core::MacroProgram,
) -> Vec<MacroStepConfig> {
    program
        .steps
        .iter()
        .map(|st| {
            let mut keys: Vec<String> = layout
                .keys_for_mask(st.mask)
                .into_iter()
                .map(|k| k.ui_label().to_string())
                .collect();
            keys.extend(layout.decode_stick_labels(st.mask));
            let is_pause = keys.is_empty();
            MacroStepConfig {
                keys,
                duration_ms: st.duration_ms.max(5),
                is_pause,
            }
        })
        .collect()
}

fn macro_slot_index(slot_name: &str, fallback: usize) -> Result<usize, String> {
    let trimmed = slot_name.trim();
    if let Some(num) = trimmed
        .strip_prefix('M')
        .or_else(|| trimmed.strip_prefix('m'))
    {
        let idx: usize = num
            .trim()
            .parse()
            .map_err(|_| format!("invalid macro slot name '{slot_name}'"))?;
        if idx == 0 || idx > 6 {
            return Err(format!(
                "macro slot '{slot_name}' is outside the X20 Pro M1-M6 range"
            ));
        }
        Ok(idx - 1)
    } else {
        if fallback > 5 {
            return Err("too many macro slots".into());
        }
        Ok(fallback)
    }
}

async fn read_remap_sources(session: &mut BleSession) -> Vec<u8> {
    match session
        .read_record(
            core::Op::HostMenu,
            &[0, core::MenuKind::RemapSources as u8],
            |f| f[0] as usize + 1,
        )
        .await
    {
        Ok(raw) if raw.len() >= 2 => core::decode_rle_key_list(&raw[1..])
            .unwrap_or_else(|_| core::CHANGEKEY_DEFAULT_SOURCES.to_vec()),
        _ => core::CHANGEKEY_DEFAULT_SOURCES.to_vec(),
    }
}

/// Reads the pad's turbo-supported button list (HostMenu kind 4) and the
/// auto-capable subset. Falls back to the known X20 Pro list when the pad
/// does not answer kind 4.
async fn read_turbo_supported(session: &mut BleSession) -> (Vec<u8>, Vec<u8>) {
    match session
        .read_record(core::Op::HostMenu, &[0, 4], |f| f[0] as usize + 1)
        .await
    {
        Ok(raw) => match core::decode_turbo_key_lists(&raw) {
            Ok((supported, auto)) if !supported.is_empty() => (supported, auto),
            _ => (core::TURBO_DEFAULT_SUPPORTED.to_vec(), Vec::new()),
        },
        Err(_) => (core::TURBO_DEFAULT_SUPPORTED.to_vec(), Vec::new()),
    }
}

pub async fn read_config_android(state: State<'_, AppState>) -> Result<ControllerConfig, String> {
    let mut session = BleSession::open(&state).await?;
    let result = read_config_inner(&mut session).await;
    let _ = session.close().await;
    result
}

async fn read_config_inner(session: &mut BleSession) -> Result<ControllerConfig, String> {
    let mut errors: Vec<String> = Vec::new();
    let mut cfg = default_config();

    // NOTE: never query MacroLimits (HostMenu kind 6) in this session — it
    // switches HostMacro replies to entry-count mode with unreliable
    // continuation chunks. Macro reads use wire format (see read_macro_record).
    let sources = read_remap_sources(session).await;

    match session
        .read_record(core::Op::HostChangeKey, &[0], |f| f[0] as usize + 1)
        .await
    {
        Ok(record) => match core::decode_changekey_payload(&sources, &record) {
            Ok(map) => {
                cfg.remaps.clear();
                for &src in &sources {
                    if let Some(src_key) = core::Key::from_code(src) {
                        let label = src_key.ui_label().to_string();
                        let target = map
                            .get(&src)
                            .and_then(|c| core::Key::from_code(*c))
                            .map(|k| k.ui_label().to_string())
                            .unwrap_or_else(|| label.clone());
                        cfg.remaps.insert(label, target);
                    }
                }
            }
            Err(e) => errors.push(format!("Buttons: {e}")),
        },
        Err(e) => errors.push(format!("Buttons: {e}")),
    }

    match session
        .read_record(core::Op::HostStick, &[0], |f| f[0] as usize + 1)
        .await
    {
        Ok(record) => match core::decode_curves_record(&record, core::STICK_MAX_PROGRESS) {
            Ok(channels) if channels.len() >= 2 => {
                cfg.left_stick = curve_output(&channels[0]);
                cfg.right_stick = curve_output(&channels[1]);
                cfg.invert_y = channels[0].flags & core::FLAG_INVERT_Y != 0;
                cfg.swap_sticks = channels[0].flags & core::FLAG_SWAP != 0;
            }
            Ok(_) => errors.push("Stick Curves: unexpected record shape".into()),
            Err(e) => errors.push(format!("Stick Curves: {e}")),
        },
        Err(e) => errors.push(format!("Stick Curves: {e}")),
    }

    match session
        .read_record(core::Op::HostTrigger, &[0], |f| f[0] as usize + 1)
        .await
    {
        Ok(record) => match core::decode_curves_record(&record, core::TRIGGER_MAX_PROGRESS) {
            Ok(channels) if channels.len() >= 2 => {
                cfg.left_trigger = curve_output(&channels[0]);
                cfg.right_trigger = curve_output(&channels[1]);
            }
            Ok(_) => errors.push("Trigger Curves: unexpected record shape".into()),
            Err(e) => errors.push(format!("Trigger Curves: {e}")),
        },
        Err(e) => errors.push(format!("Trigger Curves: {e}")),
    }

    match session
        .read_record(core::Op::HostMotor, &[0], |f| f[0] as usize + 1)
        .await
    {
        Ok(record) => match core::decode_motor_record(&record) {
            Ok(motor) => {
                let (lg, rg, lt, rt) = motor.to_percents();
                cfg.left_grip_pct = lg;
                cfg.right_grip_pct = rg;
                cfg.left_trigger_pct = lt;
                cfg.right_trigger_pct = rt;
                cfg.master_intensity_pct = if lg.max(rg).max(lt).max(rt) == 0 {
                    0
                } else {
                    100
                };
                cfg.idle_shutdown_minutes = motor.shutdown_minutes;
            }
            Err(e) => errors.push(format!("Vibration: {e}")),
        },
        Err(e) => errors.push(format!("Vibration: {e}")),
    }

    let (turbo_supported, _turbo_auto) = read_turbo_supported(session).await;
    match session
        .read_record(core::Op::HostTurbo, &[0], |f| f[0] as usize + 1)
        .await
    {
        Ok(record) => match core::decode_turbo_record(&record, &turbo_supported) {
            Ok((speed, modes)) => {
                cfg.turbo_speed_hz = speed as u32;
                cfg.turbo.clear();
                for (i, mode) in modes.iter().enumerate() {
                    if let (Some(code), Some(key)) = (
                        turbo_supported.get(i).copied(),
                        turbo_supported
                            .get(i)
                            .and_then(|c| core::Key::from_code(*c)),
                    ) {
                        let _ = code;
                        cfg.turbo
                            .insert(key.ui_label().to_string(), mode.as_str().to_string());
                    }
                }
            }
            Err(e) => errors.push(format!("Turbo: {e}")),
        },
        Err(e) => errors.push(format!("Turbo: {e}")),
    }

    match session
        .read_record(core::Op::HostLighting, &[0], |f| f[0] as usize + 1)
        .await
    {
        Ok(record) => match core::decode_lighting_record(&record) {
            Ok(rec) => {
                cfg.rgb_color_hex = format!("#{:02X}{:02X}{:02X}", rec[0], rec[1], rec[2]);
                cfg.rgb_mode = core::lighting_mode_label(rec[6]).to_string();
                cfg.rgb_brightness = core::lighting_brightness_pct(rec[5]);
            }
            Err(e) => errors.push(format!("RGB Lighting: {e}")),
        },
        Err(e) => errors.push(format!("RGB Lighting: {e}")),
    }

    let layout = core::MaskLayout::x20_pro();
    for idx in 0..6usize {
        let slot_name = format!("M{}", idx + 1);
        match session.read_macro_record(idx as u8).await {
            Ok(raw) => match core::decode_macro_record_auto(&raw) {
                Ok(Some(program)) => {
                    if let Some(slot) = cfg.macros.get_mut(idx) {
                        slot.loop_interval_ms = program.loop_interval_ms;
                        slot.trigger_mode = program.trigger;
                        slot.steps = decode_macro_steps(&layout, &program);
                    }
                }
                Ok(None) => {}
                Err(e) => errors.push(format!("Macro {slot_name}: {e}")),
            },
            Err(e) => errors.push(format!("Macro {slot_name}: {e}")),
        }
    }

    Ok(ControllerConfig {
        config: cfg,
        errors,
    })
}

pub async fn apply_config_android(
    state: State<'_, AppState>,
    config: StudioConfig,
) -> Result<ApplyReport, String> {
    // Validate labels and pre-encode macros before touching the controller.
    let layout = core::MaskLayout::x20_pro();
    let mut remap_codes: BTreeMap<u8, u8> = BTreeMap::new();
    for (src_label, tgt_label) in &config.remaps {
        let src = core::Key::from_label(src_label)
            .ok_or_else(|| format!("unknown remap source '{src_label}'"))?;
        let tgt = core::Key::from_label(tgt_label)
            .ok_or_else(|| format!("unknown remap target '{tgt_label}' for {src_label}"))?;
        if tgt != src && !tgt.is_remap_target() {
            return Err(format!(
                "remap target '{tgt_label}' is not a valid X20 Pro button target"
            ));
        }
        if src != tgt {
            remap_codes.insert(src as u8, tgt as u8);
        }
    }
    let mut macro_programs: Vec<Option<(usize, String, core::MacroProgram)>> = Vec::new();
    for (fallback, slot) in config.macros.iter().enumerate() {
        let idx = macro_slot_index(&slot.slot_name, fallback)?;
        if slot.steps.is_empty() {
            macro_programs.push(None);
            continue;
        }
        let mut steps = Vec::new();
        for step in &slot.steps {
            steps.push(
                encode_macro_step(&layout, step)
                    .map_err(|e| format!("Macro {}: {e}", slot.slot_name))?,
            );
        }
        // Stored/UI semantics: trigger_mode 0 = Once (interval 0 ms) and
        // trigger_mode 1 = Hold to loop (positive interval, at least 5 ms).
        // Both modes keep the X20 header's active wire bit 0; the interval
        // selects the mode. Normalization preserves the supplied steps,
        // explicit pauses and timing exactly without appending a release step.
        let trigger = slot.trigger_mode & 1;
        let loop_interval_ms = if trigger == 0 {
            0
        } else {
            let snapped = ((slot.loop_interval_ms.max(5) as u32 + 2) / 5 * 5).min(20_475);
            snapped as u16
        };
        let program = core::normalize_macro_program(&core::MacroProgram {
            steps,
            loop_interval_ms,
            trigger,
        })
        .map_err(|e| format!("Macro {}: {e}", slot.slot_name))?;
        let _ = core::encode_macro_payload(&program)
            .map_err(|e| format!("Macro {}: {e}", slot.slot_name))?;
        macro_programs.push(Some((idx, slot.slot_name.clone(), program)));
    }
    for (label, mode) in &config.turbo {
        if core::TurboMode::from_str(mode).is_none() {
            return Err(format!(
                "Turbo: unknown mode '{mode}' for button '{label}' (use off, manual, or auto)"
            ));
        }
        if core::Key::from_label(label).is_none() {
            return Err(format!("Turbo: unknown button '{label}'"));
        }
    }
    if config.rgb_color_hex.trim().len() != 7 && config.rgb_color_hex.trim().len() != 6 {
        return Err("RGB color must be a 6-digit hex value such as #3D8BFF.".into());
    }

    let mut session = BleSession::open(&state).await?;
    let result = apply_config_inner(&mut session, &config, &remap_codes, &macro_programs).await;
    let _ = session.close().await;
    result
}

async fn apply_config_inner(
    session: &mut BleSession,
    config: &StudioConfig,
    remap_codes: &BTreeMap<u8, u8>,
    macro_programs: &[Option<(usize, String, core::MacroProgram)>],
) -> Result<ApplyReport, String> {
    let mut applied: Vec<String> = Vec::new();
    let mut unchanged: Vec<String> = Vec::new();
    let mut skipped: Vec<String> = Vec::new();

    let sources = read_remap_sources(session).await;

    // Buttons
    let current = session
        .read_record(core::Op::HostChangeKey, &[0], |f| f[0] as usize + 1)
        .await?;
    let targets: Vec<u8> = sources
        .iter()
        .map(|s| remap_codes.get(s).copied().unwrap_or(*s))
        .collect();
    let wanted = core::encode_changekey_payload(&sources, &targets).map_err(|e| e.to_string())?;
    if core::changekey_matches(&current, &wanted) {
        unchanged.push("Buttons".into());
    } else {
        session
            .write_record(core::Op::WriteChangeKey, &wanted, 150, None)
            .await?;
        let verify = session
            .read_record(core::Op::HostChangeKey, &[0], |f| f[0] as usize + 1)
            .await?;
        if !core::changekey_matches(&verify, &wanted) {
            return Err("Button remap read-back did not match the written record. Check the controller connection and retry.".into());
        }
        applied.push("Buttons".into());
    }

    // Turbo (per-button modes + shared speed) — layout from GoLinker's decode.
    let (turbo_supported, turbo_auto) = read_turbo_supported(session).await;
    let current_turbo = session
        .read_record(core::Op::HostTurbo, &[0], |f| f[0] as usize + 1)
        .await?;
    let (current_speed, current_modes) =
        core::decode_turbo_record(&current_turbo, &turbo_supported)
            .map_err(|e| format!("Turbo: {e}"))?;
    let mut wanted_modes: Vec<core::TurboMode> = Vec::with_capacity(turbo_supported.len());
    for code in &turbo_supported {
        let label = core::Key::from_code(*code)
            .map(|k| k.ui_label().to_string())
            .unwrap_or_default();
        let mode = config
            .turbo
            .get(&label)
            .and_then(|m| core::TurboMode::from_str(m))
            .unwrap_or(core::TurboMode::Off);
        if mode == core::TurboMode::Auto && !turbo_auto.is_empty() && !turbo_auto.contains(code) {
            return Err(format!(
                "Turbo: '{label}' does not support Auto turbo on this pad. No further sections were written."
            ));
        }
        wanted_modes.push(mode);
    }
    let wanted_speed = core::clamp_turbo_speed_hz(config.turbo_speed_hz);
    let wanted_turbo = core::patch_turbo_record(
        &current_turbo,
        &turbo_supported,
        &wanted_modes,
        wanted_speed,
    )
    .map_err(|e| format!("Turbo: {e}"))?;
    if wanted_turbo == current_turbo
        || (wanted_speed == current_speed && wanted_modes == current_modes)
    {
        unchanged.push("Turbo".into());
    } else {
        session
            .write_record(core::Op::WriteTurbo, &wanted_turbo, 150, None)
            .await?;
        let verify_turbo = session
            .read_record(core::Op::HostTurbo, &[0], |f| f[0] as usize + 1)
            .await?;
        let (verify_speed, verify_modes) =
            core::decode_turbo_record(&verify_turbo, &turbo_supported)
                .map_err(|e| format!("Turbo: {e}"))?;
        if verify_speed != wanted_speed || verify_modes != wanted_modes {
            return Err(
                "Turbo read-back did not match the written modes/speed. No further sections were written."
                    .into(),
            );
        }
        applied.push("Turbo".into());
    }

    // Stick curves
    let current_sticks = session
        .read_record(core::Op::HostStick, &[0], |f| f[0] as usize + 1)
        .await?;
    let ls = curve_input(
        &config.left_stick,
        config.invert_y,
        config.swap_sticks,
        core::STICK_MAX_PROGRESS,
    );
    let rs = curve_input(
        &config.right_stick,
        config.invert_y,
        config.swap_sticks,
        core::STICK_MAX_PROGRESS,
    );
    let wanted_sticks = core::patch_curves_record(&current_sticks, &ls, &rs)
        .map_err(|e| format!("Stick Curves: {e}"))?;
    if current_sticks.as_slice() == wanted_sticks.as_slice() {
        unchanged.push("Stick Curves".into());
    } else {
        session
            .write_record(core::Op::WriteStick, &wanted_sticks, 150, None)
            .await?;
        let verify = session
            .read_record(core::Op::HostStick, &[0], |f| f[0] as usize + 1)
            .await?;
        if verify.as_slice() != wanted_sticks.as_slice() {
            return Err(
                "Stick curves read-back did not match. No further sections were written.".into(),
            );
        }
        applied.push("Stick Curves".into());
    }

    // Trigger curves
    let current_triggers = session
        .read_record(core::Op::HostTrigger, &[0], |f| f[0] as usize + 1)
        .await?;
    let lt = curve_input(
        &config.left_trigger,
        false,
        false,
        core::TRIGGER_MAX_PROGRESS,
    );
    let rt = curve_input(
        &config.right_trigger,
        false,
        false,
        core::TRIGGER_MAX_PROGRESS,
    );
    let wanted_triggers = core::patch_curves_record(&current_triggers, &lt, &rt)
        .map_err(|e| format!("Trigger Curves: {e}"))?;
    if current_triggers.as_slice() == wanted_triggers.as_slice() {
        unchanged.push("Trigger Curves".into());
    } else {
        session
            .write_record(core::Op::WriteTrigger, &wanted_triggers, 150, None)
            .await?;
        let verify = session
            .read_record(core::Op::HostTrigger, &[0], |f| f[0] as usize + 1)
            .await?;
        if verify.as_slice() != wanted_triggers.as_slice() {
            return Err(
                "Trigger curves read-back did not match. No further sections were written.".into(),
            );
        }
        applied.push("Trigger Curves".into());
    }

    // Vibration
    let current_motor = session
        .read_record(core::Op::HostMotor, &[0], |f| f[0] as usize + 1)
        .await?;
    let current_settings =
        core::decode_motor_record(&current_motor).map_err(|e| format!("Vibration: {e}"))?;
    if config.idle_shutdown_minutes != current_settings.shutdown_minutes && current_motor.len() < 9
    {
        return Err(
            "Sleep timer: this motor record has no idle-shutdown field, so the sleep timer cannot be changed. No further sections were written.".into(),
        );
    }
    let motor = core::MotorSettings::from_percents(
        config.left_grip_pct,
        config.right_grip_pct,
        config.left_trigger_pct,
        config.right_trigger_pct,
        config.master_intensity_pct,
        config.idle_shutdown_minutes,
    );
    let wanted_motor =
        core::patch_motor_record(&current_motor, &motor).map_err(|e| format!("Vibration: {e}"))?;
    // One motor record carries both, but report (and verify) them as the two
    // separate Studio sections they are now shown as.
    let channels_changed = wanted_motor.len() >= 5
        && current_motor.len() >= 5
        && wanted_motor[1..5] != current_motor[1..5];
    let shutdown_changed = config.idle_shutdown_minutes != current_settings.shutdown_minutes;
    if !channels_changed {
        unchanged.push("Vibration".into());
    }
    if !shutdown_changed {
        unchanged.push("Sleep timer".into());
    }
    if channels_changed || shutdown_changed {
        session
            .write_record(core::Op::WriteMotor, &wanted_motor, 150, None)
            .await?;
        let verify = session
            .read_record(core::Op::HostMotor, &[0], |f| f[0] as usize + 1)
            .await?;
        if verify != wanted_motor {
            return Err(
                "Vibration / Sleep timer read-back did not match. No further sections were written."
                    .into(),
            );
        }
        if channels_changed {
            applied.push("Vibration".into());
        }
        if shutdown_changed {
            applied.push("Sleep timer".into());
        }
    }

    // RGB lighting
    let raw_lighting = session
        .read_record(core::Op::HostLighting, &[0], |f| f[0] as usize + 1)
        .await?;
    let baseline =
        core::decode_lighting_record(&raw_lighting).map_err(|e| format!("RGB Lighting: {e}"))?;
    let target24 = core::apply_lighting_to_24byte_record(
        &baseline,
        &config.rgb_color_hex,
        &config.rgb_mode,
        config.rgb_brightness,
    )
    .map_err(|e| format!("RGB Lighting: {e}"))?;
    if baseline == target24 {
        unchanged.push("RGB Lighting".into());
    } else {
        let full_payload = core::encode_lighting_record(&target24);
        session
            .write_record(core::Op::WriteLighting, &full_payload, 20, None)
            .await?;
        let verify = session
            .read_record(core::Op::HostLighting, &[0], |f| f[0] as usize + 1)
            .await?;
        if verify != full_payload {
            return Err(
                "RGB lighting read-back did not match. No further sections were written.".into(),
            );
        }
        applied.push("RGB Lighting".into());
    }

    // Macros M1-M6
    let layout = core::MaskLayout::x20_pro();
    for entry in macro_programs {
        let Some((idx, slot_name, program)) = entry else {
            continue;
        };
        let record = core::encode_macro_payload(program).map_err(|e| e.to_string())?;
        let current_raw = session.read_macro_record(*idx as u8).await.ok();
        // Reject legacy test2 bit-1 records here as well as semantic mismatches,
        // so a silent Once record is rewritten rather than treated as unchanged.
        if current_raw
            .as_deref()
            .is_some_and(|raw| core::macro_record_matches(raw, program))
        {
            unchanged.push(format!("Macro {slot_name}"));
            continue;
        }
        // Write, then verify with a settle-and-retry. If the read-back still
        // differs, rewrite once with the alternate chunk-serial encoding
        // before giving up — some controller firmware revisions only store
        // multi-chunk macros written with the rolling-counter serials.
        let mut verify_program = None;
        let mut verify_len = 0usize;
        let mut matched = false;
        for use_alt in [false, true] {
            if use_alt {
                // Second attempt: transaction-style chunk serials.
                tokio::time::sleep(Duration::from_millis(300)).await;
                session
                    .write_record(core::Op::WriteMacro, &record, 150, Some(*idx as u8))
                    .await?;
            } else {
                // First attempt: X20CTL-style serials from the session save counter.
                session.write_macro_record_alt(&record, *idx as u8).await?;
            }
            for attempt in 0..2 {
                let verify_raw = session.read_macro_record(*idx as u8).await?;
                verify_len = verify_raw.len();
                verify_program = core::decode_macro_record_auto(&verify_raw)
                    .map_err(|e| format!("Macro {slot_name}: {e}"))?;
                // Verify both the stored program and the canonical header
                // (active wire bit 0) so a bit-1 reply cannot pass read-back.
                if core::macro_record_matches(&verify_raw, program) {
                    matched = true;
                    break;
                }
                if attempt == 0 {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                }
            }
            if matched {
                break;
            }
        }
        if !matched {
            let describe = |p: &Option<core::MacroProgram>| match p {
                Some(p) => format!(
                    "{} steps, loop {} ms, trigger {}",
                    p.steps.len(),
                    p.loop_interval_ms,
                    p.trigger
                ),
                None => "empty".to_string(),
            };
            return Err(format!(
                "Macro {slot_name} read-back did not match the written program (read-back: {}, {} raw bytes; expected: {}). The write was acknowledged, but the controller’s stored steps differ — tap Read from controller to see what is actually saved in {slot_name}.",
                describe(&verify_program),
                verify_len,
                describe(&Some(program.clone()))
            ));
        }
        let _ = &layout;
        applied.push(format!("Macro {slot_name}"));
    }
    if macro_programs.iter().all(|p| p.is_none()) {
        skipped.push("Macros (all slots empty — empty slots are not cleared)".into());
    }

    let summary = if applied.is_empty() {
        "Verified on the X20 Pro. The controller already matches these settings.".to_string()
    } else {
        format!("Applied and read-back verified: {}.", applied.join(", "))
    };
    Ok(ApplyReport {
        verified_readback: true,
        sections_applied: applied,
        sections_unchanged: unchanged,
        sections_skipped: skipped,
        summary,
    })
}
