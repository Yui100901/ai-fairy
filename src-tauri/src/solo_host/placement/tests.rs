use super::*;
use serde_json::json;
use std::cell::Cell;

fn view() -> Geometry {
    Geometry {
        screen: "2160x1440".into(),
        origin: [948., 540.],
        scale: 1.5,
        size: [176., 200.],
        // WebView2 rounds the local release. The native cursor advanced
        // by 113 *physical* pixels horizontally and 112 vertically.
        pointer: Some([96. + 113. / 1.5, 92. + 112. / 1.5]),
    }
}

fn start() -> Start {
    Start {
        point: Point::new(948, 540),
        view: Some(view()),
        at: Instant::now(),
    }
}

fn sample() -> Release {
    serde_json::from_value(json!({
        "anchor": [96,92], "local":[171,167], "scale":1.5, "at":2000
    }))
    .unwrap()
}

#[test]
fn quick_drag_at_150_percent_records_only_native_readback() {
    let start = start();
    for accepted in [false, true] {
        let position = Cell::new(start.point);
        let expected = Point::new(1061, 652);
        let moved = start
            .settle(
                Some(&sample()),
                || Ok(position.get()),
                || Some((view(), 2010)),
                |point| {
                    assert_eq!(point, expected);
                    if accepted {
                        position.set(point);
                    }
                    Ok(())
                },
            )
            .unwrap();
        assert_eq!(moved, accepted.then_some(expected));
    }
}

#[test]
fn native_move_before_or_during_confirmation_never_applies_twice() {
    let start = start();
    let expected = Point::new(837, 728);
    for late in [false, true] {
        let position = Cell::new(if late { start.point } else { expected });
        let moved = start
            .settle(
                Some(&sample()),
                || Ok(position.get()),
                || {
                    assert!(late);
                    position.set(expected);
                    let mut updated = view();
                    updated.origin = [837., 728.];
                    Some((updated, 2010))
                },
                |_| panic!("native placement has priority"),
            )
            .unwrap();
        assert_eq!(moved, Some(expected));
    }
    // A modal move loop may swallow all pointer events.
    let moved = start
        .settle(None, || Ok(expected), || panic!(), |_| panic!())
        .unwrap();
    assert_eq!(moved, Some(expected));
}

#[test]
fn no_release_or_changed_monitor_size_origin_scale_or_pointer_cannot_repair() {
    let start = start();
    let read = || Ok(start.point);
    assert_eq!(
        start.settle(None, read, || panic!(), |_| panic!()),
        Ok(None)
    );
    for case in 0..6 {
        let mut g = view();
        let mut now = 2020;
        match case {
            0 => g.origin[0] -= 10.,
            1 => g.size[1] += 2.,
            2 => g.scale = 1.,
            3 => g.screen = "another".into(),
            4 => g.pointer = Some([93., 91.]),
            _ => now = 2351,
        }
        assert_eq!(
            start.settle(Some(&sample()), read, || Some((g, now)), |_| panic!()),
            Ok(None)
        );
    }
}

#[test]
fn expired_replaced_or_cancelled_ticket_cannot_take_a_new_drag() {
    let mut drag = Tracker::default();
    assert!(drag.begin(start()).is_err());
    drag.interact(true);
    let first = drag.begin(start()).unwrap();
    let second = drag.begin(start()).unwrap();
    assert!(drag.take(first).is_none());
    assert!(drag.take(second).is_some());
    assert!(drag.take(second).is_none());
    drag.interact(false);
    drag.interact(true);
    assert!(!drag.current(second));
    let stale = drag.begin(start()).unwrap();
    drag.interact(false);
    drag.interact(true);
    assert!(drag.take(stale).is_none());
    let mut old = start();
    old.at -= Duration::from_secs(31);
    let expired = drag.begin(old).unwrap();
    assert!(drag.take(expired).is_none());
}

#[test]
fn check_rejects_window_target_absolute_position_and_house_authority_fields() {
    let mut value = json!({"schema":1, "ticket":1});
    assert!(serde_json::from_value::<Check>(value.clone()).is_ok());
    for field in ["window", "position", "grip", "revision"] {
        let mut attempt = value.clone();
        attempt[field] = json!(1);
        assert!(serde_json::from_value::<Check>(attempt).is_err());
    }
    value["sample"] = json!({
        "anchor":[96,92], "local":[171,167], "scale":1.5, "at":2000, "target":[200,200]
    });
    assert!(serde_json::from_value::<Check>(value).is_err());
}

#[test]
fn only_visible_interactive_singles_are_eligible_and_measured_position_reopens() {
    let (_, scope) = embedded().unwrap();
    let base = tempfile::tempdir().unwrap();
    let launch = || {
        let Launch::Owner(owner) = Instance::acquire(scope.clone(), base.path()).unwrap() else {
            panic!()
        };
        Session::new(owner)
    };
    let mut session = launch();
    assert!(available(&session, false));
    assert!(available(&session, true));
    session.copies.extra = 1;
    assert!(!available(&session, false));
    assert!(!available(&session, true));
    session.copies.extra = 0;
    session.shown = false;
    assert!(!available(&session, false));
    assert!(!available(&session, true));
    session.shown = true;
    session.compatible = true;
    assert!(!available(&session, false));
    assert!(available(&session, true));
    session.compatible = false;
    if !cfg!(target_os = "linux") {
        session.tray = true;
        session.change(Change::Through(true)).unwrap();
        assert!(!available(&session, false));
        session.change(Change::Through(false)).unwrap();
    }
    assert!(available(&session, false));
    session.moved([1061, 652]);
    drop(session);
    assert_eq!(launch().prefs().position, Some([1061, 652]));
}

#[test]
fn x11_samples_only_the_live_unsettled_ticket() {
    let mut drag = Tracker::default();
    drag.interact(true);
    let first = drag.begin(start()).unwrap();
    assert!(drag.tracking(first));
    let next = drag.begin(start()).unwrap();
    assert!(!drag.tracking(first));
    assert!(drag.tracking(next));
    assert!(drag.take(next).is_some());
    assert!(!drag.tracking(next));
    let mut old = start();
    old.at -= Duration::from_secs(31);
    let expired = drag.begin(old).unwrap();
    assert!(!drag.tracking(expired));
    let hidden = drag.begin(start()).unwrap();
    drag.interact(false);
    assert!(!drag.tracking(hidden));
    let request = json!({"schema":1,"ticket":hidden,"anchor":[90,93]});
    assert!(serde_json::from_value::<DragMotion>(request.clone()).is_ok());
    for key in [
        "revision", "id", "role", "position", "window", "target", "grip",
    ] {
        let mut extra = request.clone();
        extra[key] = json!(1);
        assert!(serde_json::from_value::<DragMotion>(extra).is_err());
    }
}
