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
