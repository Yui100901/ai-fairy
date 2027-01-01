//! Import only through a native picker. After preview the app owns normalized
//! frames, isolated WebM tracks and inspected models. Confirmation commits exactly what was shown.
// Keep the original pack namespace for adapters using the shared contract.
#[allow(unused_imports)]
pub(crate) use ai_fairy::actions;
mod avatar;
pub(crate) mod bindings;
pub(crate) mod catalog;
mod decode;
mod duet;
mod export;
pub(crate) mod hotspots;
mod importers;
pub(crate) mod interaction_kit;
pub(crate) mod interactions;
mod layers;
pub mod lines;
mod model;
mod normalize;
pub(crate) mod part_review;
mod playback;
mod public;
mod receipt;
#[cfg(any(feature = "solo-host", test))]
#[cfg_attr(test, allow(dead_code))]
pub mod recipient;
pub(crate) use avatar::glb::rights::{Decision as ModelDecision, Terms as SoloTerms};
pub(crate) use avatar::{
    validate_clip_keys, ClipOverrides, Preferred as DisplayMode, View as ModelView,
};
pub(crate) use public::{Behavior, Persona, PublicModules};
mod rename;
mod spec;
#[cfg(test)]
mod tests;
mod webm;

use crate::core::Profiles;
#[cfg(test)]
use base64::{engine::general_purpose::STANDARD, Engine};
use decode::{bytes, child, not_link, MAX_JSON};
use model::{Asset, Info};
use playback::Plan;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::Builder;

const FRAME_BYTES: u64 = 1024 * 1024;
const STORAGE: u64 = 256 * 1024 * 1024;
const MAX_PACKS: usize = 256;
const MANIFEST: &str = "installation.json";
const MAX_MEDIA: u64 = 16 * 1024 * 1024;
const PER_STRIP: u32 = 6;
const BROKEN: &str = "角色包已丢失或损坏，请重新导入。";
const BUSY: &str = "正在处理角色包，请稍后重试。";
const WRITE_FAILED: &str = "无法保存角色包，请检查目录权限和可用空间。";
const EXPIRED: &str = "预览已过期，请重新选择形象。";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Image,
    Model,
    Folder,
    Dsh,
    Native,
}

#[derive(Deserialize, Serialize, Clone)]
struct Region {
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Region {
    fn valid(&self) -> bool {
        matches!(self.id.as_str(), "head" | "body")
            && self.x >= 0.0
            && self.y >= 0.0
            && self.width > 0.0
            && self.height > 0.0
            && self.x + self.width <= 1.0
            && self.y + self.height <= 1.0
    }
}

// Media paths, asset tables, and track hashes stay in the native process.
fn summary<S: serde::Serializer>(info: &Info, serializer: S) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeMap;
    let mut map = serializer.serialize_map(None)?;
    map.serialize_entry("packId", &info.pack_id)?;
    map.serialize_entry("displayName", &info.display_name)?;
    map.serialize_entry("attribution", &info.attribution)?;
    if let Some(value) = &info.description {
        map.serialize_entry("description", value)?;
    }
    if let Some(value) = &info.persona {
        map.serialize_entry("persona", value)?;
    }
    if let Some(value) = &info.psychology {
        map.serialize_entry("psychology", value)?;
    }
    if let Some(value) = &info.behavior {
        map.serialize_entry("behavior", value)?;
    }
    if let Some(model) = &info.model {
        map.serialize_entry("model", &model.details)?;
        map.serialize_entry("modelRevision", &model.revision(&info.pack_id))?;
    }
    if let Some(preferred) = &info.preferred {
        map.serialize_entry("preferred", preferred)?;
    }
    map.serialize_entry("actions", &info.actions.keys().collect::<Vec<_>>())?;
    // The installed-frame editor needs semantic names, never the asset
    // table, raw binding targets, filenames or local paths behind them.
    if let Some(pack) = &info.action_pack {
        let ids = pack.bindings.keys().collect::<Vec<_>>();
        if !ids.is_empty() {
            map.serialize_entry("interactionActions", &ids)?;
        }
    }
    let counts: BTreeMap<_, _> = info
        .actions
        .iter()
        .map(|(action, pool)| (action, pool.len()))
        .collect();
    map.serialize_entry("counts", &counts)?;
    let kinds: BTreeSet<_> = info.assets.values().map(Asset::kind).collect();
    map.serialize_entry("kinds", &kinds)?;
    map.serialize_entry(
        "hasAudio",
        &info.assets.values().any(|a| a.audio().is_some()),
    )?;
    if let Some(index) = &info.lines {
        map.serialize_entry("lineCount", &index.count)?;
        map.serialize_entry("lineAudioCount", &index.clips.len())?;
    }
    map.serialize_entry("hasPoster", &info.poster.is_some())?;
    map.serialize_entry("warnings", &info.warnings)?;
    map.serialize_entry("regions", &info.regions)?;
    if !info.hotspots.is_empty() {
        map.serialize_entry("hotspots", &info.hotspots)?;
    }
    if let Some(interactions) = &info.interactions {
        map.serialize_entry("interactions", interactions)?;
    }
    if let Some(rig) = &info.layers {
        map.serialize_entry("layers", rig)?;
    }
    map.serialize_entry("bytes", &info.bytes)?;
    map.end()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    duplicate: bool,
    max_bytes: u64,
    max_packs: usize,
    #[serde(flatten, serialize_with = "summary")]
    info: Info,
    preview: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    #[serde(flatten, serialize_with = "summary")]
    info: Info,
    in_use: bool,
    protection: Option<&'static str>,
    can_remove: bool,
    last_used_at: Option<u64>,
    default_library_id: Option<String>,
}

