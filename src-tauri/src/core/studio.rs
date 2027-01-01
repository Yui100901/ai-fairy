//! Works are reusable visual presets. Applying one never takes ownership of
//! the target's runtime identity, speech preferences or temporary copies.
use super::{
    main_only, valid_pack, Config, ModelSettings, PartDesign, PetId, Profile, ProfilePatch,
    Profiles, Provider, Shortcut, Snapshot, Status, MAX_JS_INTEGER, PACK_WRITES,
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
    valid_pack(key) || matches!(key, "codex" | "antigravity" | "dsh")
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) expressive: Option<bool>,
    pub(super) library_id: String,
    pub(super) service_id: String,
    pub(super) revision: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Work {
    id: String,
    name: String,
    appearance: Provider,
    pack_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    model_settings: Option<ModelSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    part_design: Option<Box<PartDesign>>,
    scale: f64,
    shortcuts: Vec<Shortcut>,
    dialogue: Dialogue,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    persona: Option<crate::packs::Persona>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    behavior: Option<crate::packs::Behavior>,
}

impl Work {
    fn look_patch(&self) -> ProfilePatch {
        // Applying a saved look also restores its choice to use package defaults.
        ProfilePatch {
            appearance: Some(self.appearance),
            pack_id: Some(self.pack_id.clone()),
            model_settings: Some(self.model_settings.clone()),
            ..Default::default()
        }
    }

    fn patch(&self) -> ProfilePatch {
        ProfilePatch {
            name: Some(self.name.clone()),
            scale: Some(self.scale),
            shortcuts: Some(self.shortcuts.clone()),
            ..self.look_patch()
        }
    }

    // Keep this out of look_patch: a wardrobe change alone must preserve
    // the target's own overlay, even when the work contains a design.
    fn apply_parts(&self, pet: &mut Profile) -> Result<(), String> {
        let design = self.part_design.as_deref().ok_or("作品没有保存部位设计")?;
        pet.apply(ProfilePatch {
            part_design: Some(Some(design.clone())),
            ..Default::default()
        })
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
        if self
            .part_design
            .as_ref()
            .is_some_and(|d| self.pack_id.as_deref() != Some(d.pack_id.as_str()) || !d.bounded())
        {
            return Err("部位设计与作品形象不符或内容超限，请重新选择".into());
        }
        if let Some(p) = &self.persona {
            p.validate()?;
        }
        if let Some(b) = &self.behavior {
            b.validate()?;
        }
        self.dialogue.validate()?;
        // Keep scale, name, look and menu validation identical to the editor.
        Profile::new(PetId::Codex).apply(self.patch())
    }

