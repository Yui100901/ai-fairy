//! Detached administrative updates. Preparing and publishing touch only the
//! owner's cached row. The worker never opens a Book or increments a launch.
use super::*;
use rusqlite::{Error, OpenFlags};
use std::path::PathBuf;

pub struct GrowthWrite {
    path: PathBuf,
    update: GrowthUpdate,
}

pub struct GrowthUpdate {
    launch: i64,
    owner: String,
    previous: u64,
    next: Progress,
    saved: bool,
}

impl GrowthWrite {
    /// Run off the coordinator thread. A changed revision, cleared owner or
    /// different app launch invalidates the job without writing anything.
    pub fn commit(mut self) -> Result<GrowthUpdate> {
        let db = Connection::open_with_flags(&self.path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let u = &mut self.update;
        let data = serde_json::to_string(&u.next).map_err(|_| Error::InvalidQuery)?;
        let changed = db.execute(
            "UPDATE development SET data=?1 WHERE owner=?2 AND version=1
               AND json_extract(data,'$.revision')=?3
               AND EXISTS(SELECT 1 FROM launches WHERE serial=?4)",
            params![data, u.owner, u.previous, u.launch],
        )?;
        u.saved = changed == 1;
        Ok(self.update)
    }
}

impl Book {
    pub(super) fn clipped(&self, owner: &str, snapshot: &Snapshot) -> Result<Option<Progress>> {
        if snapshot.problem.is_some() || snapshot.module.is_none() {
            return Ok(None);
        }
        let Some(old) = self.growth.get(owner) else {
            return Ok(None);
        };
        let mut next = old.clone();
        for (key, value) in &mut next.offsets {
            *value = bounded(*value, baseline(snapshot, key), 15.);
        }
        if next.offsets == old.offsets {
            return Ok(None);
        }
        next.revision = old.revision.checked_add(1).ok_or(Error::InvalidQuery)?;
        Ok(Some(next))
    }

    pub(super) fn reset_row(&self, owner: &str, revision: u64, scope: &str) -> Result<Progress> {
        let mut row = self
            .growth
            .get(owner)
            .filter(|r| r.revision == revision)
            .cloned()
            .ok_or(Error::InvalidQuery)?;
        match scope {
            "habits" => row.habits.clear(),
            "offsets" => row.offsets.clear(),
            k if row.offsets.contains_key(k) => {
                row.offsets.remove(k);
            }
            _ => return Err(Error::InvalidQuery),
        }
        row.revision = row.revision.checked_add(1).ok_or(Error::InvalidQuery)?;
        Ok(row)
    }

    fn prepare_write(&self, owner: &str, next: Progress) -> GrowthWrite {
        GrowthWrite {
            path: self.path.clone(),
            update: GrowthUpdate {
                launch: self.launch,
                owner: owner.into(),
                previous: next.revision - 1,
                next,
                saved: false,
            },
        }
    }

    pub fn prepare_development(
        &self,
        owner: &str,
        snapshot: &Snapshot,
    ) -> Result<Option<GrowthWrite>> {
        Ok(self
            .clipped(owner, snapshot)?
            .map(|row| self.prepare_write(owner, row)))
    }

    pub fn prepare_reset(&self, owner: &str, revision: u64, scope: &str) -> Result<GrowthWrite> {
        let row = self.reset_row(owner, revision, scope)?;
        Ok(self.prepare_write(owner, row))
    }

