#[cfg(any(test, feature = "solo-host"))]
#[allow(dead_code)]
pub(crate) mod companion;
mod install;
mod policy;
mod presence;
#[cfg(test)]
mod tests;
#[cfg(target_os = "linux")]
pub(crate) mod xdg;

use crate::{
    core::{Mode, PetId, Profiles, Provider},
    desktop,
};
use install::Installs;
use policy::Policy;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{async_runtime, AppHandle, Emitter, Manager, WebviewWindow};
#[cfg(not(target_os = "linux"))]
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Notify;

type Binding = (PetId, Mode, Provider);
type Presence = BTreeMap<&'static str, bool>;

#[derive(Default)]
struct Service {
    state: Mutex<State>,
    wake: Notify,
}

#[derive(Default)]
struct State {
    policy: Policy,
    installs: Installs,
    quiet: bool,
    running: Presence,
    fullscreen: bool,
}

impl Service {
    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }
}

#[derive(Serialize)]
pub struct Snapshot {
    custom: Presence,
    quiet: bool,
    autostart: Option<bool>,
    running: Presence,
    fullscreen: bool,
}

fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只有主窗口可以管理跟随设置".into());
    }
    Ok(())
}

// Surface only the effective mute bit to pets. Presence stays in the workbench.
pub(crate) fn muted(app: &AppHandle) -> bool {
    app.try_state::<Service>().is_none_or(|service| {
        let state = service.lock();
        state.quiet || state.fullscreen
    })
}

fn snapshot(app: &AppHandle) -> Snapshot {
    #[cfg(target_os = "linux")]
    let autostart = xdg::house(app).and_then(|entry| entry.is_enabled().ok());
    #[cfg(not(target_os = "linux"))]
    let autostart = app.autolaunch().is_enabled().ok();
    let service = app.state::<Service>();
    let state = service.lock();
    Snapshot {
        custom: state.installs.flags(),
        quiet: state.quiet,
        autostart,
        running: state.running.clone(),
        fullscreen: state.fullscreen,
    }
}

#[tauri::command]
pub async fn get_follow_state(window: WebviewWindow) -> Result<Snapshot, String> {
    main_only(&window)?;
    Ok(snapshot(window.app_handle()))
}

#[tauri::command]
pub async fn set_autostart(window: WebviewWindow, enabled: bool) -> Result<Snapshot, String> {
    main_only(&window)?;
    let app = window.app_handle();
    #[cfg(target_os = "linux")]
    let launch = xdg::house(app).ok_or("无法确定登录启动目录或程序位置")?;
    #[cfg(not(target_os = "linux"))]
    let launch = app.autolaunch();
    (if enabled {
        launch.enable()
    } else {
        launch.disable()
    })
    .map_err(|_| "无法更改登录启动，请检查系统权限")?;
    let state = snapshot(app);
    if state.autostart != Some(enabled) {
        return Err("系统尚未确认登录启动状态".into());
    }
    Ok(state)
}

// Session mute is independent of presence and microphone state. The desktop
// change mutex serializes the two writers (tray and workbench).
pub(crate) fn change_quiet(app: &AppHandle, enabled: Option<bool>) {
    let Some(service) = app.try_state::<Service>() else {
        return;
    };
    {
        let mut state = service.lock();
        state.quiet = enabled.unwrap_or(!state.quiet);
    }
    #[cfg(not(target_os = "linux"))]
    if let Some(item) = app.try_state::<tauri::menu::CheckMenuItem<tauri::Wry>>() {
        let quiet = service.lock().quiet;
        let _ = item.set_checked(quiet);
    }
    let _ = app.emit("desktop-life-changed", ());
    // A workbench change already returns the snapshot to its caller.
    if enabled.is_none() {
        let _ = app.emit_to("main", "follow-changed", ());
    }
}

#[tauri::command]
pub async fn set_follow_quiet(window: WebviewWindow, enabled: bool) -> Result<Snapshot, String> {
    main_only(&window)?;
    let app = window.app_handle();
    let gate = app.state::<async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    change_quiet(app, Some(enabled));
    Ok(snapshot(app))
}

#[tauri::command]
pub(crate) async fn set_follow_executable(
    window: WebviewWindow,
    app_id: Provider,
    clear: bool,
) -> Result<Snapshot, String> {
    main_only(&window)?;
    let app = window.app_handle().clone();
    if app_id == Provider::Unbound {
        return Err("请先选择跟随程序".into());
    }
    // A file dialog must not hold the window mutation gate or halt polling.
    let chosen = if clear {
        None
    } else {
        let result = async_runtime::spawn_blocking(move || {
            let picker = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("选择桌面应用主程序");
            #[cfg(windows)]
            let picker = picker.add_filter("应用程序", &["exe"]);
            #[cfg(target_os = "macos")]
            let picker = picker.add_filter("应用程序", &["app"]);
            picker.blocking_pick_file()
        })
        .await
        .map_err(|_| "无法打开程序选择器")?;
        let Some(file) = result else {
            return Ok(snapshot(&app));
        };
        Some(file.into_path().map_err(|_| "请选择本机应用")?)
    };
    let gate = app.state::<async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let service = app.state::<Service>();
    let mut next = service.lock().installs.clone();
    let dir = app
        .path()
        .app_local_data_dir()
        .map(|dir| dir.join("v7"))
        .map_err(|_| "配置目录不可用")?;
    let next = async_runtime::spawn_blocking(move || -> Result<Installs, String> {
        next.update(app_id, chosen.as_deref())?;
        next.save(&dir)?;
        Ok(next)
    })
    .await
    .map_err(|_| "无法核对桌面应用")??;
    {
        let mut state = service.lock();
        state.installs = next;
        state.running.remove(app_id.as_str());
    }
    service.wake.notify_one();
    let _ = app.emit_to("main", "follow-changed", ());
    Ok(snapshot(&app))
}

