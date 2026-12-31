use super::*;
use crate::test_paths::tempdir;

const A: &str = "pet-1";
const B: &str = "pet-2";

fn activate(db: &mut Ledger, owner: &str) -> View {
    db.configure(
        owner,
        0,
        Policy {
            enabled: true,
            ..Policy::default()
        },
    )
    .unwrap()
}

fn at(db: &mut Ledger, days: i64, seconds: i64) {
    db.clock = Some(Clock {
        seconds: 1_700_000_000 + days * DAY + seconds,
        day: 1000 + days,
    });
}

#[test]
fn disabled_records_nothing_and_configuration_rejects_unknown_data() {
    let tmp = tempdir().unwrap();
    let mut db = Ledger::open(&tmp.path().join("touch.sqlite")).unwrap();
    assert_eq!(db.view(A).unwrap(), View::default());
    assert_eq!(db.confirm(A, 0, "event"), Ok(Outcome::Disabled));
    assert_eq!(db.confirm(A, 0, ""), Err(Error::Invalid));
    assert_eq!(db.view("bad/owner"), Err(Error::Invalid));
    for policy in [
        Policy {
            cooldown_seconds: 0,
            ..Policy::default()
        },
        Policy {
            cooldown_seconds: 86_401,
            ..Policy::default()
        },
        Policy {
            cap: 0,
            ..Policy::default()
        },
        Policy {
            cap: 1_001,
            ..Policy::default()
        },
        Policy {
            daily_cap: 101,
            ..Policy::default()
        },
        Policy {
            decay_days: 366,
            ..Policy::default()
        },
    ] {
        assert_eq!(db.configure(A, 0, policy), Err(Error::Invalid));
    }
    let mut patch = serde_json::to_value(Policy::default()).unwrap();
    patch["score"] = serde_json::json!(999);
    assert!(serde_json::from_value::<Policy>(patch).is_err());
    assert_eq!(
        db.db
            .query_row("SELECT count(*) FROM originals", [], |r| r.get::<_, u32>(0))
            .unwrap(),
        0
    );
}

#[test]
fn one_credit_per_original_and_event_survives_restart_without_raw_events() {
    let tmp = tempdir().unwrap();
    let file = tmp.path().join("affinity.sqlite");
    let mut db = Ledger::open(&file).unwrap();
    at(&mut db, 0, 0);
    activate(&mut db, A);
    activate(&mut db, B);
    let id = "private-gesture-055ae350";
    assert_eq!(db.confirm(A, 1, id), Ok(Outcome::Added));
    assert_eq!(db.confirm(A, 1, id), Ok(Outcome::Duplicate));
    assert_eq!(db.view(B).unwrap().score, 0);
    assert_eq!(db.confirm(B, 1, id), Ok(Outcome::Added));
    let json = serde_json::to_string(&db.view(A).unwrap()).unwrap();
    assert!(!json.contains("recent") && !json.contains(id));
    drop(db);
    assert!(!std::fs::read(&file)
        .unwrap()
        .windows(id.len())
        .any(|s| s == id.as_bytes()));
    let mut db = Ledger::open(&file).unwrap();
    at(&mut db, 1, 0);
    assert_eq!(db.confirm(A, 1, id), Ok(Outcome::Duplicate));
    assert_eq!(db.view(A).unwrap().score, 1);
    assert_eq!(db.view(A).unwrap().earned_today, 0);
    db.retain(&BTreeSet::from([B.to_string()])).unwrap();
    assert_eq!(db.view(A).unwrap(), View::default());
    assert_eq!(db.confirm(A, 1, id), Ok(Outcome::Stale));
    assert_eq!(db.view(B).unwrap().score, 1);
    db.remove(B).unwrap();
    assert_eq!(db.view(B).unwrap(), View::default());
}

