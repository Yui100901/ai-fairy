//! SQL sees only stable identifiers, versions, and sealed records. Encrypt
//! before binding parameters, including in rollback journals or WAL mode.
use super::{
    model::{Fact, Persona, MAX_FACTS},
    protection::{Cipher, Keyring},
    random_id, Edit, Snapshot, CONFLICT, STORAGE,
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{fs, io::ErrorKind, path::Path};

const SCHEMA: &str = "
CREATE TABLE vault (
    slot INTEGER PRIMARY KEY CHECK(slot=1),
    key_id TEXT NOT NULL,
    ready INTEGER NOT NULL CHECK(ready IN (0,1))
) STRICT;
CREATE TABLE retired (pet_id TEXT PRIMARY KEY) STRICT;
CREATE TABLE owners (
    pet_id TEXT PRIMARY KEY,
    persona_ref TEXT NOT NULL,
    space_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991),
    persona_revision INTEGER NOT NULL CHECK(persona_revision BETWEEN 0 AND revision),
    memory_revision INTEGER NOT NULL CHECK(memory_revision BETWEEN 0 AND revision),
    data BLOB NOT NULL,
    UNIQUE(pet_id,space_id)
) STRICT;
CREATE TABLE facts (
    pet_id TEXT NOT NULL,
    space_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY(pet_id,space_id,item_id),
    FOREIGN KEY(pet_id,space_id) REFERENCES owners(pet_id,space_id) ON DELETE CASCADE
) STRICT;
PRAGMA user_version=2;";

#[derive(Serialize, Deserialize)]
struct Owner {
    enabled: bool,
    persona: Persona,
    items: Vec<String>,
}

impl Snapshot {
    // Bind encrypted data to the exact pet, space, identity and revision.
    fn aad(&self, item: &str) -> String {
        format!(
            "v1/{}/{}/{}/{}/{}/{}/{}",
            self.pet_id,
            self.persona_ref,
            self.space_id,
            self.revision,
            self.persona_revision,
            self.memory_revision,
            item
        )
    }
}

fn db_error(_: rusqlite::Error) -> String {
    STORAGE.into()
}

fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

