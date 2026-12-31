use super::*;
use crate::test_paths::tempdir;

const OWNER: &str = "codex";
const OTHER: &str = "dsh";

pub(crate) fn stamp() -> Stamp {
    Stamp {
        owner: OWNER.into(),
        event: "synthetic".into(),
        revision: 1,
    }
}

fn enable(store: &Store, owner: &str) -> View {
    store
        .request(
            owner,
            Change::Configure(
                0,
                Policy {
                    enabled: true,
                    ..Policy::default()
                },
            ),
        )
        .unwrap()
}

#[test]
fn opening_settings_and_disabled_interactions_do_not_create_records_or_affect_partners() {
    let dir = tempdir().unwrap();
    let store = Store::open(dir.path().into(), None);
    assert!(main_only("pet-1").is_err());
    assert!(main_only("main").is_ok());
    assert_eq!(store.request(OWNER, Change::Read).unwrap(), View::default());
    assert!(store.stamp(OWNER, "one").is_none());
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
    enable(&store, OWNER);
    assert!(store.stamp(OTHER, "one").is_none());
    assert_eq!(store.settle(&stamp()), Ok(Outcome::Added));
    assert_eq!(store.settle(&stamp()), Ok(Outcome::Duplicate));
    assert_eq!(store.request(OWNER, Change::Read).unwrap().score, 1);
    assert_eq!(store.request(OTHER, Change::Read).unwrap().score, 0);
    assert!(!dir.path().join("partners.sqlite").exists());
}

#[test]
fn a_pending_stamp_cannot_undo_a_clear_revocation_or_deleted_original() {
    let dir = tempdir().unwrap();
    let store = Store::open(dir.path().into(), None);
    let enabled = enable(&store, OWNER);
    let pending = store.stamp(OWNER, "one").unwrap();
    let cleared = store
        .request(OWNER, Change::Clear(enabled.revision))
        .unwrap();
    assert_eq!(store.settle(&pending), Ok(Outcome::Stale));
    let stale = store.stamp(OWNER, "two").unwrap();
    let off = store
        .request(
            OWNER,
            Change::Configure(cleared.revision, Policy::default()),
        )
        .unwrap();
    assert!(store.stamp(OWNER, "three").is_none());
    assert_eq!(store.settle(&stale), Ok(Outcome::Stale));
    store
        .request(OWNER, Change::Configure(off.revision, enabled.policy))
        .unwrap();
    let retired = store.stamp(OWNER, "four").unwrap();
    store.remove(OWNER);
    assert!(store.stamp(OWNER, "five").is_none());
    assert_eq!(store.settle(&retired), Ok(Outcome::Stale));
    assert_eq!(store.request(OWNER, Change::Read).unwrap(), View::default());
}

#[test]
fn restart_restores_only_retained_originals_and_keeps_credits_idempotent() {
    let dir = tempdir().unwrap();
    let store = Store::open(dir.path().into(), None);
    enable(&store, OWNER);
    enable(&store, OTHER);
    assert_eq!(store.settle(&stamp()), Ok(Outcome::Added));
    drop(store);
    let store = Store::open(
        dir.path().into(),
        Some(&BTreeSet::from([OWNER.to_string()])),
    );
    assert!(store.stamp(OWNER, "two").is_some());
    assert_eq!(store.settle(&stamp()), Ok(Outcome::Duplicate));
    assert!(store.stamp(OTHER, "two").is_none());
    assert_eq!(store.request(OTHER, Change::Read).unwrap(), View::default());
}

#[test]
fn unavailable_storage_never_enables_or_issues_a_stamp() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("file");
    std::fs::write(&file, "synthetic").unwrap();
    let store = Store::open(file, None);
    let result = store.request(
        OWNER,
        Change::Configure(
            0,
            Policy {
                enabled: true,
                ..Policy::default()
            },
        ),
    );
    assert_eq!(result, Err(Error::Unavailable));
    assert!(store.stamp(OWNER, "event").is_none());
}
