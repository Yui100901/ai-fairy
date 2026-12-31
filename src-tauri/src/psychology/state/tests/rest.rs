use super::*;

const START: u64 = 25 * 60_000;

fn proposal(intent: &str, actual: &str, rate: f64) -> (Host, Value, String, Value) {
    let m = json!({
        "needs":{"rest":{"initial":20,"perMinute":2,"recoveryPerMinute":rate,
            "recovery":30,"intents":["rest"],"enter":70,"exit":35}},
        "intents":[{"id":intent,"on":"pet.idle","weight":1,"expression":"pose"}],
        "expressions":[{"id":"pose","variants":[
            {"sourceId":"builtin","actionId":"core:sleep","weight":1,"allowFallback":true}
        ]}]
    });
    let mut host = Host::simulation(initial("a", &m, 1, 0), 7);
    let target = json!({"sourceId":"builtin","actionId":actual});
    let catalog =
        json!({"targets":[{"sourceId":"builtin","actionId":"core:sleep","actual":target}]});
    let d = host
        .report(&idle("nap", START), &m, 1, START, &catalog)
        .unwrap();
    assert_eq!(d["decision"]["chosen"]["target"], target);
    let id = d["decision"]["decisionId"].as_str().unwrap().into();
    near(host.current("a").unwrap().needs["rest"], 70.);
    (host, m, id, json!({"actual":target}))
}

fn projected(host: &Host, m: &Value, elapsed: u64) -> f64 {
    host.projected("a", m, START + elapsed, 1, false)
        .state
        .unwrap()
        .needs["rest"]
}

#[test]
fn painted_nap_uses_only_its_real_interval_even_with_sleep_edges_and_reads() {
    for stage in ["completed", "cancelled"] {
        let (mut host, m, id, opts) = proposal("rest", "core:sleep", 4.);
        // The pre-paint second counts as awake. No complete or cancel bonus.
        let awake = 70. + 2. / 60.;
        near(projected(&host, &m, 1_000), awake);
        host.ack("a", &m, 1, START + 1_000, &id, "playing", &opts)
            .unwrap();
        host.activity("a", START + 11_000, Activity::Sleep);
        host.activity("a", START + 21_000, Activity::Awake);
        for _ in 0..100 {
            near(projected(&host, &m, 31_000), awake - 2.);
        }
        near(host.current("a").unwrap().needs["rest"], awake);
        host.ack("a", &m, 1, START + 31_000, &id, stage, &opts)
            .unwrap();
        assert!(host
            .ack("a", &m, 1, START + 31_001, &id, "completed", &opts)
            .is_err());
        let state = host.current("a").unwrap();
        near(state.needs["rest"], awake - 2.);
        assert_eq!(state.need_usage.len(), usize::from(stage == "completed"));
        near(projected(&host, &m, 91_000), awake);
    }
}

#[test]
fn expiry_and_offline_cut_off_an_unfinished_rest_without_a_late_bonus() {
    for offline in [false, true] {
        let (mut host, m, id, mut opts) = proposal("rest", "core:sleep", 4.);
        if !offline {
            opts["durationMs"] = json!(15_000);
        }
        host.ack("a", &m, 1, START, &id, "playing", &opts).unwrap();
        if offline {
            host.activity("a", START + 15_000, Activity::Offline);
            host.activity("a", START + 45_000, Activity::Awake);
        }
        assert!(host
            .ack("a", &m, 1, START + 60_000, &id, "completed", &opts)
            .is_err());
        let expected = if offline { 69.5 } else { 70.5 };
        near(projected(&host, &m, 60_000), expected);
        host.report(
            &idle("again", START + 60_000),
            &m,
            1,
            START + 60_000,
            &Value::Null,
        )
        .unwrap();
        near(host.current("a").unwrap().needs["rest"], expected);
    }
}

#[test]
fn idle_fallback_and_observation_never_grant_rest_credit() {
    for (intent, actual, rate, expected) in [
        ("rest", "core:idle", 4., 71.),
        ("rest", "core:idle", 0., 71.),
        ("observe", "core:sleep", 4., 71.),
        ("observe", "core:idle", 0., 71.),
        ("rest", "core:sleep", 0., 40.),
    ] {
        let (mut host, m, id, opts) = proposal(intent, actual, rate);
        host.ack("a", &m, 1, START, &id, "playing", &opts).unwrap();
        host.ack("a", &m, 1, START + 30_000, &id, "completed", &opts)
            .unwrap();
        let s = host.current("a").unwrap();
        near(s.needs["rest"], expected);
        assert_eq!(s.need_usage.len(), usize::from(expected == 40.));
    }
}
