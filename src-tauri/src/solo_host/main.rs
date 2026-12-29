#![cfg_attr(not(test), windows_subsystem = "windows")]
// Separate binary and IPC allowlist. No house startup, profile discovery,
// protocol handlers, authoring interfaces or login plugins run here.
#[path = "../desktop/input.rs"]
mod input;
#[path = "../desktop/platform.rs"]
mod platform;
mod session;
#[cfg(all(windows, test))]
mod smoke;
#[path = "../desktop/surface.rs"]
mod surface;
#[cfg(test)]
mod tests;
#[cfg(not(target_os = "linux"))]
mod tray;
mod windows;

use ai_fairy::solo::{
    scope::{Instance, Launch, Scope},
    Manifest,
};
use session::{Action, Change, Info, Role, Session, DENIED, MAIN, PANEL};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, MutexGuard,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow, WindowEvent};

type Result<T = ()> = std::result::Result<T, &'static str>;
const WINDOW_ERROR: &str = "无法操作精灵窗口，请重新打开程序";

struct Host {
    manifest: Manifest,
    session: Mutex<Session>,
    changes: tauri::async_runtime::Mutex<()>,
    closing: AtomicBool,
}

impl Host {
    fn session(&self) -> MutexGuard<'_, Session> {
        self.session.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn owner(window: &WebviewWindow) -> Result<Role> {
    let state = window.try_state::<Host>().ok_or(DENIED)?;
    if state.closing.load(Ordering::Acquire) {
        return Err(DENIED);
    }
    Role::check(window.label(), &window.url().map_err(|_| DENIED)?)
}

fn notify(app: &AppHandle) {
    let _ = app.emit("solo-changed", ());
}

#[tauri::command]
fn solo_info(window: WebviewWindow) -> Result<Info> {
    owner(&window)?;
    let host = window.state::<Host>();
    let info = host.session().info(&host.manifest);
    Ok(info)
}

#[tauri::command]
fn solo_status(window: WebviewWindow) -> Result<platform::Status> {
    owner(&window)?.require(Role::Pet)?;
    let tray = window.state::<Host>().session().tray;
    Ok(window.state::<platform::Platform>().status(MAIN, tray))
}

#[tauri::command]
async fn solo_action(window: WebviewWindow, action: Action) -> Result {
    let state = window.state::<Host>();
    let _guard = state.changes.lock().await;
    owner(&window)?.allow(action)?;
    windows::action(window.app_handle(), action)
}

#[tauri::command]
async fn solo_change(window: WebviewWindow, change: Change) -> Result {
    let state = window.state::<Host>();
    let _guard = state.changes.lock().await;
    owner(&window)?.require(Role::Settings)?;
    windows::change(window.app_handle(), change)
}

#[tauri::command]
fn solo_drag(window: WebviewWindow) -> Result {
    owner(&window)?.require(Role::Pet)?;
    window.start_dragging().map_err(|_| WINDOW_ERROR)
}

#[tauri::command]
fn solo_hit_map(window: WebviewWindow, rows: Vec<Vec<u16>>) -> std::result::Result<(), String> {
    owner(&window)?.require(Role::Pet)?;
    input::set_rows(&window, rows)
}

#[tauri::command]
fn solo_interaction(window: WebviewWindow, active: bool) -> std::result::Result<(), String> {
    owner(&window)?.require(Role::Pet)?;
    input::interact(&window, active)
}

fn start(app: &AppHandle, manifest: Manifest, scope: Scope, base: &std::path::Path) -> Result {
    let launch = Instance::acquire(scope, base).map_err(|_| session::STORAGE)?;
    let Launch::Owner(instance) = launch else {
        app.exit(0);
        return Ok(());
    };
    app.manage(platform::Platform::startup());
    app.manage(input::Masks::default());
    app.manage(Host {
        manifest,
        session: Mutex::new(Session::new(instance)),
        changes: tauri::async_runtime::Mutex::new(()),
        closing: AtomicBool::new(false),
    });
    #[cfg(not(target_os = "linux"))]
    {
        let installed = !cfg!(test) && tray::install(app).is_ok();
        app.state::<Host>().session().tray = installed;
    }
    windows::launch(app)
}

fn alert(reason: &str) {
    rfd::MessageDialog::new()
        .set_title("桌面精灵无法启动")
        .set_description(format!(
            "{reason}\n运行时 {} · 清单版本 {}",
            env!("CARGO_PKG_VERSION"),
            ai_fairy::solo::VERSION
        ))
        .set_buttons(rfd::MessageButtons::OkCustom("退出".into()))
        .set_level(rfd::MessageLevel::Error)
        .show();
}

#[cfg(not(any(test, feature = "solo-example")))]
fn embedded() -> Result<(Manifest, Scope)> {
    let path = std::env::current_exe().map_err(|_| "无法读取自身程序文件。")?;
    #[cfg(windows)]
    ai_fairy::solo::windows::check_image(
        &mut std::fs::File::open(&path).map_err(|_| "无法读取程序信息。")?,
    )?;
    let bundle = ai_fairy::solo::archive::open(&path, &|| false)?;
    session::validate(bundle.manifest, &bundle.payload)
}

#[cfg(any(test, feature = "solo-example"))]
fn embedded() -> Result<(Manifest, Scope)> {
    // This development target is built against one immutable fixture.
    // There is no fallback to a bundle in the working directory.
    let mut sample: serde_json::Value =
        serde_json::from_slice(include_bytes!("../../../docs/solo.sample.json"))
            .map_err(|_| "无法读取内嵌清单")?;
    sample["runtime"]["os"] = std::env::consts::OS.into();
    sample["runtime"]["arch"] = ai_fairy::solo::archive::architecture().into();
    session::verify(sample.to_string().as_bytes(), &[])
}

fn builder() -> tauri::Builder<tauri::Wry> {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            solo_info,
            solo_status,
            solo_action,
            solo_change,
            solo_drag,
            solo_hit_map,
            solo_interaction
        ])
        .on_window_event(|w, event| {
            let app = w.app_handle();
            if !matches!(event, WindowEvent::Destroyed) {
                return;
            }
            let Some(host) = app.try_state::<Host>() else {
                return;
            };
            if w.label() == MAIN {
                host.closing.store(true, Ordering::Release);
                input::clear(app, MAIN);
                app.state::<platform::Platform>().remove(MAIN);
                app.exit(0);
            } else if w.label() == PANEL
                && !host.closing.load(Ordering::Acquire)
                && host.session().restore_on_panel_close()
            {
                let _ = windows::action(app, Action::Show);
            }
        })
}

