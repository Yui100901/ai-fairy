use super::*;

/// Only a day and a cumulative count leave the coordinator. A delayed
/// background write cannot overwrite a newer day or resurrect a deleted pet.
pub struct IdleWrite {
    db: Arc<Mutex<Connection>>,
    owner: String,
    usage: IdleUse,
}

impl IdleWrite {
    pub fn commit(self) -> Result<(), &'static str> {
        self.db.lock().map_err(|_| UNAVAILABLE)?
            .execute(
                "INSERT INTO psychology_idle(owner,day,starts)
                 SELECT owner,?2,?3 FROM psychology WHERE owner=?1
                 ON CONFLICT(owner) DO UPDATE SET day=excluded.day, starts=excluded.starts
                 WHERE (excluded.day,excluded.starts) > (psychology_idle.day,psychology_idle.starts)",
                 params![self.owner,self.usage.day,self.usage.starts],
            ).map_err(|_| UNAVAILABLE)?;
        Ok(())
    }
}

impl Store {
    pub(super) fn load_idle(&mut self) -> rusqlite::Result<()> {
        let db = self.db.lock().unwrap();
        db.execute_batch("CREATE TABLE IF NOT EXISTS psychology_idle(
            owner TEXT PRIMARY KEY, day INTEGER NOT NULL, starts INTEGER NOT NULL CHECK(starts BETWEEN 1 AND 10000)
        ) STRICT;")?;
        let mut query = db
            .prepare("SELECT owner,day,starts FROM psychology_idle JOIN psychology USING(owner)")?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            self.idle.insert(
                row.get(0)?,
                IdleUse {
                    day: row.get(1)?,
                    starts: row.get(2)?,
                },
            );
        }
        Ok(())
    }

    /// Do not wait for a shared transaction. The scalar clock expression
    /// uses SQLite's platform localtime, without reading any stored rows.
    pub fn idle_permit(&self, owner: &str) -> Result<Option<IdleUse>, &'static str> {
        let Some(policy) = self
            .documents
            .get(owner)
            .and_then(|s| s.local.get("idlePolicy"))
        else {
            return Ok(None);
        };
        let seconds = self
            .db
            .try_lock()
            .map_err(|_| "idle-clock")?
            .query_row("SELECT unixepoch('now','localtime')", [], |r| r.get(0))
            .map_err(|_| "idle-clock")?;
        self.idle
            .get(owner)
            .copied()
            .unwrap_or_default()
            .check(policy, seconds)
    }

    /// Called under the same owner lock as the accepted playing receipt.
    /// Persist off the coordinator thread after that lock has been released.
    pub fn idle_started(&mut self, owner: &str, usage: IdleUse) -> Option<IdleWrite> {
        if usage.starts == 0
            || !self.documents.contains_key(owner)
            || self.idle.get(owner).is_some_and(|u| *u >= usage)
        {
            return None;
        }
        self.idle.insert(owner.into(), usage);
        Some(IdleWrite {
            db: self.db.clone(),
            owner: owner.into(),
            usage,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn idle_quota_survives_reload_revision_and_reverse_write_order() {
        let folder = crate::test_paths::tempdir().unwrap();
        let path = folder.path().join("psychology.sqlite");
        let mut store = Store::open(&path).unwrap();
        let local = Some(json!({"idlePolicy":{"maxPerDay":2}}));
        store.save("a", 0, false, None, local.clone()).unwrap();
        store.save("b", 0, false, None, local.clone()).unwrap();
        assert_eq!(store.idle_permit("unknown"), Ok(None));
        let start = store.idle_permit("a").unwrap().unwrap();
        for _ in 0..100 {
            assert_eq!(store.idle_permit("a"), Ok(Some(start)));
        }
        let first = store.idle_started("a", start).unwrap();
        assert!(store.idle_started("a", start).is_none());
        let next = store.idle_permit("a").unwrap().unwrap();
        store.idle_started("a", next).unwrap().commit().unwrap();
        first.commit().unwrap();
        drop(store);
        let mut store = Store::open(&path).unwrap();
        assert_eq!(store.idle_permit("a"), Err("idle-daily-limit"));
        let recipe =
            json!({"format":"ai-fairy-psychology","version":1,"id":"enabled","revision":1});
        store.save("a", 1, true, Some(recipe), local).unwrap();
        assert_eq!(store.idle_permit("a"), Err("idle-daily-limit"));
        let separate = store.idle_permit("b").unwrap().unwrap();
        assert_eq!(separate.starts, 1);
        let late = store.idle_started("b", separate).unwrap();
        store.retain(&BTreeSet::new()).unwrap();
        late.commit().unwrap();
        let count: i64 = store
            .db
            .lock()
            .unwrap()
            .query_row("SELECT count(*) FROM psychology_idle", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn a_free_copy_and_its_synchronized_group_share_only_accepted_native_starts() {
        use crate::psychology::scene::{SceneIndex, Scenes};

        let mut store = Store::open(Path::new(":memory:")).unwrap();
        store
            .save(
                "fox",
                0,
                false,
                None,
                Some(json!({"idlePolicy":{"maxPerDay":1}})),
            )
            .unwrap();
        let mut scene = Scenes::default();
        let mut module = Value::Null;
        let mut index = SceneIndex {
            profile: json!({"look":"fox","library":"test","seconds":90,"alone":true}),
            visual: 1,
            revision: 3,
            ..Default::default()
        };
        index.profile["group"] = json!({"mode":"free","copies":[1,2]});
        assert_eq!(scene.install(index, &Value::Null, 0), 90_000);
        let free = json!({"awake":"011"});
        for at in [90_000, 180_000] {
            assert!(!scene.prepare("pet.idle", at, &free, &mut module).unwrap());
            assert!(store.idle_permit("fox").is_ok());
            let mut plan = json!({});
            scene.scene("pet.idle", at, &free, &mut plan, || 0.);
            assert_eq!(plan["single"]["member"], 1);
            let key = plan["decisionId"].as_str().unwrap();
            if at == 90_000 {
                assert!(scene.receipt(key, "cancelled", at));
                continue;
            }
            let usage = store.idle_permit("fox").unwrap().unwrap();
            assert!(scene.receipt(key, "playing", at));
            store.idle_started("fox", usage).unwrap().commit().unwrap();
            assert!(!scene.receipt(key, "playing", at));
            assert!(scene.receipt(key, "completed", at + 1));
        }
        assert!(!scene
            .prepare("pet.idle", 270_001, &free, &mut module)
            .unwrap());
        assert_eq!(store.idle_permit("fox"), Err("idle-daily-limit"));
        scene.group("sync", 2, 300_000);
        assert!(!scene
            .prepare("pet.idle", 390_001, &Value::Null, &mut module)
            .unwrap());
        assert_eq!(store.idle_permit("fox"), Err("idle-daily-limit"));
    }
}
