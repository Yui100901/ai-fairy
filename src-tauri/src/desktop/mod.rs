mod input;
mod layout;
mod platform;
#[cfg(not(target_os = "linux"))]
mod tray;

use crate::core::Profiles;
pub(crate) use layout::{restore_main, DisplayWatch};
use platform::Platform;
use tauri::{
    async_runtime::Mutex, AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};

const MAIN: &str = "main";
// Routing and native labels come from the same allowlist. Never accept a URL,
// native window label or filesystem path from a webview.
struct Pet {
    id: &'static str,
    label: &'static str,
    title: &'static str,
}

const PETS: &[Pet] = &[
    Pet {
        id: "codex",
        label: "pet-codex",
        title: "AI Fairy · 小白",
    },
    Pet {
        id: "antigravity",
        label: "pet-antigravity",
        title: "AI Fairy · 星星",
    },
    Pet {
        id: "dsh",
        label: "pet-dsh",
        title: "AI Fairy · 小鲸",
    },
];

fn resolve_pet(caller: &str, pet_id: &str, visible: bool) -> Result<(usize, &'static Pet), String> {
    let (slot, pet) = PETS
        .iter()
        .enumerate()
        .find(|(_, pet)| pet.id == pet_id)
        .ok_or("未知精灵")?;
    if caller != MAIN && (caller != pet.label || visible) {
        return Err("只能从主窗口打开精灵，或由精灵关闭自己".into());
    }
    Ok((slot, pet))
}

pub fn setup(app: &AppHandle) {
    app.manage(Platform::startup());
    app.manage(input::Masks::default());
    // Tray availability must never determine whether the app can start or quit.
    #[cfg(not(target_os = "linux"))]
    if tray::install(app).is_err() {
        eprintln!("系统托盘不可用，请通过主窗口管理精灵。");
    }
}

pub fn has_tray(app: &AppHandle) -> bool {
    #[cfg(not(target_os = "linux"))]
    {
        app.tray_by_id("fairy").is_some()
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        false
    }
}

fn pet_window(label: &str) -> Result<&'static Pet, String> {
    PETS.iter()
        .find(|pet| pet.label == label)
        .ok_or_else(|| "需要精灵窗口".into())
}

