//! Stop the live recipient, then ask for final confirmation in a fresh
//! process with the same verified identity and exclusive owner lock. No pet,
//! services, tray or private WebView directory are opened in confirmation mode.
use super::*;
use tauri::{WebviewUrl, WebviewWindowBuilder};

const SAVE: &str = "无法保存本只清理请求。请检查本机存储后重试。";

#[tauri::command]
pub(super) async fn solo_request_cleanup(window: WebviewWindow, confirmed: String) -> Result {
    let host = window.try_state::<Host>().ok_or(DENIED)?;
    let _guard = host.changes.lock().await;
    owner(&window)?.require(Role::Settings)?;
    host.session()
        .instance
        .request_cleanup(&confirmed)
        .map_err(|_| SAVE)?;
    host.closing.store(true, Ordering::Release);
    let app = window.app_handle();
    links::close(app);
    services::close(app, true);
    app.request_restart();
    Ok(())
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Review {
    key: String,
    pet_id: String,
    program: String,
    name: String,
    edition: String,
}

struct Pending {
    instance: Box<Instance>,
    manifest: Manifest,
    review: Review,
    scratch: Mutex<Option<tempfile::TempDir>>,
    busy: AtomicBool,
}

pub(super) fn review(app: &AppHandle, instance: Box<Instance>, manifest: Manifest) -> Result {
    let scratch = tempfile::tempdir().map_err(|_| SAVE)?;
    let location = scratch.path().to_owned();
    let review = Review {
        key: instance.scope().key().into(),
        pet_id: format!("pet-{}", manifest.release),
        program: manifest.program.clone(),
        name: manifest.pet.name.clone(),
        edition: manifest.edition.clone(),
    };
    app.manage(Pending {
        instance,
        manifest,
        review,
        scratch: Mutex::new(Some(scratch)),
        busy: AtomicBool::new(false),
    });
    let _panel = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::default())
        .data_directory(location.clone())
        .on_navigation(session::local)
        .title("确认清除本只私人资料")
        .inner_size(440., 460.)
        .min_inner_size(310., 320.)
        .center()
        .build()
        .map_err(|_| WINDOW_ERROR)?;
    #[cfg(windows)]
    browser::verify(&_panel, location)?;
    Ok(())
}

fn settings(window: &WebviewWindow) -> Result {
    Role::check(window.label(), &window.url().map_err(|_| DENIED)?)?.require(Role::Settings)
}

#[tauri::command]
pub(super) fn solo_cleanup_review(window: WebviewWindow) -> Result<Option<Review>> {
    settings(&window)?;
    Ok(window
        .try_state::<Pending>()
        .map(|pending| pending.review.clone()))
}

#[tauri::command]
pub(super) async fn solo_finish_cleanup(
    window: WebviewWindow,
    confirmed: String,
    erase: bool,
) -> Result {
    settings(&window)?;
    let app = window.app_handle().clone();
    let pending = app.try_state::<Pending>().ok_or(DENIED)?;
    if pending.review.key != confirmed || pending.busy.swap(true, Ordering::AcqRel) {
        return Err(DENIED);
    }
    let handle = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let state = handle.state::<Pending>();
        if !state.instance.cleanup_requested().map_err(|_| SAVE)? {
            return Err(DENIED);
        }
        if erase {
            services::purge(&handle, &state.manifest, &state.instance)
        } else {
            state.instance.cancel_cleanup().map_err(|_| SAVE)
        }
    })
    .await
    .unwrap_or(Err(SAVE));
    if result.is_ok() {
        app.exit(0);
    } else {
        pending.busy.store(false, Ordering::Release);
    }
    result
}

pub(super) fn close(app: &AppHandle) {
    if let Some(pending) = app.try_state::<Pending>() {
        if let Ok(mut scratch) = pending.scratch.lock() {
            drop(scratch.take());
        }
    }
}

pub(super) fn running(app: &AppHandle) -> bool {
    app.try_state::<Pending>()
        .is_some_and(|s| s.busy.load(Ordering::Acquire))
}

pub(super) fn quit(window: &WebviewWindow) -> Result {
    settings(window)?;
    let pending = window.try_state::<Pending>().ok_or(DENIED)?;
    if pending.busy.swap(true, Ordering::AcqRel) {
        return Err(DENIED);
    }
    window.app_handle().exit(0);
    Ok(())
}
