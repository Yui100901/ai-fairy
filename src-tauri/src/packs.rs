//! Import only through a native picker. After preview the app owns normalized
//! PNG frames, never source paths. Confirmation commits exactly what was shown.
#[path = "pack_import/decode.rs"]
mod decode;
#[path = "pack_import/formats.rs"]
mod formats;
#[cfg(test)]
#[path = "pack_import/tests.rs"]
mod tests;

use crate::core::Profiles;
use base64::{engine::general_purpose::STANDARD, Engine};
use decode::{bytes, child, not_link, MAX_JSON};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::Builder;

const FRAME_BYTES: u64 = 1024 * 1024;
const STORAGE: u64 = 256 * 1024 * 1024;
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
}

#[derive(Serialize)]
pub struct Preview {
    #[serde(flatten)]
    info: Info,
    preview: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    #[serde(flatten)]
    info: Info,
    in_use: bool,
}

struct Pending {
    info: Info,
    frames: BTreeMap<String, Vec<u8>>,
}

pub struct Packs {
    dir: PathBuf,
    pending: Mutex<Option<Pending>>,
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
    )
}

impl Packs {
    pub fn new(data: PathBuf) -> Self {
        Self {
            dir: data.join("packs-v1"),
            pending: Mutex::new(None),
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
            || info.actions.len() > 11
            || !info.regions.iter().all(Region::valid)
            || !not_link(&dir.join("idle.png"))?.is_file()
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

    fn stage(&self, source: &Path, kind: Kind) -> Result<Preview, String> {
        let mut pending = self.pending.try_lock().map_err(|_| BUSY)?;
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
            },
            frames: BTreeMap::new(),
        };
        formats::load(kind, source, &mut pack)?;
        if pack.frames.values().any(|f| f.len() as u64 > FRAME_BYTES) {
            return Err("缩放后图片仍超出限制。".into());
        }
        pack.info.actions = pack.frames.keys().cloned().collect();
        pack.info.bytes = pack.frames.values().map(|f| f.len() as u64).sum();
        let mut preview = Preview {
            info: pack.info.clone(),
            preview: STANDARD.encode(&pack.frames["idle"]),
        };
        if self
            .list()?
            .iter()
            .any(|item| item.display_name == pack.info.display_name)
        {
            preview
                .info
                .warnings
                .push("已有同名角色，确认后将另存一份。".into());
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
            if all.len() >= 256 || total > STORAGE {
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
            let info = serde_json::to_vec(&pack.info).map_err(|_| WRITE_FAILED)?;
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
                    return Ok(
                        STANDARD.encode(pack.frames.get(action).unwrap_or(&pack.frames["idle"]))
                    );
                }
            }
        }
        let info = self.installed(id).map_err(|_| BROKEN)?;
        let name = if info.actions.iter().any(|s| s == action) {
            action
        } else {
            "idle"
        };
        let path = child(&self.dir.join(id), &format!("{name}.png"))?;
        let data = bytes(&path, FRAME_BYTES)?;
        if !decode::valid_thumbnail(&data) {
            return Err(BROKEN.into());
        }
        Ok(STANDARD.encode(data))
    }

    fn remove(&self, id: &str) -> Result<(), String> {
        let _guard = self.pending.try_lock().map_err(|_| BUSY)?;
        let info = self.installed(id).map_err(|_| BROKEN)?;
        let dir = self.dir.join(id);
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
            if !info
                .actions
                .iter()
                .any(|a| name.to_str() == Some(&format!("{a}.png")))
            {
                return Err("目录含有额外文件，已停止移除。".into());
            }
            files.push(file.path());
        }
        for file in files {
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
    Ok(packs
        .list()?
        .into_iter()
        .map(|info| Installed {
            in_use: profiles.pack_referenced(&info.pack_id),
            info,
        })
        .collect())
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
pub async fn delete_pack(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
    pack_id: String,
) -> Result<(), String> {
    main_only(window.label())?;
    let _guard = crate::core::PACK_WRITES
        .lock()
        .map_err(|_| "角色包暂不可用")?;
    if profiles.pack_referenced(&pack_id) {
        return Err("形象正在使用或配置不可用，请检查绑定。".into());
    }
    packs.remove(&pack_id)
}
