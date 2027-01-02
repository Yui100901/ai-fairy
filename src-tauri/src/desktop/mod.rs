pub(crate) mod close_mode;
mod drag;
mod edge;
mod house;
mod input;
#[cfg(all(windows, debug_assertions))]
pub(crate) use input::trace::finish as finish_drag_trace;
mod layout;
pub(crate) mod life;
mod members;
pub(crate) mod motion;
mod picker;
pub(crate) use picker::picker;
mod platform;
mod registry;
mod surface;
#[cfg(not(target_os = "linux"))]
mod tray;

use crate::core::{PetId, Profiles};
pub(crate) use house::activate_main;
pub(crate) use layout::DisplayWatch;
use platform::Platform;
use registry::{Pet, Registry};
use tauri::{
    async_runtime::Mutex, AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, Window,
    WindowEvent,
};

const MAIN: &str = "main";

// All floating IPC paths, including those in the pack and chat modules,
// derive the owner from the native creation record and recheck liveness.
pub(crate) fn pet_id(window: &WebviewWindow) -> Result<PetId, String> {
    let url = window.url().map_err(|_| "无法验证精灵窗口")?;
    window
        .state::<Registry>()
        .verify(window.label(), &url, |id| {
            window.state::<Profiles>().active_instance(id)
        })
}

pub(crate) fn quota_windows(app: &AppHandle) -> std::collections::BTreeMap<PetId, String> {
    app.state::<Registry>()
        .all()
        .into_iter()
        .filter_map(|pet| {
            let window = app.get_webview_window(&pet.label)?;
            (window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true))
                .then_some((pet.id, pet.label))
        })
        .collect()
}

fn pet_window(window: &WebviewWindow) -> Result<Pet, String> {
    Ok(Pet {
        id: pet_id(window)?,
        label: window.label().to_owned(),
    })
}

pub(crate) fn group_changed(app: &AppHandle, id: PetId) {
    let count = app.state::<Profiles>().group_scales(id.as_str()).len();
    let positions = app.state::<members::Positions>();
    if count == 1 && positions.original(id.as_str()).is_some() {
        if let Some(view) = app
            .state::<Registry>()
            .lookup(id)
            .and_then(|pet| app.get_webview_window(&pet.label))
        {
            let _ = resize(&view, id);
            return;
        }
    }
    // Hidden groups have no WebView to process a profile notification.
    positions.truncate(id.as_str(), count);
}

pub(crate) fn notify_profile(app: &AppHandle, id: PetId) {
    if let Some(pet) = app.state::<Registry>().lookup(id) {
        let _ = app.emit_to(pet.label.as_str(), "profiles-changed", ());
    }
}

fn unregister(app: &AppHandle, label: &str) {
    let owner = app.state::<Registry>().remove(label);
    app.state::<Platform>().remove(label);
    input::clear(app, label);
    if let Some(owner) = owner {
        life::remove(app, owner);
    }
    motion::forget(app, label);
    // A tray may have disappeared after the house was hidden. Do not
    // restore a taskbar-minimized house when the last pet is withdrawn.
    if !has_tray(app) && app.state::<Registry>().all().is_empty() && !exiting(app) {
        if let Some(main) = app.get_webview_window(MAIN) {
            if !main.is_visible().unwrap_or(true) && !main.is_minimized().unwrap_or(true) {
                let _ = main.show();
            }
        }
    }
}

// Called under the desktop gate after a successful profile commit. Disable
// access first. Even a failed OS close cannot keep an old IPC grant alive.
pub(crate) fn reconcile(app: &AppHandle) {
    let pets = app.state::<Profiles>().desktop_pets();
    app.state::<members::Positions>()
        .retain(|id| pets.iter().any(|(p, _)| p.as_str() == id));
    for pet in app.state::<Registry>().all() {
        let view = app.get_webview_window(&pet.label);
        if let Some((_, name)) = pets.iter().find(|(id, _)| *id == pet.id) {
            if let Some(view) = view {
                let next = title(name);
                if view.title().ok().as_deref() != Some(next.as_str()) {
                    let _ = view.set_title(&next);
                    // A change to another pet can add or remove this window's ID badge.
                    let _ = app.emit_to(pet.label.as_str(), "profiles-changed", ());
                }
            }
        } else {
            unregister(app, &pet.label);
            if let Some(view) = view {
                let _ = view.hide();
                let _ = view.destroy();
            }
        }
    }
    #[cfg(not(target_os = "linux"))]
    let _ = tray::refresh(app, &pets);
    life::prune(app);
    crate::follow::rebind(app);
    notify_main(app);
}

