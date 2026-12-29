use super::*;
use crate::core::PetId::{Antigravity, Codex};
use presence::Sample;

fn codex(active: bool) -> Option<Sample> {
    Some(Sample::mock([(
        "codex",
        if active { &[(1, 100)] } else { &[] },
    )]))
}

fn apply(
    policy: &mut Policy,
    now: Instant,
    active: bool,
    fullscreen: bool,
) -> Vec<(&'static str, bool)> {
    let (_, changes) = policy.changes(codex(active), fullscreen, now, |_| false);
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
        .changes(codex(false), false, after(t, 40), |_| true)
        .1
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
    let running = Some(Sample::mock([("codex", &[]), ("dsh", &[(2, 200)])]));
    assert_eq!(
        policy.changes(running, false, after(t, 16), |_| false).1,
        [("antigravity", false)]
    );
}

#[test]
fn disabled_follow_does_not_request_process_data_and_fullscreen_is_temporary() {
    let bindings = [
        (Codex, Mode::Manual, Codex),
        (Antigravity, Mode::Resident, Antigravity),
    ];
    assert!(presence::scan(&bindings, &Installs::default())
        .unwrap()
        .presence()
        .is_empty());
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
    assert_eq!(
        policy.changes(codex(true), false, t, |_| false).1,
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
        .changes(None, false, after(t, 15), |_| false)
        .1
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

#[test]
fn a06_restart_between_scans_requires_all_old_instances_to_be_gone() {
    let mut policy = Policy::default();
    policy.bind(&[
        (Codex, Mode::Follow, Codex),
        (Antigravity, Mode::Follow, Codex),
    ]);
    let t = Instant::now();
    assert_eq!(apply(&mut policy, t, true, false).len(), 2);
    policy.manual("codex", false);
    // A second instance opens, then one exits. The original choice holds
    // as long as there is at least one process common to both samples.
    for (i, runs) in [&[(1, 100), (2, 101)][..], &[(2, 101)][..]]
        .into_iter()
        .enumerate()
    {
        let scan = Sample::mock([("codex", runs)]);
        let (visible, changes) =
            policy.changes(Some(scan), false, after(t, i as u64 + 1), |_| false);
        assert_eq!(visible, Presence::from([("codex", true)]));
        assert!(changes.is_empty());
    }
    // Failed sample, then a new process reusing the previous PID. The
    // other fairy was already visible and must not be created a second time.
    assert!(policy
        .changes(None, false, after(t, 3), |_| false)
        .1
        .is_empty());
    let scan = Sample::mock([("codex", &[(2, 110)])]);
    assert_eq!(
        policy.changes(Some(scan), false, after(t, 4), |_| false).1,
        [("codex", true)]
    );
}

#[test]
fn a07_tray_hide_and_fullscreen_win_over_fast_restart() {
    let mut policy = Policy::default();
    policy.bind(&[(Codex, Mode::Follow, Codex)]);
    let t = Instant::now();
    apply(&mut policy, t, true, false);
    policy.manual("codex", false);
    let scan = || Some(Sample::mock([("codex", &[(2, 105)])]));
    assert!(policy
        .changes(scan(), true, after(t, 5), |_| false)
        .1
        .is_empty());
    assert_eq!(
        policy.changes(scan(), false, after(t, 10), |_| false).1,
        [("codex", true)]
    );
    policy.tray_all(false);
    assert!(apply(&mut policy, after(t, 15), true, false).is_empty());
}

#[test]
fn a06_deadline_is_not_rounded_up_to_the_following_five_second_poll() {
    let mut policy = Policy::default();
    policy.bind(&[(Codex, Mode::Follow, Codex)]);
    let t = Instant::now();
    apply(&mut policy, t, true, false);
    let jitter = Duration::from_millis(25);
    let stop = after(t, 5) + jitter;
    let deadline = after(stop, 15);
    apply(&mut policy, stop, false, false);
    let early = after(t, 20);
    assert!(apply(&mut policy, early, false, false).is_empty());
    assert_eq!(policy.next_departure(early), Some(deadline));
    // Busy or unknown at expiry must never cause a zero-timeout retry loop.
    assert!(policy
        .changes(codex(false), false, deadline, |_| true)
        .1
        .is_empty());
    assert_eq!(policy.next_departure(deadline), None);
    assert_eq!(
        apply(&mut policy, deadline + jitter, false, false),
        [("codex", false)]
    );
    assert_eq!(policy.next_departure(deadline + jitter), None);
}
