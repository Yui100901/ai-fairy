use super::*;

fn pet(id: &str, x: f64) -> Member {
    Member {
        id: id.into(),
        label: format!("window-{id}"),
        revision: 1,
        scale: 1.,
        screen: "main".into(),
        body: Rect {
            x,
            y: 20.,
            width: 120.,
            height: 80.,
        },
        initiate: true,
        respond: true,
        ..Default::default()
    }
}

fn observe(state: &mut Proximity, members: &mut [Member], now: u64) -> Vec<Reason> {
    members.iter_mut().for_each(|m| m.sampled_at = now);
    state
        .observe(now, members)
        .iter()
        .map(|o| o.reason)
        .collect()
}

#[test]
fn body_gap_excludes_transparent_margins_and_respects_dpi() {
    let mut a = pet("a", -120.);
    let mut b = pet("b", 60.);
    b.body.y += 160.;
    assert_eq!(a.body.gap(b.body), 100.);
    assert_eq!(b.body.gap(a.body), 100.);
    assert_eq!(a.body.gap(a.body), 0.);
    assert_eq!(a.thresholds(&b), (96., 150.));
    a.scale = 2.;
    a.body.width = 20.;
    b.body.width = 20.;
    assert_eq!(a.thresholds(&b), (80., 128.));
    b.body.width = 1_000.;
    assert_eq!(a.thresholds(&b), (288., 448.));
}

