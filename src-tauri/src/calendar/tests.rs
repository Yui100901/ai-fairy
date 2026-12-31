use super::*;
use clock::occurrence;
use serde_json::json;

fn plan(kind: &str) -> Plan {
    serde_json::from_value(json!({"id":"one","target":"codex","partner":"","event":"","enabled":true,
        "kind":kind,"date":"2024-01-01","time":"09:00","weekday":2,"minutes":1,"window":5,"message":"private",
        "action":"happy","ornament":"flower","digest":true,"since":at("2024-01-01","00:00")})).unwrap()
}
fn at(day: &str, time: &str) -> i64 {
    clock::date(day)
        .unwrap()
        .with_time(clock::hour(time).unwrap())
        .assume_utc()
        .unix_timestamp()
        * 1000
}
fn diary(plans: Vec<Plan>) -> Diary {
    Diary {
        revision: 1,
        plans,
        ..Default::default()
    }
}
fn utc(_: i64) -> Option<i64> {
    Some(0)
}

#[derive(Default)]
struct Fake {
    paused: bool,
    revoked: bool,
    gone: bool,
    changed: bool,
}
impl Sources for Fake {
    fn access(&self, p: &Entry) -> Option<Permission> {
        (!self.revoked).then_some(Permission {
            first: (!p.partner.is_empty()).then_some(20241001),
            paused: self.paused,
        })
    }
    fn actor(&self, id: &str) -> Option<Actor> {
        (!self.gone).then(|| Actor {
            label: format!("{id}-window"),
            revision: if self.changed { 9 } else { 1 },
        })
    }
}

#[test]
fn wall_clock_gaps_folds_and_absolute_delay_are_distinct() {
    let spring = at("2024-03-10", "07:00");
    let autumn = at("2024-11-03", "06:00");
    let zone = |s: i64| {
        Some(if (spring..autumn).contains(&(s * 1000)) {
            -14400
        } else {
            -18000
        })
    };
    let mut p = plan("daily");
    p.entry.time = "02:30".into();
    assert_eq!(
        occurrence(&p, spring - 60000, true, None, &zone)
            .unwrap()
            .at,
        spring
    );
    p.entry.time = "01:30".into();
    let item = occurrence(&p, autumn + 45 * 60000, false, None, &zone).unwrap();
    assert_eq!(item.at, autumn - 30 * 60000);
    p.through = Some(item.stamp);
    assert!(occurrence(&p, autumn + 60 * 60000, false, None, &zone).is_none());
    let mut delay = plan("delay");
    delay.since = spring - 60000;
    delay.entry.minutes = 31;
    assert_eq!(
        occurrence(&delay, delay.since, true, None, &zone)
            .unwrap()
            .at,
        spring + 30 * 60000
    );
    let db = rusqlite::Connection::open_in_memory().unwrap();
    assert!(clock::local(&db, spring / 1000).is_some_and(|s| s.abs() <= 86400));
}

#[test]
fn leap_year_weekday_anniversary_and_lost_authorization() {
    let when = at("2024-12-31", "23:58");
    let mut p = plan("birthday");
    p.entry.date = "2024-02-29".into();
    assert_eq!(
        occurrence(&p, when, true, None, &utc).unwrap().stamp,
        "2028-02-29T09:00"
    );
    assert_eq!(
        occurrence(&plan("holiday"), when, true, None, &utc)
            .unwrap()
            .stamp,
        "2025-01-01T09:00"
    );
    assert_eq!(
        occurrence(&plan("weekly"), when, true, None, &utc)
            .unwrap()
            .stamp,
        "2025-01-07T09:00"
    );
    let mut pair = plan("bond");
    pair.entry.partner = "antigravity".into();
    pair.entry.event = "paper".into();
    let book = diary(vec![pair]);
    for (year, count) in [("2024-10-01", 0), ("2025-10-01", 1)] {
        let at = at(year, "09:00");
        let scan = |host: &Fake| book.schedule(host, at, &utc, &BTreeMap::new()).due.len();
        assert_eq!(scan(&Fake::default()), count);
        assert_eq!(
            scan(&Fake {
                paused: true,
                ..Default::default()
            }),
            0
        );
        assert_eq!(
            scan(&Fake {
                revoked: true,
                ..Default::default()
            }),
            0
        );
    }
}