    fn check_assets(&self, studio: &Studio, packs: &Packs) -> Result<bool, String> {
        self.validate()?;
        if let Some(design) = &self.part_design {
            packs.check_design(design)?;
        }
        if let Some(settings) = &self.model_settings {
            packs.check_model_settings(&settings.pack_id, settings.mode, &settings.clips)?;
        }
        let key = self.pack_id.as_deref().unwrap_or(self.appearance.as_str());
        if let Some(b) = &self.behavior {
            packs.validate_behavior(
                b,
                self.dialogue
                    .selection(studio, key)
                    .or(self.pack_id.as_deref()),
            )?;
        }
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
    pub(super) fn apply_new_work(
        &self,
        p: &mut Profile,
        key: &str,
        revision: Option<u64>,
        packs: &Packs,
    ) -> Result<(), String> {
        if revision != Some(self.studio.revision) {
            return Err("工作台已更改，请重新选择作品".into());
        }
        let work = self
            .studio
            .works
            .iter()
            .find(|w| w.id == key)
            .ok_or("作品已删除")?;
        work.check_assets(&self.studio, packs)?;
        p.apply(work.patch())?;
        if work.part_design.is_some() {
            work.apply_parts(p)?;
        }
        p.dialogue = work.dialogue.clone();
        p.behavior = work.behavior.clone();
        Ok(())
    }

    pub(super) fn validate_rules(&self, p: &Profile, packs: &Packs) -> Result<(), String> {
        if let Some(settings) = &p.model_settings {
            packs.check_model_settings(&settings.pack_id, settings.mode, &settings.clips)?;
        }
        let key = p.pack_id.as_deref().unwrap_or(p.appearance.as_str());
        let library = p
            .dialogue
            .selection(&self.studio, key)
            .or(p.pack_id.as_deref());
        if let Some(local) = &p.behavior {
            packs.validate_behavior(local, library)?;
        }
        if let Some(id) = &p.pack_id {
            if let Some(mut preset) = packs.behavior(id)? {
                // A locally selected candidate list supersedes the pack's list.
                preset.events.retain(|scene, _| {
                    p.behavior
                        .as_ref()
                        .and_then(|b| b.events.get(scene))
                        .and_then(|r| r.line_ids.as_ref())
                        .is_none()
                });
                packs.validate_behavior(&preset, library)?;
            }
        }
        Ok(())
    }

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
            && pet.enabled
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
        for i in 0..self.pets.len() {
            let p = &self.pets[i];
            if p.grant
                .as_ref()
                .is_some_and(|g| recovering || !self.grant_matches(p, g))
            {
                self.pets[i].grant = None;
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
        #[serde(default)]
        details: bool,
        #[serde(default)]
        dialogue: bool,
        #[serde(default)]
        behavior: bool,
        #[serde(default)]
        parts: bool,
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
                let prior = studio
                    .works
                    .iter()
                    .find(|w| w.id == work.id)
                    .map(|w| w.shortcuts.as_slice())
                    .unwrap_or_default();
                super::shortcut::validate_new(packs, prior, &work.shortcuts)?;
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
            let pet = config.require_mut(id)?;
            if pet.revision != expected || !pet.enabled {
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
                    studio.defaults.insert(key.clone(), id);
                } else {
                    studio.defaults.remove(&key);
                }
                for w in &studio.works {
                    if w.dialogue.library_id.is_none()
                        && w.pack_id.as_deref().unwrap_or(w.appearance.as_str()) == key
                    {
                        w.check_assets(studio, packs)?;
                    }
                }
                for p in &config.pets {
                    if p.dialogue.library_id.is_none()
                        && p.pack_id.as_deref().unwrap_or(p.appearance.as_str()) == key
                    {
                        config.validate_rules(p, packs)?;
                    }
                }
            }
            StudioEdit::Apply {
                id,
                pet_id,
                grant,
                details,
                dialogue,
                behavior,
                parts,
                ..
            } => {
                let work = studio
                    .works
                    .iter()
                    .find(|w| w.id == id)
                    .ok_or("请先保存作品")?;
                let work = work.clone();
                let pet = config.require_mut(pet_id)?;
                let patch = if details {
                    // A template only supplies the initial size for new pets.
                    ProfilePatch {
                        scale: None,
                        ..work.patch()
                    }
                } else {
                    work.look_patch()
                };
                pet.apply(patch)?;
                if parts {
                    // Both patches affect the same checked snapshot. A stale
                    // design or a full overlay list aborts the entire change.
                    work.apply_parts(pet)?;
                }
                if behavior {
                    pet.behavior = work.behavior;
                }
                if dialogue {
                    pet.dialogue = work.dialogue;
                    pet.grant = grant.clone();
                }
                let pet = config.require(pet_id)?;
                config.validate_rules(pet, packs)?;
                if let Some(grant) = &grant {
                    if !dialogue || !config.grant_matches(pet, grant) {
                        return Err("台词库或语音服务已变化，请重新确认自动朗读".into());
                    }
                }
            }
            StudioEdit::Revoke { pet_id, .. } => config.require_mut(pet_id)?.grant = None,
        }
        config.studio.revision += 1;
        store.commit(next, false)
    }
}