#[tauri::command]
pub fn desktop_status(window: WebviewWindow) -> Result<platform::Status, String> {
    if window.label() != MAIN {
        pet_window(window.label())?;
    }
    let app = window.app_handle();
    Ok(app
        .state::<Platform>()
        .status(window.label(), has_tray(app)))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PetControl {
    Settings,
    Recall,
    Quit,
}

// Expose only the same local operations as the tray, never an arbitrary
// window label, process command or access to the workbench's stored data.
#[tauri::command]
pub async fn pet_control(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
    action: PetControl,
) -> Result<(), String> {
    pet_window(window.label())?;
    let app = window.app_handle();
    let _guard = changes.lock().await;
    match action {
        PetControl::Settings => crate::follow::activate(app),
        PetControl::Recall => recall(app).map_err(|_| "未能找回所有精灵")?,
        PetControl::Quit => quit(app),
    }
    Ok(())
}

#[tauri::command]
pub fn set_pet_hit_map(window: WebviewWindow, rows: Vec<Vec<u16>>) -> Result<(), String> {
    pet_window(window.label())?;
    input::set_rows(&window, rows)
}

#[tauri::command]
pub fn set_pet_interaction(window: WebviewWindow, active: bool) -> Result<(), String> {
    pet_window(window.label())?;
    input::interact(&window, active)
}

#[tauri::command]
pub async fn resize_pet(window: WebviewWindow) -> Result<(), String> {
    let pet = pet_window(window.label())?;
    window
        .set_size(layout::size(window.app_handle(), pet))
        .map_err(|e| e.to_string())
}

fn build_pet(app: &AppHandle, pet: &Pet, compat: bool) -> tauri::Result<WebviewWindow> {
    let mode = if compat { "&compat=1" } else { "" };
    let url = WebviewUrl::App(format!("/?pet={}{mode}", pet.id).into());
    let size = layout::size(app, pet);
    WebviewWindowBuilder::new(app, pet.label, url)
        .title(pet.title)
        .inner_size(size.width, size.height)
        .decorations(compat)
        .transparent(!compat)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(!compat)
        .always_on_top(!compat)
        .visible_on_all_workspaces(cfg!(target_os = "macos") && !compat)
        .accept_first_mouse(true)
        .focused(false)
        .focusable(compat)
        .visible(false)
        .build()
}

fn open_pet(app: &AppHandle, slot: usize, pet: &Pet) -> tauri::Result<()> {
    let compatible = platform::compatible(app, pet.label);
    let window = match build_pet(app, pet, compatible) {
        Err(_) if !compatible && app.get_webview_window(pet.label).is_none() => {
            app.state::<Platform>().fallback(pet.label);
            build_pet(app, pet, true)?
        }
        result => result?,
    };
    // Positioning is best effort. A compositor can choose its own location.
    if let Some(layout) = layout::Layout::capture(app) {
        let saved = app.state::<Profiles>().position(pet.id);
        let _ = window.set_position(layout.destination(slot, saved.as_ref()));
    }
    if let Err(error) = window.show() {
        let _ = window.destroy();
        return Err(error);
    }
    layout::watch(&window, slot);
    #[cfg(not(target_os = "linux"))]
    if !platform::compatible(app, pet.label) {
        input::watch(&window);
    }
    Ok(())
}

fn show_pet(app: &AppHandle, slot: usize, pet: &Pet, visible: bool) -> tauri::Result<()> {
    if visible && pet.id == "dsh" && !app.state::<crate::core::Profiles>().dsh_enabled() {
        return Ok(());
    }
    match (app.get_webview_window(pet.label), visible) {
        (None, true) => open_pet(app, slot, pet),
        (Some(view), true) => view.show(),
        (Some(view), false) => {
            layout::remember(&view, pet);
            view.destroy()
        }
        (None, false) => Ok(()),
    }
}

// The caller holds the desktop change mutex. Automatic changes must not
// overwrite the user's last explicit show/hide choice.
pub fn apply_visibility(app: &AppHandle, id: &str, visible: bool) -> Result<(), String> {
    let (slot, pet) = resolve_pet(MAIN, id, visible)?;
    show_pet(app, slot, pet, visible).map_err(|e| e.to_string())?;
    notify_main(app);
    Ok(())
}

// Workbench and tray use the same explicit visibility policy. Always try
// every group even if a native window has disappeared during the operation.
fn show_all(app: &AppHandle, visible: bool) -> Result<(), String> {
    let mut failed = Vec::new();
    for (slot, pet) in PETS.iter().enumerate() {
        if show_pet(app, slot, pet, visible).is_err() {
            failed.push(pet.id);
        }
    }
    crate::follow::tray_all(app, visible, &failed);
    notify_main(app);
    if failed.is_empty() {
        Ok(())
    } else {
        Err("有精灵窗口未能切换，请重试。".into())
    }
}

#[tauri::command]
pub async fn hide_all_pets(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
) -> Result<(), String> {
    if window.label() != MAIN {
        return Err("仅主窗口可以收回所有精灵".into());
    }
    let _guard = changes.lock().await;
    show_all(window.app_handle(), false)
}

// Rearrange existing, visible windows only. A window disappearing halfway
// through a recall must not strand the other pet off screen.
fn recall_visible<W>(
    lookup: impl Fn(&str) -> Option<W>,
    visible: impl Fn(&W) -> tauri::Result<bool>,
    mut move_one: impl FnMut(usize, &W) -> tauri::Result<()>,
) -> tauri::Result<()> {
    let mut result = Ok(());
    for (slot, pet) in PETS.iter().enumerate() {
        let Some(view) = lookup(pet.label) else {
            continue;
        };
        let moved =
            visible(&view).and_then(|shown| if shown { move_one(slot, &view) } else { Ok(()) });
        result = result.and(moved);
    }
    result
}

fn recall(app: &AppHandle) -> tauri::Result<()> {
    let layout = layout::Layout::capture(app);
    let result = recall_visible(
        |label| app.get_webview_window(label),
        |view| Ok(view.is_visible()? || view.is_minimized().unwrap_or(false)),
        |slot, view| {
            let interaction = input::interact(view, false).map_err(std::io::Error::other);
            if view.is_minimized().unwrap_or(false) {
                view.unminimize()?;
            }
            if let Some(layout) = &layout {
                view.set_position(layout.destination(slot, None))?;
            } else if !platform::compatible(app, view.label()) {
                return Err(std::io::Error::other("未取得工作区，请稍后重试").into());
            }
            if platform::compatible(app, view.label()) {
                view.show()?;
                // Wayland grants placement and activation at compositor discretion.
                let _ = view.set_focus();
            }
            interaction?;
            Ok(())
        },
    );
    notify_main(app);
    result
}

// Flush the final drag/recall even if the user quits before the debounce fires.
fn quit(app: &AppHandle) {
    for pet in PETS {
        if let Some(view) = app.get_webview_window(pet.label) {
            layout::remember(&view, pet);
        }
    }
    app.exit(0);
}

#[tauri::command]
pub async fn recall_pets(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
) -> Result<(), String> {
    if window.label() != MAIN {
        return Err("仅主窗口可同时找回精灵".into());
    }
    let _guard = changes.lock().await;
    recall(window.app_handle()).map_err(|e| e.to_string())
}

fn notify_main(app: &AppHandle) {
    // A closed workbench has no listeners. Window changes remain committed.
    let _ = app.emit_to(MAIN, "pets-changed", ());
}

// WebView2 cannot create another WebView inside a synchronous IPC handler.
// Serialize open/close operations so rapid clicks cannot create duplicates.
#[tauri::command]
pub async fn set_pet_visible(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
    pet_id: String,
    visible: bool,
) -> Result<(), String> {
    resolve_pet(window.label(), &pet_id, visible)?;
    let _guard = changes.lock().await;
    let app = window.app_handle();
    apply_visibility(app, &pet_id, visible)?;
    crate::follow::manual(app, &pet_id, visible);
    Ok(())
}

#[tauri::command]
pub async fn list_visible_pets(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
) -> Result<Vec<&'static str>, String> {
    if window.label() != MAIN {
        return Err("仅主窗口可以查看所有精灵".into());
    }
    let _guard = changes.lock().await;
    Ok(PETS
        .iter()
        .filter_map(|pet| {
            let view = window.app_handle().get_webview_window(pet.label)?;
            view.is_visible().unwrap_or(false).then_some(pet.id)
        })
        .collect())
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if matches!(event, WindowEvent::CloseRequested { .. }) {
        if let Ok(pet) = pet_window(window.label()) {
            // A title-bar close bypasses show_pet() and can arrive before a
            // final move has reached the debounced position writer.
            if let Some(view) = window.app_handle().get_webview_window(pet.label) {
                layout::remember(&view, pet);
            }
            crate::follow::manual(window.app_handle(), pet.id, false);
        }
    }
    if matches!(event, WindowEvent::Destroyed) {
        if window.label() == MAIN {
            // Keep the same explicit quit path with or without a tray.
            quit(window.app_handle());
        } else if PETS.iter().any(|pet| pet.label == window.label()) {
            input::clear(window.app_handle(), window.label());
            notify_main(window.app_handle());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_workbench_can_open_pets_and_a_pet_can_only_close_itself() {
        for pet in PETS {
            assert!(resolve_pet(MAIN, pet.id, true).is_ok());
            assert!(resolve_pet(MAIN, pet.id, false).is_ok());
            assert!(resolve_pet(pet.label, pet.id, false).is_ok());
            assert!(resolve_pet(pet.label, pet.id, true).is_err());
        }
        assert!(resolve_pet("pet-codex", "antigravity", false).is_err());
        assert!(resolve_pet(MAIN, "main", false).is_err());
        assert!(resolve_pet(MAIN, "codex&pet=antigravity", true).is_err());
    }

    #[test]
    fn pet_controls_accept_only_fixed_local_actions() {
        for action in ["settings", "recall", "quit"] {
            assert!(serde_json::from_value::<PetControl>(action.into()).is_ok());
        }
        for action in ["open", "hide", "pet-codex", "main", ""] {
            assert!(serde_json::from_value::<PetControl>(action.into()).is_err());
        }
    }

    #[test]
    fn only_pet_windows_have_native_hit_controls() {
        assert!(pet_window(MAIN).is_err());
        assert!(pet_window("pet-codex").is_ok());
        assert!(pet_window("unknown").is_err());
    }

    #[test]
    fn a09_repeated_recall_skips_both_hidden_and_destroyed_windows() {
        let mut moved = Vec::new();
        for first in [None, Some(false), None] {
            recall_visible(
                |label| {
                    if label == PETS[0].label {
                        first
                    } else {
                        Some(true)
                    }
                },
                |&visible| Ok(visible),
                |slot, _| {
                    moved.push(slot);
                    Ok(())
                },
            )
            .unwrap();
        }
        assert_eq!(moved, [1, 2, 1, 2, 1, 2]);
    }

    #[test]
    fn a09_a_disappearing_first_pet_does_not_block_the_second() {
        let mut moved = Vec::new();
        let result = recall_visible(
            |_| Some(()),
            |_| Ok(true),
            |slot, _| {
                moved.push(slot);
                if slot == 0 {
                    return Err(std::io::Error::other("closed").into());
                }
                Ok(())
            },
        );
        assert!(result.is_err());
        assert_eq!(moved, [0, 1, 2]);
    }
}