#[test]
fn persistence_rejects_foreign_solo_targets_stale_writes_and_replays() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("calendar.json");
    let old = json!({"plans":[plan("daily")]}).to_string();
    assert!(Diary::load(&path, Some("other"), Some(&old)).is_err());
    assert!(!path.exists());
    let (mut book, imported) = Diary::load(&path, Some("codex"), Some(&old)).unwrap();
    assert!(imported);
    let first = at("2025-01-01", "09:01");
    let item = occurrence(&book.plans[0], first, false, None, &utc).unwrap();
    book.record(0, &item, true, first);
    book.revision += 1;
    book.persist(&path).unwrap();
    let (reopened, imported) = Diary::load(&path, Some("codex"), Some(&old)).unwrap();
    assert!(!imported);
    assert_eq!(reopened.cooldown, Some(first + 15000));
    assert_eq!(reopened.plans[0].delivered, Some(true));
    assert!(occurrence(&reopened.plans[0], first - 86400000, false, None, &utc).is_none());
    assert!(occurrence(
        &reopened.plans[0],
        first + 18000000,
        false,
        None,
        &|_| Some(-18000)
    )
    .is_none());
    assert!(matches!(
        reopened.edit(1, Change::Delete { id: "one".into() }, first, None),
        Err(Error::Changed)
    ));
    let edit = Change::Put {
        entry: Box::new(plan("daily").entry),
    };
    let changed = reopened.edit(2, edit, first, None).unwrap();
    assert_eq!(changed.plans[0].through, reopened.plans[0].through);
    let deleted = changed
        .edit(3, Change::Delete { id: "one".into() }, first, None)
        .unwrap();
    assert!(deleted.plans.is_empty());
    assert!(deleted
        .schedule(&Fake::default(), first, &utc, &BTreeMap::new())
        .wake
        .is_none());
    std::fs::write(&path, b"not a valid book").unwrap();
    assert!(Diary::load(&path, None, Some(&old)).is_err());
}

#[test]
fn rejects_invalid_drafts_forged_delivery_state_and_bad_legacy_data() {
    let mut p = plan("once");
    p.entry.date = "2025-02-29".into();
    assert!(!p.entry.valid(None));
    p.entry.date = "2024-02-29".into();
    p.entry.action = "__proto__".into();
    assert!(!p.entry.valid(None));
    p.entry.action = "host/story:pause".into();
    p.entry.program = true;
    assert!(p.entry.valid(None));
    assert!(!p.entry.valid(Some("codex")));
    let forged = json!({"type":"put","entry":p});
    assert!(serde_json::from_value::<Change>(forged).is_err());
    let duplicates = json!({"plans":[p,p]}).to_string();
    assert!(Diary::decode(duplicates.as_bytes(), None).is_err());
    assert!(Diary::decode(&vec![0; data::LIMIT + 1], None).is_err());
}

#[test]
fn missed_backlog_has_one_digest_and_cooldown_and_deferral_are_bounded() {
    let now = at("2025-01-02", "10:00");
    let mut plans = vec![];
    for (id, time, digest) in [
        ("old", "08:00", true),
        ("new", "09:00", true),
        ("private", "09:55", false),
        ("live", "09:59", true),
    ] {
        let mut p = plan("daily");
        p.entry.id = id.into();
        p.entry.time = time.into();
        p.entry.digest = digest;
        plans.push(p)
    }
    let mut book = diary(plans);
    let host = Fake::default();
    let agenda = book.schedule(&host, now, &utc, &BTreeMap::new());
    assert_eq!(agenda.misses.len(), 3);
    for (index, item) in agenda.misses {
        book.record(index, &item, false, now)
    }
    assert_eq!(book.missed.as_ref().unwrap().id, "new");
    assert!(book.cooldown.is_none());
    let after = book.schedule(&host, now, &utc, &BTreeMap::from([(3, now + 5000)]));
    assert!(after.due.is_empty() && after.misses.is_empty());
    assert_eq!(after.wake, Some(now + 5000));
    book.cooldown = Some(now + 15000);
    assert_eq!(
        book.schedule(&host, now, &utc, &BTreeMap::new()).wake,
        Some(now + 15000)
    );
    let dismissed = book.edit(1, Change::Dismiss, now, None).unwrap();
    assert!(dismissed.missed.is_none());
    assert_eq!(
        dismissed
            .schedule(&host, now + 15000, &utc, &BTreeMap::new())
            .due
            .len(),
        1
    );
}

