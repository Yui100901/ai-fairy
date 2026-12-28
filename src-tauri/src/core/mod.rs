//! Profile identity is independent of appearance. Only this module writes profiles.json.
mod storage;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};
use storage::Store;
use tauri::{Emitter, State, WebviewWindow};

const VERSION: u64 = 1;
const MAX_JS_INTEGER: u64 = (1 << 53) - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum PetId {
    Codex,
    Antigravity,
}

impl PetId {
    const IDS: [Self; 2] = [Self::Codex, Self::Antigravity];

    fn parse(id: &str) -> Result<Self, String> {
        match id {
            "codex" => Ok(Self::Codex),
            "antigravity" => Ok(Self::Antigravity),
            _ => Err("未知精灵".into()),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Codex => "pet-codex",
            Self::Antigravity => "pet-antigravity",
        }
    }

    fn from_window(label: &str) -> Result<Self, String> {
        Self::IDS
            .into_iter()
            .find(|id| id.label() == label)
            .ok_or_else(|| "仅精灵窗口可读取自身外观".into())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Manual,
    Follow,
    Resident,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub monitor: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    id: PetId,
    name: String,
    appearance: PetId,
    scale: f64,
    voice: String,
    alerts: bool,
    mode: Mode,
    app: PetId,
    runtime: PetId,
    // Only a local opaque reference supplied by a native adapter may live here.
    account_ref: Option<String>,
    generation: u64,
    revision: u64,
    position: Option<Position>,
}

// Whitelist user-editable fields. Position and account changes have native owners.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfilePatch {
    name: Option<String>,
    appearance: Option<PetId>,
    scale: Option<f64>,
    voice: Option<String>,
    alerts: Option<bool>,
    mode: Option<Mode>,
    app: Option<PetId>,
    runtime: Option<PetId>,
}

impl Profile {
    fn new(id: PetId) -> Self {
        Self {
            id,
            name: match id {
                PetId::Codex => "小白",
                PetId::Antigravity => "星星",
            }
            .into(),
            appearance: id,
            scale: 1.0,
            voice: String::new(),
            alerts: true,
            mode: Mode::Manual,
            app: id,
            runtime: id,
            account_ref: None,
            generation: 1,
            revision: 0,
            position: None,
        }
    }

    fn validate(&self) -> Result<(), String> {
        fn valid_text(s: &str, limit: usize) -> bool {
            s == s.trim() && s.chars().count() <= limit && !s.chars().any(char::is_control)
        }
        if self.name.is_empty() || !valid_text(&self.name, 12) {
            return Err("昵称须为 1 至 12 个可见字符".into());
        }
        if !valid_text(&self.voice, 48) {
            return Err("音色名称最长 48 个字符".into());
        }
        if !(0.75..=1.5).contains(&self.scale) {
            return Err("精灵缩放范围为 75% 到 150%".into());
        }
        if self.position.as_ref().is_some_and(|p| {
            !valid_text(&p.monitor, 255)
                || p.x.abs() > 1_000_000.0
                || p.y.abs() > 1_000_000.0
                || !p.x.is_finite()
                || !p.y.is_finite()
        }) {
            return Err("无效的显示器位置".into());
        }
        if self.generation == 0
            || self.generation > MAX_JS_INTEGER
            || self.revision > MAX_JS_INTEGER
            || self.account_ref.as_ref().is_some_and(|s| {
                !s.strip_prefix("acct-").is_some_and(|id| {
                    (16..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_hexdigit())
                })
            })
        {
            return Err("无效的精灵绑定".into());
        }
        Ok(())
    }

    fn bind(&mut self, app: PetId, runtime: PetId, account_ref: Option<String>) {
        if self.app != app || self.runtime != runtime || self.account_ref != account_ref {
            self.app = app;
            self.runtime = runtime;
            self.account_ref = account_ref;
            // Async consumers must match both pet id and generation.
            self.generation += 1;
        }
    }