fn main() {
    let check = std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--solo-self-check");
    let (manifest, scope) = match embedded() {
        Ok(content) => content,
        Err(_) if check => std::process::exit(2),
        Err(reason) => return alert(reason),
    };
    #[cfg(windows)]
    if let Err(reason) = session::webview_available(tauri::webview_version().ok()) {
        if check {
            std::process::exit(3);
        }
        return alert(reason);
    }
    if check {
        return;
    }
    let mut context = tauri::generate_context!("solo/tauri.conf.json");
    context.config_mut().identifier = scope.identifier();
    let runtime = builder()
        .setup(move |app| {
            if let Err(reason) = app
                .path()
                .local_data_dir()
                .map_err(|_| session::STORAGE)
                .and_then(|base| start(app.handle(), manifest, scope, &base))
            {
                alert(reason);
                app.handle().exit(1);
            }
            Ok(())
        })
        .build(context);
    match runtime {
        Ok(app) => app.run(|app, event| {
            #[cfg(target_os = "macos")]
            if matches!(event, tauri::RunEvent::Reopen { .. }) && app.try_state::<Host>().is_some()
            {
                let _ = windows::action(app, Action::Show);
            }
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(host) = app.try_state::<Host>() {
                    host.closing.store(true, Ordering::Release);
                }
            }
        }),
        Err(_) => alert(WINDOW_ERROR),
    }
}
