#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adapters;
mod core;
mod desktop;

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .manage(tauri::async_runtime::Mutex::new(()))
        .setup(|app| {
            app.manage(core::Profiles::open(app.path().app_config_dir()?));
            desktop::setup(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            adapters::probe_runtime,
            core::get_pet_visual,
            core::get_profiles,
            core::recover_profiles,
            core::update_profile,
            desktop::recall_pets,
            desktop::resize_pet,
            desktop::set_pet_hit_map,
            desktop::set_pet_interaction,
            desktop::list_visible_pets,
            desktop::set_pet_visible,
        ])
        .on_window_event(desktop::on_window_event)
        .run(tauri::generate_context!())
        .expect("AI Fairy could not start its desktop runtime");
}
