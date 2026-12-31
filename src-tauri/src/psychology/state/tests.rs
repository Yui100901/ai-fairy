use super::*;
use serde_json::json;

#[test]
fn activity_intervals_are_ordered_bounded_and_scoped_to_the_original() {
    let mut host = Host::default();
    host.activity("b", 5, Activity::Offline);
    assert!(host.view("b", 10, 7, false).transitions.is_empty());
    host.activity("a", 2, Activity::Awake);
    host.activity("a", 3, Activity::Sleep);
    host.activity("a", 4, Activity::Sleep);
    host.activity("a", 1, Activity::Offline);
    host.activity("a", 6, Activity::Offline);
    let rows = host.view("a", 9, 7, false).transitions;
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1].at, 3);
    assert_eq!(rows[2].activity, Activity::Offline);
    for at in 10..300 {
        let mode = if at % 2 == 0 {
            Activity::Awake
        } else {
            Activity::Sleep
        };
        host.activity("a", at, mode);
    }
    assert_eq!(host.view("a", 300, 7, false).transitions.len(), 128);
}

#[test]
fn a_session_stimulus_is_scoped_and_cannot_be_recalled_after_clear() {
    let mut e = MindEvent::new("a", "social.threat.started", "e", 10);
    e.kind = "social.threat.started".into();
    e.source = "social".into();
    e.subject = Some("b".into());
    e.role = Some("responder".into());
    let mut host = Host::default();
    host.report(&e, &json!({}), 7, 10, &Value::Null).unwrap();
    let score = |host: &Host, id: &str| {
        crate::social::memory::recall(
            &Snapshot::default(),
            host.current("a"),
            id,
            None,
            60010,
            100000,
        )
        .threat
    };
    assert_eq!(score(&host, "b"), Some(50.));
    assert_eq!(score(&host, "c"), None);
    host.forget_pair("a", "b", 10);
    assert_eq!(score(&host, "b"), None);
}

#[test]
fn tracing_is_bounded_read_only_and_rejects_free_text() {
    let mut host = Host::default();
    let e = MindEvent::new("a", "lift.shake.confirmed", "e", 10);
    host.report(&e, &json!({}), 7, 10, &Value::Null).unwrap();
    let original = Snapshot {
        enabled: true,
        revision: 7,
        ..Default::default()
    };
    let tracing = Snapshot {
        revision: 8,
        local: json!({"tracking":true}),
        ..original.clone()
    };
    assert!(!host.configure("a", &original, &tracing, 10));
    let mut trace = json!({"traceId":"shake-1","at":10,"kind":"lift.shake.confirmed",
            "source":"window","before":0,"after":1,"stage":"event","reason":"perceived"});
    for i in 0..101 {
        trace["before"] = json!(i);
        assert!(host.trace("a", 10, trace.clone()));
        assert_eq!(host.view("a", 10 + i, 8, true).version, 1);
    }
    trace["url"] = json!("http://invalid.example");
    assert!(!host.trace("a", 10, trace.clone()));
    trace.as_object_mut().unwrap().remove("url");
    trace["reason"] = json!("a private sentence");
    assert!(!host.trace("a", 10, trace));
    let result = host.view("a", 200, 8, true);
    assert_eq!(result.traces.len(), 100);
    assert_eq!(result.traces.front().unwrap().before, 1);
    assert_eq!(result.state.unwrap().at, 10);
    assert!(!host.configure("a", &tracing, &original, 200));
    assert!(host.view("a", 200, 7, true).traces.is_empty());
    assert!(host.configure("a", &original, &Snapshot::default(), 200));
    assert!(host.current("a").is_none());
}

mod attribution;
fn near(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-8, "{actual} vs {expected}")
}

#[test]
fn seeded_traits_presets_and_provenance_are_instance_local() {
    let t = roll(42, &Value::Null, &Value::Null);
    let locked = json!(["courage", "sensitivity"]);
    let mut copy = roll(42, &locked, &json!({"courage":0,"sensitivity":100}));
    assert_eq!(copy["courage"], 0);
    assert_eq!(copy["sensitivity"], 100);
    copy["courage"] = t["courage"].clone();
    copy["sensitivity"] = t["sensitivity"].clone();
    assert_eq!(copy, t);
    let presets: Vec<_> = ["calm", "playful", "shy", "brave"]
        .into_iter()
        .map(|id| {
            serde_json::from_value::<Preset>(json!({"name":id,"module":{
                "id":id,"traits":{"courage":90,"sensitivity":10,"activity":90},
                "behavior":{"chance":0.8}
            }}))
            .unwrap()
        })
        .collect();
    for id in ["calm", "playful", "shy", "brave"] {
        let preset = suggest(id, &presets).unwrap();
        assert_eq!(preset.module["id"], id);
        let old = Snapshot {
            revision: 10,
            enabled: true,
            problem: None,
            module: Some(json!({"traits":{"courage":0,"sensitivity":10}})),
            local: json!({"locked":locked,"traits":{"sensitivity":100,"activity":1},"overrides":{"chance":{"mode":"fixed","value":0},"idleRate":{"mode":"off"},"invite":{"mode":"relative","value":4}}}),
        };
        let mut new = apply_template(&old, &preset, false);
        let resolved = resolve(
            &new,
            &json!({"courage":15,"sensitivity":-15,"activity":40,"attachment":-19}),
        );
        assert_eq!(resolved["module"]["traits"]["courage"], 0.);
        assert_eq!(resolved["module"]["traits"]["sensitivity"], 100.);
        assert_eq!(resolved["module"]["traits"]["activity"], 100.);
        assert_eq!(resolved["module"]["traits"]["attachment"], 35.);
        assert_eq!(resolved["settings"]["chance"]["value"], 0.);
        assert_eq!(resolved["settings"]["chance"]["off"], false);
        assert_eq!(resolved["settings"]["idleRate"]["off"], true);
        assert_eq!(resolved["settings"]["invite"]["value"], 1.5);
        assert_eq!(list(&resolved["settings"]["chance"]["steps"]).len(), 3);
        new.module.as_mut().unwrap()["id"] = json!("edited");
        assert_eq!(preset.module["id"], id);
        assert_eq!(
            apply_template(&old, &preset, true).local["traits"]["activity"],
            1
        );
        new.enabled = false;
        assert!(resolve(&new, &Value::Null).is_null());
        new.enabled = true;
        new.problem = Some("invalid".into());
        assert!(resolve(&new, &Value::Null).is_null());
    }
}

mod lifecycle;
mod selection;

fn recipe() -> Value {
    json!({
        "appraisal":[{"id":"seen","on":"pet.idle","effects":[{"field":"emotion.joy","delta":10}]}],
        "needs":{"play":{"initial":80,"recovery":20,"intents":["play"],"dailyLimit":1}},
        "intents":[{"id":"play","on":"pet.idle","weight":1,"expression":"play","cooldownMs":200}],
        "expressions":[{"id":"play","variants":[{"sourceId":"builtin","actionId":"core:playing","weight":1,"allowFallback":false}]}]
    })
}

fn idle(id: &str, at: u64) -> MindEvent {
    MindEvent::new("a", "pet.idle", id, at)
}

mod recovery;
mod rest;
