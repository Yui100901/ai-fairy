use super::*;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

fn is_left_click(event: &TrayIconEvent) -> bool {
    matches!(
        event,
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        }
    )
}

pub(super) fn install(app: &AppHandle) -> Result {
    let item = |id: &str, title: &str| {
        MenuItem::with_id(app, id, title, true, None::<&str>).map_err(|_| WINDOW_ERROR)
    };
    let open = item("open", "本只设置")?;
    let show = item("show", "唤出精灵")?;
    let recall = item("recall", "找回精灵并解除穿透")?;
    let mute = item("mute", "静音 / 取消静音")?;
    let exit = item("exit", "退出本只")?;
    let menu =
        Menu::with_items(app, &[&open, &show, &recall, &mute, &exit]).map_err(|_| WINDOW_ERROR)?;
    let icon = app.default_window_icon().ok_or(WINDOW_ERROR)?.clone();
    let name = &app.state::<Host>().manifest.program;
    TrayIconBuilder::with_id("solo")
        .icon(icon)
        .tooltip(name)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if !is_left_click(&event) {
                return;
            }
            let app = tray.app_handle().clone();
            tauri::async_runtime::spawn(async move {
                let host = app.state::<Host>();
                let _guard = host.changes.lock().await;
                if windows::action(&app, Action::Show).is_err() {
                    let _ = windows::action(&app, Action::Settings);
                }
            });
        })
        .on_menu_event(|app, event| {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let host = app.state::<Host>();
                let _guard = host.changes.lock().await;
                let result = match event.id().as_ref() {
                    "open" => windows::action(&app, Action::Settings),
                    "show" => windows::action(&app, Action::Show),
                    "recall" => windows::action(&app, Action::Recall),
                    "mute" => {
                        let muted = host.session().prefs().muted;
                        windows::change(&app, Change::Muted(!muted))
                    }
                    "exit" => windows::action(&app, Action::Quit),
                    _ => return,
                };
                if result.is_err() {
                    let _ = windows::action(&app, Action::Settings);
                }
            });
        })
        .build(app)
        .map_err(|_| WINDOW_ERROR)?;
    Ok(())
}