#[test]
fn cooldown_daily_cap_decay_and_clock_rollback_use_the_native_clock() {
    let mut db = Ledger::open(Path::new(":memory:")).unwrap();
    at(&mut db, 0, 0);
    let policy = Policy {
        enabled: true,
        daily_cap: 2,
        cap: 3,
        decay_days: 2,
        ..Policy::default()
    };
    db.configure(A, 0, policy).unwrap();
    assert_eq!(db.confirm(A, 1, "one"), Ok(Outcome::Added));
    at(&mut db, 0, 59);
    assert_eq!(db.view(A).unwrap().cooldown_remaining, 1);
    assert_eq!(db.confirm(A, 1, "early"), Ok(Outcome::CoolingDown));
    at(&mut db, 0, 60);
    assert_eq!(db.confirm(A, 1, "two"), Ok(Outcome::Added));
    at(&mut db, 0, 120);
    assert_eq!(db.confirm(A, 1, "later"), Ok(Outcome::DailyCap));
    at(&mut db, -1, 0);
    assert_eq!(db.view(A).unwrap().earned_today, 2);
    assert_eq!(db.view(A).unwrap().cooldown_remaining, 60);
    at(&mut db, 1, 0);
    assert_eq!(db.confirm(A, 1, "three"), Ok(Outcome::Added));
    at(&mut db, 2, 0);
    assert_eq!(db.confirm(A, 1, "four"), Ok(Outcome::AtCap));
    at(&mut db, 3, 0);
    assert_eq!(db.view(A).unwrap().score, 2);
    at(&mut db, 5, 0);
    assert_eq!(db.view(A).unwrap().score, 1);
    assert_eq!(db.confirm(A, 1, "five"), Ok(Outcome::Added));
    at(&mut db, 1000, 0);
    assert_eq!(db.view(A).unwrap().score, 0);
}

#[test]
fn changing_policy_and_clearing_invalidate_pending_tickets_without_resetting_consent() {
    let mut db = Ledger::open(Path::new(":memory:")).unwrap();
    at(&mut db, 0, 0);
    let policy = activate(&mut db, A).policy;
    db.confirm(A, 1, "start").unwrap();
    at(&mut db, 0, 60);
    db.confirm(A, 1, "more").unwrap();
    let frozen = db
        .configure(
            A,
            1,
            Policy {
                enabled: false,
                ..policy
            },
        )
        .unwrap();
    assert_eq!(db.confirm(A, 1, "old"), Ok(Outcome::Stale));
    assert_eq!(db.confirm(A, 2, "disabled"), Ok(Outcome::Disabled));
    at(&mut db, 28, 0);
    assert_eq!(db.view(A).unwrap().score, frozen.score);
    assert_eq!(db.configure(A, 1, policy), Err(Error::Stale));
    let enabled = db
        .configure(
            A,
            2,
            Policy {
                cap: 1,
                decay_days: 0,
                ..policy
            },
        )
        .unwrap();
    assert_eq!(enabled.score, 1);
    at(&mut db, 92, 0);
    assert_eq!(db.view(A).unwrap().score, 1);
    assert_eq!(db.clear(A, 2), Err(Error::Stale));
    let cleared = db.clear(A, 3).unwrap();
    assert_eq!(cleared.policy, enabled.policy);
    assert_eq!(cleared.score, 0);
    assert_eq!(cleared.earned_today, 0);
    assert_eq!(db.confirm(A, 3, "late"), Ok(Outcome::Stale));
    assert_eq!(db.confirm(A, 4, "new"), Ok(Outcome::Added));
}

#[test]
fn bounded_replay_cache_and_storage_failures_do_not_touch_other_originals() {
    let mut db = Ledger::open(Path::new(":memory:")).unwrap();
    at(&mut db, 0, 0);
    db.configure(
        A,
        0,
        Policy {
            enabled: true,
            cap: 1000,
            decay_days: 0,
            ..Policy::default()
        },
    )
    .unwrap();
    activate(&mut db, B);
    for day in 0..150 {
        at(&mut db, day, 0);
        assert_eq!(
            db.confirm(A, 1, &format!("event-{day}")),
            Ok(Outcome::Added)
        );
    }
    let record = Ledger::load(&db.db, A, db.now().unwrap()).unwrap();
    assert_eq!(record.recent.len(), RECENT);
    assert_eq!(record.score, 150);
    db.db
        .execute("UPDATE originals SET data='bad' WHERE owner=?1", [A])
        .unwrap();
    assert_eq!(db.view(A), Err(Error::Unavailable));
    assert_eq!(db.confirm(B, 1, "event"), Ok(Outcome::Added));
    db.db.execute_batch("PRAGMA query_only=ON").unwrap();
    assert_eq!(db.clear(B, 1), Err(Error::Unavailable));
    assert_eq!(db.view(B).unwrap().score, 1);
}
