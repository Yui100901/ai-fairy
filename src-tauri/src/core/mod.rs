//! Profile identity is independent of appearance. Only this module writes profiles.json.
pub(crate) mod affinity;
pub(crate) mod chat;
mod groups;
pub(crate) mod roster;
pub(crate) use roster::{PetId, Provider};
#[cfg(any(test, feature = "solo-host"))]
#[allow(dead_code)]
pub mod recipient_links;
#[cfg(any(test, feature = "solo-host"))]
#[allow(dead_code)]
pub mod recipient_services;
pub(crate) mod shortcut;
pub mod solo_export;
pub mod speech;
mod storage;
pub mod studio;
use crate::tts::model::{Preferences, TtsConfig};
use studio::{Dialogue, Grant, Studio};
#[cfg(test)]
mod tests;

use crate::packs::interactions::{Design as PartDesign, InputMap};
use groups::{Group, GroupEdit};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::{path::PathBuf, sync::Mutex};
use storage::Store;
pub(crate) const READBACK_ERROR: &str = "精灵配置回读不一致，已保留原配置";
use tauri::{Emitter, Manager, State, WebviewWindow};

// Never hold this lock across an await. Serialize the binding change
// with removal of a pack so a just-checked copy cannot vanish mid-write.
pub static PACK_WRITES: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Look {
    appearance: Provider,
    pack_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model_settings: Option<ModelSettings>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ModelSettings {
    pack_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mode: Option<crate::packs::DisplayMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lightweight: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    view: Option<crate::packs::ModelView>,
    #[serde(default, skip_serializing_if = "crate::packs::ClipOverrides::is_empty")]
    clips: crate::packs::ClipOverrides,
}

fn validate_look(pack: Option<&str>, settings: Option<&ModelSettings>) -> Result<(), String> {
    if pack.is_some_and(|id| !valid_pack(id)) {
        return Err("角色包标识无效".into());
    }
    if let Some(settings) = settings {
        if pack != Some(settings.pack_id.as_str()) {
            return Err("模型设置与所选形象不匹配，请重新选择形象。".into());
        }
        crate::packs::validate_clip_keys(&settings.clips)?;
        if settings.view.as_ref().is_some_and(|view| !view.valid()) {
            return Err("模型朝向、缩放或偏移超出范围。".into());
        }
    }
    Ok(())
}

#[cfg(any(feature = "solo-host", test))]
pub(crate) fn validate_embedded_view(
    packs: &crate::packs::Packs,
    id: &str,
    view: &serde_json::Value,
) -> Result<(), String> {
    let mut value = view.clone();
    let object = value.as_object_mut().ok_or("三维显示设置无效。")?;
    if object.insert("packId".into(), id.into()).is_some() {
        return Err("不接受来自其他程序的模型标识。".into());
    }
    let settings: ModelSettings =
        serde_json::from_value(value).map_err(|_| "三维显示设置无效。")?;
    validate_look(Some(id), Some(&settings))?;
    packs.check_model_settings(id, settings.mode, &settings.clips)
}

fn valid_pack(id: &str) -> bool {
    id.strip_prefix("pack-")
        .is_some_and(|s| s.len() == 24 && s.bytes().all(|b| b.is_ascii_alphanumeric()))
}

// Omitted keeps the previous choice. An explicit null clears the override.
fn requested<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(d).map(Some)
}

const VERSION: u64 = 7;
const MAX_JS_INTEGER: u64 = (1 << 53) - 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Manual,
    Follow,
    Resident,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged)]
