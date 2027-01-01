//! No import, directory, pack listing or workspace commands. Each request
//! resolves an opaque token against this instance's immutable content.
use super::*;
use ai_fairy::recipient::Content;
use serde_json::Value;
use std::sync::Arc;
use tauri::ipc::Response;
type Read<T> = std::result::Result<T, String>;

pub struct Media(Mutex<Option<Arc<Content>>>);

impl Media {
    pub fn new(content: Content) -> Self {
        Self(Mutex::new(Some(Arc::new(content))))
    }
    pub fn close(&self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).take();
    }
    fn content(&self) -> Result<Arc<Content>> {
        self.0.lock().map_err(|_| DENIED)?.clone().ok_or(DENIED)
    }
}

async fn read<T: Send + 'static>(
    window: WebviewWindow,
    audio: bool,
    f: impl FnOnce(&Content) -> Read<T> + Send + 'static,
) -> Read<T> {
    owner(&window)?.require(Role::Pet)?;
    if audio {
        let host = window.state::<Host>();
        let session = host.session();
        let manifest = &host.manifest;
        if !session.shown
            || session.prefs().muted
            || !manifest
                .optional
                .iter()
                .chain(&manifest.required)
                .any(|s| s == "audio")
        {
            return Err(DENIED.into());
        }
    }
    let content = window.state::<Media>().content()?;
    let pinned = Arc::clone(&content);
    let data = tauri::async_runtime::spawn_blocking(move || f(&pinned))
        .await
        .map_err(|_| DENIED)??;
    owner(&window)?.require(Role::Pet)?;
    if !Arc::ptr_eq(&content, &window.state::<Media>().content()?) {
        return Err(DENIED.into());
    }
    Ok(data)
}

#[tauri::command]
pub async fn solo_audio(window: WebviewWindow, token: String) -> Read<Response> {
    read(window, true, move |c| c.audio(&token).map(Response::new)).await
}

#[tauri::command]
pub async fn resolve_pack_action(
    window: WebviewWindow,
    pack_id: String,
    action: String,
    pet_id: Option<String>,
    source_id: Option<String>,
    local_pose: Option<String>,
) -> Read<Value> {
    read(window, false, move |c| {
        c.window_plan(
            &pack_id,
            &action,
            pet_id.as_deref(),
            source_id.as_deref(),
            local_pose.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn read_pack_still(
    window: WebviewWindow,
    pack_id: String,
    asset_id: Option<u16>,
    catalog_revision: Option<u64>,
) -> Read<Response> {
    owner(&window)?.require(Role::Pet)?;
    let permit = ai_fairy::recipient::asset_slot().await?;
    read(window, false, move |c| {
        let _permit = permit;
        c.still(&pack_id, asset_id, catalog_revision)
            .map(Response::new)
    })
    .await
}

#[tauri::command]
pub async fn read_pack_strip(
    window: WebviewWindow,
    pack_id: String,
    asset_id: u16,
    index: u32,
    catalog_revision: Option<u64>,
) -> Read<Response> {
    owner(&window)?.require(Role::Pet)?;
    let permit = ai_fairy::recipient::asset_slot().await?;
    read(window, false, move |c| {
        let _permit = permit;
        c.strip(&pack_id, asset_id, index, catalog_revision)
            .map(Response::new)
    })
    .await
}

#[tauri::command]
pub async fn read_pack_media(
    window: WebviewWindow,
    pack_id: String,
    asset_id: u16,
    audio: bool,
    cut_start_ms: Option<u32>,
    cut_end_ms: Option<u32>,
) -> Read<Response> {
    owner(&window)?.require(Role::Pet)?;
    let permit = ai_fairy::recipient::asset_slot().await?;
    read(window, audio, move |c| {
        let _permit = permit;
        c.media(&pack_id, asset_id, audio, cut_start_ms, cut_end_ms)
            .map(Response::new)
    })
    .await
}

#[tauri::command]
pub async fn read_pack_model(
    window: WebviewWindow,
    pack_id: String,
    asset_id: u16,
    revision: Option<String>,
) -> Read<Response> {
    read(window, false, move |c| {
        c.model(&pack_id, asset_id, revision.as_deref())
            .map(Response::new)
    })
    .await
}