    fn apply(&mut self, patch: ProfilePatch) -> Result<(), String> {
        if let Some(name) = patch.name {
            self.name = name.trim().to_owned();
        }
        if let Some(appearance) = patch.appearance {
            self.appearance = appearance;
        }
        if let Some(scale) = patch.scale {
            self.scale = scale;
        }
        if let Some(voice) = patch.voice {
            self.voice = voice.trim().to_owned();
        }
        if let Some(alerts) = patch.alerts {
            self.alerts = alerts;
        }
        if let Some(mode) = patch.mode {
            self.mode = mode;
        }
        let app = patch.app.unwrap_or(self.app);
        let runtime = patch.runtime.unwrap_or(self.runtime);
        if (app, runtime) != (self.app, self.runtime) {
            self.bind(app, runtime, None);
        }
        self.validate()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    schema_version: u64,
    pets: [Profile; 2],
}

impl Default for Config {
    fn default() -> Self {
        Self {
            schema_version: VERSION,
            pets: PetId::IDS.map(Profile::new),
        }
    }
}

impl Config {
    // All reads pass through the same identity validation and canonical order.
    fn pet_mut(&mut self, id: PetId) -> &mut Profile {
        &mut self.pets[id as usize]
    }

    fn pet(&self, id: PetId) -> &Profile {
        &self.pets[id as usize]
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Ready,
    Damaged,
    Future,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    #[serde(flatten)]
    config: Config,
    status: Status,
    has_backup: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Recovery {
    Backup,
    Defaults,
}

#[derive(Serialize)]
pub struct Visual {
    id: PetId,
    name: String,
    appearance: PetId,
    scale: f64,
    app: PetId,
    revision: u64,
}

pub struct Profiles(Mutex<Store>);

impl Profiles {
    pub fn open(dir: PathBuf) -> Self {
        Self(Mutex::new(Store::open(dir)))
    }

    fn store(&self) -> Result<std::sync::MutexGuard<'_, Store>, String> {
        self.0.lock().map_err(|_| "精灵配置暂不可用".into())
    }

    pub fn position(&self, id: &str) -> Option<Position> {
        let id = PetId::parse(id).ok()?;
        self.store().ok()?.snapshot.config.pet(id).position.clone()
    }

    pub fn scale(&self, id: &str) -> f64 {
        match (self.store(), PetId::parse(id)) {
            (Ok(store), Ok(id)) => store.snapshot.config.pet(id).scale,
            _ => 1.0,
        }
    }

    pub fn save_position(&self, id: &str, position: Option<Position>) -> Result<(), String> {
        let id = PetId::parse(id)?;
        self.store()?.edit(id, None, |pet| {
            pet.position = position;
            pet.validate()
        })?;
        Ok(())
    }

    fn visual(&self, label: &str) -> Result<Visual, String> {
        let id = PetId::from_window(label)?;
        let store = self.store()?;
        let profile = store.snapshot.config.pet(id);
        Ok(Visual {
            id,
            name: profile.name.clone(),
            appearance: profile.appearance,
            scale: profile.scale,
            app: profile.app,
            revision: profile.revision,
        })
    }
}

fn main_only(label: &str) -> Result<(), String> {
    if label == "main" {
        Ok(())
    } else {
        Err("仅主窗口可以管理精灵配置".into())
    }
}

#[tauri::command]
pub fn get_profiles(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    Ok(profiles.store()?.snapshot.clone())
}

#[tauri::command]
pub fn get_pet_visual(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
) -> Result<Visual, String> {
    profiles.visual(window.label())
}

#[tauri::command]
pub async fn update_profile(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    pet_id: String,
    revision: u64,
    patch: ProfilePatch,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let id = PetId::parse(&pet_id)?;
    let snapshot = profiles
        .store()?
        .edit(id, Some(revision), |pet| pet.apply(patch))?;
    let _ = window.emit_to(id.label(), "profiles-changed", ());
    let _ = window.emit_to("main", "profiles-changed", ());
    Ok(snapshot)
}

#[tauri::command]
pub async fn recover_profiles(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    source: Recovery,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let snapshot = profiles.store()?.recover(source)?;
    for id in PetId::IDS {
        let _ = window.emit_to(id.label(), "profiles-changed", ());
    }
    let _ = window.emit_to("main", "profiles-changed", ());
    Ok(snapshot)
}
