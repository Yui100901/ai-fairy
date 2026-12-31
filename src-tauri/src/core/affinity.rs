//! House-only controls and a one-use native credit carried by an existing
//! scene ticket. Rendering never waits for SQLite while holding the life lock.
use super::{main_only, PetId, Profiles};
use ai_fairy::touch_affinity::{Error, Ledger, Outcome, Policy, View};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    sync::{Mutex, RwLock},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[cfg(test)]
pub(crate) mod tests;

pub(crate) struct Store {
    path: PathBuf,
    db: Mutex<Option<Ledger>>,
    enabled: RwLock<BTreeMap<String, u64>>,
}

// Opaque and non-cloneable. No IPC takes a stamp, score or credit amount.
pub(crate) struct Stamp {
    owner: String,
    revision: u64,
    event: String,
}

impl Store {
    pub(crate) fn open(directory: PathBuf, owners: Option<&BTreeSet<String>>) -> Self {
        let store = Self {
            path: directory.join("touch-affinity.sqlite"),
            db: Mutex::default(),
            enabled: RwLock::default(),
        };
        if let Some(owners) = owners {
            // Storage failure must not block ordinary interaction or startup.
            let _ = store.access(false, |db| {
                if let Some(db) = db {
                    db.retain(owners)?;
                    for owner in owners {
                        if let Ok(view) = db.view(owner) {
                            store.sync(owner, &view)?;
                        }
                    }
                }
                Ok(())
            });
        }
        store
    }

    fn access<T>(
        &self,
        create: bool,
        action: impl FnOnce(Option<&mut Ledger>) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let mut db = self.db.lock().map_err(|_| Error::Unavailable)?;
        if db.is_none() && (create || self.path.try_exists().map_err(|_| Error::Unavailable)?) {
            if let Some(parent) = self.path.parent() {
                std::fs::create_dir_all(parent).map_err(|_| Error::Unavailable)?;
            }
            *db = Some(Ledger::open(&self.path)?);
        }
        action(db.as_mut())
    }

    fn sync(&self, owner: &str, view: &View) -> Result<(), Error> {
        let mut enabled = self.enabled.write().map_err(|_| Error::Unavailable)?;
        if view.policy.enabled {
            enabled.insert(owner.into(), view.revision);
        } else {
            enabled.remove(owner);
        }
        Ok(())
    }

    fn request(&self, owner: &str, change: Change) -> Result<View, Error> {
        self.access(matches!(change, Change::Configure(_, _)), |db| {
            let view = match (db, change) {
                (Some(db), Change::Read) => db.view(owner)?,
                (Some(db), Change::Configure(rev, policy)) => db.configure(owner, rev, policy)?,
                (Some(db), Change::Clear(rev)) => db.clear(owner, rev)?,
                (None, Change::Read | Change::Clear(0)) => View::default(),
                (None, _) => return Err(Error::Stale),
            };
            self.sync(owner, &view)?;
            Ok(view)
        })
    }

    pub(super) fn remove(&self, owner: &str) {
        let _ = self.access(false, |db| {
            self.sync(owner, &View::default())?;
            if let Some(db) = db {
                db.remove(owner)?;
            }
            Ok(())
        });
    }

    pub(crate) fn stamp(&self, owner: &str, event: &str) -> Option<Stamp> {
        let revision = *self.enabled.read().ok()?.get(owner)?;
        Some(Stamp {
            owner: owner.into(),
            event: event.into(),
            revision,
        })
    }

    fn settle(&self, stamp: &Stamp) -> Result<Outcome, Error> {
        self.access(false, |db| {
            db.ok_or(Error::Unavailable)?
                .confirm(&stamp.owner, stamp.revision, &stamp.event)
        })
    }
}

impl Stamp {
    /// Only called after a real first frame or caption. A storage error cannot
    /// cancel the display, charge again or substitute an effect on a partner.
    pub(crate) fn settle(self, app: AppHandle) {
        tauri::async_runtime::spawn_blocking(move || {
            let Ok(id) = PetId::parse(&self.owner) else {
                return;
            };
            if !app.state::<Profiles>().active_instance(id) {
                return;
            }
            let result = app.state::<Store>().settle(&self);
            if matches!(result, Ok(Outcome::Added) | Err(_)) {
                let _ = app.emit_to("main", "touch-affinity-changed", &self.owner);
            }
        });
    }
}

enum Change {
    Read,
    Configure(u64, Policy),
    Clear(u64),
}

async fn access(window: WebviewWindow, pet_id: PetId, change: Change) -> Result<View, String> {
    main_only(window.label())?;
    let guard = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = guard.lock().await;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let owner = pet_id.as_str();
        if !app
            .state::<Profiles>()
            .social_ids()
            .is_some_and(|all| all.contains(owner))
        {
            return Err("原件已变更，请重新选择".into());
        }
        app.state::<Store>()
            .request(owner, change)
            .map_err(|error| {
                match error {
                    Error::Invalid => "好感度设置超出范围，请检查数值",
                    Error::Stale => "好感度设置已变化，请刷新后再操作",
                    Error::Unavailable => "本机好感度记录暂不可用，请检查磁盘和权限",
                }
                .to_string()
            })
    })
    .await
    .map_err(|_| "无法读取本机好感度记录")?
}

#[tauri::command]
pub(crate) async fn read_touch_affinity(
    window: WebviewWindow,
    pet_id: PetId,
) -> Result<View, String> {
    access(window, pet_id, Change::Read).await
}

#[tauri::command]
pub(crate) async fn configure_touch_affinity(
    window: WebviewWindow,
    pet_id: PetId,
    revision: u64,
    policy: Policy,
) -> Result<View, String> {
    access(window, pet_id, Change::Configure(revision, policy)).await
}

#[tauri::command]
pub(crate) async fn clear_touch_affinity(
    window: WebviewWindow,
    pet_id: PetId,
    revision: u64,
) -> Result<View, String> {
    access(window, pet_id, Change::Clear(revision)).await
}
