#[cfg(target_os = "android")]
use crate::ble_transport::get_ble_handler;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Default)]
pub struct AppState {
    pub(crate) active_address: Arc<Mutex<Option<String>>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControllerStatus {
    pub connected: bool,
    pub model: Option<String>,
    pub address: Option<String>,
    pub firmware: Option<String>,
    pub battery_percent: Option<u8>,
    /// KeyLinker four-step gauge (1..=4) when no exact GATT percentage exists.
    pub battery_level: Option<u8>,
    pub charging: Option<bool>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurveConfig {
    pub inner_deadzone: u8,
    pub outer_full: u8,
    pub p1x: u8,
    pub p1y: u8,
    pub p2x: u8,
    pub p2y: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacroStepConfig {
    pub keys: Vec<String>,
    pub duration_ms: u16,
    #[serde(default)]
    pub is_pause: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacroSlotConfig {
    pub slot_name: String,
    pub loop_interval_ms: u16,
    pub trigger_mode: u8,
    pub steps: Vec<MacroStepConfig>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioConfig {
    pub remaps: BTreeMap<String, String>,
    pub left_stick: CurveConfig,
    pub right_stick: CurveConfig,
    pub left_trigger: CurveConfig,
    pub right_trigger: CurveConfig,
    pub invert_y: bool,
    pub swap_sticks: bool,
    pub master_intensity_pct: u8,
    pub left_grip_pct: u8,
    pub right_grip_pct: u8,
    pub left_trigger_pct: u8,
    pub right_trigger_pct: u8,
    /// Idle auto-shutdown in minutes (1..=30), or null for "never".
    #[serde(default)]
    pub idle_shutdown_minutes: Option<u32>,
    /// Per-button turbo mode label -> "off" | "manual" | "auto"
    /// (absent buttons are off).
    #[serde(default)]
    pub turbo: BTreeMap<String, String>,
    /// Shared turbo firing rate in Hz (1..=30); 0 means the default.
    #[serde(default)]
    pub turbo_speed_hz: u32,
    pub rgb_color_hex: String,
    pub rgb_mode: String,
    pub rgb_brightness: u8,
    pub macros: Vec<MacroSlotConfig>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ControllerConfig {
    #[serde(flatten)]
    pub config: StudioConfig,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyReport {
    pub verified_readback: bool,
    pub sections_applied: Vec<String>,
    pub sections_unchanged: Vec<String>,
    pub sections_skipped: Vec<String>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaderFirmwareUpdateInfo {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub download_url: Option<String>,
    pub release_notes: Option<String>,
    pub message: String,
}

#[tauri::command]
pub fn build_vader_legacy_info_query() -> Vec<u8> {
    easyfk_android_core::flydigi::build_legacy_info_query().to_vec()
}

#[tauri::command]
pub fn build_vader_gpa6_info_query(output_report_id: u8) -> Vec<u8> {
    let frame = easyfk_android_core::flydigi::build_gpa6_info_frame();
    if output_report_id == 0 {
        frame.to_vec()
    } else {
        let mut report = Vec::with_capacity(frame.len() + 1);
        report.push(output_report_id);
        report.extend_from_slice(&frame);
        report
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaderIdentityResponse {
    pub device_type: u8,
    pub model: String,
    pub protocol: String,
    pub connect_type: String,
    pub battery_level: u8,
    pub charging: bool,
    pub firmware: BTreeMap<String, Option<String>>,
    pub features_raw: Option<u8>,
}

#[tauri::command(rename_all = "camelCase")]
pub fn parse_vader_identity(
    report: Vec<u8>,
    protocol: String,
    unnumbered_legacy: bool,
    input_report_ids: Vec<u8>,
) -> Result<Option<VaderIdentityResponse>, String> {
    use easyfk_android_core::flydigi::{
        parse_gpa6_info_body, parse_legacy_info_reply, strip_input_report_id, Error,
    };
    let parsed = match protocol.as_str() {
        "legacy-7.1" => parse_legacy_info_reply(&report, unnumbered_legacy),
        "gpa6-7.2" => parse_gpa6_info_body(strip_input_report_id(&report, &input_report_ids)),
        _ => return Err("Unknown Vader 5 Pro protocol selection.".into()),
    };
    match parsed {
        Ok(identity) => Ok(Some(VaderIdentityResponse {
            device_type: identity.device_type,
            model: identity.model,
            protocol: identity.protocol,
            connect_type: identity.connect_type,
            battery_level: identity.battery_level,
            charging: identity.charging,
            firmware: identity.firmware,
            features_raw: identity.features_raw,
        })),
        Err(Error::InvalidReport | Error::InvalidGpa6Checksum) => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

/// Checks Flydigi's official firmware catalog. This is read-only and does not
/// flash firmware. Firmware updates remain gated until the device-specific
/// updater can verify the image and recovery path for the connected unit.
#[tauri::command]
pub async fn check_vader5_firmware_update(
    device_type: u16,
    current_version: String,
) -> Result<VaderFirmwareUpdateInfo, String> {
    if !matches!(device_type, 130 | 144 | 145) {
        return Err(
            "Firmware catalog check is only available for recognized Vader 5 Pro editions.".into(),
        );
    }
    if current_version.is_empty()
        || current_version.len() > 32
        || !current_version
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.')
    {
        return Err("The controller did not report a valid Main firmware version.".into());
    }
    let client = reqwest::Client::builder()
        .user_agent("EasyFK/0.4.0 (NanzLab; Vader 5 Pro firmware check)")
        .https_only(true)
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Could not prepare Flydigi firmware check: {e}"))?;
    let body = serde_json::json!({
        "device_code": "f5",
        "device_id": device_type,
        "app_version": "5.0.3.12",
        "main_chip": current_version,
    });
    let response = client
        .post("https://space_station.flydigi.com/api/Update/firmware")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Could not reach Flydigi's firmware catalog: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Flydigi's firmware catalog returned HTTP {}.",
            response.status()
        ));
    }
    let payload: serde_json::Value = response
        .json()
        .await
        .map_err(|e| format!("Flydigi returned an unreadable firmware response: {e}"))?;
    if payload.get("code").and_then(|v| v.as_i64()) != Some(0) {
        return Err("Flydigi's firmware catalog did not accept the version check.".into());
    }
    let main = payload
        .get("data")
        .and_then(|v| v.get("chip_list"))
        .and_then(|v| v.get("main_chip"));
    let Some(main) = main.filter(|v| !v.is_null()) else {
        return Ok(VaderFirmwareUpdateInfo {
            current_version: current_version.clone(),
            latest_version: None,
            update_available: false,
            download_url: None,
            release_notes: None,
            message: format!(
                "Flydigi reports no Main firmware update for version {current_version}."
            ),
        });
    };
    let latest = main
        .get("version")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Flydigi's update entry has no version.".to_string())?
        .to_string();
    let url = main.get("url").and_then(|v| v.as_str()).map(str::to_string);
    if let Some(url) = &url {
        let safe_host = url.starts_with("https://api-web.cdn.flydigi.com/")
            || url.starts_with("http://api-web.cdn.flydigi.com/");
        if !safe_host {
            return Err(
                "Flydigi returned an untrusted firmware download host; refusing the link.".into(),
            );
        }
    }
    let update_available = firmware_version_is_newer(&latest, &current_version);
    Ok(VaderFirmwareUpdateInfo {
        current_version: current_version.clone(),
        latest_version: Some(latest.clone()),
        update_available,
        download_url: url.map(|u| u.replacen("http://", "https://", 1)),
        release_notes: main
            .get("info")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        message: if update_available {
            format!("Flydigi lists Main firmware {latest} for this controller (currently {current_version}).")
        } else {
            format!("Main firmware {current_version} is current according to Flydigi's catalog.")
        },
    })
}

fn firmware_version_is_newer(candidate: &str, current: &str) -> bool {
    fn parse(v: &str) -> Option<Vec<u32>> {
        v.split('.').map(|part| part.parse().ok()).collect()
    }
    let (Some(mut candidate), Some(mut current)) = (parse(candidate), parse(current)) else {
        return false;
    };
    let length = candidate.len().max(current.len());
    candidate.resize(length, 0);
    current.resize(length, 0);
    candidate > current
}

#[tauri::command]
pub async fn bluetooth_ready() -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        get_ble_handler().await?;
        return tauri_plugin_blec::check_permissions(true)
            .await
            .map_err(|error| error.to_string());
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(false)
    }
}

#[tauri::command]
pub async fn scan_and_connect_x20_pro(
    state: State<'_, AppState>,
) -> Result<ControllerStatus, String> {
    #[cfg(target_os = "android")]
    {
        scan_connect_android(state).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = state;
        Err("Controller BLE is available in the Android build only.".into())
    }
}

#[tauri::command]
pub async fn read_controller_status(
    state: State<'_, AppState>,
) -> Result<ControllerStatus, String> {
    #[cfg(target_os = "android")]
    {
        read_status_android(state).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = state;
        Err("Controller BLE is available in the Android build only.".into())
    }
}

#[tauri::command]
pub async fn read_controller_config(
    state: State<'_, AppState>,
) -> Result<ControllerConfig, String> {
    #[cfg(target_os = "android")]
    {
        read_config_android(state).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = state;
        Err("Controller BLE is available in the Android build only.".into())
    }
}

#[tauri::command]
pub async fn apply_controller_config(
    state: State<'_, AppState>,
    config: StudioConfig,
) -> Result<ApplyReport, String> {
    #[cfg(target_os = "android")]
    {
        apply_config_android(state, config).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = state;
        let _ = config;
        Err("Controller BLE is available in the Android build only.".into())
    }
}

#[tauri::command]
pub async fn disconnect_controller(state: State<'_, AppState>) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        crate::commands_android::disconnect_android(state).await
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = state;
        Ok(())
    }
}

#[cfg(target_os = "android")]
pub use crate::commands_android::*;
