use super::*;

fn module() -> Value {
    json!({"response":{"fear":{"baseline":0,"halfLifeMs":15000}},"appraisal":[
        {"id":"a","on":"social.threat.started","effects":[{"field":"emotion.fear","delta":80}]},
        {"id":"c","on":"social.ball.near","effects":[{"field":"emotion.fear","delta":50}]},
        {"id":"comfort","on":"touch.soothe.confirmed","effects":[{"field":"emotion.fear","delta":-80}]}
    ]})
}
fn fact(kind: &str, subject: &str, id: &str, at: u64) -> MindEvent {
    let mut event = MindEvent::new("B", kind, id, at);
    event.subject = Some(subject.into());
    event
}
fn soothe(subject: &str, at: u64) -> MindEvent {
    fact("touch.soothe.confirmed", subject, "soothe", at)
}
fn pair(module: &Value, reverse: bool) -> Host {
    let mut host = Host::default();
    let mut events = [
        fact("social.threat.started", "A", "first", 0),
        fact("social.ball.near", "C", "second", 0),
    ];
    if reverse {
        events.reverse()
    }
    for e in events {
        let result = host
            .report(&e, module, 1, 0, &json!({"tracking":true}))
            .unwrap();
        let change = &result["trace"]["changes"][0];
        if e.subject.as_deref() == Some("C") && module["appraisal"][1]["effects"][0]["delta"] == 50
        {
            near(change["applied"].as_f64().unwrap(), 50.);
            if !reverse {
                near(change["clipped"].as_f64().unwrap(), 30.)
            }
        }
    }
    host
}
fn contribution(s: &Mind, key: &str) -> f64 {
    s.origins
        .iter()
        .find(|r| r.key == key)
        .and_then(|r| r.effects.get("fear"))
        .copied()
        .unwrap_or_default()
}
#[test]
fn saturation_preserves_all_five_values_and_does_not_depend_on_order() {
    // #577. The pre-migration TS vector was [100,20,20,50,10].
    for reverse in [false, true] {
        let m = module();
        let mut host = pair(&m, reverse);
        let s = host.current("B").unwrap().clone();
        let mut branch = Host::simulation(s.clone(), 7);
        host.report(&soothe("A", 0), &m, 1, 0, &Value::Null)
            .unwrap();
        let visible = host.current("B").unwrap().emotion["fear"];
        let decayed = branch.projected("B", &m, 15_000, 1, false).state.unwrap();
        near(contribution(&decayed, "p:A"), 40.);
        near(contribution(&decayed, "p:C"), 25.);
        branch
            .report(&soothe("A", 15_000), &m, 1, 15_000, &Value::Null)
            .unwrap();
        assert_eq!(
            [
                s.emotion["fear"],
                contribution(&s, "p:C"),
                visible,
                decayed.emotion["fear"],
                branch.current("B").unwrap().emotion["fear"]
            ],
            [100., 50., 50., 65., 25.]
        );
        assert_eq!(host.current("B").unwrap().origins.len(), 1);
        assert_eq!(host.current("B").unwrap().origins[0].key, "p:C");
        assert!(!serde_json::to_string(&s).unwrap().contains("p:C"));
    }
}
#[test]
fn partial_soothe_no_cross_debit_and_expiry() {
    let mut m = module();
    m["appraisal"][2]["effects"][0]["delta"] = json!(-40);
    let mut host = pair(&m, false);
    let wrong = soothe("D", 0);
    let result = host.report(&wrong, &m, 1, 0, &Value::Null).unwrap();
    assert_eq!(result["trace"]["changes"][0]["limited"], "no-source");
    assert!(host.report(&wrong, &m, 1, 0, &Value::Null).is_err());
    let mut e = soothe("A", 0);
    e.event_id = "actual".into();
    assert!(host.report(&e, &m, 1, 3000, &Value::Null).is_err());
    assert_eq!(host.current("B").unwrap().emotion["fear"], 100.);
    host.report(&e, &m, 1, 0, &Value::Null).unwrap();
    let s = host.current("B").unwrap();
    near(s.emotion["fear"], 90.);
    near(contribution(s, "p:C"), 50.);
    near(contribution(s, "p:A"), 40.);
}
#[test]
fn replaying_one_soothe_in_another_window_cannot_spend_either_source_twice() {
    let mut m = module();
    m["appraisal"][2]["effects"][0]["delta"] = json!(-40);
    let mut host = pair(&m, false);
    let mut event = soothe("A", 0);
    event.root_id = Some("stroke".into());
    host.report(&event, &m, 1, 0, &Value::Null).unwrap();
    let version = host.current("B").unwrap().version;
    for target in ["A", "C"] {
        let mut replay = event.clone();
        replay.event_id = format!("another-window-{target}");
        replay.subject = Some(target.into());
        assert_eq!(
            host.report(&replay, &m, 1, 0, &Value::Null).unwrap_err(),
            "duplicate"
        );
    }
    let mut late = soothe("C", 0);
    late.event_id = "late".into();
    assert_eq!(
        host.report(&late, &m, 1, 3_000, &Value::Null).unwrap_err(),
        "expired"
    );
    let state = host.current("B").unwrap();
    assert_eq!(state.version, version);
    near(state.emotion["fear"], 90.);
    near(contribution(state, "p:A"), 40.);
    near(contribution(state, "p:C"), 50.);
}