fn title(name: &str) -> String {
    format!("AI Fairy · {name}")
}

pub fn setup(app: &AppHandle) {
    app.manage(house::Lifecycle::default());
    close_mode::install(app);
    app.manage(Registry::default());
    app.manage(Platform::startup());
    app.manage(input::Masks::default());
    app.manage(members::Positions::default());
    app.manage(motion::State::default());
    app.manage(motion::quota::Pins::default());
    app.manage(motion::terrain::Sessions::default());
    life::setup(app);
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

#[tauri::command]
pub fn desktop_status(window: WebviewWindow) -> Result<platform::Status, String> {
    if window.label() != MAIN {
        pet_window(&window)?;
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
    Actions,
    Home,
    Recall,
}

// A floating view may reveal the workbench or recover itself. Other
// windows and application exit stay under the workbench and native tray.
#[tauri::command]
pub async fn pet_control(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
    action: PetControl,
) -> Result<(), String> {
    let _guard = changes.lock().await;
    let pet = pet_window(&window)?;
    let app = window.app_handle();
    match action {
        PetControl::Settings => crate::follow::activate(app),
        PetControl::Actions => {
            // Only the live original associated with this window may be targeted.
            // Neither the child window nor a group member supplies an instance ID.
            crate::follow::activate(app);
            window
                .emit_to(MAIN, "open-pet-actions", pet.id)
                .map_err(|_| "无法在小屋打开本只动作设置")?;
        }
        PetControl::Home => {
            motion::interaction(&window, false, false);
            input::interact(&window, false)?;
            motion::home(app, &pet.label);
        }
        PetControl::Recall => {
            edge::reset(&window);
            motion::forget(app, &pet.label);
            input::interact(&window, false)?;
            reset_group(&window, &pet);
            layout::place(&window, &pet, None);
            if platform::compatible(app, window.label()) {
                let _ = window.set_focus();
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn pet_edge_near(window: WebviewWindow, right: bool, expanded: bool) -> Result<bool, String> {
    pet_window(&window)?;
    Ok(edge::near(&window, right, expanded))
}

fn peer(view: WebviewWindow, pet: &Pet) -> members::Peer {
    let id = pet.id.as_str();
    let scales = view.state::<Profiles>().group_scales(id);
    members::Peer {
        view,
        id: id.to_owned(),
        scales,
    }
}

#[tauri::command]
pub async fn pet_edge(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
    request: edge::Request,
) -> Result<edge::Reply, String> {
    let _guard = changes.lock().await;
    pet_window(&window)?;
    let app = window.app_handle();
    if !matches!(request, edge::Request::Read) {
        motion::forget(app, window.label());
    }
    let peers: Vec<_> = app
        .state::<Registry>()
        .all()
        .into_iter()
        .filter(|p| matches!(request, edge::Request::Dock { .. }) && p.label != window.label())
        .filter_map(|p| Some(peer(app.get_webview_window(&p.label)?, &p)))
        .collect();
    edge::apply(&window, request, &peers)
}

#[tauri::command]
pub fn set_pet_hit_map(
    window: WebviewWindow,
    rows: Vec<Vec<u16>>,
    scale: Option<u8>,
    row_counts: Option<Vec<u16>>,
    column_height: Option<u16>,
    bitmap_width: Option<u16>,
) -> Result<(), String> {
    pet_window(&window)?;
    input::set_rows(
        &window,
        rows,
        scale,
        row_counts,
        column_height,
        bitmap_width,
    )
}

// The webview may only request a fresh native sample of its own surface.
// It supplies neither a point nor the desired routing decision.
#[tauri::command]
pub fn recheck_pet_hit_map(window: WebviewWindow) -> Result<(), String> {
    pet_window(&window)?;
    #[cfg(windows)]
    if !platform::compatible(window.app_handle(), window.label()) {
        input::request(&window)?;
    }
    Ok(())
}

#[tauri::command]
pub fn set_pet_interaction(
    window: WebviewWindow,
    active: bool,
    choice: Option<bool>,
    release: Option<motion::release::Fact>,
    focus: Option<bool>,
) -> Result<Option<motion::release::Grant>, String> {
    let pet = pet_window(&window)?;
    let release = release.filter(|r| {
        !active
            && choice.is_none()
            && r.schema == 1
            && motion::release::gripped(&window, r.revision)
            && window
                .state::<Profiles>()
                .social_identity(pet.id)
                .is_some_and(|(revision, _, single)| single && revision == r.revision)
    });
    // Allow keyboard focus during choices without stealing it from the active
    // application, and explicitly focus when the user opens the context menu.
    if let Some(choosing) = choice {
        if !platform::compatible(window.app_handle(), window.label()) {
            let _ = window.set_focusable(choosing);
        }
        if choosing && focus == Some(true) {
            let _ = window.set_focus();
        }
    }
    motion::interaction(&window, active, release.is_some());
    input::interact(&window, active)?;
    Ok(release.and_then(|r| motion::release::prepare(&window, r.revision, r.velocity)))
}

fn reset_group(view: &WebviewWindow, pet: &Pet) {
    let state = view.state::<members::Positions>();
    if state.original(pet.id.as_str()).is_some() {
        state.truncate(pet.id.as_str(), 0);
        let _ = surface::resize(view, layout::size(view.app_handle(), pet));
    }
}

#[tauri::command]
pub async fn place_members(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
    drag: Option<members::Drag>,
) -> Result<Option<members::Projection>, String> {
    let _guard = changes.lock().await;
    let id = pet_id(&window)?;
    let scales = window.state::<Profiles>().group_scales(id.as_str());
    if scales.len() < 2 || platform::compatible(window.app_handle(), window.label()) {
        return Err("当前窗口不支持分身定位".into());
    }
    members::place(&window, id.as_str(), &scales, drag).await
}

fn resize(window: &WebviewWindow, id: PetId) -> Result<(), String> {
    let pet = Pet {
        id,
        label: window.label().to_owned(),
    };
    motion::cancel(window.app_handle(), &pet.label);
    let scales = window.state::<Profiles>().group_scales(id.as_str());
    if !platform::compatible(window.app_handle(), window.label())
        && (scales.len() > 1
            || window
                .state::<members::Positions>()
                .original(id.as_str())
                .is_some())
    {
        return members::update(window, id.as_str(), &scales, None).map(|_| ());
    }
    surface::resize(window, layout::size(window.app_handle(), &pet)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn resize_pet(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
) -> Result<(), String> {
    let _guard = changes.lock().await;
    resize(&window, pet_id(&window)?)
}

fn build_pet(app: &AppHandle, pet: &Pet, name: &str, compat: bool) -> tauri::Result<WebviewWindow> {
    let mode = if compat { "&compat=1" } else { "" };
    let url = WebviewUrl::App(format!("/?pet={}{mode}", pet.id.as_str()).into());
    let size = layout::size(app, pet);
    surface::floating(app, &pet.label, url, &title(name), size, compat).build()
}

fn open_pet(app: &AppHandle, id: PetId, name: &str, compat: bool) -> Result<(), String> {
    let pet = app.state::<Registry>().reserve(id)?;
    if compat {
        app.state::<Platform>().fallback(&pet.label);
    }
    let compatible = platform::compatible(app, &pet.label);
    let window = match build_pet(app, &pet, name, compatible) {
        Ok(view) => view,
        Err(_) => {
            unregister(app, &pet.label);
            // A failed native creation can still send a late destroyed event.
            // The compatibility retry always has a distinct opening label.
            if let Some(view) = app.get_webview_window(&pet.label) {
                let _ = view.destroy();
            }
            return if compatible {
                Err("无法创建精灵窗口，请重试".into())
            } else {
                open_pet(app, id, name, true)
            };
        }
    };
    let saved = app.state::<Profiles>().position(pet.id.as_str());
    layout::place(&window, &pet, saved.as_ref());
    let show = || {
        // Queue GTK's input region before mapping the transparent window.
        // Read the latest frame on the UI thread in case it arrived during setup.
        #[cfg(target_os = "linux")]
        input::shape(&window, true)?;
        window.show().map_err(|e| e.to_string())
    };
    if !app.state::<Profiles>().active_instance(id)
        || app.state::<Registry>().owner(&pet.label) != Some(id)
        || show().is_err()
    {
        unregister(app, &pet.label);
        let _ = window.destroy();
        return Err("无法显示精灵窗口，请重新召唤".into());
    }
    layout::watch(&window, pet);
    #[cfg(not(target_os = "linux"))]
    if !compatible {
        input::watch(&window, |w| {
            w.state::<Registry>().owner(w.label()).is_some()
        });
    }
    Ok(())
}

fn show_pet(app: &AppHandle, id: PetId, name: &str, visible: bool) -> Result<(), String> {
    if let Some(pet) = app.state::<Registry>().lookup(id) {
        if let Some(view) = app.get_webview_window(&pet.label) {
            if visible {
                return view.show().map_err(|_| "无法显示精灵窗口".into());
            }
            layout::remember(&view, &pet);
            view.destroy().map_err(|_| "无法收回精灵窗口")?;
        }
        // A delayed Destroyed event must not remove the replacement window.
        unregister(app, &pet.label);
    }
    if visible {
        open_pet(app, id, name, false)?;
    }
    Ok(())
}

// The caller holds the desktop change mutex. Automatic changes must not
// overwrite the user's last explicit show/hide choice.
pub fn apply_visibility(app: &AppHandle, id: &str, visible: bool) -> Result<(), String> {
    let (id, name) = app
        .state::<Profiles>()
        .desktop_pets()
        .into_iter()
        .find(|(key, _)| key.as_str() == id)
        .ok_or("精灵未启用或已删除")?;
    show_pet(app, id, &name, visible)?;
    notify_main(app);
    Ok(())
}

// Always visit every group, even when an individual OS operation fails.
fn show_all(app: &AppHandle, visible: bool) -> Result<(), String> {
    let mut failed = Vec::new();
    for (id, name) in app.state::<Profiles>().desktop_pets() {
        if show_pet(app, id, &name, visible).is_err() {
            failed.push(id);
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
pub async fn show_all_pets(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
) -> Result<(), String> {
    if window.label() != MAIN {
        return Err("仅主窗口可以召唤所有精灵".into());
    }
    let _guard = changes.lock().await;
    show_all(window.app_handle(), true)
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
    pets: &[Pet],
    lookup: impl Fn(&str) -> Option<W>,
    visible: impl Fn(&W) -> tauri::Result<bool>,
    mut move_one: impl FnMut(usize, &W) -> tauri::Result<()>,
) -> tauri::Result<()> {
    let mut result = Ok(());
    for (slot, pet) in pets.iter().enumerate() {
        let Some(view) = lookup(&pet.label) else {
            continue;
        };
        let moved =
            visible(&view).and_then(|shown| if shown { move_one(slot, &view) } else { Ok(()) });
        result = result.and(moved);
    }
    result
}

fn recall(app: &AppHandle) -> tauri::Result<()> {
    let pets = app.state::<Registry>().all();
    for pet in &pets {
        if let Some(view) = app
            .get_webview_window(&pet.label)
            .filter(|w| w.is_visible().unwrap_or(false) || w.is_minimized().unwrap_or(false))
        {
            reset_group(&view, pet);
        }
    }
    let layout = layout::Layout::capture(app, &pets);
    let result = recall_visible(
        &pets,
        |label| app.get_webview_window(label),
        |view| Ok(view.is_visible()? || view.is_minimized().unwrap_or(false)),
        |slot, view| {
            edge::reset(view);
            motion::forget(app, view.label());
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

#[tauri::command]
pub(crate) async fn quit_fairy(window: WebviewWindow) -> Result<(), String> {
    if window.label() != MAIN {
        return Err("请从小屋完全退出".into());
    }
    quit(window.app_handle());
    Ok(())
}

// Native application quit (including session termination) must never be
// converted to a tray request. We never prevent RunEvent::ExitRequested.
pub(crate) fn begin_exit(app: &AppHandle) {
    if let Some(house) = app.try_state::<house::Lifecycle>() {
        house.begin_exit();
    }
}

fn exiting(app: &AppHandle) -> bool {
    app.try_state::<house::Lifecycle>()
        .is_some_and(|house| house.exiting())
        || house::ending_session()
}

// Flush the final drag/recall even if the user quits before the debounce fires.
fn quit(app: &AppHandle) {
    begin_exit(app);
    for pet in app.state::<Registry>().all() {
        if let Some(view) = app.get_webview_window(&pet.label) {
            layout::remember(&view, &pet);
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

fn may_change(caller: Option<PetId>, target: &str, visible: bool) -> bool {
    caller.is_none_or(|id| !visible && id.as_str() == target)
}

// WebView2 cannot create another WebView inside a synchronous IPC handler.
// Check the caller after waiting for the gate. A view could have been closed
// while another request was changing the set of windows.
#[tauri::command]
pub async fn set_pet_visible(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
    pet_id: String,
    visible: bool,
) -> Result<(), String> {
    let _guard = changes.lock().await;
    let owner = (window.label() != MAIN)
        .then(|| self::pet_id(&window))
        .transpose()?;
    if !may_change(owner, &pet_id, visible) {
        return Err("只能从主窗口打开精灵，或由精灵关闭自己".into());
    }
    let app = window.app_handle();
    apply_visibility(app, &pet_id, visible)?;
    crate::follow::manual(app, &pet_id, visible);
    Ok(())
}

#[tauri::command]
pub async fn list_visible_pets(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
) -> Result<Vec<PetId>, String> {
    if window.label() != MAIN {
        return Err("仅主窗口可以查看所有精灵".into());
    }
    let _guard = changes.lock().await;
    let app = window.app_handle();
    let registry = app.state::<Registry>();
    Ok(app
        .state::<Profiles>()
        .desktop_pets()
        .into_iter()
        .filter_map(|(id, _)| {
            let pet = registry.lookup(id)?;
            let view = app.get_webview_window(&pet.label)?;
            view.is_visible().unwrap_or(false).then_some(id)
        })
        .collect())
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    let app = window.app_handle();
    let Some(registry) = app.try_state::<Registry>() else {
        return;
    };
    #[cfg(target_os = "linux")]
    if window.label() == MAIN && matches!(event, WindowEvent::Focused(true)) {
        // The compositor may have restored it via the task switcher already.
        app.state::<house::Lifecycle>().take_remap();
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        if house::intercept(window.label(), close_mode::current(app), exiting(app)) {
            api.prevent_close();
            let notice = house::dismiss(
                has_tray(app),
                || house::hide_main(window),
                || {
                    let minimized = window.minimize().is_ok();
                    #[cfg(target_os = "linux")]
                    if minimized {
                        app.state::<house::Lifecycle>()
                            .minimized(app.state::<Platform>().mode);
                    }
                    minimized
                },
                || crate::follow::activate(app),
            );
            if let Some(reason) = notice {
                let _ = app.emit_to(MAIN, "house-close-notice", reason);
            }
            return;
        }
        if let Some(id) = registry.owner(window.label()) {
            // Title-bar close bypasses show_pet. Flush the last drag first.
            if let Some(view) = app.get_webview_window(window.label()) {
                let pet = Pet {
                    id,
                    label: window.label().to_owned(),
                };
                layout::remember(&view, &pet);
            }
            crate::follow::manual(app, id.as_str(), false);
        }
    }
    if matches!(event, WindowEvent::Destroyed) {
        if window.label() == MAIN {
            quit(app);
        } else if registry.owner(window.label()).is_some() {
            unregister(app, window.label());
            notify_main(app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair() -> [Pet; 2] {
        let registry = Registry::default();
        [4, 5].map(|n| {
            registry
                .reserve(PetId::parse(&format!("pet-{n:032x}")).unwrap())
                .unwrap()
        })
    }

    #[test]
    fn only_primary_window_can_choose_other_pets_or_summon() {
        let [a, b] = pair();
        assert!(may_change(None, b.id.as_str(), true));
        assert!(may_change(None, a.id.as_str(), false));
        assert!(may_change(Some(a.id), a.id.as_str(), false));
        assert!(!may_change(Some(a.id), a.id.as_str(), true));
        assert!(!may_change(Some(a.id), b.id.as_str(), false));
        assert!(!may_change(Some(b.id), "missing", false));
    }

    #[test]
    fn pet_controls_accept_only_fixed_local_actions() {
        for action in ["settings", "actions", "recall", "home"] {
            assert!(serde_json::from_value::<PetControl>(action.into()).is_ok());
        }
        for action in ["open", "hide", "quit", "pet-codex", "main", ""] {
            assert!(serde_json::from_value::<PetControl>(action.into()).is_err());
        }
    }

    #[test]
    fn a09_repeated_recall_skips_both_hidden_and_destroyed_windows() {
        let pets = pair();
        let mut moved = Vec::new();
        for first in [None, Some(false), None] {
            recall_visible(
                &pets,
                |label| {
                    if label == pets[0].label {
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
        assert_eq!(moved, [1, 1, 1]);
    }

    #[test]
    fn a09_a_disappearing_first_pet_does_not_block_the_second() {
        let mut moved = Vec::new();
        let result = recall_visible(
            &pair(),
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
        assert_eq!(moved, [0, 1]);
    }
}