enum Shortcut {
    Builtin(#[serde(deserialize_with = "shortcut::builtin")] String),
    Library(#[serde(deserialize_with = "shortcut::reference")] String),
}

fn default_shortcuts() -> Vec<Shortcut> {
    ai_fairy::actions::default_shortcuts()
        .map(|key| Shortcut::Builtin(key.to_owned()))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub monitor: String,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum NetworkStrip {
    #[default]
    Off,
    Hover,
    Always,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    id: PetId,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    part_designs: BTreeMap<String, PartDesign>,
    enabled: bool,
    aliases: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    behavior: Option<crate::packs::Behavior>,
    name: String,
    appearance: Provider,
    #[serde(default)]
    pack_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model_settings: Option<ModelSettings>,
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
    #[serde(default)]
    network_strip: NetworkStrip,
    #[serde(default = "default_shortcuts")]
    shortcuts: Vec<Shortcut>,
    #[serde(default)]
    dsh_enabled: bool,
    #[serde(default)]
    dsh_balance: bool,
    mode: Mode,
    app: Provider,
    runtime: Provider,
    // Only a local opaque reference supplied by a native adapter may live here.
    account_ref: Option<String>,
    generation: u64,
    revision: u64,
    position: Option<Position>,
}

// Removing an old installation is a standalone edit. It cannot be combined
// with a change of outfit, a clear of the current design or other settings.
#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum ProfileUpdate {
    ForgetDesign {
        #[serde(rename = "forgetPartDesign")]
        pack_id: String,
    },
    Edit(Box<ProfilePatch>),
}

// Whitelist user-editable fields. Position and account changes have native owners.
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfilePatch {
    #[serde(default, rename = "partDesign", deserialize_with = "requested")]
    part_design: Option<Option<PartDesign>>,
    name: Option<String>,
    aliases: Option<Vec<String>>,
    #[serde(default, deserialize_with = "requested")]
    behavior: Option<Option<crate::packs::Behavior>>,
    appearance: Option<Provider>,
    #[serde(default, rename = "packId", deserialize_with = "requested")]
    pack_id: Option<Option<String>>,
    #[serde(default, rename = "modelSettings", deserialize_with = "requested")]
    model_settings: Option<Option<ModelSettings>>,
    scale: Option<f64>,
    #[serde(rename = "groupScale")]
    group_scale: Option<groups::GroupScale>,
    voice: Option<String>,
    tts: Option<Preferences>,
    alerts: Option<bool>,
    #[serde(rename = "networkStrip")]
    network_strip: Option<NetworkStrip>,
    shortcuts: Option<Vec<Shortcut>>,
    #[serde(rename = "dshEnabled")]
    dsh_enabled: Option<bool>,
    #[serde(rename = "dshBalance")]
    dsh_balance: Option<bool>,
    mode: Option<Mode>,
    app: Option<Provider>,
    runtime: Option<Provider>,
}

impl Profile {
    fn new(id: PetId) -> Self {
        let template = Provider::template(id);
        let mut chat = chat::Binding::default();
        if template == Provider::Unbound {
            chat.choice.mode = chat::Mode::Off;
        }
        Self {
            id,
            enabled: id != PetId::Dsh,
            part_designs: BTreeMap::new(),
            aliases: Vec::new(),
            behavior: None,
            name: match id {
                PetId::Codex => "小白",
                PetId::Antigravity => "星星",
                PetId::Dsh => "小鲸",
                PetId::Instance(_) => "新精灵",
            }
            .into(),
            appearance: if template == Provider::Unbound {
                Provider::Codex
            } else {
                template
            },
            pack_id: None,
            model_settings: None,
            previous_look: None,
            scale: 1.0,
            voice: String::new(),
            tts: Preferences::default(),
            dialogue: Dialogue::default(),
            chat,
            grant: None,
            alerts: true,
            network_strip: NetworkStrip::Off,
            shortcuts: default_shortcuts(),
            dsh_enabled: false,
            dsh_balance: false,
            mode: Mode::Manual,
            app: template,
            runtime: template,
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
        validate_look(self.pack_id.as_deref(), self.model_settings.as_ref())?;
        if self.part_designs.len() > 16 {
            return Err("本只已存满 16 套部位标定。请在「部位互动 → 管理部位设计」核对缺失的来源，或在原形象上恢复作者设置并保存。".into());
        }
        if self
            .part_designs
            .iter()
            .any(|(key, design)| !valid_pack(key) || *key != design.pack_id || !design.bounded())
        {
            return Err("部位标定的形象不匹配或内容超限，请检查标定内容".into());
        }
        if let Some(look) = &self.previous_look {
            validate_look(look.pack_id.as_deref(), look.model_settings.as_ref())?;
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
        if self.appearance == Provider::Unbound
            || self
                .previous_look
                .as_ref()
                .is_some_and(|l| l.appearance == Provider::Unbound)
            || (self.mode == Mode::Follow && self.app == Provider::Unbound)
        {
            return Err("请选择有效的内置外观或跟随程序".into());
        }
        if self.aliases.len() > 8
            || self
                .aliases
                .iter()
                .any(|a| a.is_empty() || !valid_text(a, 12))
        {
            return Err("别名最多 8 项，每项 1–12 字".into());
        }
        if self.dsh_balance && !self.dsh_enabled
            || self.dsh_enabled && self.runtime != Provider::Dsh
        {
            return Err("请先选择并启用 DSH".into());
        }
        if let Some(b) = &self.behavior {
            b.validate()?;
        }
        if self.name.is_empty() || !valid_text(&self.name, 12) {
            return Err("昵称须为 1 至 12 个可见字符".into());
        }
        if !valid_text(&self.voice, 48) {
            return Err("音色名称最长 48 个字符".into());
        }
        // Existing profiles allowed arbitrary fractions in the old range.
        // Preserve those on read and unrelated edits. New writes always step by 5%.
        if !(0.75..=1.5).contains(&self.scale) {
            groups::check_scale(self.scale)?;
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

    fn bind(&mut self, runtime: Provider, account_ref: Option<String>) {
        if self.runtime != runtime || self.account_ref != account_ref {
            self.runtime = runtime;
            self.account_ref = account_ref;
            // Async consumers must match both pet id and generation.
            self.generation += 1;
        }
    }

    fn apply(&mut self, patch: ProfilePatch) -> Result<(), String> {
        if let Some(change) = patch.part_design {
            if patch.pack_id.is_some() || patch.appearance.is_some() {
                return Err("请先保存换装，再编辑部位".into());
            }
            let key = self.pack_id.as_deref().ok_or("请选择已安装的形象")?;
            if let Some(design) = change {
                if design.pack_id != key {
                    return Err("形象已更换，请重新打开部位互动".into());
                }
                self.part_designs.insert(key.into(), design);
            } else {
                self.part_designs.remove(key);
            }
        }
        if patch.dsh_enabled.is_some() || patch.dsh_balance.is_some() {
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
        if let Some(aliases) = patch.aliases {
            self.aliases = aliases;
        }
        if let Some(behavior) = patch.behavior {
            self.behavior = behavior
        }
        if let Some(name) = patch.name {
            self.name = name.trim().to_owned();
        }
        let appearance = patch.appearance.unwrap_or(self.appearance);
        let pack_id = patch.pack_id.unwrap_or_else(|| self.pack_id.clone());
        let settings = match patch.model_settings {
            Some(settings) => settings,
            None if self.pack_id == pack_id => self.model_settings.clone(),
            None => None,
        };
        if self.appearance != appearance
            || self.pack_id != pack_id
            || self.model_settings != settings
        {
            self.previous_look = Some(Look {
                appearance: self.appearance,
                pack_id: self.pack_id.take(),
                model_settings: self.model_settings.take(),
            });
            self.appearance = appearance;
            self.pack_id = pack_id;
            self.model_settings = settings;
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
        if let Some(display) = patch.network_strip {
            self.network_strip = display;
        }
        if let Some(alerts) = patch.alerts {
            self.alerts = alerts;
        }
        if let Some(shortcuts) = patch.shortcuts {
            self.shortcuts = shortcuts;
        }
        if let Some(mode) = patch.mode {
            self.mode = mode;
        }
        self.app = patch.app.unwrap_or(self.app);
        let runtime = patch.runtime.unwrap_or(self.runtime);
        if runtime != self.runtime {
            if runtime != Provider::Dsh {
                self.dsh_enabled = false;
                self.dsh_balance = false;
            }
            self.bind(runtime, None);
        }
        self.validate()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Config {
    schema_version: u64,
    pets: Vec<Profile>,
    roster_revision: u64,
    tts: TtsConfig,
    studio: Studio,
    chat: chat::Chat,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            schema_version: VERSION,
            pets: PetId::TEMPLATES.map(Profile::new).into(),
            roster_revision: 0,
            tts: TtsConfig::default(),
            studio: Studio::default(),
            chat: chat::Chat::default(),
        }
    }
}

impl Config {
    // Match petLabel() on the enabled cards without sharing the roster with a pet window.
    fn display_id<'a>(&self, pet: &'a Profile) -> Option<&'a str> {
        let short = pet.id.short_id();
        let mut display = None;
        for other in &self.pets {
            if other.enabled && other.id != pet.id && other.name == pet.name {
                if other.id.short_id() == short {
                    return Some(pet.id.as_str());
                }
                display = Some(short);
            }
        }
        display
    }

    fn find(&self, id: PetId) -> Option<&Profile> {
        self.pets.iter().find(|p| p.id == id)
    }
    fn require(&self, id: PetId) -> Result<&Profile, String> {
        self.find(id).ok_or_else(|| "精灵已删除或不存在".into())
    }
    fn require_mut(&mut self, id: PetId) -> Result<&mut Profile, String> {
        self.pets
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or_else(|| "精灵已删除或不存在".into())
    }
    #[cfg(test)]
    fn pet(&self, id: PetId) -> &Profile {
        self.require(id).unwrap()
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
    legacy_isolated: bool,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    interaction_map: Option<InputMap>,
    network_strip: NetworkStrip,
    id: PetId,
    #[serde(skip_serializing_if = "Option::is_none")]
    display_id: Option<String>,
    group: Group,
    name: String,
    appearance: Provider,
    pack_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_settings: Option<ModelSettings>,
    scale: f64,
    app: Provider,
    runtime: Provider,
    shortcuts: Vec<Shortcut>,
    revision: u64,
}

pub struct Profiles(Mutex<Store>);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct QuotaOwner {
    pub id: PetId,
    pub revision: u64,
    pub generation: u64,
    pub runtime: Provider,
    pub enabled: bool,
    pub alerts: bool,
    pub wallet: bool,
}

impl Profiles {
    pub fn open(dir: PathBuf) -> Self {
        Self(Mutex::new(Store::open(dir)))
    }

    fn store(&self) -> Result<std::sync::MutexGuard<'_, Store>, String> {
        self.0.lock().map_err(|_| "精灵配置暂不可用".into())
    }

    pub(crate) fn quota_roster(&self) -> Vec<QuotaOwner> {
        self.store()
            .ok()
            .filter(|s| s.snapshot.status == Status::Ready)
            .map(|s| {
                s.snapshot
                    .config
                    .pets
                    .iter()
                    .map(|p| QuotaOwner {
                        id: p.id,
                        revision: p.revision,
                        generation: p.generation,
                        runtime: p.runtime,
                        enabled: p.enabled,
                        alerts: p.alerts,
                        wallet: p.dsh_enabled && p.dsh_balance,
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(crate) fn dsh_enabled(&self) -> bool {
        self.store().is_ok_and(|s| {
            s.snapshot.status == Status::Ready
                && s.snapshot
                    .config
                    .pets
                    .iter()
                    .any(|p| p.enabled && p.dsh_enabled)
        })
    }
    pub(crate) fn dsh_balance_owners(&self) -> Vec<(PetId, u64)> {
        let mut ids: Vec<_> = self
            .store()
            .ok()
            .filter(|s| s.snapshot.status == Status::Ready)
            .map(|s| {
                s.snapshot
                    .config
                    .pets
                    .iter()
                    .filter(|p| p.enabled && p.dsh_enabled && p.dsh_balance)
                    .map(|p| (p.id, p.revision))
                    .collect()
            })
            .unwrap_or_default();
        ids.sort_unstable();
        ids
    }

    pub(crate) fn dsh_balance_enabled(&self) -> bool {
        self.store().is_ok_and(|s| {
            s.snapshot.status == Status::Ready
                && s.snapshot
                    .config
                    .pets
                    .iter()
                    .any(|p| p.enabled && p.dsh_enabled && p.dsh_balance)
        })
    }
    pub(crate) fn matches_target(&self, target: &ai_fairy::session::Target) -> bool {
        let Ok(id) = PetId::parse(&target.pet_id) else {
            return false;
        };
        self.store().is_ok_and(|s| {
            s.snapshot.status == Status::Ready
                && s.snapshot.config.find(id).is_some_and(|p| {
                    p.enabled
                        && (target.recording_only() || p.runtime != Provider::Dsh || p.dsh_enabled)
                        && p.runtime.matches(target.runtime)
                        && p.generation == target.generation
                })
        })
    }
    pub fn bindings(&self) -> Vec<(PetId, Mode, Provider)> {
        self.store()
            .ok()
            .filter(|s| s.snapshot.status == Status::Ready)
            .map(|s| {
                s.snapshot
                    .config
                    .pets
                    .iter()
                    .filter(|p| p.enabled)
                    .map(|p| (p.id, p.mode, p.app))
                    .collect()
            })
            .unwrap_or_default()
    }
    pub(crate) fn social_ids(&self) -> Option<std::collections::BTreeSet<String>> {
        let store = self.store().ok()?;
        (store.snapshot.status == Status::Ready).then(|| {
            store
                .snapshot
                .config
                .pets
                .iter()
                .map(|p| p.id.as_str().to_owned())
                .collect()
        })
    }

    pub(crate) fn social_identity(&self, id: PetId) -> Option<(u64, String, bool)> {
        let store = self.store().ok()?;
        let pet = store.snapshot.config.find(id)?;
        (store.snapshot.status == Status::Ready && pet.enabled).then(|| {
            (
                pet.revision,
                pet.pack_id
                    .as_deref()
                    .unwrap_or(pet.appearance.as_str())
                    .to_owned(),
                store.snapshot.groups[&id].copies.is_empty(),
            )
        })
    }

    pub fn active_instance(&self, id: PetId) -> bool {
        self.store().is_ok_and(|s| {
            s.snapshot.status == Status::Ready
                && s.snapshot.config.find(id).is_some_and(|p| p.enabled)
        })
    }
    pub fn desktop_pets(&self) -> Vec<(PetId, String)> {
        self.store()
            .ok()
            .filter(|s| s.snapshot.status == Status::Ready)
            .map(|s| {
                s.snapshot
                    .config
                    .pets
                    .iter()
                    .filter(|p| p.enabled)
                    .map(|p| {
                        let name = match s.snapshot.config.display_id(p) {
                            Some(id) => format!("{} · {id}", p.name),
                            None => p.name.clone(),
                        };
                        (p.id, name)
                    })
                    .collect()
            })
            .unwrap_or_default()
    }
    pub fn window_uses_pack(&self, id: PetId, pack_id: &str) -> bool {
        self.visual(id)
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
        self.store()
            .ok()?
            .snapshot
            .config
            .find(id)?
            .position
            .clone()
    }

    pub(crate) fn group_scales(&self, id: &str) -> Vec<f64> {
        let (Ok(store), Ok(id)) = (self.store(), PetId::parse(id)) else {
            return vec![1.0];
        };
        let Some(p) = store.snapshot.config.find(id) else {
            return vec![];
        };
        let mut scales = vec![p.scale];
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

    fn visual(&self, id: PetId) -> Result<Visual, String> {
        let store = self.store()?;
        let profile = store.snapshot.config.require(id)?;
        if !profile.enabled || store.snapshot.status != Status::Ready {
            return Err("精灵已停用".into());
        }
        Ok(Visual {
            interaction_map: None,
            network_strip: profile.network_strip,
            id,
            group: store.snapshot.groups[&id].clone(),
            name: profile.name.clone(),
            display_id: store.snapshot.config.display_id(profile).map(str::to_owned),
            appearance: profile.appearance,
            pack_id: profile.pack_id.clone(),
            model_settings: profile.model_settings.clone(),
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
    let owner = crate::desktop::pet_id(&window)?;
    let mut view = profiles.visual(owner)?;
    if let Some(id) = &view.pack_id {
        let design = profiles.current_design(owner, id, Some(view.revision))?;
        view.interaction_map = window
            .state::<crate::packs::Packs>()
            .input_map(id, design.as_ref());
    }
    Ok(view)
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
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let (snapshot, changed) = profiles.store()?.edit_group(id, revision, edit)?;
    if !changed.is_empty() {
        for affected in changed {
            crate::desktop::group_changed(window.app_handle(), affected);
            crate::desktop::notify_profile(window.app_handle(), affected);
        }
        let _ = window.emit_to("main", "profiles-changed", ());
    }
    Ok(snapshot)
}

impl Profiles {
    fn forget_part_design(
        &self,
        packs: &crate::packs::Packs,
        id: PetId,
        revision: u64,
        pack_id: &str,
    ) -> Result<Snapshot, String> {
        let _guard = PACK_WRITES.lock().map_err(|_| "角色包暂不可用")?;
        packs.with_missing_installation(pack_id, || {
            self.store()?.edit(id, Some(revision), |pet| {
                if !pet.enabled || pet.pack_id.as_deref() == Some(pack_id) {
                    return Err("请核对精灵状态。当前穿戴的形象只能使用「恢复作者设置」。".into());
                }
                pet.part_designs
                    .remove(pack_id)
                    .ok_or("未找到本只的这套标定，请刷新后重试")?;
                Ok(())
            })
        })
    }
}

#[tauri::command]
pub async fn update_profile(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    pet_id: String,
    revision: u64,
    patch: ProfileUpdate,
    packs: State<'_, crate::packs::Packs>,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let id = PetId::parse(&pet_id)?;
    let desktop_gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _gate = desktop_gate.lock().await;
    let patch = match patch {
        ProfileUpdate::Edit(patch) => *patch,
        ProfileUpdate::ForgetDesign { pack_id } => {
            let snapshot = profiles.forget_part_design(&packs, id, revision, &pack_id)?;
            crate::desktop::notify_profile(window.app_handle(), id);
            let _ = window.emit_to("main", "profiles-changed", ());
            return Ok(snapshot);
        }
    };
    let _guard = PACK_WRITES.lock().map_err(|_| "角色包暂不可用")?;
    let selection = patch.pack_id.clone().flatten();
    if let Some(Some(design)) = &patch.part_design {
        packs.check_design(design)?;
    }
    if let Some(key) = &selection {
        if !valid_pack(key) || !packs.contains(key) {
            return Err("角色包不存在，请重新选择".into());
        }
    }
    let mut changed = false;
    let mut store = profiles.store()?;
    if let Some(items) = patch.shortcuts.as_ref() {
        shortcut::validate_new(&packs, &store.snapshot.config.require(id)?.shortcuts, items)?;
    }
    let check = patch.behavior.is_some()
        || patch.model_settings.is_some()
        || patch.pack_id.is_some()
        || patch.appearance.is_some();
    let (snapshot, affected) = store.edit_profile(id, revision, patch, |config, pet| {
        if check {
            config.validate_rules(pet, &packs)?;
        }
        changed = config.require(id)?.generation != pet.generation
            && pet.chat.choice.mode == chat::Mode::Official;
        Ok(())
    })?;
    drop(store);
    if let Some(key) = selection {
        packs.mark_used(&key);
    }
    if changed {
        window
            .state::<ai_fairy::session::Sessions>()
            .invalidate(id.as_str());
    }
    drop(_guard);
    roster::reconcile(window.app_handle(), &profiles);
    for pet_id in affected {
        crate::desktop::notify_profile(window.app_handle(), pet_id);
    }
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
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _gate = gate.lock().await;
    let _guard = PACK_WRITES.lock().map_err(|_| "角色包暂不可用")?;
    profiles.store()?.recover(source)?;
    drop(_guard);
    profiles.sync_private(&window.state::<crate::private_memory::Memory>());
    let snapshot = profiles.store()?.snapshot.clone();
    window.state::<ai_fairy::session::Sessions>().shutdown();
    window
        .state::<crate::adapters::Processes>()
        .set_dsh_enabled(profiles.dsh_enabled());
    window
        .state::<crate::adapters::Processes>()
        .set_dsh_balance_enabled(profiles.dsh_balance_enabled());
    roster::reconcile(window.app_handle(), &profiles);
    for id in snapshot.config.pets.iter().map(|p| p.id) {
        crate::desktop::notify_profile(window.app_handle(), id);
    }
    let _ = window.emit_to("main", "profiles-changed", ());
    crate::follow::refresh(window.app_handle());
    Ok(snapshot)
}

// Serialize recipe publication with roster deletion, independently of motion and display.
pub(crate) static RECIPE_WRITES: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
