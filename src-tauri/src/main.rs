#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod adapters;
mod broadcast;
mod calendar;
#[path = "calendar/house.rs"]
mod calendar_host;
mod core;
mod credentials;
mod desktop;
mod follow;
mod metrics;
mod packs;
mod private_memory;
mod reminders;
#[cfg(test)]
mod test_paths;
mod tts;
mod voice;

use tauri::Manager;

fn main() {
    adapters::quota::run_statusline_if_requested();
    voice::run_if_requested();
    let builder =
        tauri::Builder::default().plugin(tauri_plugin_single_instance::init(|app, _, _| {
            follow::activate(app)
        }));
    // A display hint only. The voice registry still decides each access.
    #[cfg(target_os = "linux")]
    let builder = builder.append_invoke_initialization_script(
        "\n;Object.defineProperty(window, '__AI_FAIRY_VOICE_CONFIRM_HOLD__', { value: true });\n",
    );
    #[cfg(not(target_os = "linux"))]
    let builder = builder.plugin(
        tauri_plugin_autostart::Builder::new()
            .args(["--autostart"])
            .build(),
    );
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(tauri::async_runtime::Mutex::new(()))
        .manage(ai_fairy::session::Sessions::default())
        .manage(desktop::life::story::Stories::default())
        .manage(core::solo_export::Jobs::default())
        .manage(packs::interaction_kit::Jobs::default())
        .manage(tts::Tts::default())
        .manage(core::chat::Keyring::default())
        .manage(core::chat::context::Previews::default())
        .manage(core::chat::vision::Jobs::default())
        .manage(adapters::Processes::default())
        .manage(broadcast::Broadcast::default())
        .manage(adapters::watch::Watches::default())
        .manage(adapters::work::Work::default())
        .setup(|app| {
            let profiles = core::Profiles::open(app.path().app_config_dir()?.join("v7"));
            let memory = private_memory::Memory::new(app.path().app_local_data_dir()?.join("v7"));
            profiles.sync_private(&memory);
            app.manage(core::affinity::Store::open(
                app.path().app_local_data_dir()?.join("v7"),
                profiles.social_ids().as_ref(),
            ));
            app.state::<adapters::Processes>()
                .set_dsh_enabled(profiles.dsh_enabled());
            app.state::<adapters::Processes>()
                .set_dsh_balance_enabled(profiles.dsh_balance_enabled());
            app.manage(memory);
            app.manage(profiles);
            app.manage(voice::Voice::new(
                app.path().app_local_data_dir()?.join("v7/voice"),
            ));
            voice::observe_window(app.handle());
            let packs = packs::Packs::new(app.path().app_data_dir()?.join("v7"));
            if let Some(ids) = app.state::<core::Profiles>().social_ids() {
                let _ = packs.retain_action_owners(&ids);
            }
            app.manage(packs);
            app.manage(metrics::Hub::open(
                app.path().app_local_data_dir()?.join("v7"),
            ));
            desktop::setup(app.handle());
            calendar::install(
                app.handle(),
                app.path().app_local_data_dir()?.join("v7"),
                None,
            );
            follow::setup(app.handle());
            reminders::install(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            calendar::calendar_open,
            calendar::calendar_edit,
            calendar::calendar_watch,
            calendar::calendar_unwatch,
            calendar::calendar_vote,
            calendar::calendar_claim,
            broadcast::start_broadcast,
            broadcast::broadcast_status,
            broadcast::broadcast_frame,
            broadcast::stop_broadcast,
            voice::voice_status,
            voice::install_voice,
            voice::cancel_voice_install,
            voice::remove_voice,
            voice::begin_voice,
            voice::arm_voice,
            voice::cancel_voice,
            voice::transcribe_voice,
            adapters::work::open_work,
            adapters::work::watch_work,
            adapters::work::unwatch_work,
            adapters::work::close_work,
            adapters::probe_runtime,
            adapters::locations::choose_runtime,
            adapters::bridge::open_pet_chat,
            adapters::bridge::open_official_app,
            adapters::quota::read_quota,
            adapters::quota::quota_sources,
            reminders::quota_listen,
            reminders::quota_presence,
            reminders::quota_dispose,
            reminders::quota_preferences,
            reminders::quota_attach,
            reminders::quota_response,
            adapters::bridge::send_chat,
            adapters::bridge::cancel_chat,
            adapters::bridge::reset_chat,
            metrics::metric_permissions,
            metrics::set_metric_permissions,
            metrics::metric_volumes,
            metrics::metric_devices,
            metrics::watch_metrics,
            metrics::unwatch_metrics,
            follow::get_follow_state,
            follow::set_autostart,
            follow::set_follow_executable,
            follow::set_follow_quiet,
            packs::catalog::shelf::patch::patch_action_rule,
            packs::catalog::shelf::patch::patch_action_binding,
            packs::catalog::shelf::patch::list_action_rules,
            packs::catalog::api::query_action_catalog,
            packs::catalog::api::inspect_action,
            packs::catalog::api::read_action_bindings,
            packs::catalog::api::read_action_library,
            packs::catalog::api::action_library_users,
            packs::catalog::api::action_authors,
            packs::catalog::shelf::author::open_action_document,
            packs::catalog::shelf::author::discard_action_draft,
            packs::catalog::shelf::author::rehearse_action_document,
            packs::catalog::shelf::author::action_media,
            packs::catalog::api::save_action_draft,
            packs::catalog::api::validate_action_library,
            packs::catalog::api::publish_action_library,
            packs::catalog::api::switch_action_library,
            packs::catalog::api::import_action_library,
            packs::catalog::api::export_action_library,
            packs::interaction_kit::begin_interaction_kit,
            packs::interaction_kit::write_interaction_chunk,
            packs::interaction_kit::finish_interaction_kit,
            packs::interaction_kit::cancel_interaction_kit,
            packs::interaction_kit::export_psychology_recipe,
            packs::preview_pack,
            packs::commit_pack,
            packs::cancel_pack,
            packs::list_packs,
            packs::resolve_pack_action,
            packs::read_pack_still,
            packs::read_pack_strip,
            packs::read_pack_media,
            packs::read_pack_model,
            packs::rename_pack,
            packs::export_pack,
            packs::part_review::review_part_export,
            packs::delete_pack,
            packs::lines::list_books,
            packs::lines::load_book,
            packs::lines::save_book,
            packs::lines::delete_book,
            packs::lines::import_book,
            packs::lines::pick_audio,
            packs::lines::read_audio,
            packs::lines::export_audio,
            packs::lines::discard_audio,
            packs::lines::export_book,
            core::get_pet_visual,
            core::shortcut::get_pet_shortcut,
            core::get_profiles,
            core::solo_export::solo_template,
            core::solo_export::select_program_icon,
            core::solo_export::review_program,
            core::solo_export::export_program,
            core::solo_export::cancel_program,
            core::solo_export::reveal_program,
            core::recover_profiles,
            core::roster::edit_roster,
            core::affinity::read_touch_affinity,
            core::affinity::configure_touch_affinity,
            core::affinity::clear_touch_affinity,
            core::update_profile,
            core::update_group,
            core::studio::edit_studio,
            core::studio::snapshot::preflight_solo,
            core::studio::snapshot::review_solo_model,
            core::speech::generate_line_audio,
            core::chat::save_chat,
            core::chat::test_chat,
            core::chat::chat_status,
            core::chat::context::private_profile,
            core::chat::context::edit_private,
            core::chat::context::preview_chat,
            core::chat::sentiment::preview_sentiment,
            core::chat::sentiment::discard_sentiment,
            core::chat::photo::preview_photo,
            core::chat::vision::preview_part_vision,
            core::chat::vision::annotate_parts,
            core::chat::vision::cancel_part_vision,
            core::speech::save_tts,
            core::speech::tts_status,
            core::speech::synthesize_tts,
            core::speech::cancel_tts,
            desktop::life::desktop_life,
            desktop::life::psychology::read_psychology,
            desktop::life::psychology::save_psychology,
            desktop::life::psychology::my_psychology,
            desktop::life::psychology::validate_psychology,
            desktop::life::psychology::read_psychology_presets,
            desktop::life::psychology::save_psychology_presets,
            desktop::life::psychology::read_psychology_state,
            desktop::life::psychology::open_psychology,
            desktop::life::psychology::psychology_activity,
            desktop::life::psychology::report_psychology_fact,
            desktop::life::psychology::acknowledge_psychology,
            desktop::life::psychology::preview_psychology,
            desktop::life::psychology::trial::preview_part_reply,
            desktop::life::voice_preview::preview_voice_expression,
            desktop::life::psychology::clear_psychology_traces,
            desktop::life::replay::simulate_psychology,
            desktop::life::replay::cancel_psychology_simulation,
            desktop::life::rules::preview_action_rules,
            desktop::life::psychology::reset_psychology_growth,
            desktop::life::save_life,
            desktop::life::manage_pair,
            desktop::life::my_life,
            desktop::life::life_control,
            desktop::life::runtime::life_sample,
            desktop::motion::quota::quota_strip_ready,
            desktop::life::runtime::evade,
            desktop::life::runtime::gravity::track_grip,
            desktop::life::runtime::gravity::placement::confirm_pet_drag,
            desktop::life::runtime::gravity::placement::track_pet_drag,
            desktop::life::runtime::gravity::toss_pet,
            desktop::life::runtime::gravity::rehearse_toss,
            desktop::close_mode::house_close_mode,
            desktop::close_mode::set_house_close_mode,
            desktop::quit_fairy,
            desktop::desktop_status,
            desktop::pet_edge,
            desktop::pet_edge_near,
            desktop::pet_control,
            desktop::life::story::story_prepare,
            desktop::life::story::story_begin,
            desktop::life::story::story_poll,
            desktop::recall_pets,
            desktop::show_all_pets,
            desktop::hide_all_pets,
            desktop::resize_pet,
            desktop::place_members,
            desktop::set_pet_hit_map,
            desktop::recheck_pet_hit_map,
            desktop::set_pet_interaction,
            desktop::list_visible_pets,
            desktop::set_pet_visible,
        ])
        .on_page_load(|webview, payload| {
            if webview.label() == "main" {
                if matches!(payload.event(), tauri::webview::PageLoadEvent::Started) {
                    webview.state::<adapters::work::Work>().retire_page();
                }
                webview.state::<packs::interaction_kit::Jobs>().close();
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                if window.label() == "main" {
                    window.state::<adapters::work::Work>().retire_page();
                    window.state::<packs::interaction_kit::Jobs>().close();
                }
                if let Some(hub) = window.try_state::<metrics::Hub>() {
                    hub.remove_window(window.label());
                }
            }
            desktop::on_window_event(window, event);
        })
        .build(tauri::generate_context!())
        .expect("AI Fairy could not start its desktop runtime")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                follow::activate(app);
            }
            if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
                desktop::begin_exit(app);
            }
            if matches!(event, tauri::RunEvent::Exit) {
                #[cfg(all(windows, debug_assertions))]
                desktop::finish_drag_trace(app);
                app.state::<packs::interaction_kit::Jobs>().shutdown();
                calendar::shutdown(app);
                app.state::<metrics::Hub>().shutdown();
                app.state::<broadcast::Broadcast>().shutdown();
                app.state::<ai_fairy::session::Sessions>().shutdown();
                app.state::<adapters::watch::Watches>().clear(None);
                app.state::<adapters::Processes>().shutdown();
                app.state::<adapters::work::Work>().shutdown();
                app.state::<tts::Tts>().shutdown();
                if let Some(voice) = app.try_state::<voice::Voice>() {
                    voice.shutdown();
                }
                if let Some(packs) = app.try_state::<packs::Packs>() {
                    packs.shutdown();
                }
            }
        });
}