#[test]
fn one_ticket_needs_both_original_openings_and_cannot_outlive_a_revision_or_timeout() {
    let now = at("2025-10-01", "09:02");
    let mut pair = plan("bond");
    pair.entry.partner = "antigravity".into();
    pair.entry.event = "paper".into();
    let mut book = diary(vec![pair]);
    let host = Fake::default();
    let item = occurrence(&book.plans[0], now, false, Some(20241001), &utc).unwrap();
    let cast = dispatch::cast(&book.plans[0].entry, &host).unwrap();
    let mut ticket = Pending::new(&book, 0, item, cast, now, false, 42);
    assert!(ticket.vote("foreign", 42, now).is_err());
    assert!(ticket.vote("codex-window", 41, now).is_err());
    assert!(!ticket.vote("codex-window", 42, now).unwrap());
    assert!(ticket.vote("codex-window", 42, now).is_err());
    assert!(!ticket.valid(&book, &host, now, &utc));
    assert!(ticket.vote("antigravity-window", 42, now + 900).is_err());
    assert!(ticket.vote("antigravity-window", 42, now + 899).unwrap());
    assert!(ticket.valid(&book, &host, now + 900, &utc));
    assert!(!ticket.valid(&book, &host, now + 5899, &utc));
    for changed in [
        Fake {
            paused: true,
            ..Default::default()
        },
        Fake {
            gone: true,
            ..Default::default()
        },
        Fake {
            changed: true,
            ..Default::default()
        },
        Fake {
            revoked: true,
            ..Default::default()
        },
    ] {
        assert!(!ticket.valid(&book, &changed, now + 900, &utc))
    }
    let probe = serde_json::to_value(Probe {
        ticket: 42,
        revision: 2,
    })
    .unwrap();
    assert_eq!(probe, json!({"ticket":42,"revision":2}));
    book.record(0, &ticket.item, true, now + 1000);
    book.revision += 1;
    assert!(!ticket.valid(&book, &host, now + 1000, &utc));
    assert!(book
        .schedule(&host, now + 30000, &utc, &BTreeMap::new())
        .due
        .is_empty());
}

fn rest() -> Plan {
    let mut p = plan("rest");
    p.entry.minutes = 45;
    p.entry.rest = Some(data::Rest {
        days: vec![1, 2, 3, 4, 5],
        start: "09:00".into(),
        end: "18:00".into(),
        bubble: true,
        voice: true,
    });
    p
}

fn put(book: &Diary, entry: Entry, now: i64) -> Diary {
    book.edit(
        book.revision,
        Change::Put {
            entry: Box::new(entry),
        },
        now,
        None,
    )
    .unwrap()
}