#[test]
fn clipped_mood_uses_plateau_and_unclipped_tail_across_chunk_sizes() {
    for half_life in [15_000, 300_000] {
        let mut m = module();
        m["mood"] = json!({"halfLifeMs":half_life});
        let host = pair(&m, false);
        let s = host.current("B").unwrap();
        let rate = std::f64::consts::LN_2 / half_life as f64;
        let on_plateau = project(s, &m, 3000, Activity::Awake);
        near(on_plateau.mood.valence, -14. * (1. - (-3000. * rate).exp()));
        let end = project(s, &m, 24_000, Activity::Awake);
        let mut slice = s.clone();
        for i in 1..=240 {
            slice = project(&slice, &m, i * 100, Activity::Awake)
        }
        near(slice.emotion["fear"], end.emotion["fear"]);
        near(slice.mood.arousal, end.mood.arousal);
        near(slice.mood.valence, end.mood.valence);
        assert_eq!(end.active, slice.active);
    }
}
#[test]
fn baseline_signed_stimulus_and_hysteresis_are_independent() {
    let mut m = module();
    m["response"]["fear"] = json!({"baseline":40,"enter":55,"exit":45});
    m["appraisal"][1]["effects"][0]["delta"] = json!(-70);
    let mut host = pair(&m, false);
    let s = host.current("B").unwrap();
    near(s.emotion["fear"], 50.);
    near(contribution(s, "p:C"), -70.);
    assert!(s.active.iter().any(|k| k == "fear"));
    host.report(&soothe("A", 0), &m, 1, 0, &Value::Null)
        .unwrap();
    let s = host.current("B").unwrap();
    near(s.emotion["fear"], 0.);
    assert!(!s.active.iter().any(|k| k == "fear"));
    near(project(s, &m, 15000, Activity::Awake).emotion["fear"], 5.);
    near(project(s, &m, 30000, Activity::Awake).emotion["fear"], 22.5);
}
#[test]
fn capacity_is_per_emotion_and_per_sign_never_fifo_eviction() {
    let mut m = module();
    m["appraisal"][0]["effects"][0]["delta"] = json!(1);
    m["appraisal"][1]["effects"][0]["field"] = json!("emotion.joy");
    let mut host = Host::default();
    for i in 0..33 {
        let event = fact(
            "social.threat.started",
            &format!("peer{i}"),
            &format!("e{i}"),
            0,
        );
        let result = host.report(&event, &m, 1, 0, &Value::Null).unwrap();
        if i == 32 {
            assert_eq!(result["trace"]["changes"][0]["limited"], "source-limit")
        }
    }
    let event = fact("social.ball.near", "other", "joy", 0);
    host.report(&event, &m, 1, 0, &Value::Null).unwrap();
    let s = host.current("B").unwrap();
    near(contribution(s, "p:peer0"), 1.);
    assert_eq!(s.origins.len(), 33);
    near(s.emotion["joy"], 50.);
    host.report(&soothe("peer0", 0), &m, 1, 0, &Value::Null)
        .unwrap();
    near(host.current("B").unwrap().emotion["fear"], 31.);
    let later = fact("social.threat.started", "next", "after", 600_000);
    host.report(&later, &m, 1, 600_000, &Value::Null).unwrap();
    near(host.current("B").unwrap().emotion["fear"], 1.);
    let mut host = Host::default();
    for sign in [1, -1] {
        m["appraisal"][0]["effects"][0]["delta"] = json!(sign * 80);
        for i in 0..3 {
            let id = format!("e{sign}_{i}");
            let event = fact("social.threat.started", &id, &id, 0);
            let result = host.report(&event, &m, 1, 0, &Value::Null).unwrap();
            if i == 2 {
                let change = &result["trace"]["changes"][0];
                assert_eq!(change["limited"], "aggregate-limit");
                near(change["remaining"].as_f64().unwrap(), f64::from(sign) * 40.);
            }
        }
    }
    near(host.current("B").unwrap().emotion["fear"], 0.);
}
#[test]
fn simultaneous_rules_use_one_snapshot_one_limit_and_one_repeat_discount() {
    let m = json!({"response":{"anger":{"maxDelta":80}},"appraisal":[
        {"id":"low","on":"pet.head","group":"one","effects":[{"field":"emotion.anger","delta":1}]},
        {"id":"high","on":"pet.head","group":"one","priority":4,"effects":[{"field":"emotion.anger","delta":60}]},
        {"id":"check","on":"pet.head","all":[{"field":"emotion.anger","lte":0},{"field":"memory.play","missing":"ignore"}],
         "effects":[{"field":"emotion.anger","delta":40}]}
    ]});
    let mut host = Host::default();
    let e = MindEvent::new("B", "pet.head", "first", 0);
    let result = host.report(&e, &m, 1, 0, &Value::Null).unwrap();
    assert_eq!(result["trace"]["rules"][1]["result"], "exclusive");
    let s = host.current("B").unwrap();
    near(s.emotion["anger"], 80.);
    near(
        project(s, &m, 90_000, Activity::Awake).emotion["anger"],
        40.,
    );
    near(
        project(s, &m, 180_000, Activity::Awake).emotion["anger"],
        20.,
    );
    let e = MindEvent::new("B", "pet.head", "second", 0);
    let result = host.report(&e, &m, 1, 0, &Value::Null).unwrap();
    near(
        result["trace"]["changes"][0]["applied"].as_f64().unwrap(),
        30.,
    );
}