pub fn refresh(app: &AppHandle) {
    if let Some(service) = app.try_state::<Service>() {
        service.wake.notify_one();
    }
}

// Drop disabled pets immediately, even if they are re-enabled before the
// background presence scan finishes.
pub(crate) fn rebind(app: &AppHandle) {
    if let Some(service) = app.try_state::<Service>() {
        let bindings = app.state::<Profiles>().bindings();
        service.lock().policy.bind(&bindings);
        service.wake.notify_one();
    }
}

pub fn manual(app: &AppHandle, id: &str, visible: bool) {
    if let Some(service) = app.try_state::<Service>() {
        // A newly enabled pet may be summoned before the first process sample.
        let bindings = app.state::<Profiles>().bindings();
        let mut state = service.lock();
        state.policy.bind(&bindings);
        state.policy.manual(id, visible);
        service.wake.notify_one();
    }
}

pub fn tray_all(app: &AppHandle, visible: bool, failed: &[PetId]) {
    if let Some(service) = app.try_state::<Service>() {
        let bindings = app.state::<Profiles>().bindings();
        let mut state = service.lock();
        state.policy.bind(&bindings);
        state.policy.tray_all(visible);
        for id in failed {
            state.policy.applied(id.as_str(), !visible);
        }
        service.wake.notify_one();
    }
}

pub fn activate(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        desktop::restore_main(&main);
        let _ = main.set_focus();
    }
    refresh(app);
}

async fn poll(app: &AppHandle) -> Option<Instant> {
    let service = app.state::<Service>();
    let bindings = app.state::<Profiles>().bindings();
    let installs = service.lock().installs.clone();
    let Ok((sampled, installs, running, fullscreen)) = async_runtime::spawn_blocking(move || {
        let running = presence::scan(&bindings, &installs);
        (bindings, installs, running, presence::fullscreen())
    })
    .await
    else {
        return None;
    };

    // Reuse the desktop's serialization gate for all creates/destroys. Never
    // hold the policy mutex while calling into a WebView or issuing events.
    let gate = app.state::<async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    if sampled != app.state::<Profiles>().bindings() || installs != service.lock().installs {
        service.wake.notify_one();
        return None;
    }
    let (updates, changed, fullscreen_changed, deadline) = {
        let mut state = service.lock();
        state.policy.bind(&sampled);
        let sessions = app.state::<ai_fairy::session::Sessions>();
        let now = Instant::now();
        let (running, updates) = state
            .policy
            .changes(running, fullscreen, now, |id| sessions.busy(id));
        let fullscreen_changed = fullscreen != state.fullscreen;
        let changed = running != state.running || fullscreen_changed;
        state.running = running;
        state.fullscreen = fullscreen;
        (
            updates,
            changed,
            fullscreen_changed,
            state.policy.next_departure(now),
        )
    };
    for (id, visible) in updates {
        if desktop::apply_visibility(app, &id, visible).is_ok() {
            service.lock().policy.applied(&id, visible);
        }
    }
    if fullscreen_changed {
        let _ = app.emit("desktop-life-changed", ());
    }
    if changed {
        let _ = app.emit_to("main", "follow-changed", ());
    }
    deadline
}

pub fn setup(app: &AppHandle) {
    let service = Service::default();
    if let Ok(dir) = app.path().app_local_data_dir() {
        service.lock().installs = Installs::load(&dir.join("v7"));
    }
    service
        .lock()
        .policy
        .bind(&app.state::<Profiles>().bindings());
    app.manage(service);
    if std::env::args_os().skip(1).any(|arg| arg == "--autostart") {
        if let Some(main) = app.get_webview_window("main") {
            if desktop::has_tray(app) {
                let _ = main.hide();
            } else {
                // A desktop without a tray may also lack a task switcher.
                let _ = main.show();
            }
        }
    }
    let handle = app.clone();
    async_runtime::spawn(async move {
        let service = handle.state::<Service>();
        // A manual refresh must not postpone the next periodic sample and
        // accidentally extend a pending departure beyond its grace period.
        let mut displays = desktop::DisplayWatch::default();
        let mut next = tokio::time::Instant::now();
        while handle.get_webview_window("main").is_some() {
            let now = tokio::time::Instant::now();
            if now >= next {
                next = now + Duration::from_secs(5);
                displays.reconcile(&handle);
            }
            let wake_at = poll(&handle)
                .await
                .map_or(next, |deadline| next.min(deadline.into()));
            let _ = tokio::time::timeout_at(wake_at, service.wake.notified()).await;
        }
    });
}
