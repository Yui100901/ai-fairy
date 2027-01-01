use super::*;
use crate::{
    core::PetId,
    reminders::{
        model::Legacy,
        tests::{owner, sample},
    },
};
use std::sync::Mutex;
use tauri::ipc::InvokeResponseBody;

fn service(path: PathBuf) -> Owner {
    Owner {
        store: Store::open(&path, Legacy::default()).unwrap(),
        path,
        session: 1,
        present: true,
        hidden: false,
        busy: false,
        roster: vec![owner(PetId::Codex)],
        blocked: vec![],
        available: vec!["codex".into()],
        slots: BTreeMap::from([(
            "codex".into(),
            Slot {
                reading: 7,
                busy: true,
                ..Slot::default()
            },
        )]),
        discovery: 0,
        dirty: false,
        notify: false,
    }
}
fn channel(messages: &Arc<Mutex<Vec<String>>>) -> Channel<Event> {
    let messages = messages.clone();
    Channel::new(move |body| {
        let InvokeResponseBody::Json(data) = body else {
            panic!("unexpected binary payload")
        };
        messages.lock().unwrap().push(data);
        Ok(())
    })
}

#[test]
fn one_real_acknowledgement_and_a_redacted_mirror_make_one_receipt() {
    let dir = tempfile::tempdir().unwrap();
    let mut o = service(dir.path().join("state"));
    let main = Arc::new(Mutex::new(Vec::new()));
    let pet = Arc::new(Mutex::new(Vec::new()));
    let w = Windows::from([
        (HOUSE.into(), channel(&main)),
        ("pet-window".into(), channel(&pet)),
    ]);
    let facts = Facts {
        house: true,
        windows: BTreeMap::from([(PetId::Codex, "pet-window".into())]),
        ..Facts::default()
    };
    let snapshot = sample(6., None);
    // An old callback cannot satisfy an outstanding read, even for this account.
    o.update(&w, "codex", 6, Ok(snapshot.clone()), &facts, 10_000);
    assert!(main.lock().unwrap().is_empty());
    o.update(&w, "codex", 7, Ok(snapshot.clone()), &facts, 10_000);
    let mut serial = 8;
    let delivery = o.slots.get_mut("codex").unwrap().delivery.as_mut().unwrap();
    assert!(delivery.advance(
        10_000,
        &facts,
        &o.store.rules,
        &mut serial,
        |label, e| emit(&w, label, e)
    ));
    o.respond(&w, "pet-window", serial, true, &facts, 10_001);
    assert!(o.store.ledger.receipt(&snapshot, 10_001).is_none());
    o.respond(&w, HOUSE, serial, true, &facts, 10_002);
    o.respond(&w, HOUSE, serial, true, &facts, 10_003);
    assert_eq!(
        o.store.ledger.receipt(&snapshot, 10_003).unwrap().by,
        Some(PetId::Codex)
    );
    assert_eq!(
        main.lock()
            .unwrap()
            .iter()
            .filter(|s| s.contains("\"kind\":\"show\""))
            .count(),
        1
    );
    {
        let packets = pet.lock().unwrap();
        assert_eq!(packets.len(), 1);
        assert!(!packets[0].contains("secret") && !packets[0].contains("acct-"));
    }
    cancel(&w, o.slots.get_mut("codex").unwrap());
    assert_eq!(pet.lock().unwrap().len(), 2);
    assert!(pet.lock().unwrap()[1].contains("\"kind\":\"clear\""));
}

#[tokio::test]
async fn stale_editor_and_old_read_cannot_replace_a_newer_rule_or_start_a_show() {
    let dir = tempfile::tempdir().unwrap();
    let mut o = service(dir.path().join("state"));
    let windows = Windows::new();
    let change = || Edit::Select {
        id: PetId::Codex,
        value: "off".into(),
    };
    o.edit(&windows, 0, change(), 10_000).await.unwrap();
    assert!(o.edit(&windows, 0, change(), 10_001).await.is_err());
    assert_eq!(o.store.rules.revision, 1);
    let facts = Facts {
        house: true,
        ..Facts::default()
    };
    o.update(&windows, "codex", 7, Ok(sample(1., None)), &facts, 10_002);
    assert!(o.slots["codex"].delivery.is_none());
    assert!(o.store.ledger.receipt(&sample(1., None), 10_002).is_none());
}

