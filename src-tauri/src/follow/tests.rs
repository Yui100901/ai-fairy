use super::*;
const WHITE: PetId = PetId::Codex;
const STAR: PetId = PetId::Antigravity;
use crate::core::Provider::{Antigravity, Codex};
use presence::Sample;

fn codex(active: bool) -> Option<Sample> {
    Some(Sample::mock([(
        "codex",
        if active { &[(1, 100)] } else { &[] },
    )]))
}

fn apply(policy: &mut Policy, now: Instant, active: bool, fullscreen: bool) -> Vec<(String, bool)> {
    let (_, changes) = policy.changes(codex(active), fullscreen, now, |_| false);
    for (id, visible) in &changes {
        policy.applied(id, *visible);
    }
    changes
}

fn after(now: Instant, seconds: u64) -> Instant {
    now + Duration::from_secs(seconds)
}

#[test]
fn startup_restart_grace_and_deferred_exit() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex)]);
    let t = Instant::now();
    assert_eq!(
        apply(&mut policy, t, true, false),
        [("codex".to_owned(), true)]
    );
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
        [("codex".to_owned(), false)]
    );
}

#[test]
fn manual_hide_requires_a_real_restart_or_explicit_summon() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex)]);
    let t = Instant::now();
    policy.manual("codex", false);
    assert!(apply(&mut policy, t, true, false).is_empty());
    assert!(apply(&mut policy, t, false, false).is_empty());
    assert_eq!(
        apply(&mut policy, t, true, false),
        [("codex".to_owned(), true)]
    );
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
    policy.bind(&[(WHITE, Mode::Manual, Codex)]);
    policy.manual("codex", true);
    policy.bind(&[(WHITE, Mode::Follow, Codex), (STAR, Mode::Follow, Codex)]);
    assert_eq!(
        apply(&mut policy, t, true, false),
        [("antigravity".to_owned(), true)]
    );
    assert!(apply(&mut policy, t, false, false).is_empty());
    assert_eq!(
        apply(&mut policy, after(t, 15), false, false),
        [("antigravity".to_owned(), false)]
    );
    assert_eq!(
        apply(&mut policy, after(t, 20), true, false),
        [("antigravity".to_owned(), true)]
    );
    policy.bind(&[(WHITE, Mode::Manual, Codex), (STAR, Mode::Manual, Codex)]);
    assert_eq!(
        apply(&mut policy, after(t, 21), true, false),
        [("antigravity".to_owned(), false)]
    );
    policy.manual("codex", false);
    assert!(apply(&mut policy, after(t, 22), true, false).is_empty());
}

#[test]
fn changing_one_trigger_cancels_its_old_grace_and_leaves_the_other_link_intact() {
    let mut policy = Policy::default();
    let t = Instant::now();
    policy.bind(&[(WHITE, Mode::Follow, Codex), (STAR, Mode::Follow, Codex)]);
    assert_eq!(apply(&mut policy, t, true, false).len(), 2);
    assert!(apply(&mut policy, t, false, false).is_empty());
    policy.bind(&[
        (WHITE, Mode::Follow, Provider::Dsh),
        (STAR, Mode::Follow, Codex),
    ]);
    let running = Some(Sample::mock([("codex", &[]), ("dsh", &[(2, 200)])]));
    assert_eq!(
        policy.changes(running, false, after(t, 16), |_| false).1,
        [("antigravity".to_owned(), false)]
    );
}

#[test]
fn disabled_follow_does_not_request_process_data_and_fullscreen_is_temporary() {
    let bindings = [
        (WHITE, Mode::Manual, Codex),
        (STAR, Mode::Resident, Antigravity),
    ];
    assert!(presence::scan(&bindings, &Installs::default())
        .unwrap()
        .presence()
        .is_empty());
    let mut policy = Policy::default();
    policy.bind(&bindings);
    let t = Instant::now();
    assert_eq!(
        apply(&mut policy, t, true, false),
        [("antigravity".to_owned(), true)]
    );
    policy.manual("codex", true);
    assert_eq!(
        apply(&mut policy, t, true, true),
        [
            ("antigravity".to_owned(), false),
            ("codex".to_owned(), false)
        ]
    );
    policy.manual("codex", false);
    assert_eq!(
        apply(&mut policy, t, false, false),
        [("antigravity".to_owned(), true)]
    );
    policy.manual("antigravity", false);
    policy.bind(&[(STAR, Mode::Resident, Codex)]);
    assert!(apply(&mut policy, t, true, false).is_empty());
}

#[test]
fn tray_hide_wins_over_restarts_and_single_summon_keeps_others_hidden() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex), (STAR, Mode::Follow, Codex)]);
    let t = Instant::now();
    assert_eq!(apply(&mut policy, t, true, false).len(), 2);
    policy.tray_all(false);
    assert!(apply(&mut policy, t, false, false).is_empty());
    assert!(apply(&mut policy, t, true, false).is_empty());
    policy.manual("antigravity", true);
    assert!(apply(&mut policy, t, true, false).is_empty());
    assert_eq!(
        apply(&mut policy, t, true, true),
        [("antigravity".to_owned(), false)]
    );
    policy.tray_all(true);
    assert!(apply(&mut policy, t, true, false).is_empty());
}