impl Profiles {
    pub(crate) fn action_users(
        &self,
        source: &str,
    ) -> Result<Vec<crate::packs::catalog::ActionUse>, String> {
        use crate::packs::catalog::ActionUse;
        let store = self.store()?;
        if store.snapshot.status != Status::Ready {
            return Err("请先恢复本机档案".into());
        }
        let config = &store.snapshot.config;
        let mut users = BTreeSet::new();
        let mut inspect = |owner: &str, kind: &str, pack: Option<&str>, shortcuts: &[Shortcut]| {
            if pack == Some(source) {
                users.insert(ActionUse {
                    kind: kind.into(),
                    owner: owner.into(),
                    id: source.into(),
                });
            }
            for shortcut in shortcuts {
                let Some(value) = serde_json::to_value(shortcut)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_string))
                else {
                    continue;
                };
                let (scope, id) = value.split_once('/').unwrap_or(("builtin", &value));
                if scope == source {
                    users.insert(ActionUse {
                        kind: "shortcut".into(),
                        owner: owner.into(),
                        id: id.into(),
                    });
                }
            }
        };
        for p in &config.pets {
            inspect(
                p.id.as_str(),
                "instance",
                p.pack_id.as_deref(),
                &p.shortcuts,
            )
        }
        for w in &config.studio.works {
            inspect(&w.id, "work", w.pack_id.as_deref(), &w.shortcuts)
        }
        Ok(users.into_iter().collect())
    }

    // Read a narrow presentation snapshot before the worker touches media.
    // Profile, grant, and private chat data never enter the action index.
    pub(crate) fn scene_profile(&self, id: PetId) -> Result<serde_json::Value, String> {
        let store = self.store()?;
        let s = &store.snapshot;
        let p = s.config.require(id)?;
        if s.status != Status::Ready || !p.enabled {
            return Err("精灵已失效".into());
        }
        let key = p.pack_id.as_deref().unwrap_or(p.appearance.as_str());
        let library = p
            .dialogue
            .selection(&s.config.studio, key)
            .or(p.pack_id.as_deref())
            .filter(|id| *id != "none");
        Ok(serde_json::json!({
           "visual":p.revision,"look":key,"pack":p.pack_id,"group":s.groups[&id],
           "library":library,"local":p.behavior,"seconds":p.dialogue.idle_seconds,
           "model":p.model_settings,
        }))
    }

    // Snapshot only the committed overlay and dialogue selections. Library
    // reads and conversion happen after releasing the profile lock.
    pub(crate) fn part_export_source(&self, input: &PartExportInput) -> Result<PartSource, String> {
        self.with_part_export_source(input, Ok)
    }

    // The final guard spans just the version check and same-directory
    // rename. Never hold this lock across a picker or media conversion.
    pub(crate) fn with_part_export_source<T>(
        &self,
        input: &PartExportInput,
        finish: impl FnOnce(PartSource) -> Result<T, String>,
    ) -> Result<T, String> {
        let store = self.store()?;
        let saved = &store.snapshot;
        let studio = &saved.config.studio;
        let pet = saved.config.require(input.pet_id)?;
        let work = studio
            .works
            .iter()
            .find(|w| w.id == input.work_id)
            .ok_or(STALE_EXPORT)?;
        let pack = work.pack_id.as_deref().ok_or(STALE_EXPORT)?;
        if saved.status != Status::Ready
            || !pet.enabled
            || pet.pack_id.as_deref() != Some(pack)
            || studio.revision != input.studio_revision
            || pet.revision != input.revision
        {
            return Err(STALE_EXPORT.into());
        }
        let selected = |d: &Dialogue| {
            d.selection(studio, pack)
                .or(Some(pack))
                .filter(|id| *id != "none")
                .map(str::to_owned)
        };
        finish(PartSource {
            design: pet.part_designs.get(pack).ok_or(STALE_EXPORT)?.clone(),
            original: selected(&pet.dialogue),
            target: selected(&work.dialogue),
            behavior: work.behavior.clone(),
        })
    }

    pub(crate) fn current_design(
        &self,
        id: PetId,
        pack_id: &str,
        revision: Option<u64>,
    ) -> Result<Option<crate::packs::interactions::Design>, String> {
        self.design_snapshot(id, pack_id, revision).map(|(_, d)| d)
    }

    pub(crate) fn design_snapshot(
        &self,
        id: PetId,
        pack_id: &str,
        revision: Option<u64>,
    ) -> Result<(u64, Option<crate::packs::interactions::Design>), String> {
        let store = self.store()?;
        let snapshot = &store.snapshot;
        let p = snapshot.config.require(id)?;
        if snapshot.status != Status::Ready
            || !p.enabled
            || p.pack_id.as_deref() != Some(pack_id)
            || revision.is_some_and(|r| r != p.revision)
        {
            return Err("当前精灵或形象已发生变化，请重新打开部位互动".into());
        }
        Ok((p.revision, p.part_designs.get(pack_id).cloned()))
    }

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
    let rename = matches!(edit, StudioEdit::Apply { details: true, .. });
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        let packs = app.state::<Packs>();
        let applied = matches!(edit, StudioEdit::Apply { .. });
        let snapshot = app
            .state::<Profiles>()
            .edit_studio(&packs, revision, edit)?;
        if let Some((id, _)) = target.filter(|_| applied) {
            if let Some(key) = &snapshot.config.require(id)?.pack_id {
                packs.mark_used(key);
            }
        }
        Ok::<_, String>(snapshot)
    })
    .await
    .map_err(|_| "无法保存工作台设置")??;
    if rename {
        crate::desktop::reconcile(window.app_handle());
    }
    if let Some((id, _)) = target {
        crate::desktop::notify_profile(window.app_handle(), id);
    }
    let _ = window.emit_to("main", "profiles-changed", ());
    Ok(snapshot)
}

pub(crate) mod snapshot;

#[cfg(test)]
mod tests;

pub(crate) const STALE_EXPORT: &str = "精灵、作品或台词已变化，请取消合并后重新核对。";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PartExportInput {
    pub pet_id: PetId,
    pub revision: u64,
    pub work_id: String,
    pub studio_revision: u64,
}

#[derive(PartialEq)]
pub(crate) struct PartSource {
    pub design: PartDesign,
    pub original: Option<String>,
    pub target: Option<String>,
    pub behavior: Option<crate::packs::Behavior>,
}