#[test]
fn scheduler_merges_live_bursts_uses_original_claude_age_and_caps_backoff() {
    let mut slot = Slot {
        busy: true,
        throttle: 25_000,
        ..Slot::default()
    };
    for at in 10_000..10_100 {
        slot.limits(at);
    }
    slot.schedule("codex", 10_100);
    assert_eq!(slot.due, 25_000);
    for (n, expected) in [(1, 1), (2, 2), (3, 4), (4, 6), (8, 6)] {
        slot.failures = n;
        slot.schedule("codex", 10_000);
        assert_eq!(slot.due, 10_000 + expected * FRESH);
    }
    slot.snapshot = Some(sample(21., None));
    slot.failures = 0;
    slot.schedule("claude", 10_000);
    assert_eq!(slot.due, 40_000);
    slot.schedule("claude", 10_000 + FRESH - 5_000);
    assert_eq!(slot.due, 10_000 + FRESH);
    slot.snapshot = Some(sample(21., Some(15_000)));
    slot.schedule("codex", 10_000);
    assert_eq!(slot.due, 15_000);
}

#[test]
fn a_login_probe_cannot_interrupt_itself_but_an_independent_switch_still_revokes_it() {
    let dir = tempfile::tempdir().unwrap();
    let mut o = service(dir.path().join("state"));
    let watches = Watches::default();
    let main = Arc::new(Mutex::new(Vec::new()));
    let windows = Windows::from([(HOUSE.into(), channel(&main))]);
    let account = Some("acct-0011223344556677".into());
    o.hint(
        &watches,
        &windows,
        Hint::Login(Runtime::Codex, account.clone()),
        10_000,
    );
    assert_eq!(o.slots["codex"].account, account);
    assert!(!o.slots["codex"].busy);
    assert!(!main
        .lock()
        .unwrap()
        .iter()
        .any(|e| e.contains("\"kind\":\"account\"")));
    o.hint(&watches, &windows, Hint::Limits(None), 10_010);
    assert!(o.slots["codex"].account.is_none());
    assert!(main
        .lock()
        .unwrap()
        .iter()
        .any(|e| e.contains("\"kind\":\"account\"")));
}

#[test]
fn shared_wallet_keeps_its_deadline_and_never_reassigns_an_inflight_read() {
    let rules = Rules::default();
    let mut both = [owner(PetId::Codex), owner(PetId::Antigravity)];
    for pet in &mut both {
        pet.runtime = crate::core::Provider::Dsh;
        pet.wallet = true;
    }
    let mut slot = Slot {
        busy: true,
        reading: 41,
        due: 80_000,
        ..Slot::default()
    };
    slot.begin_wallet(&both, &rules);
    let mut one = both.clone();
    one[0].wallet = false;
    one[0].revision += 1;
    assert!(slot.retain_wallet(&both, &one, &rules));
    both[0].revision += 2;
    assert!(slot.retain_wallet(&one, &both, &rules));
    assert_eq!((slot.reading, slot.due, slot.busy), (41, 80_000, true));
    let dir = tempfile::tempdir().unwrap();
    let mut o = service(dir.path().join("state"));
    o.slots.insert("dsh".into(), slot);
    let main = Arc::new(Mutex::new(Vec::new()));
    let windows = Windows::from([(HOUSE.into(), channel(&main))]);
    let mut view = sample(30., None);
    view.runtime = source("dsh").unwrap();
    view.account_ref = None;
    o.update(&windows, "dsh", 41, Ok(view), &Facts::default(), 10_000);
    let messages = main.lock().unwrap();
    assert_eq!(messages.len(), 1);
    let packet: serde_json::Value = serde_json::from_str(&messages[0]).unwrap();
    assert_eq!(
        packet["walletRevisions"],
        serde_json::json!({"antigravity": 17})
    );
    assert!(packet["snapshot"].is_object());
    let slot = o.slots.get_mut("dsh").unwrap();
    slot.begin_wallet(&both, &rules);
    assert_eq!(slot.wallet_revisions.len(), 2);
    let mut replacement = both.clone();
    replacement[0].generation += 1;
    assert!(slot.retain_wallet(&both, &replacement, &rules));
    assert_eq!(slot.wallet_revisions.len(), 1);
    assert!(!slot.retain_wallet(&both, &[], &rules));
}
