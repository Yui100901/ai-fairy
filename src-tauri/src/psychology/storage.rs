//! One validated document per original. Never decode public recipes as
//! desktop preferences. A malformed row is retained but cannot grant anything.
use super::{idle::IdleUse, validate, validate_local};
mod idle_usage;
pub use idle_usage::IdleWrite;
use rusqlite::{params, Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
    sync::{Arc, Mutex},
};

const PRESETS: &str = "@presets";
const MAX_DOCUMENT: usize = 256 * 1024;
const MAX_LIBRARY: usize = 2 * 1024 * 1024;
const MAX_REVISION: u64 = 9_007_199_254_740_991;
const CONFLICT: &str = "心理配置已更新，请保留草稿并重新读取";
const UNAVAILABLE: &str = "无法写入心理配置，先前的设置仍然有效";
const INCOMPATIBLE: &str = "此心理配置损坏或需要更新版本，已保留原数据并停用";

#[derive(Clone, Debug, Serialize)]
pub struct Snapshot {
    pub revision: u64,
    pub enabled: bool,
    pub module: Option<Value>,
    pub local: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

impl Default for Snapshot {
    fn default() -> Self {
        Self {
            revision: 0,
            enabled: false,
            module: None,
            local: json!({}),
            problem: None,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    version: u32,
    enabled: bool,
    module: Option<Value>,
    local: Value,
}

impl Settings {
    fn check(self, revision: u64) -> Result<Snapshot, String> {
        if self.version != 1 || self.enabled && self.module.is_none() {
            return Err("请使用受支持的心理配方再启用".into());
        }
        if let Some(module) = &self.module {
            if let Some(fault) = validate(module).first() {
                return Err(format!("{} {}", fault.path, fault.message));
            }
        }
        if let Some(fault) = validate_local(&self.local).first() {
            return Err(format!("{} {}", fault.path, fault.message));
        }
        Ok(Snapshot {
            revision,
            enabled: self.enabled,
            module: self.module,
            local: self.local,
            problem: None,
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Preset {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<Value>,
    pub name: String,
    pub module: Value,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Library {
    pub revision: u64,
    pub presets: Vec<Preset>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Collection {
    version: u32,
    presets: Vec<Preset>,
}

impl Collection {
    fn check(self, revision: u64) -> Result<Library, String> {
        if self.version != 1 || self.presets.len() > 64 {
            return Err("请使用第一版预设库，最多 64 条".into());
        }
        let mut names = BTreeSet::new();
        let mut ids = BTreeSet::new();
        for p in &self.presets {
            if let Some(fault) = validate(&p.module).first() {
                return Err(format!("{} {}", fault.path, fault.message));
            }
            if p.history.len() > 4
                || p.history
                    .iter()
                    .any(|h| h["id"] != p.module["id"] || !validate(h).is_empty())
            {
                return Err("仅可保存同一配方的四份有效历史版本".into());
            }
            if p.name.is_empty()
                || p.name.trim() != p.name
                || p.name.chars().count() > 48
                || p.name.chars().any(char::is_control)
                || !names.insert(p.name.as_str())
                || !ids.insert(p.module["id"].as_str().unwrap_or_default())
            {
                return Err("预设名称应为 1–48 个字符，名称与编号各自不能重复".into());
            }
        }
        Ok(Library {
            revision,
            presets: self.presets,
            problem: None,
        })
    }
}

pub struct Store {
    db: Arc<Mutex<Connection>>,
    documents: BTreeMap<String, Snapshot>,
    idle: BTreeMap<String, IdleUse>,
    library: Library,
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let db = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS psychology (
          owner TEXT PRIMARY KEY,
          revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
          document TEXT NOT NULL
        ) STRICT;",
        )?;
        let mut store = Self {
            db: Arc::new(Mutex::new(db)),
            documents: BTreeMap::new(),
            idle: BTreeMap::new(),
            library: Library::default(),
        };
        {
            let db = store.db.lock().unwrap();
            let mut q = db.prepare(
                "SELECT owner,revision,CASE WHEN length(CAST(document AS BLOB))<=
                    CASE WHEN owner=?1 THEN ?2 ELSE ?3 END THEN document END FROM psychology",
            )?;
            let mut rows = q.query(params![PRESETS, MAX_LIBRARY, MAX_DOCUMENT])?;
            while let Some(row) = rows.next()? {
                let owner: String = row.get(0)?;
                let revision = row.get::<_, u64>(1).unwrap_or_default();
                let data = row.get_ref(2)?.as_str().unwrap_or_default();
                if owner == PRESETS {
                    store.library = serde_json::from_str::<Collection>(data)
                        .ok()
                        .and_then(|c| c.check(revision).ok())
                        .unwrap_or_else(|| Library {
                            revision,
                            problem: Some(INCOMPATIBLE.into()),
                            ..Default::default()
                        });
                } else {
                    let snapshot = serde_json::from_str::<Settings>(data)
                        .ok()
                        .and_then(|s| s.check(revision).ok())
                        .unwrap_or_else(|| Snapshot {
                            revision,
                            problem: Some(INCOMPATIBLE.into()),
                            ..Default::default()
                        });
                    store.documents.insert(owner, snapshot);
                }
            }
        }
        store.load_idle()?;
        Ok(store)
    }

    /// Copy only the row being edited. The background writer shares the
    /// SQLite connection but never holds a reference to the desktop state.
    pub fn writer(&self, owner: Option<&str>) -> Self {
        let mut next = Self {
            db: self.db.clone(),
            documents: BTreeMap::new(),
            idle: BTreeMap::new(),
            library: Library::default(),
        };
        if let Some(id) = owner {
            next.documents.insert(id.into(), self.read(id));
        } else {
            next.library.revision = self.library.revision;
            next.library.problem = self.library.problem.clone();
        }
        next
    }

    /// Publish a committed revision under the desktop write gate. Do not
    /// overwrite unrelated rows or replace a newer cached version.
    pub fn publish(&mut self, mut writer: Self, owner: Option<&str>) -> Result<(), String> {
        if !Arc::ptr_eq(&self.db, &writer.db) {
            return Err(CONFLICT.into());
        }
        if let Some(id) = owner {
            let row = writer.documents.remove(id).ok_or(CONFLICT)?;
            if self.read(id).revision.checked_add(1) != Some(row.revision) {
                return Err(CONFLICT.into());
            }
            self.documents.insert(id.to_owned(), row);
        } else {
            if self.library.revision.checked_add(1) != Some(writer.library.revision) {
                return Err(CONFLICT.into());
            }
            self.library = writer.library;
        }
        Ok(())
    }

    pub fn read(&self, owner: &str) -> Snapshot {
        self.documents.get(owner).cloned().unwrap_or_default()
    }

    pub fn active(&self, owner: &str) -> Option<&Snapshot> {
        self.documents.get(owner).filter(|s| s.enabled)
    }

    pub fn presets(&self) -> &Library {
        &self.library
    }

    // Only mutate the live cache after SQLite has committed the corresponding
    // row. A failing write (including the very first one) cannot spend a revision.
    fn commit(&self, owner: &str, expected: u64, data: String) -> Result<(), String> {
        let changed = if expected == 0 {
            self.db.lock().map_err(|_| UNAVAILABLE)?.execute(
                "INSERT INTO psychology VALUES (?1,1,?2) ON CONFLICT(owner) DO NOTHING",
                params![owner, data],
            )
        } else {
            self.db.lock().map_err(|_| UNAVAILABLE)?.execute(
                "UPDATE psychology SET revision=revision+1,document=?2
                WHERE owner=?1 AND revision=?3",
                params![owner, data, expected],
            )
        }
        .map_err(|_| UNAVAILABLE)?;
        if changed != 1 {
            return Err(CONFLICT.into());
        }
        Ok(())
    }

    pub fn save(
        &mut self,
        owner: &str,
        expected: u64,
        enabled: bool,
        module: Option<Value>,
        local: Option<Value>,
    ) -> Result<Snapshot, String> {
        let old = self.read(owner);
        if owner.is_empty() || owner == PRESETS || old.problem.is_some() {
            return Err(INCOMPATIBLE.into());
        }
        if old.revision != expected || expected >= MAX_REVISION {
            return Err(CONFLICT.into());
        }
        let settings = Settings {
            version: 1,
            enabled,
            module,
            local: local.unwrap_or(old.local),
        };
        let data = serde_json::to_string(&settings).map_err(|_| UNAVAILABLE)?;
        if data.len() > MAX_DOCUMENT {
            return Err("心理配置过大".into());
        }
        let next = settings.check(expected + 1)?;
        self.commit(owner, expected, data)?;
        self.documents.insert(owner.to_owned(), next.clone());
        Ok(next)
    }

    pub fn save_presets(&mut self, expected: u64, presets: Vec<Preset>) -> Result<Library, String> {
        if self.library.problem.is_some() {
            return Err(INCOMPATIBLE.into());
        }
        if self.library.revision != expected || expected >= MAX_REVISION {
            return Err(CONFLICT.into());
        }
        let collection = Collection {
            version: 1,
            presets,
        };
        let data = serde_json::to_string(&collection).map_err(|_| UNAVAILABLE)?;
        if data.len() > MAX_LIBRARY {
            return Err("预设库不能超过 2 MiB".into());
        }
        let next = collection.check(expected + 1)?;
        self.commit(PRESETS, expected, data)?;
        self.library = next.clone();
        Ok(next)
    }

    pub fn retain(&mut self, ids: &BTreeSet<String>) -> rusqlite::Result<()> {
        if self.documents.keys().all(|k| ids.contains(k)) {
            return Ok(());
        }
        let mut db = self.db.lock().unwrap();
        let tx = db.transaction()?;
        for key in self.documents.keys().filter(|k| !ids.contains(*k)) {
            tx.execute("DELETE FROM psychology WHERE owner=?1", [key])?;
            tx.execute("DELETE FROM psychology_idle WHERE owner=?1", [key])?;
        }
        tx.commit()?;
        self.documents.retain(|k, _| ids.contains(k));
        self.idle.retain(|k, _| ids.contains(k));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn module() -> Value {
        json!({"format":"ai-fairy-psychology","version":1,"id":"peaceful","revision":1,"traits":{"courage":0}})
    }

    #[test]
    fn detached_writes_publish_only_the_committed_row() {
        let mut store = Store::open(Path::new(":memory:")).unwrap();
        let mut writer = store.writer(Some("a"));
        let mut stale = store.writer(Some("a"));
        writer.save("a", 0, true, Some(module()), None).unwrap();
        assert!(stale.save("a", 0, true, Some(module()), None).is_err());
        assert_eq!(store.read("a").revision, 0);
        store.publish(writer, Some("a")).unwrap();
        assert!(store.publish(stale, Some("a")).is_err());
        assert_eq!(store.read("a").revision, 1);
        let mut writer = store.writer(None);
        writer.save_presets(0, vec![]).unwrap();
        store.publish(writer, None).unwrap();
        assert_eq!(store.presets().revision, 1);
        assert!(store.active("a").is_some());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_inside_the_fixture_cannot_redirect_the_database() {
        let root = crate::test_paths::tempdir().unwrap();
        let real = root.path().join("original.sqlite");
        drop(Store::open(&real).unwrap());
        let linked = root.path().join("link.sqlite");
        std::os::unix::fs::symlink(&real, &linked).unwrap();
        assert!(Store::open(&linked).is_err());
        assert_eq!(Store::open(&real).unwrap().read("a").revision, 0);
    }

    #[test]
    fn stale_invalid_and_interrupted_writes_do_not_spend_a_revision() {
        let dir = crate::test_paths::tempdir().unwrap();
        let path = dir.path().join("psychology.sqlite");
        let mut store = Store::open(&path).unwrap();
        assert_eq!(store.read("a").revision, 0);
        assert!(store.active("a").is_none());
        store.save("a", 0, true, Some(module()), None).unwrap();
        assert!(store.save("a", 0, false, None, None).is_err());
        let mut bad = module();
        bad["traits"]["courage"] = json!(-1);
        assert!(store.save("a", 1, true, Some(bad), None).is_err());
        store
            .db
            .lock()
            .unwrap()
            .execute_batch("PRAGMA query_only=ON")
            .unwrap();
        assert!(store.save("a", 1, false, None, None).is_err());
        assert_eq!(store.active("a").unwrap().revision, 1);
        drop(store);
        let store = Store::open(&path).unwrap();
        assert_eq!(
            store.active("a").unwrap().module.as_ref().unwrap()["traits"]["courage"],
            0
        );
    }

    #[test]
    fn bad_and_future_rows_are_inert_and_preserved_independently() {
        let dir = crate::test_paths::tempdir().unwrap();
        let path = dir.path().join("psychology.sqlite");
        let mut store = Store::open(&path).unwrap();
        store.save("a", 0, true, Some(module()), None).unwrap();
        let mut future = module();
        future["version"] = json!(99);
        let future = json!({"version":1,"enabled":true,"module":future,"local":{}}).to_string();
        for (id, raw) in [("b", "{"), ("c", &future[..])] {
            store
                .db
                .lock()
                .unwrap()
                .execute("INSERT INTO psychology VALUES (?1,7,?2)", [id, raw])
                .unwrap();
        }
        drop(store);
        let mut store = Store::open(&path).unwrap();
        for id in ["b", "c"] {
            assert!(store.read(id).problem.is_some());
            assert!(store.active(id).is_none());
            assert!(store.save(id, 7, true, Some(module()), None).is_err());
        }
        assert!(store.active("a").is_some());
        assert_eq!(
            store
                .db
                .lock()
                .unwrap()
                .query_row("SELECT document FROM psychology WHERE owner='c'", [], |r| r
                    .get::<_, String>(0))
                .unwrap(),
            future
        );
        store
            .save("a", 1, false, Some(module()), Some(json!({})))
            .unwrap();
        assert_eq!(store.read("a").revision, 2);
    }

    #[test]
    fn presets_are_independent_snapshots_with_their_own_revision() {
        let dir = crate::test_paths::tempdir().unwrap();
        let path = dir.path().join("psychology.sqlite");
        let mut store = Store::open(&path).unwrap();
        let preset = Preset {
            history: vec![],
            name: "安静".into(),
            module: module(),
        };
        assert!(store
            .save_presets(0, vec![preset.clone(), preset.clone()])
            .is_err());
        store.save_presets(0, vec![preset.clone()]).unwrap();
        store
            .save("a", 0, true, Some(preset.module.clone()), None)
            .unwrap();
        store.save("b", 0, true, Some(preset.module), None).unwrap();
        assert!(store.save_presets(0, vec![]).is_err());
        store.save_presets(1, vec![]).unwrap();
        store.retain(&BTreeSet::from(["b".to_string()])).unwrap();
        drop(store);
        let store = Store::open(&path).unwrap();
        assert_eq!(store.presets().revision, 2);
        assert_eq!(store.read("a").revision, 0);
        assert_eq!(store.active("b").unwrap().module, Some(module()));
    }
}
