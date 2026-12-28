//! Import only through a native picker. After preview the app owns normalized
//! PNG frames and isolated WebM tracks, never source paths. Confirmation commits exactly what was shown.
#[path = "pack_import/decode.rs"]
mod decode;
#[path = "pack_import/dsh.rs"]
mod dsh;
#[path = "pack_import/formats.rs"]
mod formats;
#[path = "pack_import/motion.rs"]
mod motion;
#[path = "pack_import/webm.rs"]
mod webm;
pub use motion::Chunk;
#[cfg(test)]
#[path = "pack_import/tests.rs"]
mod tests;

use crate::core::Profiles;
use base64::{engine::general_purpose::STANDARD, Engine};
use decode::{bytes, child, not_link, MAX_JSON};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::Builder;

const FRAME_BYTES: u64 = 1024 * 1024;
const STORAGE: u64 = 256 * 1024 * 1024;
const MAX_PACKS: usize = 256;
const MANIFEST: &str = "ai-fairy-v1.json";
const BROKEN: &str = "角色包已丢失或损坏，请重新导入。";
const BUSY: &str = "正在处理角色包，请稍后重试。";
const WRITE_FAILED: &str = "无法保存角色包，请检查目录权限和可用空间。";
const EXPIRED: &str = "预览已过期，请重新选择形象。";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Image,
    Folder,
    Dsh,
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

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Info {
    pack_id: String,
    display_name: String,
    attribution: String,
    bytes: u64,
    actions: Vec<String>,
    warnings: Vec<String>,
    regions: Vec<Region>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    clips: BTreeMap<String, motion::Clip>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    videos: Option<dsh::Videos>,
}

// Keep track hashes and full per-action pools in the local manifest. A picker
// listing only needs the photo flag. Playback asks for one action at a time.
fn summary<S: serde::Serializer>(info: &Info, serializer: S) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeMap;
    let mut map = serializer.serialize_map(None)?;
    map.serialize_entry("packId", &info.pack_id)?;
    map.serialize_entry("displayName", &info.display_name)?;
    map.serialize_entry("attribution", &info.attribution)?;
    map.serialize_entry("actions", &info.actions)?;
    map.serialize_entry("warnings", &info.warnings)?;
    map.serialize_entry("regions", &info.regions)?;
    map.serialize_entry("bytes", &info.bytes)?;
    if !info.clips.is_empty() {
        map.serialize_entry("clips", &info.clips)?;
    }
    if let Some(videos) = &info.videos {
        map.serialize_entry("videos", &serde_json::json!({"photo":videos.photo}))?;
    }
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
}

struct Pending {
    info: Info,
    frames: BTreeMap<String, Vec<u8>>,
    strips: tempfile::TempDir,
}

pub struct Packs {
    dir: PathBuf,
    pending: Mutex<Option<Pending>>,
    exiting: AtomicBool,
}

fn valid_id(id: &str) -> bool {
    id.strip_prefix("pack-")
        .is_some_and(|key| key.len() == 24 && key.bytes().all(|b| b.is_ascii_alphanumeric()))
}

fn valid_action(name: &str) -> bool {
    matches!(
        name,
        "idle"
            | "happy"
            | "tired"
            | "sleep"
            | "listening"
            | "thinking"
            | "talking"
            | "touched"
            | "moving"
            | "dragging"
            | "playing"
            | "low"
            | "empty"
            | "done"
            | "restored"
    )
}

impl Packs {
    pub fn new(data: PathBuf) -> Self {
        Self {
            dir: data.join("packs-v1"),
            pending: Mutex::new(None),
            exiting: AtomicBool::new(false),
        }
    }

    fn installed(&self, id: &str) -> Result<Info, String> {
        if !valid_id(id) {
            return Err(BROKEN.into());
        }
        not_link(&self.dir)?;
        let dir = child(&self.dir, id)?;
        let data = bytes(&child(&dir, MANIFEST)?, MAX_JSON)?;
        let info: Info = serde_json::from_slice(&data).map_err(|_| BROKEN)?;
        if info.pack_id != id
            || !info.actions.iter().any(|s| s == "idle")
            || !info.actions.iter().all(|s| valid_action(s))
            || info.actions.len() > 15
            || info
                .clips
                .iter()
                .any(|(name, clip)| !info.actions.contains(name) || !clip.valid())
            || !info.regions.iter().all(Region::valid)
            || info
                .videos
                .as_ref()
                .is_some_and(|v| !v.valid(&info.actions) || !info.clips.is_empty())
            || (info.videos.as_ref().is_none_or(|v| v.photo)
                && !not_link(&dir.join("idle.png"))?.is_file())
        {
            return Err(BROKEN.into());
        }
        Ok(info)
    }

