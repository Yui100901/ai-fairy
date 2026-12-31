//! Synthetic observations, receipt clocks and window labels only.
use super::{
    dispatch::{Delivery, Facts, HOUSE},
    ledger::{clean, durable, Ledger, Level},
    model::{source, Edit, Event, Legacy, Rules, FRESH},
    store::{Store, DAY},
};
use crate::{
    adapters::quota::{QuotaItem, Snapshot},
    core::{PetId, Provider, QuotaOwner},
};
use serde_json::{json, Value};

const A: PetId = PetId::Codex;
const B: PetId = PetId::Antigravity;
pub(super) fn owner(id: PetId) -> QuotaOwner {
    QuotaOwner {
        id,
        generation: 1,
        revision: 17,
        runtime: Provider::Codex,
        enabled: true,
        alerts: true,
        wallet: false,
    }
}
pub(super) fn sample(value: f64, reset_at: Option<u64>) -> Snapshot {
    Snapshot {
        runtime: source("codex").unwrap(),
        observed_at: 10_000,
        account_ref: Some(format!("acct-{}", "a".repeat(64))),
        items: vec![QuotaItem {
            id: "codex/primary".into(),
            group: "secret".into(),
            window: "5 小时".into(),
            unit: "percent",
            currency: None,
            remaining: Some(value),
            reset_at,
        }],
    }
}
fn edit(value: Value) -> Edit {
    serde_json::from_value(value).unwrap()
}
fn update(r: &mut Rules, v: Value) {
    r.update(edit(v), &[owner(A), owner(B)]).unwrap()
}