struct Pending {
    info: Info,
    dir: tempfile::TempDir,
    inputs: receipt::Inputs,
}

pub struct Packs {
    dir: PathBuf,
    actions: Mutex<catalog::Shelf>,
    pending: Mutex<Option<Arc<Pending>>>,
    drafts: Mutex<BTreeMap<String, lines::Clip>>,
    exiting: AtomicBool,
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("pack-")
        .is_some_and(|key| key.len() == 24 && key.bytes().all(|b| b.is_ascii_alphanumeric()))
}

fn valid_action(name: &str) -> bool {
    actions::builtin()
        .atoms
        .iter()
        .any(|a| a.id.strip_prefix("core:") == Some(name))
}

mod store;

fn main_only(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("仅主窗口可以管理角色包".into())
    }
}

#[tauri::command]
pub async fn preview_pack(window: WebviewWindow, kind: Kind) -> Result<Option<Preview>, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let picker = window.dialog().file().set_parent(&window);
        let source = match kind {
            Kind::Image => picker
                .add_filter("PNG / WebP", &["png", "webp"])
                .blocking_pick_file(),
            Kind::Model => picker
                .add_filter("GLB / VRM", &["glb", "vrm"])
                .blocking_pick_file(),
            Kind::Folder => picker.blocking_pick_folder(),
            Kind::Native => picker
                .add_filter("AI Fairy · manifest.json", &["json"])
                .blocking_pick_file(),
            Kind::Dsh => picker
                .add_filter("dsh-pet · *-config.json", &["json"])
                .blocking_pick_file(),
        };
        let Some(file) = source else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|_| "仅支持本地文件")?;
        window.state::<Packs>().stage(&path, kind).map(Some)
    })
    .await
    .map_err(|_| "预览生成失败，请检查角色包。")?
}

#[tauri::command]
pub async fn commit_pack(window: WebviewWindow, pack_id: String) -> Result<(), String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let packs = window.state::<Packs>();
        packs.finish(&pack_id, true)?;
        packs.notify_pack(&window, None);
        Ok(())
    })
    .await
    .map_err(|_| WRITE_FAILED)?
}

#[tauri::command]
pub fn cancel_pack(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    pack_id: String,
) -> Result<(), String> {
    main_only(window.label())?;
    packs.finish(&pack_id, false)
}

#[tauri::command]
pub async fn list_packs(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
) -> Result<Vec<Installed>, String> {
    main_only(window.label())?;
    packs.inventory(&profiles)
}

// Pick the parent natively. No renderer-supplied output paths, overwrite
// prompts or access to unrelated files inside the selected directory.
#[tauri::command]
pub async fn export_pack(
    window: WebviewWindow,
    pack_id: String,
    library_id: Option<String>,
    modules: Option<PublicModules>,
    schema_version: Option<u8>,
    part_review: Option<part_review::Approval>,
) -> Result<Option<String>, String> {
    main_only(window.label())?;
    window
        .state::<Packs>()
        .installed(&pack_id)?
        .ensure_version(schema_version)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择导出位置，将新建 AI Fairy 角色文件夹")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|_| "仅支持本地目录")?;
        let profiles = window.state::<Profiles>();
        let library_id = library_id.or_else(|| profiles.default_book(&pack_id));
        let source = part_review
            .as_ref()
            .map(|r| r.source(&profiles))
            .transpose()?;
        window
            .state::<Packs>()
            .export_checked(
                &pack_id,
                &path,
                library_id.as_deref(),
                modules,
                source.as_ref().map(|s| &s.design),
                part_review
                    .as_ref()
                    .zip(source.as_ref())
                    .map(|(r, s)| (r, s, &*profiles)),
            )
            .map(Some)
    })
    .await
    .map_err(|_| "无法导出角色包。")?
}

#[tauri::command]
pub async fn rename_pack(
    window: WebviewWindow,
    pack_id: String,
    name: String,
) -> Result<(), String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || window.state::<Packs>().rename(&pack_id, &name))
        .await
        .map_err(|_| WRITE_FAILED)?
}

