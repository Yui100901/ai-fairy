//! Local identity is independent of display order, the attached software and the installed pack.
use super::{
    chat::context::Previews, main_only, Group, ModelSettings, Profile, Profiles, Snapshot, Status,
    PACK_WRITES,
};
use crate::{packs::Packs, private_memory::Memory};
use ai_fairy::session::{Runtime, Sessions};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) enum PetId {
    Codex,
    Antigravity,
    Dsh,
    Instance([u8; 36]),
}

impl PetId {
    pub(super) const TEMPLATES: [Self; 3] = [Self::Codex, Self::Antigravity, Self::Dsh];
    pub(crate) fn parse(id: &str) -> Result<Self, String> {
        match id {
            "codex" => Ok(Self::Codex),
            "antigravity" => Ok(Self::Antigravity),
            "dsh" => Ok(Self::Dsh),
            _ if ai_fairy::session::valid_pet_id(id) => Ok(Self::Instance(
                id.as_bytes().try_into().map_err(|_| "无效精灵编号")?,
            )),
            _ => Err("未知精灵".into()),
        }
    }
    pub(crate) fn as_str(&self) -> &str {
        match self {
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::Dsh => "dsh",
            Self::Instance(v) => std::str::from_utf8(v).expect("validated ASCII"),
        }
    }
    pub(super) fn short_id(&self) -> &str {
        let id = self.as_str();
        if matches!(self, Self::Instance(_)) {
            &id[id.len() - 8..]
        } else {
            id
        }
    }

