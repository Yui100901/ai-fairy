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
