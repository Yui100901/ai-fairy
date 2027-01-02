#![cfg_attr(not(test), windows_subsystem = "windows")]
// Separate binary and IPC allowlist. No house startup, profile discovery,
// protocol handlers, authoring interfaces or login plugins run here.
#[cfg(windows)]
mod browser;
#[path = "../calendar/mod.rs"]
mod calendar;
#[path = "../calendar/solo.rs"]
mod calendar_host;
mod cleanup;
#[path = "../desktop/drag.rs"]
mod drag;
#[path = "../desktop/edge.rs"]
mod edge;
#[path = "../desktop/input.rs"]
mod input;
mod media;
#[path = "../desktop/members.rs"]
mod members;
mod placement;
#[path = "../desktop/platform.rs"]
mod platform;
mod scene;
mod session;
#[cfg(all(test, any(windows, target_os = "linux")))]
mod smoke;
#[path = "../desktop/surface.rs"]
mod surface;
#[cfg(test)]
mod tests;
#[cfg(not(target_os = "linux"))]
mod tray;
mod windows;

use ai_fairy::recipient::{Content, Summary};
use ai_fairy::recipient_links as links;
use ai_fairy::recipient_services::{self as services, View};
use ai_fairy::solo::{
    content::Bundle,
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
    content: Summary,
    services: bool,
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
    let state = app.state::<Host>();
    let session = state.session();
    if session.prefs().muted || !session.shown {
        services::mute(app)
    }
    drop(session);
    let _ = app.emit("solo-changed", ());
}

#[derive(serde::Serialize)]
struct Initial {
    #[serde(flatten)]
    info: Info,
    content: Summary,
    services: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    links: Option<links::Surface>,
}

#[tauri::command]
fn solo_info(window: WebviewWindow) -> Result<Initial> {
    owner(&window)?;
    let host = window.state::<Host>();
    let info = host.session().info(&host.manifest);
    Ok(Initial {
        info,
        content: host.content.clone(),
        services: host.services
            && (host.manifest.preset != "full" || links::chat_enabled(window.app_handle())),
        links: links::surface(window.app_handle()),
    })
}

#[tauri::command]
fn solo_status(window: WebviewWindow) -> Result<platform::Status> {
    owner(&window)?;
    let tray = window.state::<Host>().session().tray;
    Ok(window.state::<platform::Platform>().status(MAIN, tray))
}

#[tauri::command]
async fn solo_action(window: WebviewWindow, action: Action) -> Result {
    if action == Action::Quit && window.try_state::<Host>().is_none() {
        return cleanup::quit(&window);
    }
    let state = window.try_state::<Host>().ok_or(DENIED)?;
    let _guard = state.changes.lock().await;
    owner(&window)?.allow(action)?;
    windows::action(window.app_handle(), action)
}

#[tauri::command]
async fn solo_change(window: WebviewWindow, change: Change) -> Result {
    let state = window.try_state::<Host>().ok_or(DENIED)?;
    let _guard = state.changes.lock().await;
    owner(&window)?.require(Role::Settings)?;
    windows::change(window.app_handle(), change)
}

#[tauri::command]
fn solo_edge_near(window: WebviewWindow, right: bool, expanded: bool) -> Result<bool> {
    owner(&window)?.require(Role::Pet)?;
    Ok(edge::near(&window, right, expanded))
}

#[tauri::command]
async fn solo_edge(
    window: WebviewWindow,
    request: edge::Request,
) -> std::result::Result<edge::Reply, String> {
    let state = window.try_state::<Host>().ok_or(DENIED)?;
    let _guard = state.changes.lock().await;
    owner(&window)?.require(Role::Pet)?;
    if !matches!(request, edge::Request::Read) {
        state.session().drag.interact(false);
    }
    edge::apply(&window, request, &[])
}

#[tauri::command]
async fn solo_members(
    window: WebviewWindow,
    drag: Option<members::Drag>,
) -> std::result::Result<Option<members::Projection>, String> {
    let host = window.try_state::<Host>().ok_or(DENIED)?;
    let _guard = host.changes.lock().await;
    owner(&window)?.require(Role::Pet)?;
    let scales = host.session().scales();
    if scales.len() < 2 || platform::compatible(window.app_handle(), MAIN) {
        return Err(DENIED.into());
    }
    members::place(&window, MAIN, &scales, drag).await
}

