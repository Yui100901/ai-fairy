#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod desktop;

fn main() {
    tauri::Builder::default()
        .manage(tauri::async_runtime::Mutex::new(()))
        .invoke_handler(tauri::generate_handler![
            desktop::list_visible_pets,
            desktop::set_pet_visible,
        ])
        .on_window_event(desktop::on_window_event)
        .run(tauri::generate_context!())
        .expect("AI Fairy could not start its desktop runtime");
}
