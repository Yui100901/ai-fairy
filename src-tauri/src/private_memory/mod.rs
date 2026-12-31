//! Private data has exactly one durable authority: chat.sqlite3, never a
//! restorable profile. A profile can mirror a version for routing, but it
//! cannot choose an old space or restore the contents of deleted records.
mod database;
pub(crate) mod model;
mod protection;

use database::Database;
pub(crate) use model::{Edit, Snapshot};
use protection::{Keyring, System};
use std::{collections::HashMap, path::PathBuf, sync::Mutex};

const CONFLICT: &str = "本只精灵的私人资料已变更，请刷新后重试";
const STORAGE: &str = "私人资料无法读取或保存，已保留原件。请检查本机目录、存储空间和数据版本";
const LOCKED: &str = "系统保管不可用，请解锁后重试。未保存过资料时可主动选择仅本次使用";
const MODE: &str = "请在原有保存模式中管理这只精灵的资料";

fn random_id() -> Result<String, String> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| STORAGE)?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}

pub(crate) struct Memory {
    directory: PathBuf,
    keyring: Box<dyn Keyring>,
    // Serialize switching modes with edits. SQLite handles other processes.
    temporary: Mutex<HashMap<String, Snapshot>>,
}

impl Memory {
    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn cleanup_slot(dir: &std::path::Path) -> Result<Option<String>, String> {
        Database::cleanup_slot(dir)
    }

    pub(crate) fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            keyring: Box::<System>::default(),
            temporary: Mutex::default(),
        }
    }

    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn scoped(directory: PathBuf, scope: &ai_fairy::solo::scope::Scope) -> Self {
        Self {
            directory,
            temporary: Mutex::default(),
            keyring: Box::new(System(crate::credentials::Partition::new(
                scope,
                ai_fairy::solo::scope::Domain::Memory,
            ))),
        }
    }

    fn lock(
        &self,
        id: &str,
    ) -> Result<std::sync::MutexGuard<'_, HashMap<String, Snapshot>>, String> {
        if !ai_fairy::session::valid_pet_id(id) {
            return Err("未知精灵".into());
        }
        self.temporary.lock().map_err(|_| STORAGE.into())
    }

    pub(crate) fn retired(&self) -> Result<std::collections::BTreeSet<String>, String> {
        Database::retired(&self.directory)
    }
    pub(crate) fn retire(&self, id: &str) -> Result<(), String> {
        let mut temporary = self.lock(id)?;
        Database::retire(&self.directory, self.keyring.as_ref(), id)?;
        temporary.remove(id);
        Ok(())
    }

    pub(crate) fn versions(&self, id: &str) -> Result<(u64, u64), String> {
        let temporary = self.lock(id)?;
        if let Some(current) = temporary.get(id) {
            return Ok((current.persona_revision, current.memory_revision));
        }
        Ok(Database::versions(&self.directory, id)?.unwrap_or_default())
    }

    // Editing can inspect and delete even disabled facts. Chat cannot.
    pub(crate) fn load(&self, id: &str, session_only: bool) -> Result<Snapshot, String> {
        self.read(id, session_only, None)
    }

    pub(crate) fn for_template(&self, id: &str, session_only: bool) -> Result<Snapshot, String> {
        self.read(id, session_only, Some(false))
    }

    pub(crate) fn for_chat(&self, id: &str, include_facts: bool) -> Result<Snapshot, String> {
        self.read(id, false, Some(include_facts))
    }

    fn read(&self, id: &str, session_only: bool, chat: Option<bool>) -> Result<Snapshot, String> {
        let temporary = self.lock(id)?;
        if let Some(current) = temporary.get(id) {
            let mut result = current.clone();
            if chat.is_some_and(|include| !include || !current.enabled) {
                result.facts.clear();
            }
            return Ok(result);
        }
        if session_only {
            if Database::versions(&self.directory, id)?.is_some() {
                return Err(MODE.into());
            }
            return Ok(Snapshot::empty(id, true));
        }
        Database::load(&self.directory, self.keyring.as_ref(), id, chat)
    }

    pub(crate) fn edit(
        &self,
        id: &str,
        session_only: bool,
        revision: u64,
        edit: Edit,
    ) -> Result<Snapshot, String> {
        let mut temporary = self.lock(id)?;
        if session_only {
            if Database::versions(&self.directory, id)?.is_some() {
                return Err(MODE.into());
            }
            let mut next = temporary
                .get(id)
                .cloned()
                .unwrap_or_else(|| Snapshot::empty(id, true));
            next.apply(revision, edit)?;
            temporary.insert(id.into(), next.clone());
            return Ok(next);
        }
        if temporary.contains_key(id) {
            return Err(MODE.into());
        }
        Database::edit(&self.directory, self.keyring.as_ref(), id, revision, edit)
    }
}

#[cfg(test)]
mod tests;