#[test]
fn account_cycle_tier_and_only_observed_recovery() {
    let mut l = Ledger::default();
    let mut s = sample(20., Some(80_000));
    assert!(durable(&s));
    assert!(l.prepare(&s, 10_000).is_some());
    assert!(l.receipt(&s, 10_000).is_none());
    for (value, level) in [
        (20., Level::Low),
        (10., Level::Urgent),
        (0., Level::Empty),
        (92., Level::Restored),
    ] {
        s.items[0].remaining = Some(value);
        let d = l.prepare(&s, 10_000).unwrap();
        assert_eq!(d.level, level);
        l.commit(d, Some(A));
        assert_eq!(l.receipt(&s, 10_000).unwrap().by, Some(A));
        assert!(l.prepare(&s, 10_000).is_none());
    }
    s.items[0].remaining = Some(18.);
    assert!(l.prepare(&s, 10_000).is_none());
    assert!(l.prepare(&s, 80_000).is_none());
    s.items[0].reset_at = Some(100_000);
    let d = l.prepare(&s, 80_000).unwrap();
    l.commit(d, Some(B));
    s.account_ref = Some(format!("acct-{}", "b".repeat(64)));
    assert!(l.receipt(&s, 80_000).is_none());
    assert_eq!(l.prepare(&s, 80_000).unwrap().level, Level::Low);
    assert!(l.prepare(&s, 9_999).is_none());
    assert!(l.prepare(&sample(2., None), 10_000 + FRESH).is_none());
}
#[test]
fn independent_windows_merge_upgrades_and_close_undated_recoveries() {
    let mut l = Ledger::default();
    let mut s = sample(12., None);
    s.items.push(QuotaItem {
        id: "codex/secondary".into(),
        remaining: Some(7.),
        ..s.items[0].clone()
    });
    let d = l.prepare(&s, 10_000).unwrap();
    assert_eq!((d.index, d.level), (1, Level::Urgent));
    l.commit(d, Some(B));
    s.items[0].remaining = Some(90.);
    assert!(l.prepare(&s, 10_000).is_none());
    s.items[0].remaining = Some(19.);
    let d = l.prepare(&s, 10_000).unwrap();
    assert_eq!(d.level, Level::Low);
    l.commit(d, Some(B));
    for i in &mut s.items {
        i.remaining = Some(70.);
    }
    let d = l.prepare(&s, 10_000).unwrap();
    assert_eq!(d.level, Level::Restored);
    l.commit(d, None);
    assert!(l.receipt(&s, 10_000).unwrap().silent);
    s.items[0].remaining = Some(17.);
    assert!(l.prepare(&s, 10_000).is_some());
}
#[test]
fn custom_thresholds_are_scoped_and_malformed_buckets_never_become_zero() {
    let mut s = sample(9., None);
    let mut l = Ledger::default();
    assert!(l.set_limit(&s, &s.items[0], Some(1.)).is_err());
    s.items[0].unit = "count";
    assert!(l.set_limit(&s, &s.items[0], Some(1.5)).is_err());
    assert!(l.prepare(&s, 10_000).is_none());
    l.set_limit(&s, &s.items[0], Some(18.)).unwrap();
    assert_eq!(l.prepare(&s, 10_000).unwrap().level, Level::Urgent);
    s.items[0].unit = "currency";
    s.items[0].currency = Some("CNY".into());
    l.set_limit(&s, &s.items[0], Some(10.)).unwrap();
    assert_eq!(l.prepare(&s, 10_000).unwrap().level, Level::Low);
    s.items[0].currency = Some("USD".into());
    assert!(l.prepare(&s, 10_000).is_none());
    let mut s = sample(101., None);
    s.items.push(s.items[0].clone());
    clean(&mut s);
    assert_eq!(s.items.len(), 1);
    assert!(s.items[0].remaining.is_none());
    s.account_ref = None;
    assert!(!durable(&s));
    s.runtime = source("dsh").unwrap();
    s.items[0].remaining = Some(0.);
    assert!(l.prepare(&s, 10_000).is_none());
    assert!(l.set_limit(&s, &s.items[0], Some(20.)).is_err());
}
#[test]
fn native_grants_routes_automatic_and_explicit_backup() {
    let mut roster = [owner(A), owner(B)];
    let mut r = Rules::default();
    roster[1].alerts = false;
    assert_eq!(r.order(&roster, "codex"), [A]);
    roster[1].alerts = true;
    update(
        &mut r,
        json!({"kind":"route","source":"codex","value":{"primary":B,"backup":A}}),
    );
    assert_eq!(r.order(&roster, "codex"), [B, A]);
    update(
        &mut r,
        json!({"kind":"present","id":B,"value":{"mode":"display","voice":false,"silent":false}}),
    );
    assert_eq!(r.order(&roster, "codex"), [A]);
    update(
        &mut r,
        json!({"kind":"route","source":"codex","value":{"primary":B,"backup":"none"}}),
    );
    assert!(r.order(&roster, "codex").is_empty());
    update(&mut r, json!({"kind":"select","id":A,"value":"off"}));
    assert!(!r.assigned(&roster[0], "codex"));
    assert!(r
        .update(edit(json!({"kind":"select","id":B,"value":"dsh"})), &roster)
        .is_err());
    let mut wallet = owner(PetId::Dsh);
    wallet.runtime = Provider::Dsh;
    assert!(!r.assigned(&wallet, "dsh"));
    wallet.wallet = true;
    assert!(r.assigned(&wallet, "dsh"));
    assert!(r.order(&[wallet], "dsh").is_empty());
}
#[test]
fn one_ticket_owns_a_real_opening_and_late_or_declined_replies_cannot_win() {
    let roster = [owner(A), owner(B)];
    let mut facts = Facts::default();
    facts.windows.insert(A, "first".into());
    facts.windows.insert(B, "second".into());
    let mut rules = Rules::default();
    update(
        &mut rules,
        json!({"kind":"present","id":B,"value":{"mode":"bubble","voice":true,"silent":false}}),
    );
    let mut serial = 0;
    for timeout in [true, false] {
        let mut l = Ledger::default();
        let s = sample(7., None);
        let mut d = Delivery::new(l.prepare(&s, 10_000).unwrap(), &[A, B], &roster, &facts);
        assert!(
            d.advance(10_000, &facts, &rules, &mut serial, |label, _| label
                == "first")
        );
        let n = serial;
        assert!(!d.matches("second", n, 10_001, &facts));
        if !timeout {
            d.decline()
        }
        assert!(d.advance(
            if timeout { 10_900 } else { 10_010 },
            &facts,
            &rules,
            &mut serial,
            |label, _| label == "second"
        ));
        assert!(!d.matches("first", n, 10_901, &facts));
        assert!(d.matches("second", serial, 10_901, &facts));
        let t = d.ticket.as_ref().unwrap();
        assert_eq!(t.id, B);
        let event = t.show(&d.event, &s, &rules, 10_901);
        assert!(
            matches!(event,Event::Show{voice_until:None,item:None,ref motion,..} if motion.as_deref()==Some("idle"))
        );
        assert!(!serde_json::to_string(&event).unwrap().contains("secret"));
        l.commit(d.event, Some(B));
        assert!(l.prepare(&s, 10_902).is_none());
        assert_eq!(l.receipt(&s, 10_902).unwrap().by, Some(B));
    }
}
#[test]
fn busy_interruption_window_loss_visibility_switch_and_expiry_revoke_tickets() {
    let roster = [owner(A), owner(B)];
    let mut facts = Facts::default();
    facts.windows.insert(A, "first".into());
    facts.windows.insert(B, "second".into());
    let rules = Rules::default();
    let mut serial = 0;
    let s = sample(0., Some(10_300));
    let mut d = Delivery::new(
        Ledger::default().prepare(&s, 10_000).unwrap(),
        &[A, B],
        &roster,
        &facts,
    );
    facts.blocked.insert(A);
    assert!(d.advance(10_000, &facts, &rules, &mut serial, |_, _| true));
    assert_eq!(d.status.skipped, [A]);
    assert!(d.matches("second", serial, 10_200, &facts));
    facts.busy = true;
    assert!(!d.matches("second", serial, 10_200, &facts));
    facts.busy = false;
    facts.house = true;
    assert!(!d.matches("second", serial, 10_200, &facts));
    facts.house = false;
    assert!(!d.matches("second", serial, 10_300, &facts));
    facts.windows.remove(&B);
    assert!(!d.matches("second", serial, 10_200, &facts));
    assert!(!d.advance(10_200, &facts, &rules, &mut serial, |_, _| true));
}
#[test]
fn one_bounded_retry_cannot_replay_voice_or_outlive_the_event() {
    let mut rules = Rules::default();
    update(
        &mut rules,
        json!({"kind":"present","id":A,"value":{"mode":"motion","voice":true,"silent":true,"trigger":"happy"}}),
    );
    let facts = Facts {
        house: true,
        ..Facts::default()
    };
    let s = sample(1., None);
    let mut serial = 0;
    let mut d = Delivery::new(
        Ledger::default().prepare(&s, 10_000).unwrap(),
        &[A],
        &[owner(A)],
        &facts,
    );
    assert!(d.advance(16_000, &facts, &rules, &mut serial, |_, _| false));
    assert!(d.advance(17_000, &facts, &rules, &mut serial, |_, _| panic!()));
    assert!(d.advance(18_000, &facts, &rules, &mut serial, |l, _| l == HOUSE));
    let show = d
        .ticket
        .as_ref()
        .unwrap()
        .show(&d.event, &s, &rules, 18_001);
    assert!(matches!(
        show,
        Event::Show {
            voice_until: None,
            item: Some(_),
            ..
        }
    ));
    d.decline();
    assert!(!d.advance(18_002, &facts, &rules, &mut serial, |_, _| true));
}
#[tokio::test]
async fn versioned_atomic_store_survives_restart_without_raw_labels_or_unconfirmed_history() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("state");
    let mut store = Store::open(&file, Legacy::default()).unwrap();
    let s = sample(2., None);
    store.remember(&s, 10_000);
    let pending = store.ledger.prepare(&s, 10_000).unwrap();
    store.ledger.commit(pending, Some(A));
    update(
        &mut store.rules,
        json!({"kind":"route","source":"codex","value":{"primary":B}}),
    );
    store.rules.revision = 7;
    store.save(file.clone()).await.unwrap();
    assert!(!std::fs::read_to_string(&file).unwrap().contains("secret"));
    let mut restored = Store::open(&file, Legacy::default()).unwrap();
    assert_eq!(restored.rules.revision, 7);
    assert_eq!(restored.rules.order(&[owner(A), owner(B)], "codex"), [B, A]);
    assert!(restored.ledger.prepare(&s, 20_000).is_none());
    assert!(restored.history("anonymous", 20_000).is_none());
    let acct = s.account_ref.as_deref().unwrap();
    assert_eq!(
        restored.history(acct, 20_000).unwrap().items[0].group,
        "Codex"
    );
    assert!(restored.history(acct, 10_000 + DAY).is_none());
    assert!(restored.history(acct, 9_999).is_none());
    std::fs::write(&file, "{\"version\":2}").unwrap();
    assert!(Store::open(&file, Legacy::default()).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "{\"version\":2}");
}
