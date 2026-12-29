use super::*;
use crate::desktop::life::Preferences;

fn setup() -> (Config, Member, Member, Affinity) {
    let preferences = Preferences {
        move_allowed: true,
        contact: true,
        lift: true,
        threat: true,
        initiate: true,
        respond: true,
        ..Default::default()
    };
    let config = Config {
        mode: Mode::Daily,
        memory: true,
        experimental: true,
        pets: [("a".into(), preferences.clone()), ("b".into(), preferences)].into(),
        ..Default::default()
    };
    let a = Member {
        id: "a".into(),
        label: "pet-1".into(),
        revision: 3,
        scale: 1.5,
        screen: "left".into(),
        sampled_at: 100,
        mobile: true,
        initiate: true,
        respond: true,
        contact: true,
        threat: true,
        flies: true,
        capacity: 2,
        ..Default::default()
    };
    let b = Member {
        id: "b".into(),
        label: "pet-2".into(),
        flies: false,
        capacity: 0,
        mass: 2,
        ..a.clone()
    };
    (
        config,
        a,
        b,
        Affinity {
            score: 3,
            ..Default::default()
        },
    )
}

#[test]
fn attachment_requires_two_fresh_observations_in_one_stable_neighbourhood() {
    let first = Anchor::observe(None, (0., 20.), 1, false);
    let next = Anchor::observe(Some(first), (5., 20.), 70, false);
    assert!(!next.stable());
    // Moving five pixels per sample can still exceed the original tolerance.
    let moved = Anchor::observe(Some(next), (10., 20.), 140, false);
    assert!(!moved.stable());
    let stable = Anchor::observe(Some(moved), (10., 21.), 210, false);
    assert!(stable.stable());
    assert!(!Anchor::observe(Some(stable), (10., 21.), 1411, true).stable());
    assert!(!Anchor::observe(Some(stable), (10., 21.), 100, true).stable());
    assert!(!Anchor::observe(None, (10., 21.), 280, true).stable());
}

#[test]
fn opening_is_bound_to_the_window_revision_display_scale_and_live_sample() {
    let (mut config, a, _, _) = setup();
    let grant = Opening::from(&a);
    assert!(grant.accepts(&a, &config, 1300));
    assert!(!grant.accepts(&a, &config, 1301));
    assert!(!grant.accepts(&a, &config, 99));
    for other in [
        Member {
            id: "new".into(),
            ..a.clone()
        },
        Member {
            label: "recalled".into(),
            ..a.clone()
        },
        Member {
            revision: 4,
            ..a.clone()
        },
        Member {
            screen: "right".into(),
            ..a.clone()
        },
        Member {
            scale: 2.,
            ..a.clone()
        },
        Member {
            reduced: true,
            ..a.clone()
        },
    ] {
        assert!(!grant.accepts(&other, &config, 101));
    }
    config.pets.get_mut("a").unwrap().fixed = true;
    assert!(!grant.accepts(&a, &config, 101));
    config.pets.get_mut("a").unwrap().fixed = false;
    config.pets.get_mut("a").unwrap().paused = true;
    assert!(!grant.accepts(&a, &config, 101));
    config.pets.get_mut("a").unwrap().paused = false;
    config.reduced = true;
    assert!(!grant.accepts(&a, &config, 101));
}

#[test]
fn neither_attachment_nor_companion_flight_can_bypass_movement_or_relationship_grants() {
    let (config, a, b, bond) = setup();
    for action in [Action::Carry, Action::Fly] {
        let allows = |c: &Config, a: &Member, b: &Member, bond| permitted(c, action, a, b, bond);
        assert!(allows(&config, &a, &b, bond));
        for edit in [
            Affinity { score: 2, ..bond },
            Affinity {
                paused: true,
                ..bond
            },
            Affinity {
                avoiding: true,
                ..bond
            },
        ] {
            assert!(!allows(&config, &a, &b, edit));
        }
        let mut changed = config.clone();
        changed.memory = false;
        assert!(!allows(&changed, &a, &b, bond));
        changed.memory = true;
        changed.mode = Mode::Off;
        assert!(!allows(&changed, &a, &b, bond));
        for id in ["a", "b"] {
            let mut changed = config.clone();
            changed.pets.get_mut(id).unwrap().move_allowed = false;
            assert!(!allows(&changed, &a, &b, bond));
        }
        assert!(!allows(
            &config,
            &Member {
                flies: false,
                ..a.clone()
            },
            &b,
            bond
        ));
        assert!(!allows(
            &config,
            &a,
            &Member {
                mobile: false,
                ..b.clone()
            },
            bond
        ));
        assert!(!allows(
            &config,
            &a,
            &Member {
                busy: true,
                ..b.clone()
            },
            bond
        ));
    }
    assert!(!permitted(&config, Action::Greet, &a, &b, bond));
}

#[test]
fn lift_needs_experimental_consent_and_capacity_for_one_non_flying_guest() {
    let (config, a, b, bond) = setup();
    let carry = |c: &Config, a: &Member, b: &Member| permitted(c, Action::Carry, a, b, bond);
    let mut changed = config.clone();
    changed.experimental = false;
    assert!(!carry(&changed, &a, &b));
    for id in ["a", "b"] {
        let mut changed = config.clone();
        changed.pets.get_mut(id).unwrap().lift = false;
        assert!(!carry(&changed, &a, &b));
        changed.pets.get_mut(id).unwrap().lift = true;
        changed.pets.get_mut(id).unwrap().contact = false;
        assert!(!carry(&changed, &a, &b));
    }
    for capacity in [0, 1, 4] {
        assert!(!carry(
            &config,
            &Member {
                capacity,
                ..a.clone()
            },
            &b
        ));
    }
    assert!(!carry(
        &config,
        &a,
        &Member {
            mass: 0,
            ..b.clone()
        }
    ));
    assert!(!carry(
        &config,
        &a,
        &Member {
            flies: true,
            ..b.clone()
        }
    ));
    assert!(!carry(
        &config,
        &a,
        &Member {
            contact: false,
            ..b.clone()
        }
    ));
}

#[test]
fn scene_identity_includes_start_and_segment_and_only_counter_reverses_labels() {
    let (_, a, b, bond) = setup();
    let mut scene = Scene {
        interaction: 1,
        segment: 0,
        action: Action::Counter,
        ids: [a.id.clone(), b.id.clone()],
        start: None,
        duration: Action::Counter.duration(),
    };
    assert!(Segment::active(&scene).is_none());
    scene.start = Some(500);
    let mut trip = Travel {
        openings: vec![(&a).into(), (&b).into()],
        segment: Segment::active(&scene),
        bond,
        kind: Kind::Retreat,
        ms: scene.duration,
    };
    assert_eq!(trip.labels(), ["pet-2", "pet-1"]);
    scene.start = Some(501);
    assert!(Segment::active(&scene) != trip.segment);
    scene.start = Some(500);
    scene.segment = 1;
    assert!(Segment::active(&scene) != trip.segment);
    scene.segment = 0;
    scene.action = Action::Retreat;
    assert!(Segment::active(&scene) != trip.segment);
    trip.segment = Segment::active(&scene);
    assert_eq!(trip.labels(), ["pet-1", "pet-2"]);
}
