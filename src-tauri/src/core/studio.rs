//! Works are reusable visual presets. Applying one never takes ownership of
//! the target's runtime identity, speech preferences or temporary copies.
use super::{
    main_only, valid_pack, Config, PetId, Profile, ProfilePatch, Profiles, Shortcut, Snapshot,
    Status, MAX_JS_INTEGER, PACK_WRITES,
};
use crate::{packs::Packs, tts::model::Kind};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tauri::{Emitter, Manager, WebviewWindow};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Voice {
    Line,
    Silent,
    Audio,
    Tts,
    PreferAudio,
    PreferTts,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Dialogue {
    #[serde(skip_serializing_if = "Option::is_none")]
    library_id: Option<String>,
    voice: Voice,
    idle_seconds: u16,
}

impl Default for Dialogue {
    fn default() -> Self {
        Self {
            library_id: None,
            voice: Voice::Line,
            idle_seconds: 90,
        }
    }
}

fn valid_book(id: &str) -> bool {
    valid_pack(id)
        || id.strip_prefix("lib-").is_some_and(|suffix| {
            suffix.len() == 24 && suffix.bytes().all(|c| c.is_ascii_alphanumeric())
        })
}

fn valid_key(key: &str) -> bool {
    valid_pack(key) || PetId::parse(key).is_ok()
}

impl Dialogue {
    fn validate(&self) -> Result<(), String> {
        if !matches!(self.idle_seconds, 0 | 10..=3600) {
            return Err("空闲间隔须为 10–3600 秒，设为 0 可关闭".into());
        }
        if self
            .library_id
            .as_deref()
            .is_some_and(|id| id != "none" && !valid_book(id))
        {
            return Err("台词库标识无效".into());
        }
        Ok(())
    }

    fn selection<'a>(&'a self, studio: &'a Studio, key: &str) -> Option<&'a str> {
        self.library_id
            .as_deref()
            .or_else(|| studio.defaults.get(key).map(String::as_str))
    }

    pub(super) fn overrides_voice(&self) -> bool {
        self.voice != Voice::Line
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Grant {
    pub(super) library_id: String,
    pub(super) service_id: String,
    pub(super) revision: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Work {
    id: String,
    name: String,
    appearance: PetId,
    pack_id: Option<String>,
    scale: f64,
    shortcuts: Vec<Shortcut>,
    dialogue: Dialogue,
}

impl Work {
    fn patch(&self) -> ProfilePatch {
        ProfilePatch {
            name: Some(self.name.clone()),
            appearance: Some(self.appearance),
            pack_id: Some(self.pack_id.clone()),
            scale: Some(self.scale),
            shortcuts: Some(self.shortcuts.clone()),
            ..Default::default()
        }
    }

    fn validate(&self) -> Result<(), String> {
        if !(1..=64).contains(&self.id.len())
            || !self
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return Err("作品编号无效".into());
        }
        if self.name.trim() != self.name {
            return Err("作品名称首尾不能含空白".into());
        }
        self.dialogue.validate()?;
        // Keep scale, name, look and menu validation identical to the editor.
        Profile::new(PetId::Codex).apply(self.patch())
    }

    fn check_assets(&self, studio: &Studio, packs: &Packs) -> Result<bool, String> {
        self.validate()?;
        let key = self.pack_id.as_deref().unwrap_or(self.appearance.as_str());
        packs.check_selection(
            self.pack_id.as_deref(),
            self.dialogue.selection(studio, key),
        )
    }
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Studio {
    revision: u64,
    defaults: BTreeMap<String, String>,
    works: Vec<Work>,
}

impl Config {
    pub(super) fn studio_references(&self, id: &str) -> bool {
        self.studio.defaults.contains_key(id)
            || self.studio.defaults.values().any(|v| v == id)
            || self.studio.works.iter().any(|w| {
                w.pack_id.as_deref() == Some(id) || w.dialogue.library_id.as_deref() == Some(id)
            })
            || self
                .pets
                .iter()
                .any(|p| p.dialogue.library_id.as_deref() == Some(id))
    }

    pub(super) fn grant_matches(&self, pet: &Profile, grant: &Grant) -> bool {
        let key = pet.pack_id.as_deref().unwrap_or(pet.appearance.as_str());
        let library = pet
            .dialogue
            .selection(&self.studio, key)
            .or(pet.pack_id.as_deref());
        library == Some(grant.library_id.as_str())
            && valid_book(&grant.library_id)
            && (pet.id != PetId::Dsh || pet.dsh_enabled)
            && !matches!(pet.dialogue.voice, Voice::Silent | Voice::Audio)
            && self.tts.resolve(&pet.tts).is_ok_and(|(service, _)| {
                service.kind != Kind::System
                    && service.service_id == grant.service_id
                    && service.revision == grant.revision
            })
    }

    // Shared by every write including regular wardrobe and TTS edits.
    // Revoked permission must not return on switching back or restoring a backup.
    pub(super) fn refresh_grants(&mut self, recovering: bool) {
        for id in PetId::IDS {
            let p = self.pet(id);
            if p.grant
                .as_ref()
                .is_some_and(|g| recovering || !self.grant_matches(p, g))
            {
                self.pet_mut(id).grant = None;
            }
        }
    }

    pub(super) fn validate_studio(&self) -> Result<(), String> {
        if self.studio.revision > MAX_JS_INTEGER
            || self
                .studio
                .defaults
                .iter()
                .any(|(key, id)| !valid_key(key) || !valid_book(id))
        {
            return Err("形象默认库或工作台版本无效".into());
        }
        let mut ids = BTreeSet::new();
        for work in &self.studio.works {
            if !ids.insert(&work.id) {
                return Err("作品编号重复".into());
            }
            work.validate()?;
        }
        for pet in &self.pets {
            pet.dialogue.validate()?;
            if pet
                .grant
                .as_ref()
                .is_some_and(|g| !self.grant_matches(pet, g))
            {
                return Err("自动朗读授权已失效，请重新确认".into());
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum StudioEdit {
    Save {
        work: Work,
    },
    Delete {
        id: String,
    },
    Default {
        key: String,
        library_id: Option<String>,
    },
    Apply {
        id: String,
        pet_id: PetId,
        revision: u64,
        grant: Option<Grant>,
    },
    Revoke {
        pet_id: PetId,
        revision: u64,
    },
}

impl StudioEdit {
    fn target(&self) -> Option<(PetId, u64)> {
        match *self {
            Self::Apply {
                pet_id, revision, ..
            }
            | Self::Revoke { pet_id, revision } => Some((pet_id, revision)),
            _ => None,
        }
    }
}

impl Profiles {
    pub(super) fn edit_studio(
        &self,
        packs: &Packs,
        revision: u64,
        edit: StudioEdit,
    ) -> Result<Snapshot, String> {
        // Pin the assets while checking them. Do not block profile reads,
        // window movement or speech cancellation on media I/O.
        let _guard = PACK_WRITES.lock().map_err(|_| "形象管理暂不可用")?;
        let studio = {
            let store = self.store()?;
            if store.snapshot.status != Status::Ready {
                return Err("精灵配置只读，请先处理恢复提示".into());
            }
            store.snapshot.config.studio.clone()
        };
        if studio.revision != revision {
            return Err("工作台已更改，请重新打开作品后再试".into());
        }
        match &edit {
            StudioEdit::Save { work } => {
                work.check_assets(&studio, packs)?;
            }
            StudioEdit::Apply { id, grant, .. } => {
                let work = studio
                    .works
                    .iter()
                    .find(|w| &w.id == id)
                    .ok_or("请先保存作品")?;
                if !work.check_assets(&studio, packs)? && grant.is_some() {
                    return Err("自动朗读需要可用的台词库".into());
                }
            }
            StudioEdit::Default { key, library_id } => {
                if !valid_key(key) {
                    return Err("形象编号无效".into());
                }
                if let Some(id) = library_id {
                    if !valid_book(id) {
                        return Err("台词库标识无效".into());
                    }
                    packs.check_selection(valid_pack(key).then_some(key), Some(id))?;
                }
            }
            _ => {}
        }
        let mut store = self.store()?;
        let mut next = store.snapshot.clone();
        let config = &mut next.config;
        if next.status != Status::Ready || config.studio.revision != revision {
            return Err("工作台已更改，请重新打开作品后再试".into());
        }
        if let Some((id, expected)) = edit.target() {
            let pet = config.pet_mut(id);
            if pet.revision != expected || (id == PetId::Dsh && !pet.dsh_enabled) {
                return Err("目标位置已更改，请重新选择".into());
            }
            pet.revision += 1;
            pet.validate()?;
        }
        let studio = &mut config.studio;
        match edit {
            StudioEdit::Save { work } => {
                if let Some(old) = studio.works.iter_mut().find(|w| w.id == work.id) {
                    *old = work;
                } else {
                    studio.works.push(work);
                }
            }
            StudioEdit::Delete { id } => {
                let index = studio
                    .works
                    .iter()
                    .position(|w| w.id == id)
                    .ok_or("作品不存在")?;
                studio.works.remove(index);
            }
            StudioEdit::Default { key, library_id } => {
                if let Some(id) = library_id {
                    studio.defaults.insert(key, id);
                } else {
                    studio.defaults.remove(&key);
                }
            }
            StudioEdit::Apply {
                id, pet_id, grant, ..
            } => {
                let work = studio
                    .works
                    .iter()
                    .find(|w| w.id == id)
                    .ok_or("请先保存作品")?;
                let pet = &mut config.pets[pet_id as usize];
                pet.apply(work.patch())?;
                pet.dialogue = work.dialogue.clone();
                pet.grant = grant;
                if let Some(grant) = &config.pet(pet_id).grant {
                    if !config.grant_matches(config.pet(pet_id), grant) {
                        return Err("台词库或语音服务已变化，请重新确认自动朗读".into());
                    }
                }
            }
            StudioEdit::Revoke { pet_id, .. } => config.pet_mut(pet_id).grant = None,
        }
        config.studio.revision += 1;
        store.commit(next, false)
    }
}

impl Profiles {
    pub fn book_referenced(&self, id: &str) -> bool {
        self.store().map_or(true, |s| {
            s.snapshot.status != Status::Ready || s.snapshot.config.studio_references(id)
        })
    }

    pub fn default_book(&self, key: &str) -> Option<String> {
        self.store()
            .ok()?
            .snapshot
            .config
            .studio
            .defaults
            .get(key)
            .cloned()
    }
}

#[tauri::command]
pub async fn edit_studio(
    window: WebviewWindow,
    revision: u64,
    edit: StudioEdit,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let app = window.app_handle().clone();
    let target = edit.target();
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        let packs = app.state::<Packs>();
        let applied = matches!(edit, StudioEdit::Apply { .. });
        let snapshot = app
            .state::<Profiles>()
            .edit_studio(&packs, revision, edit)?;
        if let Some((id, _)) = target.filter(|_| applied) {
            if let Some(key) = &snapshot.config.pet(id).pack_id {
                packs.mark_used(key);
            }
        }
        Ok::<_, String>(snapshot)
    })
    .await
    .map_err(|_| "无法保存工作台设置")??;
    if let Some((id, _)) = target {
        let _ = window.emit_to(id.label(), "profiles-changed", ());
    }
    let _ = window.emit_to("main", "profiles-changed", ());
    Ok(snapshot)
}

#[cfg(test)]
mod tests;
