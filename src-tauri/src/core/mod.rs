//! Profile identity is independent of appearance. Only this module writes profiles.json.
pub(crate) mod chat;
mod groups;
pub mod speech;
mod storage;
pub mod studio;
use crate::tts::model::{Preferences, TtsConfig};
use studio::{Dialogue, Grant, Studio};
#[cfg(test)]
mod tests;

use groups::{Group, GroupEdit};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, sync::Mutex};
use storage::Store;
use tauri::{Emitter, Manager, State, WebviewWindow};

// Never hold this lock across an await. Serialize the binding change
// with removal of a pack so a just-checked copy cannot vanish mid-write.
pub static PACK_WRITES: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Look {
    appearance: PetId,
    pack_id: Option<String>,
}

fn valid_pack(id: &str) -> bool {
    id.strip_prefix("pack-")
        .is_some_and(|s| s.len() == 24 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
}

// Omitted keeps the previous choice. An explicit null selects the built-in.
fn requested_pack<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

const VERSION: u64 = 6;
const MAX_JS_INTEGER: u64 = (1 << 53) - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PetId {
    Codex,
    Antigravity,
    Dsh,
}

impl PetId {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::Dsh => "dsh",
        }
    }

    const IDS: [Self; 3] = [Self::Codex, Self::Antigravity, Self::Dsh];

    fn parse(id: &str) -> Result<Self, String> {
        match id {
            "codex" => Ok(Self::Codex),
            "antigravity" => Ok(Self::Antigravity),
            "dsh" => Ok(Self::Dsh),
            _ => Err("未知精灵".into()),
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Codex => "pet-codex",
            Self::Antigravity => "pet-antigravity",
            Self::Dsh => "pet-dsh",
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
pub(crate) enum Mode {
    Manual,
    Follow,
    Resident,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Shortcut {
    Ball,
    Snack,
    Sleep,
    Head,
    Spin,
    Jump,
    Heart,
    Bubble,
    Star,
}

fn default_shortcuts() -> Vec<Shortcut> {
    vec![Shortcut::Ball, Shortcut::Snack, Shortcut::Sleep]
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
    #[serde(default)]
    pack_id: Option<String>,
    #[serde(default)]
    previous_look: Option<Look>,
    scale: f64,
    voice: String,
    #[serde(default)]
    tts: Preferences,
    #[serde(default)]
    dialogue: Dialogue,
    #[serde(default)]
    chat: chat::Binding,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    grant: Option<Grant>,
    alerts: bool,
    #[serde(default = "default_shortcuts")]
    shortcuts: Vec<Shortcut>,
    #[serde(default)]
    dsh_enabled: bool,
    #[serde(default)]
    dsh_balance: bool,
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
    #[serde(default, rename = "packId", deserialize_with = "requested_pack")]
    pack_id: Option<Option<String>>,
    scale: Option<f64>,
    voice: Option<String>,
    tts: Option<Preferences>,
    alerts: Option<bool>,
    shortcuts: Option<Vec<Shortcut>>,
    #[serde(rename = "dshEnabled")]
    dsh_enabled: Option<bool>,
    #[serde(rename = "dshBalance")]
    dsh_balance: Option<bool>,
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
                PetId::Dsh => "小鲸",
            }
            .into(),
            appearance: id,
            pack_id: None,
            previous_look: None,
            scale: 1.0,
            voice: String::new(),
            tts: Preferences::default(),
            dialogue: Dialogue::default(),
            chat: chat::Binding::default(),
            grant: None,
            alerts: true,
            shortcuts: default_shortcuts(),
            dsh_enabled: false,
            dsh_balance: false,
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
        if self.pack_id.as_deref().is_some_and(|id| !valid_pack(id))
            || self
                .previous_look
                .as_ref()
                .and_then(|look| look.pack_id.as_deref())
                .is_some_and(|id| !valid_pack(id))
        {
            return Err("角色包标识无效".into());
        }
        if self.shortcuts.len() > 4
            || self
                .shortcuts
                .iter()
                .enumerate()
                .any(|(i, item)| self.shortcuts[..i].contains(item))
        {
            return Err("快捷菜单最多可选 4 个不同动作".into());
        }
        // Watching a desktop application never grants chat or balance access.
        if self.id == PetId::Dsh {
            if self.runtime != PetId::Dsh || (self.dsh_balance && !self.dsh_enabled) {
                return Err("DSH 对话与余额查询使用独立开关".into());
            }
        } else if self.runtime == PetId::Dsh || self.dsh_enabled || self.dsh_balance {
            return Err("仅第三只精灵可使用 DSH".into());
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

    fn bind(&mut self, runtime: PetId, account_ref: Option<String>) {
        if self.runtime != runtime || self.account_ref != account_ref {
            self.runtime = runtime;
            self.account_ref = account_ref;
            // Async consumers must match both pet id and generation.
            self.generation += 1;
        }
    }

    fn apply(&mut self, patch: ProfilePatch) -> Result<(), String> {
        if patch.dsh_enabled.is_some() || patch.dsh_balance.is_some() {
            if self.id != PetId::Dsh {
                return Err("仅第三只精灵可使用 DSH".into());
            }
            if let Some(value) = patch.dsh_enabled {
                if value != self.dsh_enabled {
                    self.generation += 1;
                    self.account_ref = None;
                    self.dsh_enabled = value;
                    self.dsh_balance = false;
                }
            }
            if let Some(value) = patch.dsh_balance {
                self.dsh_balance = value;
            }
        }
        if let Some(name) = patch.name {
            self.name = name.trim().to_owned();
        }
        let appearance = patch.appearance.unwrap_or(self.appearance);
        let pack_id = patch.pack_id.unwrap_or_else(|| self.pack_id.clone());
        if self.appearance != appearance || self.pack_id != pack_id {
            self.previous_look = Some(Look {
                appearance: self.appearance,
                pack_id: self.pack_id.take(),
            });
            self.appearance = appearance;
            self.pack_id = pack_id;
        }
        if let Some(scale) = patch.scale {
            groups::check_scale(scale)?;
            self.scale = scale;
        }
        if let Some(voice) = patch.voice {
            self.voice = voice.trim().to_owned();
            self.tts = Preferences::migrate(&self.voice);
        }
        if let Some(prefs) = patch.tts {
            self.voice.clear();
            self.tts = prefs;
        }
        if let Some(alerts) = patch.alerts {
            self.alerts = alerts;
        }
        if let Some(shortcuts) = patch.shortcuts {
            self.shortcuts = shortcuts;
        }
        if let Some(mode) = patch.mode {
            if self.id == PetId::Dsh && !self.dsh_enabled && mode == Mode::Follow {
                return Err("请先启用 DSH 精灵".into());
            }
            self.mode = mode;
        }
        self.app = patch.app.unwrap_or(self.app);
        let runtime = patch.runtime.unwrap_or(self.runtime);
        if runtime != self.runtime {
            self.bind(runtime, None);
        }
        self.validate()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    schema_version: u64,
    pets: [Profile; 3],
    tts: TtsConfig,
    studio: Studio,
    chat: chat::Chat,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            schema_version: VERSION,
            pets: PetId::IDS.map(Profile::new),
            tts: TtsConfig::default(),
            studio: Studio::default(),
            chat: chat::Chat::default(),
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
    #[serde(flatten, serialize_with = "chat::project")]
    config: Config,
    // Session-only. The file writer serializes Config, never Snapshot.
    groups: groups::Groups,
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
#[serde(rename_all = "camelCase")]
pub struct Visual {
    id: PetId,
    group: Group,
    name: String,
    appearance: PetId,
    pack_id: Option<String>,
    scale: f64,
    app: PetId,
    runtime: PetId,
    shortcuts: Vec<Shortcut>,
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

    pub(crate) fn dsh_enabled(&self) -> bool {
        self.store().is_ok_and(|s| {
            s.snapshot.status == Status::Ready && s.snapshot.config.pet(PetId::Dsh).dsh_enabled
        })
    }

    pub(crate) fn dsh_balance_enabled(&self) -> bool {
        self.store().is_ok_and(|s| {
            let profile = s.snapshot.config.pet(PetId::Dsh);
            s.snapshot.status == Status::Ready && profile.dsh_enabled && profile.dsh_balance
        })
    }

    pub(crate) fn matches_target(&self, target: &ai_fairy::session::Target) -> bool {
        use ai_fairy::session::Runtime;
        let Ok(id) = PetId::parse(&target.pet_id) else {
            return false;
        };
        self.store().is_ok_and(|store| {
            let pet = store.snapshot.config.pet(id);
            let expected = match target.runtime {
                Runtime::Codex => PetId::Codex,
                Runtime::Antigravity => PetId::Antigravity,
                Runtime::Dsh => PetId::Dsh,
            };
            store.snapshot.status == Status::Ready
                && (id != PetId::Dsh || pet.dsh_enabled)
                && pet.runtime == expected
                && pet.generation == target.generation
        })
    }

    pub fn bindings(&self) -> Vec<(PetId, Mode, PetId)> {
        self.store()
            .map(|s| {
                s.snapshot
                    .config
                    .pets
                    .iter()
                    .filter(|p| p.id != PetId::Dsh || p.dsh_enabled)
                    .map(|p| (p.id, p.mode, p.app))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn window_uses_pack(&self, label: &str, pack_id: &str) -> bool {
        self.visual(label)
            .is_ok_and(|v| v.pack_id.as_deref() == Some(pack_id))
    }

    // A hidden or disabled pet can still be restored. Keep the current and
    // previous looks of every slot, even when no associated window exists.
    pub(crate) fn pack_protection(&self, pack_id: &str) -> Option<&'static str> {
        let Ok(store) = self.store() else {
            return Some("unavailable");
        };
        if store.snapshot.status != Status::Ready {
            return Some("unavailable");
        }
        let pets = &store.snapshot.config.pets;
        if pets.iter().any(|p| p.pack_id.as_deref() == Some(pack_id)) {
            Some("active")
        } else if pets.iter().any(|p| {
            p.previous_look
                .as_ref()
                .and_then(|look| look.pack_id.as_deref())
                == Some(pack_id)
        }) {
            Some("previous")
        } else if store.snapshot.config.studio_references(pack_id) {
            Some("studio")
        } else {
            None
        }
    }

    pub fn pack_referenced(&self, pack_id: &str) -> bool {
        self.pack_protection(pack_id).is_some()
    }

    pub fn position(&self, id: &str) -> Option<Position> {
        let id = PetId::parse(id).ok()?;
        self.store().ok()?.snapshot.config.pet(id).position.clone()
    }

    pub(crate) fn group_scales(&self, id: &str) -> Vec<f64> {
        let (Ok(store), Ok(id)) = (self.store(), PetId::parse(id)) else {
            return vec![1.0];
        };
        let mut scales = vec![store.snapshot.config.pet(id).scale];
        scales.extend_from_slice(&store.snapshot.groups[&id].copies);
        scales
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
            group: store.snapshot.groups[&id].clone(),
            name: profile.name.clone(),
            appearance: profile.appearance,
            pack_id: profile.pack_id.clone(),
            scale: profile.scale,
            app: profile.app,
            runtime: profile.runtime,
            shortcuts: profile.shortcuts.clone(),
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
pub async fn update_group(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    pet_id: String,
    revision: u64,
    edit: GroupEdit,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let id = PetId::parse(&pet_id)?;
    let (snapshot, changed) = profiles.store()?.edit_group(id, revision, edit)?;
    if !changed.is_empty() {
        for affected in changed {
            let _ = window.emit_to(affected.label(), "profiles-changed", ());
        }
        let _ = window.emit_to("main", "profiles-changed", ());
    }
    Ok(snapshot)
}

#[tauri::command]
pub async fn update_profile(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    pet_id: String,
    revision: u64,
    patch: ProfilePatch,
    packs: State<'_, crate::packs::Packs>,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let id = PetId::parse(&pet_id)?;
    let desktop_gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _gate = if id == PetId::Dsh || patch.mode.is_some() || patch.app.is_some() {
        Some(desktop_gate.lock().await)
    } else {
        None
    };
    let _guard = PACK_WRITES.lock().map_err(|_| "角色包暂不可用")?;
    let selection = patch.pack_id.clone().flatten();
    if let Some(key) = &selection {
        if !valid_pack(key) || !packs.contains(key) {
            return Err("角色包不存在，请重新选择".into());
        }
    }
    let mut changed = false;
    let snapshot = profiles.store()?.edit(id, Some(revision), |pet| {
        let before = pet.generation;
        pet.apply(patch)?;
        changed = before != pet.generation
            && (pet.chat.choice.mode == chat::Mode::Official || id == PetId::Dsh);
        Ok(())
    })?;
    if let Some(key) = selection {
        packs.mark_used(&key);
    }
    if changed {
        window
            .state::<ai_fairy::session::Sessions>()
            .invalidate(id.as_str());
    }
    if id == PetId::Dsh {
        let enabled = profiles.dsh_enabled();
        window
            .state::<crate::adapters::Processes>()
            .set_dsh_enabled(enabled);
        window
            .state::<crate::adapters::Processes>()
            .set_dsh_balance_enabled(profiles.dsh_balance_enabled());
        if !enabled && changed {
            window.state::<crate::voice::Voice>().detach("dsh");
            crate::desktop::apply_visibility(window.app_handle(), "dsh", false)?;
            crate::follow::manual(window.app_handle(), "dsh", false);
        }
    }
    let _ = window.emit_to(id.label(), "profiles-changed", ());
    let _ = window.emit_to("main", "profiles-changed", ());
    crate::follow::refresh(window.app_handle());
    Ok(snapshot)
}

#[tauri::command]
pub async fn recover_profiles(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    source: Recovery,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let _guard = PACK_WRITES.lock().map_err(|_| "角色包暂不可用")?;
    profiles.store()?.recover(source)?;
    profiles.sync_private(&window.state::<crate::private_memory::Memory>());
    let snapshot = profiles.store()?.snapshot.clone();
    window.state::<ai_fairy::session::Sessions>().shutdown();
    window
        .state::<crate::adapters::Processes>()
        .set_dsh_enabled(profiles.dsh_enabled());
    window
        .state::<crate::adapters::Processes>()
        .set_dsh_balance_enabled(profiles.dsh_balance_enabled());
    for id in PetId::IDS {
        let _ = window.emit_to(id.label(), "profiles-changed", ());
    }
    let _ = window.emit_to("main", "profiles-changed", ());
    crate::follow::refresh(window.app_handle());
    Ok(snapshot)
}
