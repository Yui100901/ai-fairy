use super::*;
use crate::core::PetId::{Antigravity, Codex};

fn apply(
    policy: &mut Policy,
    now: Instant,
    active: bool,
    fullscreen: bool,
) -> Vec<(&'static str, bool)> {
    let changes = policy.changes(
        &Presence::from([("codex", active)]),
        fullscreen,
        now,
        |_| false,
    );
    for &(id, visible) in &changes {
        policy.applied(id, visible);
    }
    changes
}

fn after(now: Instant, seconds: u64) -> Instant {
    now + Duration::from_secs(seconds)
}

#[test]
fn startup_restart_grace_and_deferred_exit() {
    let mut policy = Policy::default();
    policy.bind(&[(Codex, Mode::Follow, Codex)]);
    let t = Instant::now();
    assert_eq!(apply(&mut policy, t, true, false), [("codex", true)]);
    assert!(apply(&mut policy, after(t, 5), true, false).is_empty());
    assert!(apply(&mut policy, after(t, 10), false, false).is_empty());
    assert!(apply(&mut policy, after(t, 24), true, false).is_empty());
    assert!(apply(&mut policy, after(t, 25), false, false).is_empty());
    assert!(apply(&mut policy, after(t, 39), false, false).is_empty());
    assert!(policy
        .changes(
            &Presence::from([("codex", false)]),
            false,
            after(t, 40),
            |_| true
        )
        .is_empty());
    assert_eq!(
        apply(&mut policy, after(t, 41), false, false),
        [("codex", false)]
    );
}

#[test]
fn manual_hide_requires_a_real_restart_or_explicit_summon() {
    let mut policy = Policy::default();
    policy.bind(&[(Codex, Mode::Follow, Codex)]);
    let t = Instant::now();
    policy.manual("codex", false);
    assert!(apply(&mut policy, t, true, false).is_empty());
    assert!(apply(&mut policy, t, false, false).is_empty());
    assert_eq!(apply(&mut policy, t, true, false), [("codex", true)]);
    policy.manual("codex", false);
    assert!(apply(&mut policy, t, true, false).is_empty());
    assert!(apply(&mut policy, t, true, true).is_empty());
    assert!(apply(&mut policy, t, true, false).is_empty());
    policy.manual("codex", true);
    assert!(apply(&mut policy, t, true, false).is_empty());
}

#[test]
fn manual_summons_survive_link_changes_but_automatic_summons_follow_their_own_rule() {
    let mut policy = Policy::default();
    let t = Instant::now();
    policy.bind(&[(Codex, Mode::Manual, Codex)]);
    policy.manual("codex", true);
    policy.bind(&[
        (Codex, Mode::Follow, Codex),
        (Antigravity, Mode::Follow, Codex),
    ]);
    assert_eq!(apply(&mut policy, t, true, false), [("antigravity", true)]);
    assert!(apply(&mut policy, t, false, false).is_empty());
    assert_eq!(
        apply(&mut policy, after(t, 15), false, false),
        [("antigravity", false)]
    );
    assert_eq!(
        apply(&mut policy, after(t, 20), true, false),
        [("antigravity", true)]
    );
    policy.bind(&[
        (Codex, Mode::Manual, Codex),
        (Antigravity, Mode::Manual, Codex),
    ]);
    assert_eq!(
        apply(&mut policy, after(t, 21), true, false),
        [("antigravity", false)]
    );
    policy.manual("codex", false);
    assert!(apply(&mut policy, after(t, 22), true, false).is_empty());
}

#[test]
fn changing_one_trigger_cancels_its_old_grace_and_leaves_the_other_link_intact() {
    let mut policy = Policy::default();
    let t = Instant::now();
    policy.bind(&[
        (Codex, Mode::Follow, Codex),
        (Antigravity, Mode::Follow, Codex),
    ]);
    assert_eq!(apply(&mut policy, t, true, false).len(), 2);
    assert!(apply(&mut policy, t, false, false).is_empty());
    policy.bind(&[
        (Codex, Mode::Follow, PetId::Dsh),
        (Antigravity, Mode::Follow, Codex),
    ]);
    let running = Presence::from([("codex", false), ("dsh", true)]);
    assert_eq!(
        policy.changes(&running, false, after(t, 16), |_| false),
        [("antigravity", false)]
    );
}

