mod policy;
mod presence;
#[cfg(test)]
mod tests;

use crate::{
    core::{Mode, PetId, Profiles},
    desktop,
};
use policy::Policy;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{async_runtime, AppHandle, Emitter, Manager, WebviewWindow};
use tauri_plugin_autostart::ManagerExt;
use tokio::sync::Notify;

type Binding = (PetId, Mode, PetId);
type Presence = BTreeMap<&'static str, bool>;

#[derive(Default)]
struct Service {
    state: Mutex<State>,
    wake: Notify,
}

#[derive(Default)]
struct State {
    policy: Policy,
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

fn snapshot(app: &AppHandle) -> Snapshot {
    let autostart = app.autolaunch().is_enabled().ok();
    let service = app.state::<Service>();
    let state = service.lock();
    Snapshot {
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

pub fn refresh(app: &AppHandle) {
    if let Some(service) = app.try_state::<Service>() {
        service.wake.notify_one();
    }
}

pub fn manual(app: &AppHandle, id: &str, visible: bool) {
    if let Some(service) = app.try_state::<Service>() {
        service.lock().policy.manual(id, visible);
        service.wake.notify_one();
    }
}

#[cfg(not(target_os = "linux"))]
pub fn tray_all(app: &AppHandle, visible: bool, failed: &[&str]) {
    if let Some(service) = app.try_state::<Service>() {
        let mut state = service.lock();
        state.policy.tray_all(visible);
        for id in failed {
            state.policy.applied(id, !visible);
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

async fn poll(app: &AppHandle) {
    let service = app.state::<Service>();
    let bindings = app.state::<Profiles>().bindings();
    let Ok((sampled, running, fullscreen)) = async_runtime::spawn_blocking(move || {
        let running = presence::scan(&bindings);
        (bindings, running, presence::fullscreen())
    })
    .await
    else {
        return;
    };

    // Reuse the desktop's serialization gate for all creates/destroys. Never
    // hold the policy mutex while calling into a WebView or issuing events.
    let gate = app.state::<async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    if sampled != app.state::<Profiles>().bindings() {
        service.wake.notify_one();
        return;
    }
    let (updates, changed) = {
        let mut state = service.lock();
        let changed = running != state.running || fullscreen != state.fullscreen;
        state.policy.bind(&sampled);
        let sessions = app.state::<ai_fairy::session::Sessions>();
        let updates = state
            .policy
            .changes(&running, fullscreen, Instant::now(), |id| sessions.busy(id));
        state.running = running;
        state.fullscreen = fullscreen;
        (updates, changed)
    };
    for (id, visible) in updates {
        if desktop::apply_visibility(app, id, visible).is_ok() {
            service.lock().policy.applied(id, visible);
        }
    }
    if changed {
        let _ = app.emit_to("main", "follow-changed", ());
    }
}

pub fn setup(app: &AppHandle) {
    let service = Service::default();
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
        let mut next = tokio::time::Instant::now();
        while handle.get_webview_window("main").is_some() {
            let now = tokio::time::Instant::now();
            if now >= next {
                next = now + Duration::from_secs(5);
            }
            poll(&handle).await;
            let _ = tokio::time::timeout_at(next, service.wake.notified()).await;
        }
    });
}