    fn fresh() -> Result<Self, String> {
        let mut v = [0u8; 16];
        getrandom::fill(&mut v).map_err(|_| "无法生成精灵编号")?;
        Self::parse(&format!("pet-{:032x}", u128::from_be_bytes(v)))
    }
}
impl Serialize for PetId {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}
impl<'de> Deserialize<'de> for PetId {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Self::parse(&String::deserialize(d)?).map_err(serde::de::Error::custom)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Ord, PartialOrd, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Provider {
    Codex,
    Antigravity,
    Dsh,
    Unbound,
}
impl Provider {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::Dsh => "dsh",
            Self::Unbound => "unbound",
        }
    }
    pub(super) fn template(id: PetId) -> Self {
        match id {
            PetId::Codex => Self::Codex,
            PetId::Antigravity => Self::Antigravity,
            PetId::Dsh => Self::Dsh,
            PetId::Instance(_) => Self::Unbound,
        }
    }
    pub(super) fn matches(self, runtime: Option<Runtime>) -> bool {
        matches!(
            (self, runtime),
            (Self::Codex, Some(Runtime::Codex))
                | (Self::Antigravity, Some(Runtime::Antigravity))
                | (Self::Dsh, Some(Runtime::Dsh))
                | (Self::Unbound, None)
        )
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum RosterEdit {
    Create {
        name: String,
        appearance: Provider,
        pack_id: Option<String>,
        model_settings: Option<ModelSettings>,
        work_id: Option<String>,
        studio_revision: Option<u64>,
    },
    Copy {
        pet_id: PetId,
        name: String,
    },
    Enable {
        pet_id: PetId,
        enabled: bool,
    },
    Remove {
        pet_id: PetId,
    },
    Move {
        pet_id: PetId,
        index: usize,
    },
}

impl Profiles {
    fn change_roster(
        &self,
        revision: u64,
        edit: RosterEdit,
        packs: &Packs,
        memory: &Memory,
    ) -> Result<Snapshot, String> {
        let _guard = PACK_WRITES.lock().map_err(|_| "资源暂不可用")?;
        let mut store = self.store()?;
        if store.snapshot.status != Status::Ready
            || store.snapshot.config.roster_revision != revision
        {
            return Err("精灵列表已改变或只读，请刷新后重试".into());
        }
        let mut next = store.snapshot.clone();
        let config = &mut next.config;
        let mut remove = None;
        match edit {
            RosterEdit::Create {
                name,
                appearance,
                pack_id,
                model_settings,
                work_id,
                studio_revision,
            } => {
                let mut p = Profile::new(PetId::fresh()?);
                if let Some(key) = work_id {
                    config.apply_new_work(&mut p, &key, studio_revision, packs)?;
                    // A new instance has no previous appearance to undo.
                    p.previous_look = None;
                } else {
                    p.appearance = appearance;
                    p.pack_id = pack_id;
                    p.model_settings = model_settings;
                    if let Some(key) = &p.pack_id {
                        if !super::valid_pack(key) || !packs.contains(key) {
                            return Err("请先安装形象".into());
                        }
                    }
                }
                p.name = name.trim().to_owned();
                p.validate()?;
                config.validate_rules(&p, packs)?;
                next.groups.insert(p.id, Group::default());
                config.pets.push(p);
            }
            RosterEdit::Copy { pet_id, name } => {
                let original = config.require(pet_id)?;
                let mut p = Profile::new(PetId::fresh()?);
                p.name = name.trim().to_owned();
                p.appearance = original.appearance;
                p.pack_id = original.pack_id.clone();
                // Copy the worn drawing, never the original's other outfits.
                if let Some(key) = &p.pack_id {
                    if let Some(draft) = original.part_designs.get(key) {
                        p.part_designs.insert(key.clone(), draft.clone());
                    }
                }
                p.model_settings = original.model_settings.clone();
                p.scale = original.scale;
                p.shortcuts = original.shortcuts.clone();
                p.dialogue = original.dialogue.clone();
                p.behavior = original.behavior.clone();
                p.validate()?;
                config.validate_rules(&p, packs)?;
                next.groups.insert(p.id, Group::default());
                config.pets.push(p);
            }
            RosterEdit::Enable { pet_id, enabled } => {
                let p = config.require_mut(pet_id)?;
                if p.enabled == enabled {
                    return Ok(store.snapshot.clone());
                }
                p.enabled = enabled;
                p.generation += 1;
                p.revision += 1;
                p.grant = None;
                next.groups.insert(pet_id, Group::default());
            }
            RosterEdit::Move { pet_id, index } => {
                if index >= config.pets.len() {
                    return Err("排序位置无效".into());
                }
                let old = config
                    .pets
                    .iter()
                    .position(|p| p.id == pet_id)
                    .ok_or("找不到精灵")?;
                let p = config.pets.remove(old);
                config.pets.insert(index, p);
            }
            RosterEdit::Remove { pet_id } => {
                config.require(pet_id)?;
                config.pets.retain(|p| p.id != pet_id);
                next.groups.remove(&pet_id);
                remove = Some(pet_id);
            }
        }
        config.roster_revision += 1;
        // Retire the owner and cascade-delete facts in one SQLite transaction,
        // after checking and staging profile bytes under the writer lock.
        let mut retired = false;
        let result = store.commit_checked(next, false, || {
            if let Some(id) = remove {
                memory.retire(id.as_str())?;
                retired = true;
            }
            Ok(remove)
        });
        if retired {
            let ids = store
                .snapshot
                .config
                .pets
                .iter()
                .filter(|p| Some(p.id) != remove)
                .map(|p| p.id.as_str().to_owned())
                .collect();
            // Retired identities cannot be re-used. Retry cleanup at startup
            // if a write failed after the profile transaction.
            let _ = packs.retain_action_owners(&ids);
        }
        if result.is_err() && retired {
            // A crash here follows the same repair path on the next startup.
            store.snapshot.config.pets.retain(|p| Some(p.id) != remove);
            store.snapshot.groups.retain(|id, _| Some(*id) != remove);
            store.snapshot.config.roster_revision += 1;
            return Err(
                "私人资料已删除，列表保存中断。重启后按删除记录恢复，请检查磁盘与权限".into(),
            );
        }
        result
    }
}

pub(super) fn reconcile(app: &AppHandle, profiles: &Profiles) {
    let processes = app.state::<crate::adapters::Processes>();
    processes.set_dsh_enabled(profiles.dsh_enabled());
    processes.set_dsh_balance_enabled(profiles.dsh_balance_enabled());
    crate::desktop::reconcile(app);
}

#[tauri::command]
pub(crate) async fn edit_roster(
    window: WebviewWindow,
    revision: u64,
    edit: RosterEdit,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let app = window.app_handle().clone();
    let gate = app.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let _recipe_guard = super::RECIPE_WRITES.lock().await;
    let removing = matches!(&edit, RosterEdit::Remove { .. });
    let affected = match &edit {
        RosterEdit::Remove { pet_id }
        | RosterEdit::Enable {
            pet_id,
            enabled: false,
        } => Some(*pet_id),
        _ => None,
    };
    let worker = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let previews = worker.state::<Previews>();
        let _editing = previews.edits.lock().map_err(|_| "私人资料暂不可用")?;
        let profiles = worker.state::<Profiles>();
        let result = profiles.change_roster(
            revision,
            edit,
            &worker.state::<Packs>(),
            &worker.state::<Memory>(),
        );
        if let Some(id) = affected.filter(|id| !profiles.active_instance(*id)) {
            if removing
                && profiles
                    .social_ids()
                    .is_some_and(|ids| !ids.contains(id.as_str()))
            {
                worker.state::<super::affinity::Store>().remove(id.as_str());
            }
            previews.discard(id);
            worker.state::<Sessions>().invalidate(id.as_str());
            worker.state::<crate::voice::Voice>().detach(id.as_str());
        }
        result
    })
    .await
    .map_err(|_| "精灵列表暂不可用")?;
    reconcile(&app, &app.state::<Profiles>());
    let _ = window.emit_to("main", "profiles-changed", ());
    result
}

#[cfg(test)]
mod tests;
