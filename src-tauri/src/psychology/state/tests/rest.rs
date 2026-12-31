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

#[test]
fn need_projection_explains_the_next_reachable_edge_without_advancing() {
    let m = json!({"traits":{"extraversion":100},"needs":{
        "rest":{"initial":20,"perMinute":2,"recoveryPerMinute":5},
        "social":{"perMinute":1,"enter":60,"dailyLimit":0},
        "food":{"enabled":false}
    }});
    let mut host = Host::simulation(initial("a", &m, 1, 0), 7);
    let read = |host: &Host, now| {
        let s = host.projected("a", &m, now, 1, false).state.unwrap();
        host.need_readings(&s, &m)
    };
    let start = read(&host, 0);
    assert_eq!(
        start["rest"],
        json!({"activity":"awake","perMinute":2.,
        "edge":"enter","threshold":70.,"etaMs":1_500_000,"blocked":null})
    );
    assert_eq!(start["social"]["perMinute"], 1.5);
    assert_eq!(start["social"]["etaMs"], 2_400_000);
    assert_eq!(start["social"]["blocked"], "daily-limit");
    assert!(start.get("food").is_none());
    assert!(start.get("play").is_none());
    let urgent = read(&host, START);
    assert_eq!(urgent["rest"]["edge"], "exit");
    assert_eq!(urgent["rest"]["threshold"], 35.);
    assert!(urgent["rest"]["etaMs"].is_null());

    host.activity("a", START, Activity::Sleep);
    let asleep = read(&host, START);
    assert_eq!(
        asleep["rest"],
        json!({"activity":"sleep","perMinute":-5.,
        "edge":"exit","threshold":35.,"etaMs":420_000,"blocked":null})
    );
    assert!(asleep["social"]["etaMs"].is_null());
    let woke = START + 420_000;
    host.activity("a", woke, Activity::Awake);
    assert_eq!(read(&host, woke)["rest"]["edge"], "enter");
    host.activity("a", woke + 1, Activity::Offline);
    let offline = read(&host, woke + 1);
    assert_eq!(offline["rest"]["activity"], "offline");
    assert_eq!(offline["rest"]["perMinute"], 0.);
    assert!(offline["rest"]["etaMs"].is_null());
    assert_eq!(host.current("a").unwrap().at, 0);
    assert_eq!(host.current("a").unwrap().version, 0);
}

#[test]
fn a_short_rest_ticket_does_not_promise_an_unreachable_threshold() {
    let (mut host, m, id, opts) = proposal("rest", "core:sleep", 4.);
    host.ack("a", &m, 1, START, &id, "playing", &opts).unwrap();
    let details = host.need_readings(host.current("a").unwrap(), &m);
    assert_eq!(details["rest"]["activity"], "sleep");
    assert_eq!(details["rest"]["perMinute"], -4.);
    assert!(details["rest"]["etaMs"].is_null());
}

#[test]
fn closing_and_reopening_keep_only_the_painted_part_of_a_nap() {
    // A desktop close revokes both the opening and the presence interval.
    // Either order, plus the next subscription, must retain exactly 15 s.
    for offline_first in [true, false] {
        let (mut host, m, id, opts) = proposal("rest", "core:sleep", 4.);
        host.ack("a", &m, 1, START, &id, "playing", &opts).unwrap();
        let close = START + 15_000;
        if offline_first {
            host.activity("a", close, Activity::Offline);
            host.invalidate("a", close + 1);
        } else {
            host.invalidate("a", close);
            host.activity("a", close, Activity::Offline);
        }
        for _ in 0..100 {
            near(projected(&host, &m, 40_000), 69.);
        }
        let reopen = START + 45_000;
        host.invalidate("a", reopen);
        host.activity("a", reopen, Activity::Awake);
        assert!(host
            .ack("a", &m, 1, reopen, &id, "completed", &opts)
            .is_err());
        let end = START + 60_000;
        near(projected(&host, &m, 60_000), 69.5);
        host.report(&idle("again", end), &m, 1, end, &Value::Null)
            .unwrap();
        let s = host.current("a").unwrap();
        near(s.needs["rest"], 69.5);
        assert!(s.need_usage.is_empty());
        assert_eq!(s.recovery.until, 0);
    }
}

#[test]
fn revoking_a_live_presentation_preserves_elapsed_rest_without_extending_it() {
    for painted in [false, true] {
        let (mut host, m, id, opts) = proposal("rest", "core:sleep", 4.);
        if painted {
            host.ack("a", &m, 1, START, &id, "playing", &opts).unwrap();
        }
        host.invalidate("a", START + 15_000);
        host.invalidate("a", START + 30_000);
        assert!(host
            .ack("a", &m, 1, START + 30_001, &id, "completed", &opts)
            .is_err());
        near(
            projected(&host, &m, 60_000),
            if painted { 70.5 } else { 72. },
        );
    }
}
