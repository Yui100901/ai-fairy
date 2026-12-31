use super::*;
use crate::actions::{validate_json, Library};
use serde_json::json;
fn library() -> Library {
    validate_json(include_str!(
        "../../../schemas/ai-fairy-actions-v1.sample.json"
    ))
    .unwrap()
}
fn actors() -> Vec<Actor> {
    ["a", "b", "c"]
        .into_iter()
        .map(|id| Actor {
            id: id.into(),
            window: format!("pet-{id}"),
            revision: 3,
            permitted: true,
            busy: false,
            capabilities: BTreeSet::new(),
            variants: ["core:playing", "picnic:bite", "duet:pass"]
                .into_iter()
                .map(|id| (id.to_owned(), 5))
                .collect(),
            contacts: BTreeSet::from([("duet:pass".into(), "handoff".into())]),
        })
        .collect()
}
fn ack(
    c: &mut Coordinator,
    ticket: Ticket,
    live: &[Actor],
    i: usize,
    when: u64,
    ack: Ack,
) -> Outcome {
    let a = &live[i];
    c.ack(
        when,
        Receipt {
            ticket,
            id: &a.id,
            window: &a.window,
            revision: a.revision,
            ack,
        },
        live,
    )
}
fn start(c: &mut Coordinator, plan: Plan, live: &[Actor]) -> Ticket {
    c.start(plan, 1, false, Priority::Manual, 0, live).unwrap()
}
#[test]
fn broadcast_frozen_choices_start_once_and_no_bond() {
    let mut c = Coordinator::default();
    let live = actors();
    let make = || inspect(&library(), "picnic:bite", &live[..2], &[], 54).unwrap();
    let choices = |p: Plan| {
        p.parts()[0]
            .cues
            .iter()
            .map(|cue| cue.choice.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(choices(make()), choices(make()));
    assert!(inspect(&library(), "core:playing", &live[..2], &[], 54).is_err());
    assert!(inspect(
        &library(),
        "picnic:bite",
        &[live[0].clone(), live[0].clone()],
        &[],
        54
    )
    .is_err());
    let t = start(&mut c, make(), &live);
    assert_eq!(ack(&mut c, t, &live, 0, 10, Ack::Ready), Outcome::Waiting);
    assert_eq!(ack(&mut c, t, &live, 0, 11, Ack::Ready), Outcome::Waiting);
    assert_eq!(
        ack(&mut c, t, &live, 1, 12, Ack::Ready),
        Outcome::Started(12)
    );
    assert_eq!(c.current(t).unwrap().0.at(0).count(), 2);
    for i in [0, 1] {
        assert_eq!(ack(&mut c, t, &live, i, 1211, Ack::Done), Outcome::Waiting)
    }
    assert_eq!(ack(&mut c, t, &live, 0, 1212, Ack::Done), Outcome::Waiting);
    let Outcome::Finished(result) = ack(&mut c, t, &live, 1, 1212, Ack::Done) else {
        panic!()
    };
    assert!(!result.cooperative);
    assert_eq!(ack(&mut c, t, &live, 1, 1212, Ack::Done), Outcome::Ignored);
}
#[test]
fn inspection_prefers_exact_respects_locks_and_rechecks() {
    let mut lib = library();
    let mut live = actors();
    lib.composites[1].segments[0].steps[0].action = Some("picnic:bite".into());
    lib.atoms[0].capabilities.push("fly".into());
    live[1].capabilities.insert("fly".into());
    let make = |locked: &[usize]| inspect(&lib, "duet:pass-paper", &live[..2], locked, 77).unwrap();
    assert_eq!(make(&[]).roles()[0].id, "b");
    assert!(make(&[]).swap_reason().is_some());
    let fixed = make(&[0]);
    assert_eq!(fixed.roles()[0].id, "a");
    assert_eq!(
        fixed.parts()[0].cues[0].choice.as_ref().unwrap().chain,
        ["picnic:bite", "core:playing"]
    );
    let mut c = Coordinator::default();
    assert_eq!(
        c.start(fixed.clone(), 1, false, Priority::Manual, 0, &live),
        Err(Error::NeedsConfirmation)
    );
    assert_eq!(
        c.start(fixed.clone(), 2, true, Priority::Manual, 0, &live),
        Err(Error::Stale)
    );
    live[1].revision += 1;
    assert_eq!(
        c.start(fixed, 1, true, Priority::Manual, 0, &live),
        Err(Error::Unavailable)
    );
    live[1].contacts.clear();
    assert!(inspect(&lib, "duet:pass-paper", &live[..2], &[0], 7).is_err());
}
#[test]
fn third_refusal_timeout_and_invalidation_release_every_role() {
    let mut c = Coordinator::default();
    let mut lib = library();
    let mut live = actors();
    for (idx, step) in lib.composites[2].segments[0].steps.iter_mut().enumerate() {
        step.at_ms = idx as u32 * 550;
        step.action = Some("core:playing".into())
    }
    let make = || inspect(&lib, "relay:three", &live, &[], 1).unwrap();
    let t = start(&mut c, make(), &live);
    assert_eq!(c.current(t).unwrap().0.at(1099).count(), 2);
    assert_eq!(c.current(t).unwrap().0.at(1100).count(), 3);
    for i in [0, 1] {
        ack(&mut c, t, &live, i, 0, Ack::Ready);
    }
    assert_eq!(c.current(t).unwrap().1, None);
    assert_eq!(ack(&mut c, t, &live, 2, 1, Ack::Refuse), Outcome::Cancelled);
    let new = start(&mut c, make(), &live);
    assert_eq!(ack(&mut c, t, &live, 2, 2, Ack::Ready), Outcome::Ignored);
    let invalid = Receipt {
        ticket: new,
        id: "a",
        window: "pet-b",
        revision: 3,
        ack: Ack::Refuse,
    };
    assert_eq!(c.ack(1, invalid, &live), Outcome::Ignored);
    assert_eq!(c.tick(3001, &live), [new]);
    let t = start(&mut c, make(), &live);
    live[1].permitted = false;
    assert_eq!(c.tick(10, &live), [t]);
}
#[test]
fn independent_reservations_and_preemption_are_atomic() {
    let mut c = Coordinator::default();
    let mut live = actors();
    let make = |s: &[Actor]| inspect(&library(), "picnic:bite", s, &[], 0).unwrap();
    let a = c
        .start(make(&live[..1]), 1, false, Priority::Work, 0, &live)
        .unwrap();
    let b = start(&mut c, make(&live[1..2]), &live);
    assert_eq!(
        c.start(make(&live[..2]), 1, false, Priority::Manual, 0, &live),
        Err(Error::Occupied)
    );
    assert!(c.current(a).is_some());
    assert!(!c.cancel(b, Priority::Automatic));
    assert!(c.cancel(b, Priority::Recall));
    start(&mut c, make(&live[..2]), &live);
    assert!(c.current(a).is_none());
    live[1].busy = true;
    assert!(inspect(&library(), "picnic:bite", &live[..2], &[], 0).is_err());
}
#[test]
fn preview_is_half_open_and_seek_does_not_replay() {
    let plan = inspect(&library(), "picnic:snack", &actors()[..1], &[], 9).unwrap();
    let p = &plan.parts()[0];
    assert_eq!(p.at(200).count(), 2);
    assert_eq!(p.at(1000).count(), 1);
    assert_eq!(p.at(1200).count(), 0);
    let mut clock = Preview::default();
    clock.play(100);
    clock.pause(300);
    assert_eq!(clock.position(800), 200);
    clock.seek(900, 2400);
    assert_eq!(
        p.at(clock.position(999))
            .map(|c| &c.step.id)
            .collect::<Vec<_>>(),
        ["line"]
    );
    clock.replay(1000);
    assert_eq!(clock.position(1000), 0);
    assert_eq!(p.at(2600).count(), 0);
    let mut lib = library();
    lib.composites[0].segments[0].steps[2].at_ms = 1199;
    assert!(inspect(&lib, "picnic:snack", &actors()[..1], &[], 9).is_err());
}
fn relay() -> Library {
    let mut lib = library();
    lib.composites[2].segments=(0..2).map(|i|serde_json::from_value(json!({
        "id":if i==0{"first"}else{"last"},"startMs":i*2000,"durationMs":2000,
        "steps":[
            {"id":"give","kind":"body","slot":i,"action":"duet:pass","atMs":0,"durationMs":1200},
            {"id":"take","kind":"body","slot":i+1,"action":"duet:pass","atMs":800,"durationMs":1200},
            {"id":"held","kind":"prop","slot":i,"atMs":0,"durationMs":400},
            {"id":"air","kind":"prop","atMs":400,"durationMs":800},
            {"id":"land","kind":"prop","slot":i+1,"atMs":1200,"durationMs":800}
        ],
        "next":if i==0{json!([{"id":"last"}])}else{json!([])}
    })).unwrap()).collect();
    lib
}
#[test]
fn relay_releases_first_and_keeps_completed_leg() {
    for lost in [false, true] {
        let mut live = actors();
        let mut c = Coordinator::default();
        let plan = inspect(&relay(), "relay:three", &live, &[], 2).unwrap();
        let t = start(&mut c, plan, &live);
        let part = c.current(t).unwrap().0;
        assert_eq!(part.slots, [0, 1]);
        assert_eq!(part.prop_at(399), Some(Some(0)));
        assert_eq!(part.prop_at(400), Some(None));
        assert_eq!(part.prop_at(1200), Some(Some(1)));
        for i in [0, 1] {
            ack(&mut c, t, &live, i, 0, Ack::Ready);
        }
        live[2].busy = lost;
        ack(&mut c, t, &live, 0, 2000, Ack::Done);
        let Outcome::Finished(result) = ack(&mut c, t, &live, 1, 2000, Ack::Done) else {
            panic!()
        };
        assert_eq!(result.ids, ["a", "b"]);
        if lost {
            assert!(result.next.is_none());
            continue;
        }
        let n = result.next.unwrap();
        assert_eq!(
            ack(
                &mut c,
                Ticket { round: 1, ..n },
                &live,
                1,
                2000,
                Ack::Refuse
            ),
            Outcome::Ignored
        );
        assert_eq!(c.current(n).unwrap().0.slots, [1, 2]);
        ack(&mut c, n, &live, 1, 2000, Ack::Ready);
        assert_eq!(
            ack(&mut c, n, &live, 2, 2000, Ack::Ready),
            Outcome::Started(2000)
        );
        let second = c.current(n).unwrap().0;
        assert_eq!(second.prop_at(2400 - 2000), Some(None));
        assert_eq!(second.prop_at(3200 - 2000), Some(Some(2)));
        live[1].busy = true;
        assert_eq!(c.tick(2300, &live), [n]);
    }
}
#[test]
fn event_at_boundary_cannot_change_branch() {
    let mut lib = library();
    lib.composites[0].segments=["watch","share","caught"].iter().enumerate().map(|(i,id)|serde_json::from_value(json!({
        "id":id,"startMs":if i==0{0}else{1600},"durationMs":1600,
        "steps":[{"id":"wave","kind":"body","action":"core:playing","atMs":0,"durationMs":900,"slot":0}],
        "next":if i==0{json!([{"id":"share"},{"id":"caught","when":"near"}])}else{json!([])}
    })).unwrap()).collect();
    let live = actors();
    for time in [1599, 1600] {
        let mut c = Coordinator::default();
        let t = start(
            &mut c,
            inspect(&lib, "picnic:snack", &live[..1], &[], 1).unwrap(),
            &live,
        );
        ack(&mut c, t, &live, 0, 0, Ack::Ready);
        assert_eq!(c.signal(t, "near", time), time == 1599);
        assert!(!c.signal(t, "near", time));
        let Outcome::Finished(result) = ack(&mut c, t, &live, 0, 1600, Ack::Done) else {
            panic!()
        };
        assert_eq!(
            result.next.unwrap().segment,
            if time == 1599 { 2 } else { 1 }
        );
    }
}

#[test]
fn bundled_star_mail_uses_the_same_contract_and_cast_order() {
    let lib = validate_json(include_str!("../../../src/play/starMail.json")).unwrap();
    let mut cast = actors();
    for actor in &mut cast {
        actor.variants = lib.atoms.iter().map(|a| (a.id.clone(), 1)).collect();
    }
    assert_eq!(lib.composites.len(), 6);
    for scene in &lib.composites {
        let roles = &cast[..usize::from(scene.slots)];
        let plan = inspect(&lib, &scene.id, roles, &[], 42).unwrap();
        assert_eq!(plan.roles(), roles);
        assert!(!plan.needs_confirmation());
    }
    let plan = inspect(&lib, "starmail:relay", &cast, &[], 42).unwrap();
    assert_eq!(plan.parts()[0].slots, [0, 1]);
    assert_eq!(plan.parts()[1].slots, [1, 2]);
    assert_eq!(plan.parts()[2].slots, [0, 1, 2]);
}

fn story() -> Library {
    validate_json(include_str!(
        "../../../schemas/ai-fairy-actions-v1.story.json"
    ))
    .unwrap()
}

#[test]
fn first_valid_input_is_bound_to_question_window_round_and_deadline() {
    let lib = story();
    let live = actors();
    for (at, accepted) in [
        (499, false),
        (500, true),
        (4499, true),
        (4500, false),
        (5001, false),
    ] {
        let mut c = Coordinator::default();
        let t = start(
            &mut c,
            inspect(&lib, "picnic:snack", &live[..1], &[], 1).unwrap(),
            &live,
        );
        assert!(!c.answer(t, &live[0], Some("offer"), 500));
        ack(&mut c, t, &live, 0, 0, Ack::Ready);
        assert!(c.signal(t, "near", 1));
        assert!(!c.answer(t, &live[1], Some("offer"), at));
        let mut stale = live[0].clone();
        stale.window.push('2');
        assert!(!c.answer(t, &stale, Some("offer"), at));
        assert!(!c.answer(Ticket { round: 2, ..t }, &live[0], Some("offer"), at));
        assert!(!c.answer(t, &live[0], Some("missing"), at));
        assert_eq!(c.answer(t, &live[0], Some("offer"), at), accepted);
        assert!(!c.answer(t, &live[0], Some("hide"), at));
        let Outcome::Finished(done) = ack(&mut c, t, &live, 0, 5100, Ack::Done) else {
            panic!()
        };
        assert_eq!(done.next.unwrap().segment, if accepted { 1 } else { 2 });
        assert!(!c.answer(t, &live[0], Some("offer"), 5150));
        assert_eq!(ack(&mut c, t, &live, 0, 5200, Ack::Done), Outcome::Ignored);
        assert!(c.cancel(done.next.unwrap(), Priority::Recall));
    }
}

#[test]
fn conditional_routes_observe_permission_and_seed_and_only_settle_a_completed_cast() {
    let lib = story();
    let live = actors();
    for (id, score, seed, expected) in [
        ("picnic:duet", None, 1, 2),
        ("picnic:duet", Some(2), 1, 2),
        ("picnic:duet", Some(3), 1, 1),
        ("picnic:relay", None, 1, 1),
        ("picnic:relay", None, 2, 2),
    ] {
        let n = if id == "picnic:duet" { 2 } else { 3 };
        let end = if n == 2 { 5000 } else { 1500 };
        let mut c = Coordinator::default();
        let t = start(
            &mut c,
            inspect(&lib, id, &live[..n], &[], seed).unwrap(),
            &live,
        );
        assert_eq!(ack(&mut c, t, &live, 0, 0, Ack::Ready), Outcome::Waiting);
        assert_eq!(ack(&mut c, t, &live, 1, 0, Ack::Ready), Outcome::Started(0));
        if n == 2 {
            assert!(!c.answer(t, &live[0], Some("ask"), 600));
            assert!(c.answer(t, &live[1], None, 600));
            assert!(!c.answer(t, &live[1], Some("ask"), 601));
        }
        assert_eq!(ack(&mut c, t, &live, 0, end, Ack::Done), Outcome::Waiting);
        let msg = Receipt {
            ticket: t,
            id: &live[1].id,
            window: &live[1].window,
            revision: live[1].revision,
            ack: Ack::Done,
        };
        let Outcome::Finished(done) = c.ack_with_bonds(end, msg, &live, |a, b| {
            assert_eq!((a, b), ("a", "b"));
            score
        }) else {
            panic!()
        };
        assert!(done.cooperative);
        assert_eq!(done.ids, ["a", "b"]);
        assert_eq!(done.next.unwrap().segment, expected);
        let mut changed = live.clone();
        for actor in &mut changed {
            actor.revision += 1;
        }
        assert_eq!(c.tick(end + 1, &changed), [done.next.unwrap()]);
    }
}

#[test]
fn interactive_validation_rejects_unbounded_invalid_and_executable_inputs() {
    let raw = serde_json::to_value(story()).unwrap();
    for (key, bad) in [
        ("/choice/version", json!(2)),
        ("/choice/slot", json!(1)),
        ("/choice/atMs", json!(2000)),
        ("/choice/options/1/id", json!("offer")),
        ("/choice/options/0/target", json!("start")),
        ("/choice/question", json!("https://invalid.test")),
        ("/choice/options/0/label", json!("<script>")),
        ("/next", json!([])),
        ("/next/0/when", json!("v1:chance:101")),
        ("/next/0/when", json!("v1:bond:0:1:6")),
        ("/durationMs", json!(60001)),
    ] {
        let mut invalid = raw.clone();
        *invalid["composites"][0]["segments"][0]
            .pointer_mut(key)
            .unwrap() = bad;
        assert!(validate_json(&invalid.to_string()).is_err(), "{key}");
    }
}

#[test]
fn receipt_cannot_cross_pose_question_round_actor_or_button_claim() {
    let mut raw = serde_json::to_value(story()).unwrap();
    raw["composites"][0]["segments"][0]["choice"]["receive"] = json!({
        "option":"offer","hotspot":"star","action":"picnic:bite","idleHotspot":"idle-star",
        "atMs":800,"durationMs":2100
    });
    for (key, value) in [
        ("option", json!("removed")),
        ("hotspot", json!("星星")),
        ("idleHotspot", serde_json::Value::Null),
        ("action", json!("picnic:other")),
        ("durationMs", json!(0)),
        ("atMs", json!(4500)),
        ("extra", json!(true)),
    ] {
        let mut bad = raw.clone();
        bad["composites"][0]["segments"][0]["choice"]["receive"][key] = value;
        assert!(validate_json(&bad.to_string()).is_err());
    }
    let lib = validate_json(&raw.to_string()).unwrap();
    let live = actors();
    let mut c = Coordinator::default();
    for (at, button, accepted) in [
        (799, false, false),
        (800, true, false),
        (800, false, true),
        (2899, false, true),
        (2900, false, false),
    ] {
        let ticket = start(
            &mut c,
            inspect(&lib, "picnic:snack", &live[..1], &[], 1).unwrap(),
            &live,
        );
        assert!(!c.receive(ticket, &live[0], "star", at));
        ack(&mut c, ticket, &live, 0, 0, Ack::Ready);
        assert!(!c.receive(ticket, &live[0], "sleeve", at));
        assert!(!c.receive(ticket, &live[1], "star", at));
        assert!(!c.receive(
            Ticket {
                round: ticket.round + 1,
                ..ticket
            },
            &live[0],
            "star",
            at
        ));
        if button {
            assert!(c.answer(ticket, &live[0], Some("hide"), at));
        }
        assert_eq!(c.receive(ticket, &live[0], "star", at), accepted);
        assert!(!c.receive(ticket, &live[0], "star", at));
        assert_eq!(c.answer(ticket, &live[0], None, at), !accepted && !button);
        assert!(c.cancel(ticket, Priority::Recall));
    }
}