#[test]
fn weekday_rest_after_enable_resume_and_retime_never_replays() {
    let friday = |time| at("2024-01-05", time);
    let host = Fake::default();
    let next = |b: &Diary, now| b.snapshot(&host, now, &utc).plans[0].next_at;
    let mut book = put(&diary(vec![plan("delay")]), rest().entry, friday("09:06"));
    assert_eq!(next(&book, friday("09:06")), Some(friday("09:51")));
    let now = friday("09:51");
    let mut due = book.schedule(&host, now, &utc, &BTreeMap::new()).due;
    assert_eq!(due.len(), 1);
    let (index, item) = due.remove(0);
    book.record(index, &item, true, now);
    for t in [now, now + 1, now + 20_000] {
        assert!(book
            .schedule(&host, t, &utc, &BTreeMap::new())
            .due
            .is_empty());
    }
    let mut entry = book.plans[0].entry.clone();
    entry.enabled = false;
    book = put(&book, entry.clone(), friday("12:00"));
    assert_eq!(next(&book, friday("12:01")), None);
    entry.enabled = true;
    book = put(&book, entry.clone(), friday("13:01"));
    assert_eq!(next(&book, friday("13:01")), Some(friday("13:46")));
    entry.message = "other".into();
    book = put(&book, entry.clone(), friday("13:15"));
    assert_eq!(next(&book, friday("13:15")), Some(friday("13:46")));
    entry.minutes = 30;
    book = put(&book, entry, friday("13:20"));
    assert_eq!(next(&book, friday("13:20")), Some(friday("13:50")));
    assert!(book
        .schedule(&host, friday("13:46"), &utc, &BTreeMap::new())
        .due
        .is_empty());
    let wake = at("2024-01-07", "13:00");
    let mut loaded = Diary::decode(&serde_json::to_vec(&book).unwrap(), None).unwrap();
    assert_eq!(next(&loaded, wake), Some(at("2024-01-08", "09:30")));
    let agenda = loaded.schedule(&host, wake, &utc, &BTreeMap::new());
    assert!(agenda.due.is_empty());
    assert_eq!(agenda.misses.len(), 1);
    let (index, item) = &agenda.misses[0];
    assert_eq!(item.at, friday("17:50"));
    loaded.record(*index, item, false, wake);
    assert_eq!(loaded.missed.as_ref().unwrap().at, item.at);
    let clear = loaded
        .edit(loaded.revision, Change::Dismiss, wake, None)
        .unwrap();
    assert!(clear.missed.is_none());
    assert!(clear
        .schedule(&host, wake + 1, &utc, &BTreeMap::new())
        .misses
        .is_empty());
}

#[test]
fn rest_wait_is_bounded_by_closing_time_and_rechecks_target_and_revision() {
    let now = at("2024-01-03", "17:15");
    let mut p = rest();
    p.entry.window = 120;
    let book = diary(vec![p]);
    let host = Fake::default();
    let paused = Fake {
        paused: true,
        ..Default::default()
    };
    assert!(book
        .schedule(&paused, now, &utc, &BTreeMap::new())
        .due
        .is_empty());
    let close = at("2024-01-03", "18:00");
    let item = book.schedule(&host, close - 1, &utc, &BTreeMap::new()).due[0]
        .1
        .clone();
    assert_eq!(item.at, now);
    let mut pending = Pending::new(
        &book,
        0,
        item,
        dispatch::cast(&book.plans[0].entry, &host).unwrap(),
        close - 2,
        false,
        7,
    );
    pending.vote("codex-window", 7, close - 1).unwrap();
    assert_eq!(pending.offer(&book).voice_until, Some(close));
    assert!(pending.valid(&book, &host, close - 1, &utc));
    assert!(!pending.valid(&book, &host, close, &utc));
    for source in [
        paused,
        Fake {
            gone: true,
            ..Default::default()
        },
        Fake {
            changed: true,
            ..Default::default()
        },
    ] {
        assert!(!pending.valid(&book, &source, close - 1, &utc));
    }
    let mut e = rest().entry;
    e.target = "next".into();
    let retarget = put(&book, e, close - 1);
    let mut e = rest().entry;
    e.enabled = false;
    let pause = put(&book, e, close - 1);
    let delete = book
        .edit(1, Change::Delete { id: "one".into() }, close - 1, None)
        .unwrap();
    for other in [retarget, pause, delete] {
        assert!(!pending.valid(&other, &host, close - 1, &utc));
    }
}

#[test]
fn rest_schedule_is_validated_at_the_owner_boundary() {
    let mut e = rest().entry;
    assert!(!e.valid(Some("codex")));
    e.rest.as_mut().unwrap().voice = false;
    assert!(e.valid(Some("codex")));
    for days in [vec![], vec![7], vec![2, 2]] {
        e.rest.as_mut().unwrap().days = days;
        assert!(!e.valid(None));
    }
    e.rest.as_mut().unwrap().days = vec![0];
    e.rest.as_mut().unwrap().end = "09:45".into();
    assert!(!e.valid(None));
    e.kind = Kind::Delay;
    assert!(!e.valid(None));
}