#[test]
fn binding_changes_do_not_reuse_previous_grace_and_failed_actions_retry() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex)]);
    let t = Instant::now();
    assert_eq!(
        policy.changes(codex(true), false, t, |_| false).1,
        [("codex".to_owned(), true)]
    );
    assert_eq!(
        apply(&mut policy, t, true, false),
        [("codex".to_owned(), true)]
    );
    assert!(apply(&mut policy, t, false, false).is_empty());
    policy.bind(&[(WHITE, Mode::Resident, Codex)]);
    assert!(apply(&mut policy, after(t, 30), false, false).is_empty());
    policy.bind(&[(WHITE, Mode::Manual, Codex)]);
    assert_eq!(
        apply(&mut policy, after(t, 31), true, false),
        [("codex".to_owned(), false)]
    );
}

#[test]
fn unknown_scan_cannot_hide_a_pet_or_extend_the_deadline() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex)]);
    let t = Instant::now();
    apply(&mut policy, t, true, false);
    apply(&mut policy, t, false, false);
    assert!(policy
        .changes(None, false, after(t, 15), |_| false)
        .1
        .is_empty());
    assert_eq!(
        apply(&mut policy, after(t, 16), false, false),
        [("codex".to_owned(), false)]
    );
}

#[test]
fn tray_single_hide_while_both_follow_one_app_preserves_the_other_and_its_grace() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex), (STAR, Mode::Follow, Codex)]);
    let t = Instant::now();
    policy.tray_all(true);
    apply(&mut policy, t, true, false);
    policy.manual("codex", false);
    assert!(apply(&mut policy, t, true, false).is_empty());
    assert_eq!(
        apply(&mut policy, t, true, true),
        [("antigravity".to_owned(), false)]
    );
    assert_eq!(
        apply(&mut policy, t, true, false),
        [("antigravity".to_owned(), true)]
    );
    assert!(apply(&mut policy, t, false, false).is_empty());
    assert_eq!(
        apply(&mut policy, after(t, 15), false, false),
        [("antigravity".to_owned(), false)]
    );
    assert_eq!(
        apply(&mut policy, after(t, 16), true, false),
        [("antigravity".to_owned(), true), ("codex".to_owned(), true)]
    );
}

#[test]
fn a06_restart_between_scans_requires_all_old_instances_to_be_gone() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex), (STAR, Mode::Follow, Codex)]);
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
        [("codex".to_owned(), true)]
    );
}

#[test]
fn a07_tray_hide_and_fullscreen_win_over_fast_restart() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex)]);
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
        [("codex".to_owned(), true)]
    );
    policy.tray_all(false);
    assert!(apply(&mut policy, after(t, 15), true, false).is_empty());
}

#[test]
fn a06_deadline_is_not_rounded_up_to_the_following_five_second_poll() {
    let mut policy = Policy::default();
    policy.bind(&[(WHITE, Mode::Follow, Codex)]);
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
        [("codex".to_owned(), false)]
    );
    assert_eq!(policy.next_departure(deadline + jitter), None);
}

#[test]
fn a114_dynamic_instances_keep_manual_state_across_reorder_and_drop_it_on_disable() {
    let mut policy = Policy::default();
    let now = Instant::now();
    policy.bind(&[]);
    policy.tray_all(true);
    assert!(apply(&mut policy, now, false, false).is_empty());

    let mut roster: Vec<_> = (1..=5)
        .map(|n| {
            let id = PetId::parse(&format!("pet-{n:032x}")).unwrap();
            (id, Mode::Manual, Provider::Unbound)
        })
        .collect();
    let a = roster[3].0;
    let b = roster[4].0;
    policy.bind(&roster);
    policy.manual(a.as_str(), true);
    policy.manual(b.as_str(), true);
    roster.reverse();
    policy.bind(&roster);
    assert!(apply(&mut policy, now, false, false).is_empty());
    assert_eq!(apply(&mut policy, now, false, true).len(), 2);
    let mut resumed = apply(&mut policy, now, false, false);
    resumed.sort();
    assert_eq!(
        resumed,
        [(a.as_str().to_owned(), true), (b.as_str().to_owned(), true)]
    );
    // Disabling a removes its manual intent. Enabling it again must not
    // reopen its window or interfere with b's fullscreen suppression.
    roster.retain(|(id, _, _)| *id != a);
    policy.bind(&roster);
    roster.push((a, Mode::Manual, Provider::Unbound));
    policy.bind(&roster);
    assert_eq!(
        apply(&mut policy, now, false, true),
        [(b.as_str().to_owned(), false)]
    );
    assert_eq!(
        apply(&mut policy, now, false, false),
        [(b.as_str().to_owned(), true)]
    );
    policy.tray_all(false);
    assert!(apply(&mut policy, now, false, false).is_empty());
}

#[test]
fn a114_unbound_follow_has_no_process_scan_or_executable_slot() {
    let ids = [(WHITE, Mode::Follow, Provider::Unbound)];
    let mut installs = Installs::default();
    assert!(installs.update(Provider::Unbound, None).is_err());
    assert!(presence::scan(&ids, &installs)
        .unwrap()
        .presence()
        .is_empty());
}