    /// If an encounter updated the in-memory row since prepare, keep that
    /// receipt. Re-evaluate automatic clipping only. A stale manual reset
    /// requires a fresh view and must never be replayed against newer data.
    pub fn publish_development(&mut self, update: GrowthUpdate) -> bool {
        if !update.saved || update.launch != self.launch {
            return false;
        }
        let Some(row) = self.growth.get_mut(&update.owner) else {
            return false;
        };
        if row.revision != update.previous {
            return false;
        }
        *row = update.next;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn seeded(file: &std::path::Path) -> Book {
        let mut book = Book::open(file).unwrap();
        let progress = Progress {
            revision: 3,
            offsets: BTreeMap::from([("extraversion".into(), 5.)]),
            ..Progress::default()
        };
        let rows = vec![("a".into(), progress)];
        save(&book.db, &rows).unwrap();
        book.growth.extend(rows);
        book
    }
    fn high_base() -> Snapshot {
        Snapshot {
            enabled: true,
            module: Some(json!({"traits":{"extraversion":98}})),
            ..Snapshot::default()
        }
    }

    #[test]
    fn detached_clip_and_reset_publish_only_the_requested_committed_row() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("growth.sqlite");
        let mut book = seeded(&file);
        let launch = book.launch();
        let clip = book
            .prepare_development("a", &high_base())
            .unwrap()
            .unwrap();
        let old = book.prepare_reset("a", 3, "offsets").unwrap();
        let result = std::thread::spawn(move || clip.commit())
            .join()
            .unwrap()
            .unwrap();
        assert_eq!(book.development("a").offsets["extraversion"], 5.);
        assert!(book.publish_development(result));
        assert!(!book.publish_development(old.commit().unwrap()));
        assert!(book.prepare_reset("a", 3, "offsets").is_err());
        assert_eq!(book.development("a").offsets["extraversion"], 2.);
        assert!(book
            .prepare_development("a", &high_base())
            .unwrap()
            .is_none());
        let reset = book.prepare_reset("a", 4, "extraversion").unwrap();
        assert!(book.publish_development(reset.commit().unwrap()));
        assert!(book.development("a").offsets.is_empty());
        drop(book);
        let reopened = Book::open(&file).unwrap();
        assert_eq!(reopened.launch(), launch + 1);
        assert_eq!(reopened.development("a").revision, 5);
        assert!(reopened.development("a").offsets.is_empty());
    }

    #[test]
    fn later_cache_publication_never_overwrites_competing_revision_or_restores_a_deleted_owner() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("growth.sqlite");
        let mut book = seeded(&file);
        let clip = book
            .prepare_development("a", &high_base())
            .unwrap()
            .unwrap();
        let pending = clip.commit().unwrap();
        // A pair settlement arrived after SQLite committed, before the
        // worker's response was published. Preserve all of its evidence.
        let mut p = book.growth["a"].clone();
        p.revision += 1;
        p.sessions.insert("cooperate".into(), (1, 2));
        let changes = vec![("a".into(), p)];
        save(&book.db, &changes).unwrap();
        book.growth.extend(changes);
        assert!(!book.publish_development(pending));
        let retry = book
            .prepare_development("a", &high_base())
            .unwrap()
            .unwrap();
        assert!(book.publish_development(retry.commit().unwrap()));
        assert_eq!(book.growth["a"].sessions["cooperate"], (1, 2));
        assert_eq!(book.development("a").offsets["extraversion"], 2.);
        let late = book.prepare_reset("a", 5, "offsets").unwrap();
        book.retain(&BTreeSet::new()).unwrap();
        assert!(!book.publish_development(late.commit().unwrap()));
        assert_eq!(Book::open(&file).unwrap().development("a").revision, 0);
    }

    #[test]
    fn disk_failure_and_a_new_launch_discard_detached_changes() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("growth.sqlite");
        let mut book = seeded(&file);
        let job = book.prepare_reset("a", 3, "offsets").unwrap();
        book.db.execute_batch("CREATE TRIGGER refuse_update BEFORE UPDATE ON development BEGIN SELECT RAISE(ABORT,'simulated failure'); END;").unwrap();
        assert!(job.commit().is_err());
        assert_eq!(book.development("a").revision, 3);
        book.db.execute_batch("DROP TRIGGER refuse_update").unwrap();
        let late = book.prepare_reset("a", 3, "offsets").unwrap();
        let _newer = Book::open(&file).unwrap();
        assert!(!book.publish_development(late.commit().unwrap()));
        assert_eq!(book.development("a").revision, 3);
    }
}