#[tauri::command]
fn solo_hit_map(
    window: WebviewWindow,
    rows: Vec<Vec<u16>>,
    scale: Option<u8>,
    row_counts: Option<Vec<u16>>,
    column_height: Option<u16>,
    bitmap_width: Option<u16>,
) -> std::result::Result<(), String> {
    owner(&window)?.require(Role::Pet)?;
    input::set_rows(
        &window,
        rows,
        scale,
        row_counts,
        column_height,
        bitmap_width,
    )
}

#[tauri::command]
fn solo_interaction(
    window: WebviewWindow,
    active: bool,
    choice: Option<bool>,
    focus: Option<bool>,
) -> std::result::Result<(), String> {
    owner(&window)?.require(Role::Pet)?;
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
    let result = input::interact(&window, active);
    window
        .state::<Host>()
        .session()
        .drag
        .interact(active && result.is_ok());
    result
}

fn start(app: &AppHandle, bundle: Bundle, scope: Scope, base: &std::path::Path) -> Result {
    let launch = Instance::acquire(scope, base).map_err(|_| session::STORAGE)?;
    let Launch::Owner(instance) = launch else {
        app.exit(0);
        return Ok(());
    };
    if instance.cleanup_requested().map_err(|_| session::STORAGE)? {
        return cleanup::review(app, instance, bundle.manifest);
    }
    let media = Content::open(
        &bundle,
        &instance.cache_dir().map_err(|_| session::STORAGE)?,
    )
    .map_err(|_| "内嵌形象、台词或行为校验失败，请向作者索取完整文件。")?;
    let content = media.summary.clone();
    // Corrupt or newer service data only disables this optional capability.
    let services = services::install(app, &instance, &bundle.manifest, &content, |window| {
        let view = match owner(window).ok()? {
            Role::Pet => View::Pet,
            Role::Settings => View::Settings,
        };
        let state = window.state::<Host>();
        let session = state.session();
        let audible = !session.prefs().muted && (view == View::Settings || session.shown);
        Some((view, audible))
    })
    .is_ok();
    let _ = links::install(app, &instance, &bundle.manifest, |w| {
        let view = match owner(w).ok()? {
            Role::Pet => View::Pet,
            Role::Settings => View::Settings,
        };
        let shown = w.state::<Host>().session().shown;
        Some((view, shown))
    });
    app.manage(scene::Player::new(&media, bundle.manifest.pet.idle_seconds));
    app.manage(media::Media::new(media));
    app.manage(platform::Platform::startup());
    app.manage(input::Masks::default());
    app.manage(members::Positions::default());
    if let Ok(directory) = instance.private_dir() {
        calendar::install(
            app,
            directory,
            Some(format!("pet-{}", bundle.manifest.release)),
        );
    }
    app.manage(Host {
        manifest: bundle.manifest,
        content: content.into_renderer(),
        services,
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
fn embedded() -> Result<(Bundle, Scope)> {
    let path = std::env::current_exe().map_err(|_| "无法读取自身程序文件。")?;
    let bundle = ai_fairy::solo::platform::open(&path)?;
    let (manifest, scope) = session::validate(bundle.manifest, &bundle.payload)?;
    Ok((
        Bundle {
            manifest,
            payload: bundle.payload,
        },
        scope,
    ))
}

#[cfg(any(test, feature = "solo-example"))]
fn embedded() -> Result<(Bundle, Scope)> {
    // This development target is built against one immutable fixture.
    // There is no fallback to a bundle in the working directory.
    let mut sample: serde_json::Value =
        serde_json::from_slice(include_bytes!("../../../docs/solo.sample.json"))
            .map_err(|_| "无法读取内嵌清单")?;
    sample["runtime"]["os"] = std::env::consts::OS.into();
    sample["runtime"]["arch"] = ai_fairy::solo::archive::architecture().into();
    let (manifest, scope) = session::verify(sample.to_string().as_bytes(), &[])?;
    Ok((
        Bundle {
            manifest,
            payload: vec![],
        },
        scope,
    ))
}

fn builder() -> tauri::Builder<tauri::Wry> {
    tauri::Builder::default()
        .invoke_handler(links::handler(services::handler(tauri::generate_handler![
            calendar::calendar_open,
            calendar::calendar_edit,
            calendar::calendar_watch,
            calendar::calendar_unwatch,
            calendar::calendar_vote,
            calendar::calendar_claim,
            cleanup::solo_request_cleanup,
            cleanup::solo_cleanup_review,
            cleanup::solo_finish_cleanup,
            solo_info,
            solo_status,
            solo_action,
            solo_change,
            solo_edge,
            solo_edge_near,
            placement::solo_drag,
            placement::solo_track_drag,
            placement::solo_confirm_drag,
            solo_hit_map,
            solo_members,
            solo_interaction,
            scene::solo_scene,
            media::solo_audio,
            media::resolve_pack_action,
            media::read_pack_still,
            media::read_pack_strip,
            media::read_pack_media,
            media::read_pack_model
        ])))
        .on_page_load(|webview, payload| {
            if webview.label() == MAIN
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Started)
            {
                if let Some(host) = webview.try_state::<Host>() {
                    host.session().drag.interact(false);
                }
                links::retire_work_view(webview.app_handle());
            }
        })
        .on_window_event(|w, event| {
            let app = w.app_handle();
            if w.label() == MAIN && matches!(event, WindowEvent::Focused(false)) {
                if let Some(host) = app.try_state::<Host>() {
                    host.session().drag.interact(false);
                }
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if cleanup::running(app) {
                    api.prevent_close();
                }
            }
            if !matches!(event, WindowEvent::Destroyed) {
                return;
            }
            let Some(host) = app.try_state::<Host>() else {
                if w.label() == PANEL {
                    app.exit(0);
                }
                return;
            };
            if w.label() == PANEL {
                services::close(app, false);
            }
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
    #[cfg(windows)]
    browser::isolate();
    let check = std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--solo-self-check");
    let (bundle, scope) = match embedded() {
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
        let valid = tempfile::tempdir()
            .ok()
            .is_some_and(|dir| Content::open(&bundle, dir.path()).is_ok());
        if !valid {
            std::process::exit(2);
        }
        return;
    }
    let mut context = tauri::generate_context!("solo/tauri.conf.json");
    context.config_mut().identifier = scope.identifier();
    #[cfg(target_os = "macos")]
    {
        context.config_mut().product_name = Some(bundle.manifest.program.clone());
        context.config_mut().version = Some(bundle.manifest.edition.clone());
        context.package_info_mut().name = bundle.manifest.program.clone();
        if let Ok(version) = bundle.manifest.edition.parse() {
            context.package_info_mut().version = version;
        }
        let icon = match ai_fairy::solo::macos::icon(&bundle) {
            Ok(icon) => icon,
            Err(reason) => return alert(reason),
        };
        let (w, h) = icon.dimensions();
        context.set_default_window_icon(Some(tauri::image::Image::new_owned(
            icon.into_raw(),
            w,
            h,
        )));
    }
    let runtime = builder()
        .setup(move |app| {
            if let Err(reason) = app
                .path()
                .local_data_dir()
                .map_err(|_| session::STORAGE)
                .and_then(|base| start(app.handle(), bundle, scope, &base))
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
            if matches!(event, tauri::RunEvent::Reopen { .. }) {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(host) = app.try_state::<Host>() {
                        let _guard = host.changes.lock().await;
                        let action = if host.session().prefs().through {
                            Action::Recall
                        } else {
                            Action::Show
                        };
                        let _ = windows::action(&app, action);
                    }
                });
            }
            if matches!(event, tauri::RunEvent::Exit) {
                #[cfg(all(windows, debug_assertions))]
                input::trace::finish(app);
                calendar::shutdown(app);
                cleanup::close(app);
                links::close(app);
                services::close(app, true);
                if let Some(host) = app.try_state::<Host>() {
                    host.closing.store(true, Ordering::Release);
                }
                if let Some(media) = app.try_state::<media::Media>() {
                    media.close();
                }
            }
        }),
        Err(_) => alert(WINDOW_ERROR),
    }
}
