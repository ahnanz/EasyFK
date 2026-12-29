#[cfg(target_os = "android")]
mod ble_transport;
mod commands;
#[cfg(target_os = "android")]
mod commands_android;
mod screen_usb;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(tauri_plugin_blec::init())
        .plugin(tauri_plugin_serialplugin::init());

    builder
        .manage(commands::AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::bluetooth_ready,
            commands::scan_and_connect_x20_pro,
            commands::read_controller_status,
            commands::disconnect_controller,
            commands::read_controller_config,
            commands::apply_controller_config,
            commands::check_vader5_firmware_update,
            commands::build_vader_legacy_info_query,
            commands::build_vader_gpa6_info_query,
            commands::parse_vader_identity,
            screen_usb::list_screen_usb_devices,
            screen_usb::upload_x20_screen
        ])
        .run(tauri::generate_context!())
        .expect("error while running EasyFK");
}
