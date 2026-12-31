use super::*;

fn offer(host: &mut Host, m: &Value, opts: &Value, at: u64) -> String {
    host.report(&idle(&format!("show-{at}"), at), m, 1, at, opts)
        .unwrap()["decision"]["decisionId"]
        .as_str()
        .unwrap()
        .into()
}

fn readings(host: &Host, m: &Value, at: u64) -> Value {
    let view = host.projected("a", m, at, 1, false);
    host.need_readings(&view.state.unwrap(), m)
}

fn last(host: &Host, now: u64) -> Value {
    json!(host.view("a", now, 1, true).traces.back().unwrap())["rows"].clone()
}

#[test]
fn every_awake_need_recovers_only_while_painted_and_reports_the_whole_interval() {
    let opts = json!({"tracking":true,"seedRandom":0.1});
    for key in [
        "play",
        "social",
        "attention",
        "exploration",
        "safety",
        "food",
    ] {
        for stage in ["completed", "cancelled", "failed"] {
            let mut m = recipe();
            m["needs"] = json!({"rest":{"initial":10,"perMinute":2}});
            m["needs"][key] = json!({"initial":80,"perMinute":2,"intents":["play"],
                "enter":80,"exit":78,"recoveryPerMinute":4,"recovery":70,"dailyLimit":1});
            let mut host = Host::default();
            let id = offer(&mut host, &m, &opts, 0);
            assert_eq!(readings(&host, &m, 1_000)[key]["perMinute"], 2.);
            // Before the first frame the deficit grows for 1.5 seconds.
            host.ack("a", &m, 1, 1_500, &id, "playing", &opts).unwrap();
            let start = readings(&host, &m, 1_500);
            assert_eq!(start[key]["activity"], "awake");
            assert_eq!(start[key]["perMinute"], -4.);
            near(start[key]["etaMs"].as_f64().unwrap(), 30_750.);
            assert!(!json!(host.current("a").unwrap())
                .to_string()
                .contains("recovery"));
            // A genuine sleep pauses this action. An intervening stimulus
            // advances state but must not lose the first part of the trace.
            host.activity("a", 11_500, Activity::Sleep);
            assert_eq!(readings(&host, &m, 16_500)[key]["perMinute"], 0.);
            host.activity("a", 21_500, Activity::Awake);
            host.report(
                &idle("mid", 26_500),
                &m,
                1,
                26_500,
                &json!({"blocked":"busy"}),
            )
            .unwrap();
            for _ in 0..100 {
                let projected = host.projected("a", &m, 41_500, 1, false).state.unwrap();
                near(projected.needs[key], 78.05);
                near(projected.needs["rest"], 11.05);
            }
            host.ack("a", &m, 1, 41_500, &id, stage, &opts).unwrap();
            let state = host.current("a").unwrap();
            near(state.needs[key], 78.05);
            assert_eq!(state.need_usage.len(), usize::from(stage == "completed"));
            let rows = last(&host, 41_500);
            assert_eq!(rows[1]["reason"], "interval-recovery");
            assert_eq!(rows[1]["id"], format!("needs.{key}"));
            near(rows[1]["metrics"]["delta"].as_f64().unwrap(), -2.);
            if stage == "completed" {
                assert_eq!(rows[2]["reason"], "interval-only");
                assert_eq!(rows[2]["metrics"]["delta"], 0.);
            } else {
                assert_eq!(rows[0]["reason"], "interrupted");
            }
            assert!(host
                .ack("a", &m, 1, 41_501, &id, "completed", &opts)
                .is_err());
            assert_eq!(last(&host, 41_501), rows);
            assert_eq!(readings(&host, &m, 41_501)[key]["perMinute"], 2.);
            near(
                host.projected("a", &m, 71_500, 1, false)
                    .state
                    .unwrap()
                    .needs[key],
                79.05,
            );
        }
    }
}

#[test]
fn completed_intervals_obey_cooldown_and_daily_limit_at_paint() {
    let opts = json!({"tracking":true,"seedRandom":0.1});
    let mut m = recipe();
    m["needs"]["play"] = json!({"initial":80,"intents":["play"],"dailyLimit":1,
        "cooldownMs":10_000,"recoveryPerMinute":4,"recovery":50});
    let mut host = Host::simulation(initial("a", &m, 1, 0), 42);
    for (at, reason, expected) in [
        (0, "interval-only", 78.),
        // The cooldown expires during the second attempt, but a blocked
        // start cannot become a new interval retroactively.
        (32_000, "daily-limit", 78.),
        (70_000, "daily-limit", 78.),
        (86_400_000, "interval-only", 76.),
    ] {
        let id = offer(&mut host, &m, &opts, at);
        host.ack("a", &m, 1, at, &id, "playing", &opts).unwrap();
        if at == 32_000 {
            assert_eq!(readings(&host, &m, at)["play"]["blocked"], "cooldown");
        }
        host.ack("a", &m, 1, at + 30_000, &id, "completed", &opts)
            .unwrap();
        let rows = last(&host, at + 30_000);
        assert_eq!(list(&rows).last().unwrap()["reason"], reason);
        let state = host.current("a").unwrap();
        assert_eq!(state.need_usage[0].count, 1);
        near(state.needs["play"], expected);
    }
}

#[test]
fn expiry_revocation_and_idle_fallback_cannot_create_unearned_play_time() {
    let mut m = recipe();
    m["needs"]["play"] = json!({"initial":80,"intents":["play"],"perMinute":2,
        "recoveryPerMinute":4,"recovery":50});
    m["expressions"][0]["variants"][0]["allowFallback"] = json!(true);
    for (mode, expected) in [
        ("expired", 80.5),
        ("offline", 79.5),
        ("idle", 82.),
        ("unpainted", 82.),
    ] {
        let mut opts = json!({"tracking":true,"seedRandom":0.1,"durationMs":15_000});
        if mode == "idle" {
            opts["targets"] = json!([{"sourceId":"builtin","actionId":"core:playing",
                "actual":{"sourceId":"builtin","actionId":"core:idle"}}]);
        }
        let mut host = Host::default();
        let id = offer(&mut host, &m, &opts, 0);
        if mode == "unpainted" {
            host.ack("a", &m, 1, 100, &id, "cancelled", &opts).unwrap();
        } else {
            host.ack("a", &m, 1, 0, &id, "playing", &opts).unwrap();
            assert!(readings(&host, &m, 0)["play"]["etaMs"].is_null());
            if mode == "offline" {
                host.activity("a", 15_000, Activity::Offline);
                host.activity("a", 45_000, Activity::Awake);
            }
            if mode == "idle" {
                host.ack("a", &m, 1, 10_000, &id, "completed", &opts)
                    .unwrap();
                assert_eq!(last(&host, 10_000)[1]["reason"], "not-recovering");
            }
        }
        assert!(host
            .ack("a", &m, 1, 60_000, &id, "completed", &opts)
            .is_err());
        let s = host.projected("a", &m, 60_000, 1, false).state.unwrap();
        near(s.needs["play"], expected);
        assert!(s.need_usage.is_empty());
    }
}