#[tauri::command]
pub async fn delete_pack(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
    pack_id: String,
) -> Result<(), String> {
    main_only(window.label())?;
    packs.remove_if_unused(&profiles, &pack_id)?;
    packs.notify_pack(&window, Some(pack_id));
    Ok(())
}

// Floating windows can resolve and paint only their own current pack.
// Audio and draft access are reserved for the wardrobe in the main window.
fn access(window: &WebviewWindow, pack_id: &str) -> Result<bool, String> {
    if window.label() == "main" {
        return Ok(true);
    }
    bound(
        &window.state::<Profiles>(),
        crate::desktop::pet_id(window)?,
        pack_id,
    )?;
    Ok(false)
}

fn bound(profiles: &Profiles, owner: crate::core::PetId, pack_id: &str) -> Result<(), String> {
    profiles
        .window_uses_pack(owner, pack_id)
        .then_some(())
        .ok_or_else(|| "该精灵未绑定此角色包".into())
}

#[tauri::command]
pub async fn resolve_pack_action(
    window: WebviewWindow,
    pack_id: String,
    action: String,
    pet_id: Option<crate::core::PetId>,
    source_id: Option<String>,
    local_pose: Option<String>,
) -> Result<Plan, String> {
    let main = access(&window, &pack_id)?;
    let owner = if main {
        pet_id
    } else {
        Some(crate::desktop::pet_id(&window)?)
    };
    tauri::async_runtime::spawn_blocking(move || {
        let packs = window.state::<Packs>();
        let mut plan = (|| {
            if !main && source_id.as_deref().is_none_or(|s| s == "builtin") {
                if let (Some(pet), Some(pose)) = (owner.as_ref(), local_pose.as_deref()) {
                    if let Some(plan) = packs.desktop_pose(&pack_id, pet.as_str(), &action, pose)? {
                        return Ok(plan);
                    }
                    if matches!(action.as_str(), "idle" | "touched") {
                        // Preserve the wearer's core mapping, including explicit clears.
                        return packs.atomic_plan(
                            &pack_id,
                            &format!("core:{action}"),
                            false,
                            Some(pet.as_str()),
                            Some("builtin"),
                        );
                    }
                }
            }
            if action.contains(':') {
                return packs.atomic_plan(
                    &pack_id,
                    &action,
                    main,
                    owner.as_ref().map(crate::core::PetId::as_str),
                    source_id.as_deref(),
                );
            }
            packs.plan(&pack_id, &action, main)
        })()?;
        if !main {
            let profiles = window.state::<Profiles>();
            let (revision, design) =
                profiles.design_snapshot(owner.ok_or(BROKEN)?, &pack_id, None)?;
            plan.bind_desktop(revision, design.as_ref());
        }
        Ok(plan)
    })
    .await
    .map_err(|_| BROKEN)?
}

async fn png_response(
    window: WebviewWindow,
    pack_id: String,
    catalog_revision: Option<u64>,
    read: impl FnOnce(&Packs, &str, bool) -> Result<Vec<u8>, String> + Send + 'static,
) -> Result<tauri::ipc::Response, String> {
    let main = access(&window, &pack_id)?;
    let permit = playback::png_slot().await?;
    let worker = window.clone();
    let id = pack_id.clone();
    let data = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let packs = worker.state::<Packs>();
        packs.bound_png(&id, main, catalog_revision, || read(&packs, &id, main))
    })
    .await
    .map_err(|_| BROKEN)??;
    if access(&window, &pack_id)? != main {
        return Err(BROKEN.into());
    }
    Ok(tauri::ipc::Response::new(data))
}

#[tauri::command]
pub async fn read_pack_still(
    window: WebviewWindow,
    pack_id: String,
    asset_id: Option<u16>,
    catalog_revision: Option<u64>,
) -> Result<tauri::ipc::Response, String> {
    png_response(window, pack_id, catalog_revision, move |packs, id, main| {
        packs.still(id, asset_id, main)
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
) -> Result<tauri::ipc::Response, String> {
    png_response(window, pack_id, catalog_revision, move |packs, id, main| {
        Ok(packs.strip(id, asset_id, index, main)?.packet())
    })
    .await
}

#[tauri::command]
pub async fn read_pack_media(
    window: WebviewWindow,
    pack_id: String,
    asset_id: u16,
    audio: bool,
) -> Result<tauri::ipc::Response, String> {
    let main = access(&window, &pack_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<Packs>()
            .media(&pack_id, asset_id, audio, main)
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| BROKEN)?
}

#[tauri::command]
pub async fn read_pack_model(
    window: WebviewWindow,
    pack_id: String,
    asset_id: u16,
    revision: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    let main = access(&window, &pack_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let packs = window.state::<Packs>();
        let bytes = match revision.as_deref() {
            Some(id) => packs.bound_model(&pack_id, asset_id, main, Some(id))?,
            None => packs.model(&pack_id, asset_id, main)?,
        };
        // A large read can overlap a profile change or window teardown.
        access(&window, &pack_id)?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|_| BROKEN)?
}