    pub fn contains(&self, pack_id: &str) -> bool {
        self.installed(pack_id).is_ok()
    }

    fn list(&self) -> Result<Vec<Info>, String> {
        match self.dir.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            _ => {
                not_link(&self.dir)?;
            }
        }
        let mut out = Vec::new();
        for item in fs::read_dir(&self.dir).map_err(|_| BROKEN)? {
            let id = item.map_err(|_| BROKEN)?.file_name();
            if let Some(info) = id.to_str().and_then(|key| self.installed(key).ok()) {
                out.push(info);
            }
        }
        out.sort_by(|a, b| {
            a.display_name
                .cmp(&b.display_name)
                .then(a.pack_id.cmp(&b.pack_id))
        });
        Ok(out)
    }

    // Tauri exits the process without dropping all managed state. Wait for a
    // pending write to finish, then drop only our private preview directory.
    // A file picker that returns after this point must not stage another pack.
    pub fn shutdown(&self) {
        self.exiting.store(true, Ordering::Release);
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        *pending = None;
    }

    fn stage(&self, source: &Path, kind: Kind) -> Result<Preview, String> {
        let mut pending = self.pending.try_lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let token = Builder::new()
            .prefix("pack-")
            .rand_bytes(24)
            .tempdir()
            .map_err(|_| WRITE_FAILED)?;
        let id = token
            .path()
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(WRITE_FAILED)?
            .to_owned();
        let mut pack = Pending {
            info: Info {
                pack_id: id,
                display_name: "本地形象".into(),
                attribution: "未提供授权说明".into(),
                bytes: 0,
                actions: Vec::new(),
                warnings: Vec::new(),
                regions: Vec::new(),
                clips: BTreeMap::new(),
                videos: None,
            },
            frames: BTreeMap::new(),
            strips: token,
        };
        formats::load(kind, source, &mut pack)?;
        if pack.frames.values().any(|f| f.len() as u64 > FRAME_BYTES) {
            return Err("缩放后图片仍超出限制。".into());
        }
        pack.info.actions = match &pack.info.videos {
            Some(video) => video.actions().collect(),
            None => pack.frames.keys().cloned().collect(),
        };
        pack.info.bytes += pack.frames.values().map(|f| f.len() as u64).sum::<u64>();
        if pack.info.bytes > STORAGE {
            return Err("单个角色包超过 256 MiB，请先缩小素材。".into());
        }
        let duplicate = self
            .list()?
            .iter()
            .any(|item| item.display_name == pack.info.display_name);
        let mut preview = Preview {
            duplicate,
            max_bytes: STORAGE,
            max_packs: MAX_PACKS,
            info: pack.info.clone(),
            preview: pack
                .frames
                .get("idle")
                .map(|f| STANDARD.encode(f))
                .unwrap_or_default(),
        };
        if duplicate {
            preview
                .info
                .warnings
                .push("已有同名角色。新旧副本各自保留，其他精灵的绑定不会改变。".into());
        }
        *pending = Some(pack);
        Ok(preview)
    }

    fn finish(&self, id: &str, commit: bool) -> Result<(), String> {
        let mut lock = self.pending.try_lock().map_err(|_| BUSY)?;
        let pack = lock
            .as_ref()
            .filter(|p| p.info.pack_id == id)
            .ok_or(EXPIRED)?;
        if commit {
            fs::create_dir_all(&self.dir).map_err(|_| WRITE_FAILED)?;
            not_link(&self.dir)?;
            let all = self.list()?;
            let total = all
                .iter()
                .fold(pack.info.bytes, |n, item| n.saturating_add(item.bytes));
            // These are durable user imports, not a disposable cache. Never
            // remove an older binding to make space for a new one.
            if all.len() >= MAX_PACKS || total > STORAGE {
                return Err("本地角色空间已满，请移除不用的形象后重试。".into());
            }
            let dest = self.dir.join(id);
            if dest.try_exists().map_err(|_| WRITE_FAILED)? {
                return Err(EXPIRED.into());
            }
            let temp = Builder::new()
                .prefix(".import-")
                .tempdir_in(&self.dir)
                .map_err(|_| WRITE_FAILED)?;
            for (name, data) in &pack.frames {
                fs::write(temp.path().join(format!("{name}.png")), data)
                    .map_err(|_| WRITE_FAILED)?;
            }
            for (action, clip) in &pack.info.clips {
                for name in clip.files(action) {
                    let path = child(pack.strips.path(), &name)?;
                    fs::copy(path, temp.path().join(name)).map_err(|_| WRITE_FAILED)?;
                }
            }
            if let Some(videos) = &pack.info.videos {
                for name in videos.files() {
                    let path = child(pack.strips.path(), &name)?;
                    fs::copy(path, temp.path().join(name)).map_err(|_| WRITE_FAILED)?;
                }
            }
            let info = serde_json::to_vec(&pack.info).map_err(|_| WRITE_FAILED)?;
            if info.len() as u64 > MAX_JSON {
                return Err("角色清单过大".into());
            }
            fs::write(temp.path().join(MANIFEST), info).map_err(|_| WRITE_FAILED)?;
            fs::rename(temp.path(), dest).map_err(|_| WRITE_FAILED)?;
        }
        *lock = None;
        Ok(())
    }

    fn frame(&self, id: &str, action: &str, allow_preview: bool) -> Result<String, String> {
        if !valid_id(id) || !valid_action(action) {
            return Err("未知角色或动作".into());
        }
        if allow_preview {
            if let Ok(lock) = self.pending.try_lock() {
                if let Some(pack) = lock.as_ref().filter(|p| p.info.pack_id == id) {
                    if pack.info.videos.is_some() {
                        return Ok(pack
                            .frames
                            .get("idle")
                            .map(|f| STANDARD.encode(f))
                            .unwrap_or_default());
                    }
                    let name = motion::resolve(&pack.info, action);
                    return Ok(STANDARD.encode(&pack.frames[name]));
                }
            }
        }
        let info = self.installed(id).map_err(|_| BROKEN)?;
        let name = match &info.videos {
            Some(v) if !v.photo => return Ok(String::new()),
            Some(_) => "idle",
            None => motion::resolve(&info, action),
        };
        let path = child(&self.dir.join(id), &format!("{name}.png"))?;
        let data = bytes(&path, FRAME_BYTES)?;
        if !decode::valid_strip(&data, 1) {
            return Err(BROKEN.into());
        }
        Ok(STANDARD.encode(data))
    }

    fn chunk(
        &self,
        id: &str,
        action: &str,
        index: u32,
        allow_preview: bool,
        reduced: bool,
    ) -> Result<Chunk, String> {
        if !valid_id(id) || !valid_action(action) {
            return Err("未知角色或动作".into());
        }
        if allow_preview {
            if let Ok(lock) = self.pending.try_lock() {
                if let Some(pack) = lock.as_ref().filter(|p| p.info.pack_id == id) {
                    return motion::read(pack.strips.path(), &pack.info, action, index, reduced);
                }
            }
        }
        let info = self.installed(id).map_err(|_| BROKEN)?;
        motion::read(&self.dir.join(id), &info, action, index, reduced)
    }

    fn media(
        &self,
        id: &str,
        action: &str,
        index: u16,
        audio: bool,
        main: bool,
    ) -> Result<Vec<u8>, String> {
        if !valid_id(id) || !valid_action(action) || (audio && !main) {
            return Err("未知角色或动作".into());
        }
        if main {
            if let Ok(lock) = self.pending.try_lock() {
                if let Some(pack) = lock.as_ref().filter(|p| p.info.pack_id == id) {
                    return dsh::read(pack.strips.path(), &pack.info, action, index, audio);
                }
            }
        }
        let info = self.installed(id).map_err(|_| BROKEN)?;
        dsh::read(&self.dir.join(id), &info, action, index, audio)
    }

    // The app-owned manifest starts with the import time. Only a successful
    // saved selection updates it, never a preview or a frame read. Losing this
    // best-effort ordering hint cannot roll back a successful profile write.
    pub(crate) fn mark_used(&self, id: &str) {
        if self.installed(id).is_err() {
            return;
        }
        if let Ok(file) = fs::OpenOptions::new()
            .write(true)
            .open(self.dir.join(id).join(MANIFEST))
        {
            let _ = file.set_modified(std::time::SystemTime::now());
        }
    }

    fn inventory(&self, profiles: &Profiles) -> Result<Vec<Installed>, String> {
        Ok(self
            .list()?
            .into_iter()
            .map(|info| {
                let protection = profiles.pack_protection(&info.pack_id);
                let last_used_at = not_link(&self.dir.join(&info.pack_id).join(MANIFEST))
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .and_then(|d| u64::try_from(d.as_millis()).ok());
                Installed {
                    in_use: protection.is_some(),
                    can_remove: protection.is_none() && self.removable_files(&info).is_ok(),
                    protection,
                    last_used_at,
                    info,
                }
            })
            .collect())
    }

    fn remove_if_unused(&self, profiles: &Profiles, id: &str) -> Result<(), String> {
        // A saved binding may have changed since the user opened the dialog.
        let _guard = crate::core::PACK_WRITES
            .lock()
            .map_err(|_| "角色包暂不可用")?;
        if profiles.pack_referenced(id) {
            return Err("形象正在使用、保留用于撤销或配置不可用，请检查绑定。".into());
        }
        self.remove(id)
    }

    fn removable_files(&self, info: &Info) -> Result<Vec<PathBuf>, String> {
        let dir = self.dir.join(&info.pack_id);
        let mut permitted: BTreeSet<_> = match &info.videos {
            Some(video) => {
                let mut names = video.files();
                if video.photo {
                    names.insert("idle.png".into());
                }
                names
            }
            None => info.actions.iter().map(|s| format!("{s}.png")).collect(),
        };
        for (action, clip) in &info.clips {
            permitted.extend(clip.files(action));
        }
        let mut files = Vec::new();
        // Never recursively delete unrecognised files, even inside our own directory.
        for item in fs::read_dir(&dir).map_err(|_| BROKEN)? {
            let file = item.map_err(|_| BROKEN)?;
            let name = file.file_name();
            if !not_link(&file.path())?.is_file() {
                return Err(BROKEN.into());
            }
            if name == MANIFEST {
                continue;
            }
            if !name.to_str().is_some_and(|n| permitted.contains(n)) {
                return Err("目录含有额外文件，已停止移除。".into());
            }
            files.push(file.path());
        }
        Ok(files)
    }

    fn remove(&self, id: &str) -> Result<(), String> {
        let _guard = self.pending.try_lock().map_err(|_| BUSY)?;
        let info = self.installed(id).map_err(|_| BROKEN)?;
        let dir = self.dir.join(id);
        for file in self.removable_files(&info)? {
            fs::remove_file(file).map_err(|_| "无法移除本地副本")?;
        }
        fs::remove_file(dir.join(MANIFEST))
            .and_then(|_| fs::remove_dir(dir))
            .map_err(|_| "无法移除本地副本".into())
    }
}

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
            Kind::Folder => picker.blocking_pick_folder(),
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
pub async fn commit_pack(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    pack_id: String,
) -> Result<(), String> {
    main_only(window.label())?;
    packs.finish(&pack_id, true)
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

#[tauri::command]
pub async fn read_pack_frame(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
    pack_id: String,
    action: String,
) -> Result<String, String> {
    let main = window.label() == "main";
    if !main && !profiles.window_uses_pack(window.label(), &pack_id) {
        return Err("该精灵未绑定此角色包".into());
    }
    packs.frame(&pack_id, &action, main)
}

#[tauri::command]
pub async fn read_pack_chunk(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
    pack_id: String,
    action: String,
    index: u32,
    reduced: Option<bool>,
) -> Result<Chunk, String> {
    let main = window.label() == "main";
    if !main && !profiles.window_uses_pack(window.label(), &pack_id) {
        return Err("该精灵未绑定此角色包".into());
    }
    packs.chunk(&pack_id, &action, index, main, reduced.unwrap_or(false))
}

// A caller selects a normalized action and numeric member. Source paths and
// arbitrary file names cannot be passed over IPC. Only the picker previews audio.
#[tauri::command]
pub async fn read_pack_media(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    pack_id: String,
    action: String,
    index: u16,
    audio: bool,
) -> Result<tauri::ipc::Response, String> {
    let main = window.label() == "main";
    if !main && !profiles.window_uses_pack(window.label(), &pack_id) {
        return Err("该精灵未绑定此角色包".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        window
            .state::<Packs>()
            .media(&pack_id, &action, index, audio, main)
            .map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|_| BROKEN)?
}

#[tauri::command]
pub async fn delete_pack(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
    pack_id: String,
) -> Result<(), String> {
    main_only(window.label())?;
    packs.remove_if_unused(&profiles, &pack_id)
}