#[test]
fn wait_for_release_then_dwell_and_require_full_separation_to_rearm() {
    let mut state = Proximity::default();
    let mut m = [pet("a", 0.), pet("b", 216.)];
    m[1].busy = true;
    for t in [0, 1000, 2000] {
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    m[1].busy = false;
    for t in [2100, 2600, 3600, 4099] {
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    assert_eq!(observe(&mut state, &mut m, 4100), [Reason::Approach]);
    for (t, x) in [
        (4200, 230.),
        (4800, 200.),
        (5000, 271.),
        (6000, 271.),
        (6999, 200.),
        (7500, 200.),
        (8500, 200.),
        (9500, 200.),
    ] {
        m[1].body.x = x;
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    m[1].body.x = 300.;
    for t in [10000, 11000, 12000] {
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    m[1].body.x = 150.;
    for t in [12500, 13000, 14000] {
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    assert_eq!(observe(&mut state, &mut m, 14500), [Reason::Approach]);
    for t in (15500..194500).step_by(1000) {
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    assert_eq!(observe(&mut state, &mut m, 194500), [Reason::Company]);
}

#[test]
fn shortcuts_cannot_supply_a_neighbour() {
    let mut state = Proximity::default();
    let mut a = pet("a", 0.);
    let mut b = pet("b", 140.);
    let mut c = pet("b", 220.);
    c.screen = "other".into();
    for t in [0, 500, 1500, 2000] {
        a.sampled_at = t;
        c.sampled_at = t;
        assert!(state
            .observe(t, &[a.clone(), a.clone(), c.clone()])
            .is_empty());
        assert!(state.observe(t, &[a.clone(), b.clone()]).is_empty()); // stale b
    }
    b.body.width = f64::NAN;
    for t in [2100, 2600, 3600, 4100] {
        assert!(observe(&mut state, &mut [a.clone(), b.clone()], t).is_empty());
    }
    let mut m = [a, pet("b", 217.)]; // gap 97, one pixel outside entry
    for t in [4200, 4700, 5700, 6200] {
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    m[1].body.x = 120.;
    for t in [6300, 6800, 7800] {
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    m[1].label = "recreated".into();
    assert!(observe(&mut state, &mut m, 8300).is_empty());
    assert!(observe(&mut state, &mut m, 200_000).is_empty());
}

#[test]
fn welcome_once_and_merge_taps_until_the_original_finishes() {
    let mut state = Proximity::default();
    let mut m = [pet("a", 0.), pet("b", 100.)];
    observe(&mut state, &mut m[0..1], 0);
    for t in [1000, 1500, 2500] {
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    assert_eq!(observe(&mut state, &mut m, 3000), [Reason::Welcome]);
    m[1].busy = true;
    for t in [3300, 3800, 4200] {
        m[1].touch += 1;
        assert!(observe(&mut state, &mut m, t).is_empty());
    }
    m[1].busy = false;
    assert!(observe(&mut state, &mut m, 5000).is_empty());
    assert_eq!(observe(&mut state, &mut m, 5500), [Reason::Touch]);
    assert!(observe(&mut state, &mut m, 6500).is_empty());
}

fn tick(engine: &mut Engine, members: &mut [Member], now: u64) -> Option<Settlement> {
    members.iter_mut().for_each(|m| m.sampled_at = now);
    engine.tick(now, Mode::Daily, members, |_, _| Affinity::default())
}

fn meet(seed: u64, members: &mut [Member]) -> Engine {
    let mut engine = Engine::new(seed);
    for t in [0, 500, 1500, 2000] {
        assert!(tick(&mut engine, members, t).is_none());
    }
    engine
}

fn chosen(members: &mut [Member]) -> Engine {
    (0..20)
        .map(|seed| meet(seed, members))
        .find(|e| e.scene().is_some())
        .unwrap()
}

#[test]
fn three_originals_compete_once_and_an_empty_roll_is_final() {
    let mut m = [pet("a", 0.), pet("b", 214.), pet("c", 340.)];
    let engine = chosen(&mut m);
    assert_eq!(engine.scene().unwrap().ids, ["b", "c"]);
    assert!(engine.cue(&m[0]).is_none());
    assert_eq!(engine.cue(&m[1]).unwrap().role, 0);
    assert_eq!(engine.cue(&m[2]).unwrap().role, 1);
    let mut replay = meet(42, &mut m);
    let repeated = meet(42, &mut m);
    assert_eq!(
        replay.last_decision().unwrap().seed,
        repeated.last_decision().unwrap().seed
    );
    assert_eq!(
        replay.last_decision().unwrap().action,
        repeated.last_decision().unwrap().action
    );
    let mut empty = (0..20)
        .map(|seed| meet(seed, &mut m))
        .find(|e| e.scene().is_none())
        .unwrap();
    let seed = empty.random.0;
    for t in (2200..100_000).step_by(200) {
        tick(&mut empty, &mut m, t);
        assert!(empty.scene().is_none());
        assert_eq!(empty.random.0, seed);
    }
    replay.clear();
    assert!(replay.scene().is_none());
    assert!(replay.last_decision().is_none());
}

#[test]
fn role_generation_and_liveness_guard_both_ready_and_done() {
    let mut m = [pet("a", 0.), pet("b", 120.)];
    let mut e = chosen(&mut m);
    let cue = e.cue(&m[0]).unwrap();
    assert!(cue.start.is_none());
    let id = cue.interaction;
    let mut stale = m[1].clone();
    stale.label = "old".into();
    e.ack(2000, &m[0], id, 0, Ack::Ready);
    e.ack(2000, &m[0], id, 0, Ack::Ready);
    e.ack(2000, &stale, id, 0, Ack::Ready);
    e.ack(2000, &m[1], id, 1, Ack::Ready);
    e.ack(2000, &m[1], id + 1, 0, Ack::Ready);
    assert!(e.scene().unwrap().start.is_none());
    e.ack(2100, &m[1], id, 0, Ack::Ready);
    assert_eq!(e.scene().unwrap().start, Some(2100));
    e.ack(2200, &m[1], id, 0, Ack::Done); // cannot finish early
    let end = 2100 + cue.duration;
    for t in (2200..=end).step_by(100) {
        assert!(tick(&mut e, &mut m, t).is_none());
    }
    e.ack(end, &m[0], id, 0, Ack::Done);
    e.ack(end, &m[0], id, 0, Ack::Done);
    e.ack(end, &stale, id, 0, Ack::Done);
    assert!(tick(&mut e, &mut m, end).is_none());
    e.ack(end, &m[1], id, 0, Ack::Done);
    assert_eq!(tick(&mut e, &mut m, end).unwrap().interaction, id);
    assert!(e.scene().is_none());
    e.ack(end, &m[1], id, 0, Ack::Done);
    assert!(tick(&mut e, &mut m, end).is_none());
}

#[test]
fn cancel_on_interrupt_revoke_replace_timeout_or_refusal() {
    for cause in [
        "busy", "profile", "open", "paused", "screen", "timeout", "off", "refused",
    ] {
        let mut m = [pet("a", 0.), pet("b", 120.)];
        let mut e = chosen(&mut m);
        let id = e.scene().unwrap().interaction;
        e.cancel("c");
        assert!(e.scene().is_some());
        match cause {
            "busy" => m[0].busy = true,
            "profile" => m[0].revision += 1,
            "open" => m[0].label = "new".into(),
            "screen" => m[0].screen = "other".into(),
            "refused" => e.ack(2100, &m[1], id, 0, Ack::Refuse),
            _ => (),
        }
        let t = if cause == "timeout" { 3201 } else { 2100 };
        let mode = if cause == "off" {
            Mode::Off
        } else {
            Mode::Daily
        };
        assert!(e
            .tick(t, mode, &m, |_, _| Affinity {
                paused: cause == "paused",
                ..Default::default()
            })
            .is_none());
        assert!(e.scene().is_none(), "{cause}");
    }
}

#[test]
fn permissions_precede_all_weights() {
    let mut m = [pet("a", 0.), pet("b", 120.)];
    m[0].initiate = false;
    let e = chosen(&mut m);
    assert_eq!(e.scene().unwrap().ids, ["b", "a"]);
    m[0].respond = false;
    assert!(meet(1, &mut m).last_decision().is_none());
    m[0].respond = true;
    for locked in [true, false] {
        let mut e = Engine::new(1);
        for t in [0, 500, 1500, 2000] {
            m.iter_mut().for_each(|p| p.sampled_at = t);
            e.tick(t, Mode::Daily, &m, |_, _| Affinity {
                score: 6,
                paused: locked,
                avoiding: !locked,
                warned: false,
            });
        }
        assert!(e.last_decision().is_none());
    }
}

fn paired(m: &[Member], action: Action) -> Engine {
    let mut e = Engine::new(5);
    e.active = Some(Play::reserve(0, 1, 0, action, [&m[0], &m[1]]));
    for member in &m[..2] {
        e.ack(0, member, 1, 0, Ack::Ready);
    }
    e
}

#[test]
fn relay_commits_each_segment_separately_and_drops_stale_receipts() {
    for outcome in ["busy", "reduced", "decline", "leave", "complete"] {
        let mut m = [pet("a", 0.), pet("b", 140.), pet("c", 290.)];
        let mut e = paired(&m, Action::Paper);
        m[2].busy = outcome == "busy";
        m[2].reduced = outcome == "reduced";
        for t in [0, 1000, 2000, 2400] {
            assert!(tick(&mut e, &mut m, t).is_none());
        }
        for member in &m[..2] {
            e.ack(2400, member, 1, 0, Ack::Done);
        }
        let ab = tick(&mut e, &mut m, 2400).unwrap();
        assert_eq!(ab.ids, ["a", "b"]);
        assert_eq!(ab.segment, 0);
        if matches!(outcome, "busy" | "reduced") {
            assert!(e.scene().is_none());
            continue;
        }
        assert_eq!(e.scene().unwrap().ids, ["b", "c"]);
        e.cancel("a"); // the first thrower is free to go now
        e.ack(2400, &m[1], 1, 0, Ack::Refuse);
        assert_eq!(e.scene().unwrap().segment, 1);
        if outcome == "decline" {
            e.ack(2400, &m[2], 1, 1, Ack::Refuse);
            assert!(e.scene().is_none());
            continue;
        }
        for member in &m[1..] {
            e.ack(2400, member, 1, 1, Ack::Ready);
        }
        m[2].busy = outcome == "leave";
        for t in [3000, 4000, 4800] {
            assert!(tick(&mut e, &mut m[1..], t).is_none());
        }
        for member in &m[1..] {
            e.ack(4800, member, 1, 1, Ack::Done);
        }
        let bc = tick(&mut e, &mut m[1..], 4800);
        if outcome == "complete" {
            let bc = bc.unwrap();
            assert_eq!(bc.ids, ["b", "c"]);
            assert_eq!(bc.interaction, ab.interaction);
            assert_eq!(bc.segment, 1);
        } else {
            assert!(bc.is_none());
        }
        assert!(e.scene().is_none());
    }
}

#[test]
fn an_unsafe_route_downgrades_once_without_credit_and_revocation_aborts_midair() {
    let mut m = [pet("a", 0.), pet("b", 140.)];
    for p in &mut m {
        p.contact = true;
        p.mobile = true;
        p.threat = true;
    }
    m[0].flies = true;
    m[0].capacity = 1;
    m[1].mass = 1;
    for (selected, fallback) in [
        (Action::Carry, Action::Greet),
        (Action::Counter, Action::Threat),
    ] {
        let mut e = paired(&m, selected);
        assert!(e.fallback());
        assert!(!e.fallback());
        let cue = e.cue(&m[1]).unwrap();
        assert_eq!(cue.action, fallback);
        assert!(!cue.action.cooperative());
        assert_eq!(cue.duration, fallback.duration());
    }
    let mut e = paired(&m, Action::Carry);
    let familiar = |_: &str, _: &str| Affinity {
        score: 4,
        ..Default::default()
    };
    e.tick(0, Mode::Daily, &m, familiar);
    m[0].body.x = -500.;
    e.tick(1000, Mode::Daily, &m, familiar);
    assert!(e.scene().is_some());
    m[1].mass = 0;
    e.tick(1100, Mode::Daily, &m, familiar);
    assert!(e.scene().is_none());
}

#[test]
fn a_busy_owner_can_decline_but_cannot_start_or_complete_a_scene() {
    let mut m = [pet("a", 0.), pet("b", 140.)];
    let mut e = chosen(&mut m);
    let id = e.scene().unwrap().interaction;
    e.ack(2000, &m[0], id, 0, Ack::Ready);
    m[1].busy = true;
    e.ack(2000, &m[1], id, 0, Ack::Ready);
    assert!(e.scene().unwrap().start.is_none());
    assert!(e.cue(&m[1]).is_none());
    let mut stale = m[1].clone();
    stale.revision += 1;
    e.ack(2000, &stale, id, 0, Ack::Refuse);
    assert!(e.scene().is_some());
    e.ack(2000, &m[1], id, 0, Ack::Refuse);
    assert!(e.scene().is_none());
    m[1].busy = false;
    // Clearing observations does not clear the independent refusal budget.
    for (base, allowed) in [(60_000, false), (120_000, true)] {
        e.clear();
        for offset in [0, 500, 1500, 2000] {
            tick(&mut e, &mut m, base + offset);
        }
        assert_eq!(e.last_decision().is_some(), allowed);
    }
}

#[test]
fn reduced_motion_limits_both_roles_and_never_creates_a_cooperative_receipt() {
    for index in [0, 1] {
        let mut m = [pet("a", 0.), pet("b", 140.)];
        m[index].reduced = true;
        let e = chosen(&mut m);
        assert_eq!(e.scene().unwrap().action, Action::Greet);
        for action in [Action::Greet, Action::Watch, Action::Welcome] {
            assert!(action.allowed(&m[0], &m[1], Affinity::default()));
            assert!(!action.cooperative());
        }
        for action in [Action::Mimic, Action::Paper, Action::Rest] {
            assert!(!action.allowed(&m[0], &m[1], Affinity::default()));
        }
        m[index].reduced = false;
        let mut e = paired(&m, Action::Mimic);
        for t in [0, 1000, 2000, 2200] {
            assert!(tick(&mut e, &mut m, t).is_none());
        }
        for actor in &m {
            e.ack(2200, actor, 1, 0, Ack::Done);
        }
        m[index].reduced = true;
        assert!(tick(&mut e, &mut m, 2200).is_none());
        assert!(e.scene().is_none());
    }
}

#[test]
fn blocked_lift_tries_one_flight_on_the_same_ticket_and_only_settles_actual_motion() {
    let mut members = [pet("a", 0.), pet("b", 140.)];
    for m in &mut members {
        m.mobile = true;
        m.contact = true;
    }
    members[0].flies = true;
    members[0].capacity = 1;
    members[1].mass = 1;
    let familiar = |_: &str, _: &str| Affinity {
        score: 4,
        ..Default::default()
    };
    let mut engine = paired(&members, Action::Carry);
    assert!(!engine.companion_flight(Mode::Off));
    assert!(engine.companion_flight(Mode::Daily));
    assert!(!engine.companion_flight(Mode::Daily));
    for t in [0, 1000, 2000, 3000, 4000] {
        for m in &mut members {
            m.sampled_at = t;
        }
        assert!(engine.tick(t, Mode::Daily, &members, familiar).is_none());
    }
    for m in &members {
        let cue = engine.cue(m).unwrap();
        assert_eq!(
            (cue.interaction, cue.segment, cue.action, cue.duration),
            (1, 0, Action::Fly, 4000)
        );
        engine.ack(4000, m, 1, 0, Ack::Done);
    }
    let event = engine.tick(4000, Mode::Daily, &members, familiar).unwrap();
    assert_eq!(event.action, Action::Fly);
    assert!(engine.scene().is_none());
    // The new history entry is Fly, so even a second failed lift cannot
    // bypass the pair's repeat cooldown.
    for m in &mut members {
        m.sampled_at = 100_000;
    }
    engine.active = Some(Play::reserve(
        100_000,
        2,
        0,
        Action::Carry,
        [&members[0], &members[1]],
    ));
    assert!(!engine.companion_flight(Mode::Daily));
    for m in &members {
        engine.ack(100_000, m, 2, 0, Ack::Ready);
    }
    assert!(!engine.companion_flight(Mode::Daily));
    assert!(engine.fallback());
    assert_eq!(engine.scene().unwrap().action, Action::Greet);
    engine.cancel("a");
    assert!(!engine.companion_flight(Mode::Daily));
}

#[test]
fn snack_uses_one_latched_outcome_in_both_windows_and_never_leaks_to_the_next_scene() {
    let mut members = [pet("a", -120.), pet("b", 20.), pet("c", 170.)];
    let mut e = paired(&members, Action::Snack);
    e.notice_pointer(100, &members[2], 200., 40.);
    e.notice_pointer(200, &members[0], f64::NAN, 0.);
    e.notice_pointer(300, &members[0], 600., 0.);
    assert!(!e.cue(&members[1]).unwrap().spotted);
    e.notice_pointer(400, &members[0], -60., 44.);
    e.notice_pointer(500, &members[0], 600., 0.);
    for m in &members[..2] {
        assert!(e.cue(m).unwrap().spotted);
    }
    e.cancel("a");
    assert!(e.cue(&members[1]).is_none());
    let mut fresh = paired(&members, Action::Snack);
    members[1].sampled_at = 2000;
    fresh.notice_pointer(2000, &members[1], 30., 40.);
    assert!(!fresh.cue(&members[0]).unwrap().spotted);
    assert!(!fresh.cue(&members[1]).unwrap().spotted);
}

#[test]
fn snack_is_an_approach_choice_and_respects_reduced_motion() {
    let mut found = false;
    for seed in 0..512 {
        let mut e = Engine::new(seed);
        let mut m = [pet("a", 0.), pet("b", 140.)];
        for t in [0, 500, 1500, 2000] {
            tick(&mut e, &mut m, t);
        }
        if e.scene().is_some_and(|s| s.action == Action::Snack) {
            found = true;
            m[0].reduced = true;
            tick(&mut e, &mut m, 2100);
            assert!(e.scene().is_none());
            break;
        }
    }
    assert!(found);
}

#[test]
fn relay_reserves_one_pair_and_never_repeats_or_hands_off_to_a_third_pet() {
    let mut members = [pet("a", 0.), pet("b", 700.), pet("c", 650.)];
    for member in &mut members {
        member.mobile = true;
        member.contact = true;
    }
    let cue = Relay {
        response: Response::Return,
        meet: 300,
        release: 600,
        duration: 1000,
    };
    let mut engine = Engine::new(42);
    let [a, b, c] = &members;
    let bond = Affinity::default();
    let id = engine
        .reserve_relay(0, Mode::Daily, [a, b], bond, cue)
        .unwrap();
    assert!(engine
        .reserve_relay(0, Mode::Daily, [a, c], bond, cue)
        .is_none());
    assert!(engine.cue(c).is_none());
    assert_eq!(
        engine.cue(b).unwrap().relay.unwrap().response,
        Response::Return
    );
    engine.ack(0, a, id, 0, Ack::Done);
    engine.ack(0, a, id, 0, Ack::Ready);
    engine.ack(0, c, id, 0, Ack::Ready);
    assert!(engine.scene().unwrap().start.is_none());
    engine.ack(25, b, id, 0, Ack::Ready);
    engine.ack(25, b, id, 0, Ack::Done);
    engine.ack(1025, a, id, 0, Ack::Done);
    engine.ack(1025, a, id, 0, Ack::Done);
    engine.ack(1025, b, id + 1, 0, Ack::Done);
    assert!(engine
        .tick(1025, Mode::Daily, &members, |_, _| bond)
        .is_none());
    engine.ack(1030, b, id, 0, Ack::Done);
    let settled = engine
        .tick(1030, Mode::Daily, &members, |_, _| bond)
        .unwrap();
    assert_eq!(settled.interaction, id);
    assert_eq!(settled.action, Action::Paper);
    assert!(engine.scene().is_none());
    engine.ack(1040, b, id, 0, Ack::Done);
    assert!(engine
        .tick(1040, Mode::Daily, &members, |_, _| bond)
        .is_none());
}

#[test]
fn relay_requires_fresh_matching_openings_and_both_receipts() {
    for change in ["busy", "look", "screen", "timeout", "decline"] {
        let mut m = [pet("a", 0.), pet("b", 400.)];
        for p in &mut m {
            p.mobile = true;
        }
        let cue = Relay {
            response: Response::Startle,
            meet: 300,
            release: 600,
            duration: 1000,
        };
        let mut engine = Engine::new(42);
        let id = engine
            .reserve_relay(0, Mode::Daily, [&m[0], &m[1]], Affinity::default(), cue)
            .unwrap();
        engine.ack(1, &m[0], id, 0, Ack::Ready);
        let mut now = 5;
        match change {
            "busy" => m[1].busy = true,
            "look" => m[1].revision += 1,
            "screen" => m[1].screen = "other".into(),
            "timeout" => now = 1500,
            _ => engine.ack(1, &m[1], id, 0, Ack::Refuse),
        }
        assert!(engine
            .tick(now, Mode::Daily, &m, |_, _| Affinity::default())
            .is_none());
        assert!(engine.scene().is_none());
    }
}