#[test]
fn disabled_follow_does_not_request_process_data_and_fullscreen_is_temporary() {
    let bindings = [
        (Codex, Mode::Manual, Codex),
        (Antigravity, Mode::Resident, Antigravity),
    ];
    assert!(presence::scan(&bindings, &Installs::default()).is_empty());
    let mut policy = Policy::default();
    policy.bind(&bindings);
    let t = Instant::now();
    assert_eq!(apply(&mut policy, t, true, false), [("antigravity", true)]);
    policy.manual("codex", true);
    assert_eq!(
        apply(&mut policy, t, true, true),
        [("antigravity", false), ("codex", false)]
    );
    policy.manual("codex", false);
    assert_eq!(apply(&mut policy, t, false, false), [("antigravity", true)]);
    policy.manual("antigravity", false);
    policy.bind(&[(Antigravity, Mode::Resident, Codex)]);
    assert!(apply(&mut policy, t, true, false).is_empty());
}

#[test]
fn tray_hide_wins_over_restarts_and_single_summon_keeps_others_hidden() {
    let mut policy = Policy::default();
    policy.bind(&[
        (Codex, Mode::Follow, Codex),
        (Antigravity, Mode::Follow, Codex),
    ]);
    let t = Instant::now();
    assert_eq!(apply(&mut policy, t, true, false).len(), 2);
    policy.tray_all(false);
    assert!(apply(&mut policy, t, false, false).is_empty());
    assert!(apply(&mut policy, t, true, false).is_empty());
    policy.manual("antigravity", true);
    assert!(apply(&mut policy, t, true, false).is_empty());
    assert_eq!(apply(&mut policy, t, true, true), [("antigravity", false)]);
    policy.tray_all(true);
    assert!(apply(&mut policy, t, true, false).is_empty());
}

#[test]
fn binding_changes_do_not_reuse_previous_grace_and_failed_actions_retry() {
    let mut policy = Policy::default();
    policy.bind(&[(Codex, Mode::Follow, Codex)]);
    let t = Instant::now();
    let sample = Presence::from([("codex", true)]);
    assert_eq!(
        policy.changes(&sample, false, t, |_| false),
        [("codex", true)]
    );
    assert_eq!(apply(&mut policy, t, true, false), [("codex", true)]);
    assert!(apply(&mut policy, t, false, false).is_empty());
    policy.bind(&[(Codex, Mode::Resident, Codex)]);
    assert!(apply(&mut policy, after(t, 30), false, false).is_empty());
    policy.bind(&[(Codex, Mode::Manual, Codex)]);
    assert_eq!(
        apply(&mut policy, after(t, 31), true, false),
        [("codex", false)]
    );
}

#[test]
fn unknown_scan_cannot_hide_a_pet_or_extend_the_deadline() {
    let mut policy = Policy::default();
    policy.bind(&[(Codex, Mode::Follow, Codex)]);
    let t = Instant::now();
    apply(&mut policy, t, true, false);
    apply(&mut policy, t, false, false);
    assert!(policy
        .changes(&Presence::new(), false, after(t, 15), |_| false)
        .is_empty());
    assert_eq!(
        apply(&mut policy, after(t, 16), false, false),
        [("codex", false)]
    );
}

#[test]
fn tray_single_hide_while_both_follow_one_app_preserves_the_other_and_its_grace() {
    let mut policy = Policy::default();
    policy.bind(&[
        (Codex, Mode::Follow, Codex),
        (Antigravity, Mode::Follow, Codex),
    ]);
    let t = Instant::now();
    policy.tray_all(true);
    apply(&mut policy, t, true, false);
    policy.manual("codex", false);
    assert!(apply(&mut policy, t, true, false).is_empty());
    assert_eq!(apply(&mut policy, t, true, true), [("antigravity", false)]);
    assert_eq!(apply(&mut policy, t, true, false), [("antigravity", true)]);
    assert!(apply(&mut policy, t, false, false).is_empty());
    assert_eq!(
        apply(&mut policy, after(t, 15), false, false),
        [("antigravity", false)]
    );
    assert_eq!(
        apply(&mut policy, after(t, 16), true, false),
        [("antigravity", true), ("codex", true)]
    );
}
