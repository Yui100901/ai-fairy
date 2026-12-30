use super::*;
use crate::test_paths::tempdir;
use model::{Persona, Source};
use rusqlite::Connection;
use std::{
    fs,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tempfile::TempDir;

const A: &str = "pet-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "pet-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

#[derive(Default, Clone)]
struct FakeKeys {
    locked: Arc<AtomicBool>,
    keys: Arc<Mutex<HashMap<String, String>>>,
}
impl Keyring for FakeKeys {
    fn put(&self, id: &str, key: &str) -> bool {
        if self.locked.load(Ordering::Relaxed) {
            return false;
        }
        self.keys.lock().unwrap().insert(id.into(), key.into());
        true
    }
    fn read(&self, id: &str) -> Option<String> {
        if self.locked.load(Ordering::Relaxed) {
            return None;
        }
        self.keys.lock().unwrap().get(id).cloned()
    }
    fn remove(&self, id: &str) {
        self.keys.lock().unwrap().remove(id);
    }
}
fn open(root: &TempDir, keys: &FakeKeys) -> Memory {
    Memory {
        keyring: Box::new(keys.clone()),
        ..Memory::new(root.path().into())
    }
}
impl Memory {
    pub(crate) fn isolated_for_test(directory: std::path::PathBuf) -> Self {
        Self {
            keyring: Box::<FakeKeys>::default(),
            ..Self::new(directory)
        }
    }
}

fn sql(root: &TempDir) -> Connection {
    Connection::open(root.path().join("chat.sqlite3")).unwrap()
}
fn persona(address: &str) -> Persona {
    Persona {
        address: address.into(),
        ..Persona::default()
    }
}
fn drink(id: Option<&str>, value: &str) -> Edit {
    Edit::Put {
        enable: None,
        id: id.map(str::to_owned),
        topic: "饮料".into(),
        text: value.into(),
        tags: vec!["偏好".into()],
        source: Source::User,
        pinned: true,
        expires_at: Some(2_000_000_000_000),
    }
}

fn setup(m: &Memory, id: &str, address: &str, value: &str) -> Snapshot {
    m.edit(
        id,
        false,
        0,
        Edit::Persona {
            persona: persona(address),
        },
    )
    .unwrap();
    m.edit(id, false, 1, Edit::Enabled { enabled: true })
        .unwrap();
    m.edit(id, false, 2, drink(None, value)).unwrap()
}

#[cfg(unix)]
#[test]
fn a_linked_parent_cannot_redirect_the_private_database() {
    let original = tempdir().unwrap();
    let keys = FakeKeys::default();
    let memory = open(&original, &keys);
    setup(&memory, A, "队长", "无糖茶");
    let expected = memory.versions(A).unwrap();
    let file = original.path().join("chat.sqlite3");
    let bytes = fs::read(&file).unwrap();

    let parent = tempdir().unwrap();
    let alias = parent.path().join("redirect");
    std::os::unix::fs::symlink(original.path(), &alias).unwrap();
    let redirected = Memory {
        keyring: Box::new(keys),
        ..Memory::new(alias)
    };
    assert!(redirected.versions(A).is_err());
    assert_eq!(fs::read(file).unwrap(), bytes);
    assert_eq!(memory.versions(A).unwrap(), expected);
}

#[test]
fn same_look_and_service_do_not_grant_cross_pet_access_or_replay_old_writes() {
    let root = tempdir().unwrap();
    let keys = FakeKeys::default();
    let m = open(&root, &keys);
    assert!(m.versions("unknown").is_err());
    assert!(m.load(A, false).unwrap() == Snapshot::empty(A, false));
    assert!(!root.path().join("chat.sqlite3").exists());
    let a = setup(&m, A, "队长", "无糖茶");
    let b = setup(&m, B, "老师", "热可可");
    assert_ne!(a.space_id, b.space_id);
    let first = &a.facts[0].id;
    let second = &b.facts[0].id;
    drop(m);
    let m = open(&root, &keys);
    assert!(m.load(A, false).unwrap() == a);
    assert!(m.load(B, false).unwrap() == b);
    assert!(m
        .edit(A, false, 3, drink(Some(second), "错误收件人"))
        .is_err());
    assert!(m
        .edit(A, false, 3, Edit::Delete { id: second.into() })
        .is_err());
    assert!(m.edit(A, false, 3, drink(None, "同主题")).is_err());
    assert!(m.edit(A, false, 3, drink(None, "无糖茶")).is_err());
    assert!(m
        .edit(A, false, 3, drink(Some(first), &"茶".repeat(201)))
        .is_err());
    let next = m.edit(A, false, 3, drink(Some(first), "乌龙茶")).unwrap();
    assert_eq!(next.facts[0].id, *first);
    assert_eq!(m.versions(A).unwrap(), (1, 3));
    assert!(m.edit(A, false, 3, Edit::Clear {}).is_err());
    let close = m
        .edit(A, false, 4, Edit::Enabled { enabled: false })
        .unwrap();
    assert_eq!(close.facts.len(), 1);
    assert!(m.for_chat(A, true).unwrap().facts.is_empty());
    assert!(m.edit(A, false, 5, drink(Some(first), "禁写")).is_err());
    m.edit(A, false, 5, Edit::Delete { id: first.into() })
        .unwrap();
    fs::write(root.path().join("profiles.json"), "old profile").unwrap();
    let recovered = open(&root, &keys);
    assert_eq!(recovered.versions(A).unwrap(), (1, 5));
    assert!(recovered.load(A, false).unwrap().facts.is_empty());
    assert!(recovered.load(B, false).unwrap() == b);
}

#[test]
fn switch_or_reset_persona_and_memory_independently() {
    let root = tempdir().unwrap();
    let m = open(&root, &FakeKeys::default());
    let a = setup(&m, A, "队长", "无糖茶");
    let b = m
        .edit(
            A,
            false,
            3,
            Edit::Persona {
                persona: persona("旅人"),
            },
        )
        .unwrap();
    assert!(b.facts == a.facts);
    assert_eq!(b.space_id, a.space_id);
    assert_eq!(m.versions(A).unwrap(), (2, 2));
    assert!(m.for_chat(A, false).unwrap().facts.is_empty());
    assert!(m.for_chat(A, true).unwrap().facts == a.facts);
    let c = m.edit(A, false, 4, Edit::NewSpace {}).unwrap();
    assert_ne!(c.space_id, a.space_id);
    assert!(c.facts.is_empty() && !c.enabled && c.persona == b.persona);
    let d = m
        .edit(
            A,
            false,
            5,
            Edit::Fresh {
                persona: persona("星星"),
            },
        )
        .unwrap();
    assert_ne!(d.space_id, c.space_id);
    assert_ne!(d.persona_ref, c.persona_ref);
    assert_eq!(m.versions(A).unwrap(), (3, 4));
    m.edit(A, false, 6, Edit::Enabled { enabled: true })
        .unwrap();
    assert!(m
        .edit(A, false, 7, drink(Some(&a.facts[0].id), "旧条目"))
        .is_err());
    m.edit(A, false, 7, drink(None, "新偏好")).unwrap();
    let cleared = m.edit(A, false, 8, Edit::Clear {}).unwrap();
    assert!(cleared.facts.is_empty() && cleared.enabled);
    assert_eq!(
        sql(&root)
            .query_row("SELECT count(*) FROM facts", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn only_explicit_temporary_edits_survive_keyring_failure_and_never_survive_restart() {
    let root = tempdir().unwrap();
    let keys = FakeKeys::default();
    let m = open(&root, &keys);
    keys.locked.store(true, Ordering::Relaxed);
    assert!(matches!(m.edit(A,false,0,Edit::Enabled{enabled:true}),Err(e) if e==LOCKED));
    assert!(keys.keys.lock().unwrap().is_empty());
    assert!(!m.load(A, false).unwrap().enabled);
    m.edit(A, true, 0, Edit::Enabled { enabled: true }).unwrap();
    let only = m.edit(A, true, 1, drink(None, "仅本次")).unwrap();
    assert!(m.load(A, false).unwrap() == only);
    assert_eq!(m.versions(A).unwrap(), (0, 2));
    assert!(m.edit(A, false, 2, Edit::Clear {}).is_err());
    drop(m);
    let m = open(&root, &keys);
    assert_eq!(m.versions(A).unwrap(), (0, 0));
    keys.locked.store(false, Ordering::Relaxed);
    let b = setup(&m, B, "老师", "热可可");
    assert!(m.edit(B, true, 0, Edit::Clear {}).is_err());
    keys.locked.store(true, Ordering::Relaxed);
    assert_eq!(m.versions(B).unwrap(), (1, 2));
    assert!(m.load(B, false).is_err());
    assert!(m.for_chat(B, true).is_err());
    assert!(m.edit(B, false, 3, Edit::Clear {}).is_err());
    keys.locked.store(false, Ordering::Relaxed);
    assert!(m.load(B, false).unwrap() == b);
}

#[test]
fn failed_database_updates_retire_only_uncommitted_keys_and_recover_interrupted_initialization() {
    let root = tempdir().unwrap();
    let keys = FakeKeys::default();
    let m = open(&root, &keys);
    assert!(m.edit(A, false, 1, Edit::Clear {}).is_err());
    let db = sql(&root);
    db.execute_batch("CREATE TRIGGER interrupted BEFORE UPDATE ON vault BEGIN SELECT RAISE(ABORT,'interrupted'); END;").unwrap();
    assert!(m
        .edit(A, false, 0, Edit::Enabled { enabled: true })
        .is_err());
    assert!(keys.keys.lock().unwrap().is_empty());
    assert_eq!(m.versions(A).unwrap(), (0, 0));
    db.execute_batch("DROP TRIGGER interrupted;").unwrap();
    // Process terminated after staging the key, before SQLite commit.
    let slot: String = db
        .query_row("SELECT key_id FROM vault", [], |r| r.get(0))
        .unwrap();
    keys.put(&slot, "stale-pending");
    drop(m);
    let m = open(&root, &keys);
    let a = setup(&m, A, "队长", "无糖茶");
    assert_eq!(keys.keys.lock().unwrap().len(), 1);
    assert_ne!(keys.read(&slot).as_deref(), Some("stale-pending"));
    db.execute_batch(
        "CREATE TRIGGER fault BEFORE INSERT ON facts BEGIN SELECT RAISE(ABORT,'rollback'); END;",
    )
    .unwrap();
    assert!(m
        .edit(A, false, 3, drink(Some(&a.facts[0].id), "未完成"))
        .is_err());
    db.execute_batch("BEGIN IMMEDIATE; DELETE FROM owners;")
        .unwrap();
    drop(db);
    assert!(open(&root, &keys).load(A, false).unwrap() == a);
    assert_eq!(keys.keys.lock().unwrap().len(), 1);
}

#[test]
fn no_private_text_in_database_wal_or_errors_and_tampered_records_fail_closed() {
    let root = tempdir().unwrap();
    let keys = FakeKeys::default();
    let m = open(&root, &keys);
    let a = setup(&m, A, "address-private-A", "drink-private-A");
    let db = sql(&root);
    db.execute_batch("PRAGMA journal_mode=WAL; BEGIN; SELECT count(*) FROM owners;")
        .unwrap();
    let b = setup(&m, B, "address-private-B", "drink-private-B");
    assert!(root.path().join("chat.sqlite3-wal").exists());
    let key = keys.keys.lock().unwrap().values().next().unwrap().clone();
    for path in fs::read_dir(root.path()).unwrap().flatten() {
        let bytes = fs::read(path.path()).unwrap();
        for marker in ["address-private", "drink-private", "偏好", &key] {
            assert!(!bytes.windows(marker.len()).any(|w| w == marker.as_bytes()));
        }
    }
    db.execute_batch("COMMIT;").unwrap();
    db.execute(
        "UPDATE facts SET data=(SELECT data FROM facts WHERE pet_id=?) WHERE pet_id=?",
        [B, A],
    )
    .unwrap();
    assert!(matches!(m.load(A,false),Err(e) if e==STORAGE));
    assert!(m.edit(A, false, a.revision, Edit::Clear {}).is_err());
    assert!(m.load(B, false).unwrap() == b);
    db.execute("UPDATE owners SET data=zeroblob(10) WHERE pet_id=?", [B])
        .unwrap();
    assert!(m.load(B, false).is_err());
    assert!(m.load(B, true).is_err());
}

#[test]
fn damaged_database_and_future_version_are_not_replaced() {
    let root = tempdir().unwrap();
    let file = root.path().join("chat.sqlite3");
    let m = open(&root, &FakeKeys::default());
    for bytes in ["damaged", ""] {
        fs::write(&file, bytes).unwrap();
        assert!(m.load(A, false).is_err());
        assert!(m.edit(A, false, 0, Edit::Clear {}).is_err());
        assert_eq!(fs::read(&file).unwrap(), bytes.as_bytes());
    }
    sql(&root).execute_batch("PRAGMA user_version=20;").unwrap();
    let previous = fs::read(&file).unwrap();
    assert!(m.edit(A, false, 0, Edit::Clear {}).is_err());
    assert_eq!(fs::read(&file).unwrap(), previous);
    assert!(serde_json::from_str::<Edit>(r#"{"type":"clear","petId":"codex"}"#).is_err());
    assert!(serde_json::from_str::<Edit>(
        r#"{"type":"put","topic":"test","text":"x","tags":[],"source":"assistant","pinned":false}"#
    )
    .is_err());
}

#[test]
fn first_explicit_confirmation_is_atomic_and_cannot_turn_memory_back_on_later() {
    let root = tempdir().unwrap();
    let m = open(&root, &FakeKeys::default());
    let confirm = |source: &str, text: &str| -> Edit {
        serde_json::from_value(serde_json::json!({
            "type":"put","enable":true,"topic":"饮料","text":text,
            "tags":[],"source":source,"pinned":false
        }))
        .unwrap()
    };
    assert!(m.edit(A, true, 0, confirm("user", "")).is_err());
    assert!(m.edit(A, true, 0, confirm("manual", "茶")).is_err());
    assert!(m.load(A, false).unwrap() == Snapshot::empty(A, false));
    let saved = m.edit(A, true, 0, confirm("user", "茶")).unwrap();
    assert!(saved.enabled && saved.facts.len() == 1);
    m.edit(A, true, 1, Edit::Enabled { enabled: false })
        .unwrap();
    assert!(m.edit(A, true, 2, confirm("user", "热可可")).is_err());
    assert!(!m.load(A, false).unwrap().enabled);
}

#[test]
fn locked_and_failed_deletes_leave_both_owners_intact_then_retire_exactly_one() {
    let root = tempdir().unwrap();
    let keys = FakeKeys::default();
    let m = open(&root, &keys);
    let a = setup(&m, A, "队长", "无糖茶");
    let b = setup(&m, B, "老师", "热可可");
    let preview = m.for_template(A, false).unwrap();
    assert!(preview.facts.is_empty());
    assert_eq!(preview.space_id, a.space_id);
    keys.locked.store(true, Ordering::Relaxed);
    assert!(m.retire(A).is_err());
    keys.locked.store(false, Ordering::Relaxed);
    let db = sql(&root);
    db.execute_batch(
        "CREATE TRIGGER stop BEFORE INSERT ON retired BEGIN SELECT RAISE(ABORT, 'failed'); END;",
    )
    .unwrap();
    assert!(m.retire(A).is_err());
    assert!(open(&root, &keys).load(A, false).unwrap() == a);
    db.execute_batch("DROP TRIGGER stop").unwrap();
    m.retire(A).unwrap();
    let m = open(&root, &keys);
    assert!(m.load(A, false).is_err());
    assert!(m.edit(A, true, 0, Edit::Clear {}).is_err());
    assert!(m.edit(A, false, a.revision, Edit::Clear {}).is_err());
    assert!(m.load(B, false).unwrap() == b);
    assert_eq!(
        db.query_row("SELECT count(*) FROM facts WHERE pet_id=?", [A], |row| {
            row.get::<_, usize>(0)
        })
        .unwrap(),
        0
    );
}

#[test]
fn solo_house_and_same_name_releases_reopen_retire_and_forget_independently() {
    use crate::credentials::Partition;
    use ai_fairy::solo::{
        read,
        scope::{Domain, Scope},
    };
    struct Scoped(FakeKeys, Partition);
    impl Keyring for Scoped {
        fn put(&self, id: &str, secret: &str) -> bool {
            self.0.put(&self.1.account(id), secret)
        }
        fn read(&self, id: &str) -> Option<String> {
            self.0.read(&self.1.account(id))
        }
        fn remove(&self, id: &str) {
            self.0.remove(&self.1.account(id))
        }
    }
    let house = tempdir().unwrap();
    let first = tempdir().unwrap();
    let second = tempdir().unwrap();
    let keys = FakeKeys::default();
    let mut sample = read(include_bytes!("../../../docs/solo.sample.json")).unwrap();
    sample.preset = "ai".into();
    sample.required.extend(["chat".into(), "memory".into()]);
    sample.release = "a".repeat(32);
    let one = Scope::verified(&sample, &[]).unwrap();
    sample.edition = "1.0.1".into();
    let two = Scope::verified(&sample, &[]).unwrap();
    let recipient = |dir: &TempDir, scope: &Scope| Memory {
        keyring: Box::new(Scoped(keys.clone(), Partition::new(scope, Domain::Memory))),
        ..Memory::scoped(dir.path().into(), scope)
    };
    let home = setup(&open(&house, &keys), A, "队长", "只在小屋");
    let a = setup(&recipient(&first, &one), A, "老师", "第一版");
    let b = setup(&recipient(&second, &two), A, "同学", "第二版");
    assert!(open(&house, &keys).load(A, false).unwrap() == home);
    assert!(recipient(&first, &one).load(A, false).unwrap() == a);
    assert!(recipient(&second, &two).load(A, false).unwrap() == b);
    assert!(recipient(&first, &two).load(A, false).is_err());
    assert!(open(&second, &keys).load(A, false).is_err());
    recipient(&first, &one)
        .edit(A, false, 3, Edit::Clear {})
        .unwrap();
    assert!(recipient(&first, &one)
        .load(A, false)
        .unwrap()
        .facts
        .is_empty());
    recipient(&first, &one).retire(A).unwrap();
    assert!(open(&house, &keys).load(A, false).unwrap() == home);
    assert!(recipient(&second, &two).load(A, false).unwrap() == b);
}