pub(super) struct Database(Connection);
impl Database {
    fn open(directory: &Path, create: bool) -> Result<Option<Self>, String> {
        let file = directory.join("chat.sqlite3");
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW;
        match file.symlink_metadata() {
            Ok(meta) if meta.is_file() && meta.len() > 0 && meta.len() <= 64 * 1024 * 1024 => (),
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if !create {
                    return Ok(None);
                }
                fs::create_dir_all(directory).map_err(|_| STORAGE)?;
                let pending = tempfile::Builder::new()
                    .prefix(".private-pending-")
                    .tempfile_in(directory)
                    .map_err(|_| STORAGE)?
                    .into_temp_path();
                let mut connection =
                    Connection::open_with_flags(&pending, flags).map_err(db_error)?;
                // Reserve a single durable key name first. A crash between
                // key creation and the first commit leaves a recoverable
                // pending slot, never an unreferenced series of secrets.
                let tx = connection
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(db_error)?;
                tx.execute_batch(SCHEMA).map_err(db_error)?;
                tx.execute("INSERT INTO vault VALUES (1,?,0)", [random_id()?])
                    .map_err(db_error)?;
                tx.commit().map_err(db_error)?;
                drop(connection);
                pending.persist_noclobber(&file).map_err(|_| STORAGE)?;
            }
            _ => return Err(STORAGE.into()),
        }
        let connection = Connection::open_with_flags(file, flags).map_err(db_error)?;
        connection
            .execute_batch(
                "PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;
             PRAGMA synchronous=FULL; PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON;",
            )
            .map_err(db_error)?;
        let version: i64 = connection
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(db_error)?;
        if version != 2 {
            return Err(STORAGE.into());
        }
        Ok(Some(Self(connection)))
    }

    fn check_owner(db: &Connection, id: &str) -> Result<(), String> {
        let retired: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM retired WHERE pet_id=?)",
                [id],
                |r| r.get(0),
            )
            .map_err(db_error)?;
        if retired {
            Err("精灵已永久删除".into())
        } else {
            Ok(())
        }
    }

    pub(super) fn retired(dir: &Path) -> Result<std::collections::BTreeSet<String>, String> {
        let Some(db) = Self::open(dir, false)? else {
            return Ok(Default::default());
        };
        let mut stmt =
            db.0.prepare("SELECT pet_id FROM retired")
                .map_err(db_error)?;
        let rows = stmt.query_map([], |r| r.get(0)).map_err(db_error)?;
        rows.collect::<Result<_, _>>().map_err(db_error)
    }

    pub(super) fn retire(dir: &Path, vault: &dyn Keyring, id: &str) -> Result<(), String> {
        let mut db = Self::open(dir, true)?.ok_or(STORAGE)?;
        let tx =
            db.0.transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(db_error)?;
        if Self::contains(&tx, id)? {
            let (key, _) = Self::slot(&tx)?;
            Cipher::read(vault, &key)?;
            tx.execute("DELETE FROM owners WHERE pet_id=?", [id])
                .map_err(db_error)?;
        }
        tx.execute("INSERT OR IGNORE INTO retired VALUES (?)", [id])
            .map_err(db_error)?;
        tx.commit().map_err(db_error)
    }

    pub(super) fn versions(directory: &Path, id: &str) -> Result<Option<(u64, u64)>, String> {
        let Some(db) = Self::open(directory, false)? else {
            return Ok(None);
        };
        Self::check_owner(&db.0, id)?;
        db.0.query_row(
            "SELECT persona_revision,memory_revision FROM owners WHERE pet_id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(db_error)
    }

    fn slot(db: &Connection) -> Result<(String, bool), String> {
        let (key, ready, used): (String, bool, bool) = db
            .query_row(
                "SELECT key_id,ready,EXISTS(SELECT 1 FROM owners) FROM vault WHERE slot=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(db_error)?;
        if !valid_id(&key) || (!ready && used) {
            return Err(STORAGE.into());
        }
        Ok((key, ready))
    }

    pub(super) fn load(
        directory: &Path,
        vault: &dyn Keyring,
        id: &str,
        chat: Option<bool>,
    ) -> Result<Snapshot, String> {
        let Some(mut db) = Self::open(directory, false)? else {
            return Ok(Snapshot::empty(id, false));
        };
        let tx = db.0.transaction().map_err(db_error)?;
        Self::check_owner(&tx, id)?;
        let (key, ready) = Self::slot(&tx)?;
        if !ready || !Self::contains(&tx, id)? {
            return Ok(Snapshot::empty(id, false));
        }
        let cipher = Cipher::read(vault, &key)?;
        Self::read(&tx, &cipher, id, chat)
    }

    #[cfg(any(feature = "solo-host", test))]
    pub(super) fn cleanup_slot(dir: &Path) -> Result<Option<String>, String> {
        let Some(db) = Self::open(dir, false)? else {
            return Ok(None);
        };
        // A pending first write can already have a system key.
        Self::slot(&db.0).map(|(key, _)| Some(key))
    }

    fn contains(db: &Connection, id: &str) -> Result<bool, String> {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM owners WHERE pet_id=?)",
            [id],
            |r| r.get(0),
        )
        .map_err(db_error)
    }

    fn read(
        db: &Connection,
        cipher: &Cipher,
        id: &str,
        chat: Option<bool>,
    ) -> Result<Snapshot, String> {
        let (mut state, data): (Snapshot, Vec<u8>) = db
            .query_row(
                "SELECT persona_ref,space_id,revision,persona_revision,memory_revision,data
             FROM owners WHERE pet_id=?",
                [id],
                |row| {
                    Ok((
                        Snapshot {
                            persona_ref: row.get(0)?,
                            space_id: row.get(1)?,
                            revision: row.get(2)?,
                            persona_revision: row.get(3)?,
                            memory_revision: row.get(4)?,
                            ..Snapshot::empty(id, false)
                        },
                        row.get(5)?,
                    ))
                },
            )
            .map_err(db_error)?;
        if !valid_id(&state.persona_ref) || !valid_id(&state.space_id) {
            return Err(STORAGE.into());
        }
        let owner: Owner = cipher.open(&state.aad("owner"), &data)?;
        state.enabled = owner.enabled;
        state.persona = owner.persona;
        if chat.is_some_and(|include| !include || !state.enabled) {
            return Ok(state);
        }
        if owner.items.len() > MAX_FACTS {
            return Err(STORAGE.into());
        }
        let mut query = db
            .prepare("SELECT data FROM facts WHERE pet_id=? AND space_id=? AND item_id=?")
            .map_err(db_error)?;
        for item in owner.items {
            if !valid_id(&item) {
                return Err(STORAGE.into());
            }
            let sealed: Vec<u8> = query
                .query_row([id, &state.space_id, &item], |r| r.get(0))
                .map_err(db_error)?;
            let fact: Fact = cipher.open(&state.aad(&item), &sealed)?;
            if fact.id != item {
                return Err(STORAGE.into());
            }
            state.facts.push(fact);
        }
        Ok(state)
    }

    fn write(
        db: &Connection,
        cipher: &Cipher,
        state: &Snapshot,
        revision: u64,
    ) -> Result<(), String> {
        // Each bounded, confirmed set is sealed as one revision. Foreign key
        // cascade retires all old facts, including on space replacement.
        let removed = db
            .execute(
                "DELETE FROM owners WHERE pet_id=? AND revision=?",
                params![state.pet_id, revision],
            )
            .map_err(db_error)?;
        if removed != usize::from(revision != 0) {
            return Err(CONFLICT.into());
        }
        let data = cipher.seal(
            &state.aad("owner"),
            &Owner {
                enabled: state.enabled,
                persona: state.persona.clone(),
                items: state.facts.iter().map(|f| f.id.clone()).collect(),
            },
        )?;
        db.execute(
            "INSERT INTO owners VALUES(?,?,?,?,?,?,?)",
            params![
                state.pet_id,
                state.persona_ref,
                state.space_id,
                state.revision,
                state.persona_revision,
                state.memory_revision,
                data
            ],
        )
        .map_err(db_error)?;
        let mut insert = db
            .prepare("INSERT INTO facts VALUES (?,?,?,?)")
            .map_err(db_error)?;
        for f in &state.facts {
            let data = cipher.seal(&state.aad(&f.id), f)?;
            insert
                .execute(params![state.pet_id, state.space_id, f.id, data])
                .map_err(db_error)?;
        }
        Ok(())
    }

    pub(super) fn edit(
        directory: &Path,
        vault: &dyn Keyring,
        id: &str,
        revision: u64,
        edit: Edit,
    ) -> Result<Snapshot, String> {
        let mut db = Self::open(directory, true)?.ok_or(STORAGE)?;
        let tx =
            db.0.transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(db_error)?;
        Self::check_owner(&tx, id)?;
        let (key, ready) = Self::slot(&tx)?;
        let current = if ready {
            Some(Cipher::read(vault, &key)?)
        } else {
            None
        };
        let mut state = match &current {
            Some(cipher) if Self::contains(&tx, id)? => Self::read(&tx, cipher, id, None)?,
            _ => Snapshot::empty(id, false),
        };
        state.apply(revision, edit)?;
        let cipher = match current {
            Some(cipher) => cipher,
            None => Cipher::create(vault, &key)?,
        };
        let result = (|| {
            Self::write(&tx, &cipher, &state, revision)?;
            if !ready {
                tx.execute("UPDATE vault SET ready=1 WHERE slot=1", [])
                    .map_err(db_error)?;
            }
            tx.commit().map_err(db_error)
        })();
        // Never delete a committed key upon an ambiguous disk error. Recheck
        // under the write lock, leaving the pending slot intact on failure.
        if result.is_err() && !ready {
            if let Ok(tx) =
                db.0.transaction_with_behavior(TransactionBehavior::Immediate)
            {
                if Self::slot(&tx) == Ok((key.clone(), false)) {
                    vault.remove(&key);
                }
            }
        }
        result?;
        Ok(state)
    }
}
