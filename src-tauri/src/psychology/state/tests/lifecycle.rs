use super::*;

#[test]
fn replay_twenty_renewals_duplicate_windows_and_read_frequency_preserve_one_draw() {
    fn run(reads: u64) -> Value {
        let m = recipe();
        let mut host = Host::simulation(initial("a", &m, 7, 10), 23);
        let mut e = idle("start", 10);
        e.phase = "start".into();
        e.root_id = Some("root".into());
        assert_eq!(host.check_event(&e, &m, 7, 10, &Value::Null), Ok(true));
        assert_eq!(host.current("a").unwrap().version, 0);
        let result = host.report(&e, &m, 7, 10, &Value::Null).unwrap();
        assert!(host.check_event(&e, &m, 7, 10, &Value::Null).is_err());
        let id = result["decision"]["decisionId"].as_str().unwrap();
        assert!(host.report(&e, &m, 7, 10, &Value::Null).is_err());
        let mut second = e.clone();
        second.source = "house".into();
        second.event_id = "from-another-window".into();
        assert!(host.report(&second, &m, 7, 10, &Value::Null).is_err());
        for t in 0..reads {
            let view = host.projected("a", &m, 11 + t, 7, true);
            assert_eq!(view.version, 1);
            assert_eq!(view.state.unwrap().at, 11 + t);
        }
        assert_eq!(host.current("a").unwrap().at, 10);
        for i in 1..=20 {
            e.phase = "renew".into();
            e.at += 1;
            e.expires += 1;
            let lease = host.report(&e, &m, 7, 10 + i, &Value::Null).unwrap();
            assert_eq!(lease["version"], 1);
            assert_eq!(lease["decision"], Value::Null);
        }
        assert_eq!(host.current("a").unwrap().recent.len(), 1);
        assert_eq!(host.runs["a"].index, 1);
        assert_eq!(host.ack("a", &m, 7, 35, id, "playing", &Value::Null), Ok(2));
        e.phase = "cancel".into();
        host.report(&e, &m, 7, 36, &Value::Null).unwrap();
        assert!(host.report(&e, &m, 7, 36, &Value::Null).is_err());
        assert_eq!(
            host.ack("a", &m, 7, 37, id, "cancelled", &Value::Null),
            Ok(3)
        );
        assert!(host
            .ack("a", &m, 7, 38, id, "completed", &Value::Null)
            .is_err());
        assert_eq!(host.current("a").unwrap().needs["play"], 80.);
        let next = host
            .report(&idle("next", 400), &m, 7, 400, &Value::Null)
            .unwrap();
        assert_eq!(next["decision"]["randomIndex"], 1);
        json!([result, next, host.current("a")])
    }
    assert_eq!(run(0), run(100));
}

#[test]
fn invalid_events_never_create_owner_state_and_queue_fails_closed() {
    let m = recipe();
    let mut host = Host::default();
    let e = idle("e", 100);
    for option in [
        json!({"owner":"b"}),
        json!({"permitted":false}),
        json!({"expectedVersion":1}),
        json!({"expectedRole":"observer"}),
    ] {
        assert!(host.report(&e, &m, 7, 100, &option).is_err());
    }
    for time in [99, 3100] {
        assert!(host.report(&e, &m, 7, time, &Value::Null).is_err())
    }
    for bad in [
        MindEvent {
            member: Some(1),
            ..e.clone()
        },
        MindEvent {
            revision: Some(8),
            ..e.clone()
        },
        MindEvent {
            sequence: Some(4),
            ..e.clone()
        },
        MindEvent {
            role: Some("invalid".into()),
            ..e.clone()
        },
        MindEvent {
            phase: "renew".into(),
            ..e.clone()
        },
        MindEvent {
            source: "window".into(),
            ..e.clone()
        },
        MindEvent {
            session_id: Some("invalid/..".into()),
            ..e.clone()
        },
    ] {
        assert!(host.report(&bad, &m, 7, 100, &Value::Null).is_err())
    }
    assert!(host.current("a").is_none());
    for i in 0..128 {
        host.report(
            &idle(&format!("e{i}"), 100),
            &m,
            7,
            100,
            &json!({"chance":0}),
        )
        .unwrap();
    }
    assert_eq!(
        host.report(&idle("overflow", 100), &m, 7, 100, &Value::Null)
            .unwrap_err(),
        "overflow"
    );
    assert_eq!(host.current("a").unwrap().version, 128);
    assert_eq!(host.runs["a"].index, 0);
    assert!(host
        .report(&idle("later", 60_100), &m, 7, 60_100, &Value::Null)
        .is_ok());
}

#[test]
fn actual_playback_and_only_confirmed_completion_can_spend_once() {
    let m = recipe();
    let mut host = Host::default();
    let opts = json!({"visualRevision":4,"catalogRevision":8,"role":"responder","sessionId":"s","durationMs":100,
        "actual":{"sourceId":"builtin","actionId":"core:playing"}});
    let mut e = idle("play", 10);
    e.role = Some("responder".into());
    e.session_id = Some("s".into());
    let result = host.report(&e, &m, 2, 10, &opts).unwrap();
    let id = result["decision"]["decisionId"].as_str().unwrap();
    for (key, value) in [
        ("role", json!("initiator")),
        (
            "actual",
            json!({"sourceId":"builtin","actionId":"core:idle"}),
        ),
        ("visualRevision", json!(5)),
        ("catalogRevision", json!(7)),
        ("sessionId", json!("different")),
    ] {
        let mut bad = opts.clone();
        bad[key] = value;
        assert!(host.ack("a", &m, 2, 10, id, "playing", &bad).is_err());
    }
    for (owner, revision, at, stage) in [
        ("b", 2, 10, "playing"),
        ("a", 1, 10, "playing"),
        ("a", 2, 3010, "playing"),
        ("a", 2, 9, "playing"),
        ("a", 2, 10, "completed"),
    ] {
        assert!(host.ack(owner, &m, revision, at, id, stage, &opts).is_err());
    }
    assert!(host.current("a").unwrap().history.is_empty());
    assert_eq!(host.ack("a", &m, 2, 30, id, "playing", &opts), Ok(2));
    assert!(host.ack("a", &m, 2, 31, id, "playing", &opts).is_err());
    assert_eq!(host.current("a").unwrap().history[0].until, 230);
    let blocked = host.report(&idle("blocked", 40), &m, 2, 40, &opts).unwrap();
    assert_eq!(blocked["decision"]["excluded"][0]["reason"], "cooldown");
    assert_eq!(host.ack("a", &m, 2, 50, id, "completed", &opts), Ok(4));
    for _ in 0..100 {
        assert!(host.ack("a", &m, 2, 50, id, "completed", &opts).is_err());
    }
    let s = host.current("a").unwrap();
    assert_eq!(s.needs["play"], 60.);
    assert_eq!(s.need_usage[0].count, 1);
    let mut again = idle("again", 300);
    again.role = e.role;
    again.session_id = e.session_id;
    let d = host.report(&again, &m, 2, 300, &opts).unwrap();
    let id = d["decision"]["decisionId"].as_str().unwrap();
    host.ack("a", &m, 2, 300, id, "playing", &opts).unwrap();
    host.ack("a", &m, 2, 301, id, "completed", &opts).unwrap();
    assert_eq!(host.current("a").unwrap().needs["play"], 60.);
}

#[test]
fn cancellation_expiry_disable_and_visual_switch_do_not_grant_success() {
    for mode in [
        "cancel", "expired", "revoke", "switch", "disable", "delete", "offline",
    ] {
        let mut host = Host::default();
        let m = recipe();
        let d = host.report(&idle("e", 0), &m, 2, 0, &Value::Null).unwrap();
        let id = d["decision"]["decisionId"].as_str().unwrap();
        if mode == "cancel" {
            host.ack("a", &m, 2, 1, id, "cancelled", &Value::Null)
                .unwrap();
            assert!(host.current("a").unwrap().history.is_empty());
        } else {
            host.ack("a", &m, 2, 1, id, "playing", &json!({"durationMs":3}))
                .unwrap();
            match mode {
                "revoke" => {
                    host.ack("a", &m, 2, 2, id, "completed", &json!({"permitted":false}))
                        .unwrap();
                }
                "switch" => host.invalidate("a", 2),
                "disable" => {
                    host.configure(
                        "a",
                        &Snapshot {
                            enabled: true,
                            ..Default::default()
                        },
                        &Snapshot::default(),
                        2,
                    );
                }
                "delete" => host.retain(&BTreeSet::new(), 2),
                "offline" => host.activity("a", 2, Activity::Offline),
                _ => {}
            }
        }
        let at = if mode == "expired" { 4 } else { 3 };
        assert!(host
            .ack("a", &m, 2, at, id, "completed", &Value::Null)
            .is_err());
        if let Some(s) = host.current("a") {
            near(s.needs["play"], 80.)
        }
    }
}

#[test]
fn rest_needs_follow_only_actual_waking_and_sleeping_intervals() {
    const MIN: u64 = 60_000;
    let m = json!({"needs":{
        "rest":{"initial":20,"perMinute":2,"recoveryPerMinute":4,"intents":["rest"],"enter":70,"exit":35},
        "social":{"perMinute":1},"attention":{"perMinute":1},"food":{"enabled":false}},
        "traits":{"extraversion":100,"attachment":0}});
    let s = initial("a", &m, 1, 0);
    assert_eq!(
        next_threshold_ms(&s, &m, "rest", Activity::Awake),
        Some(25 * MIN)
    );
    let full = project(&s, &m, 25 * MIN, Activity::Awake);
    let mut sliced = s.clone();
    for i in 1..=25 {
        sliced = project(&sliced, &m, i * MIN, Activity::Awake)
    }
    assert_eq!(full.needs, sliced.needs);
    assert_eq!(full.urgent, vec!["rest"]);
    near(full.needs["rest"], 70.);
    near(full.needs["attention"], 12.5);
    near(full.needs["social"], 37.5);
    assert!(!full.needs.contains_key("food"));
    let mut host = Host::simulation(s, 8);
    host.activity("a", 25 * MIN, Activity::Sleep);
    host.activity("a", 29 * MIN, Activity::Awake);
    host.activity("a", 30 * MIN, Activity::Offline);
    assert!(host
        .report(&idle("ignored", 31 * MIN), &m, 1, 31 * MIN, &Value::Null)
        .is_err());
    host.activity("a", 2 * 1440 * MIN, Activity::Awake);
    let now = (2 * 1440 + 1) * MIN;
    host.report(&idle("resume", now), &m, 1, now, &Value::Null)
        .unwrap();
    let s = host.current("a").unwrap();
    near(s.needs["rest"], 58.);
    assert_eq!(s.urgent, vec!["rest"]);
    assert_eq!(project(s, &m, 0, Activity::Awake).at, now);
    assert!(host
        .report(&idle("rollback", 0), &m, 1, 0, &Value::Null)
        .is_err());
}

#[test]
fn live_and_sandbox_use_identical_seeded_decisions_and_settlement() {
    let m = recipe();
    let seed = 73;
    let mut live = Host::default();
    let mut sandbox = Host::simulation(initial("a", &m, 1, 0), seed);
    let context = json!({"seedRandom":trial_draw(seed,0)});
    let event = idle("test", 0);
    let result = live.report(&event, &m, 1, 0, &context).unwrap();
    assert_eq!(
        result,
        sandbox.report(&event, &m, 1, 0, &Value::Null).unwrap()
    );
    let id = result["decision"]["decisionId"].as_str().unwrap();
    for stage in ["playing", "completed"] {
        for host in [&mut live, &mut sandbox] {
            host.ack("a", &m, 1, 5, id, stage, &Value::Null).unwrap();
        }
        assert_eq!(json!(live.current("a")), json!(sandbox.current("a")));
    }
    let snapshot = json!({"traits":{"courage":5},"needs":{"play":0},"history":[],"owner":"b"});
    assert!(live.restore_numeric("a", &m, &snapshot).is_err());
    sandbox.restore_numeric("a", &m, &snapshot).unwrap();
    let s = sandbox.current("a").unwrap();
    assert_eq!(s.history.len(), 1);
    assert_eq!(s.owner, "a");
    let feedback = s.feedback();
    assert_eq!(feedback.as_object().unwrap().len(), 4);
    assert_eq!(feedback["traits"]["courage"], 5.);
    assert!(feedback.get("history").is_none());
    assert_eq!(live.current("a").unwrap().traits["courage"], 50.);
}

#[test]
fn voice_receipts_are_private_scoped_and_do_not_repeat_or_change_settlement() {
    fn report(reason: &str) -> VoiceReport {
        serde_json::from_value(json!({"reason":reason})).unwrap()
    }
    let m = recipe();
    for (tracking, main) in [(true, true), (false, true), (true, false)] {
        let mut host = Host::default();
        let opts = json!({"tracking":tracking,"voiceReceipt":main,"seedRandom":0.1});
        let offer = host.report(&idle("origin", 0), &m, 7, 0, &opts).unwrap();
        let key = offer["decision"]["decisionId"].as_str().unwrap();
        assert!(!host.voice("a", 1, key, report("voice-audio")));
        host.ack("a", &m, 7, 2, key, "playing", &opts).unwrap();
        assert!(!host.voice("b", 3, key, report("voice-system")));
        assert!(!host.voice("a", 3, "other", report("voice-system")));
        assert!(!host.voice("a", 3, key, report("private-line")));
        assert!(!host.voice("a", 3, key, report("voice-failed")));
        for metrics in [json!({"url":1}), json!({"pitch":2}), json!({"fixed":4})] {
            let bad =
                serde_json::from_value(json!({"reason":"voice-http","metrics":metrics})).unwrap();
            assert!(!host.voice("a", 3, key, bad));
        }
        assert!(serde_json::from_value::<VoiceReport>(
            json!({"reason":"voice-audio","text":"line"})
        )
        .is_err());
        let source = serde_json::from_value(
            json!({"reason":"voice-http","metrics":{"speed":1,"unsupported":2}}),
        )
        .unwrap();
        let before = json!(host.current("a"));
        assert_eq!(host.voice("a", 4, key, source), tracking && main);
        assert_eq!(before, json!(host.current("a")));
        assert!(!host.voice("a", 5, key, report("voice-system")));
        host.ack("a", &m, 7, 6, key, "completed", &opts).unwrap();
        let settled = json!(host.current("a"));
        assert_eq!(
            host.voice("a", 7, key, report("voice-cancelled")),
            tracking && main
        );
        assert!(!host.voice("a", 8, key, report("voice-expired")));
        assert_eq!(settled, json!(host.current("a")));
        let rows = json!(host.view("a", 9, 7, true).traces);
        assert!(!rows.to_string().contains(key));
        let voice: Vec<_> = list(&rows)
            .iter()
            .filter(|r| r["reason"].as_str().unwrap().starts_with("voice-"))
            .collect();
        if tracking && main {
            assert_eq!(voice.len(), 2);
            assert_eq!(voice[0]["metrics"]["unsupported"], 2.0);
            assert_eq!(voice[1]["reason"], "voice-cancelled");
            assert!(voice
                .iter()
                .all(|r| r["traceId"] == "origin" && r["before"] == r["after"]));
        } else {
            assert!(voice.is_empty());
        }
    }
}

#[test]
fn closing_a_voice_trace_drops_late_callbacks() {
    let m = recipe();
    let options = json!({"tracking":true,"voiceReceipt":true,"seedRandom":0.1});
    for action in ["clear", "invalidate", "expire", "muted"] {
        let mut host = Host::default();
        let offer = host.report(&idle("origin", 0), &m, 7, 0, &options).unwrap();
        let key = offer["decision"]["decisionId"].as_str().unwrap();
        host.ack("a", &m, 7, 1, key, "playing", &options).unwrap();
        let mut now = 3;
        match action {
            "clear" => host.clear_traces("a"),
            "invalidate" => host.invalidate("a", 2),
            "expire" => now = 3_002,
            _ => assert!(host.voice(
                "a",
                2,
                key,
                serde_json::from_value(json!({"reason":"voice-muted"})).unwrap()
            )),
        }
        assert!(!host.voice(
            "a",
            now,
            key,
            serde_json::from_value(json!({"reason":"voice-openai"})).unwrap()
        ));
    }
}

#[test]
fn live_receipts_distinguish_unplayed_interrupted_paid_and_capped() {
    let mut m = recipe();
    m["expressions"][0]["variants"][0]["allowFallback"] = json!(true);
    let mut host = Host::default();
    let opts = json!({"tracking":true,"seedRandom":0.1,
        "targets":[{"sourceId":"builtin","actionId":"core:playing","actual":{
        "sourceId":"builtin","actionId":"core:happy","lineId":"private-line","clipId":"private-clip"}}]});
    let last = |host: &Host, now| json!(host.view("a", now, 7, true).traces.back().unwrap());
    for (i, reason) in ["not-started", "interrupted", "recovered", "daily-limit"]
        .into_iter()
        .enumerate()
    {
        let at = (i as u64) * 500;
        let name = format!("show-{i}");
        let offer = host.report(&idle(&name, at), &m, 7, at, &opts).unwrap();
        let id = offer["decision"]["decisionId"].as_str().unwrap();
        if i > 0 {
            host.ack("a", &m, 7, at + 1, id, "playing", &opts).unwrap();
            let paint = last(&host, at + 1);
            assert_eq!(paint["traceId"], name);
            let resource = &paint["rows"][0];
            assert_eq!(resource["requested"]["actionId"], "core:playing");
            assert_eq!(resource["actual"]["actionId"], "core:happy");
            assert_eq!(resource["metrics"]["fallback"], 1.0);
            assert!(!paint.to_string().contains("private"));
        }
        let stage = if i < 2 { "cancelled" } else { "completed" };
        host.ack("a", &m, 7, at + 2, id, stage, &opts).unwrap();
        let receipt = last(&host, at + 2);
        assert_eq!(receipt["traceId"], name);
        assert_eq!(receipt["reason"], stage);
        let rows = list(&receipt["rows"]);
        assert_eq!(rows.last().unwrap()["reason"], reason);
        assert_eq!(rows[0].get("actual").is_some(), i > 0);
        assert_eq!(rows.len(), if i < 2 { 1 } else { 2 });
        if i >= 2 {
            assert_eq!(rows[1]["id"], "needs.play");
            assert_eq!(
                rows[1]["metrics"]["delta"],
                if i == 2 { -20.0 } else { 0.0 }
            );
        }
        assert_eq!(
            host.current("a").unwrap().needs["play"],
            if i < 2 { 80.0 } else { 60.0 }
        );
        assert!(host
            .ack("a", &m, 7, at + 3, id, "completed", &opts)
            .is_err());
        assert_eq!(receipt, last(&host, at + 3));
    }
}

#[test]
fn growth_revocation_splits_the_clock_without_resetting_receipts_or_sources() {
    let mut base = recipe();
    base["traits"] = json!({"extraversion":50});
    base["needs"]["social"] = json!({"initial":0,"perMinute":1});
    base["intents"][0]["cooldownMs"] = json!(30_000);
    let profile = Snapshot {
        revision: 1,
        enabled: true,
        module: Some(base.clone()),
        local: json!({"growth":"enabled"}),
        ..Default::default()
    };
    let offsets = json!({"extraversion":15});
    let grown = resolve(&profile, &offsets);
    let m = &grown["module"];
    let mut host = Host::default();
    let result = host
        .report(
            &idle("first", 0),
            m,
            1,
            0,
            &json!({"chance":1,"seedRandom":0}),
        )
        .unwrap();
    let ticket = result["decision"]["decisionId"].as_str().unwrap();
    host.ack("a", m, 1, 0, ticket, "playing", &Value::Null)
        .unwrap();
    host.ack("a", m, 1, 0, ticket, "completed", &Value::Null)
        .unwrap();
    let index = host.runs["a"].index;
    let before = host.projected("a", m, 10_000, 1, false).state.unwrap();
    assert_eq!(before.traits["extraversion"], 65.);
    assert!(host.refresh_traits("a", &profile, &Value::Null, 10_000));
    let now = host.current("a").unwrap();
    assert_eq!(now.traits["extraversion"], 50.);
    assert_eq!(now.needs, before.needs);
    assert_eq!(now.emotion, before.emotion);
    assert_eq!(now.history, before.history);
    assert_eq!(now.version, before.version + 1);
    assert_eq!(now.sequence, before.sequence);
    assert_eq!(host.runs["a"].index, index);
    assert!(!host.refresh_traits("a", &profile, &Value::Null, 11_000));
    assert!(host
        .report(&idle("first", 10_000), &base, 1, 10_000, &Value::Null)
        .is_err());
    assert!(host
        .ack("a", &base, 1, 10_000, ticket, "completed", &Value::Null)
        .is_err());
    for _ in 0..100 {
        let read = host.projected("a", &base, 610_000, 1, false).state.unwrap();
        near(read.needs["social"], 1.15 / 6. + 10.);
        assert_eq!(host.need_readings(&read, &base)["social"]["perMinute"], 1.);
    }
    assert_eq!(host.current("a").unwrap().at, 10_000);
    host.report(&idle("next", 610_000), &base, 1, 610_000, &Value::Null)
        .unwrap();
    near(host.current("a").unwrap().needs["social"], 1.15 / 6. + 10.);
}

#[test]
fn growth_changes_obey_revisions_offline_time_and_simulation_isolation() {
    let mut m = recipe();
    m["needs"]["social"] = json!({"perMinute":1});
    let mut profile = Snapshot {
        revision: 1,
        enabled: true,
        module: Some(m.clone()),
        local: json!({"growth":"enabled"}),
        ..Default::default()
    };
    let mut host = Host::default();
    let offsets = json!({"extraversion":15});
    assert!(!host.refresh_traits("a", &profile, &offsets, 0));
    let d = host
        .report(&idle("start", 0), &m, 1, 0, &Value::Null)
        .unwrap();
    let ticket = d["decision"]["decisionId"].as_str().unwrap();
    assert!(host.refresh_traits("a", &profile, &offsets, 0));
    assert!(host
        .ack("a", &m, 1, 1, ticket, "playing", &Value::Null)
        .is_err());
    host.activity("a", 60_000, Activity::Offline);
    assert!(host.refresh_traits("a", &profile, &Value::Null, 120_000));
    assert!(!host.refresh_traits("a", &profile, &offsets, 110_000));
    profile.revision = 2;
    assert!(!host.refresh_traits("a", &profile, &offsets, 180_000));
    assert!(host
        .report(&idle("paused", 180_000), &m, 1, 180_000, &Value::Null)
        .is_err());
    host.activity("a", 180_000, Activity::Awake);
    let s = host.projected("a", &m, 240_000, 1, false).state.unwrap();
    near(s.needs["social"], 2.15);
    assert_eq!(s.traits["extraversion"], 50.);
    let mut lab = Host::simulation(initial("a", &m, 2, 0), 42);
    assert!(lab.initialized_owners().is_empty());
    assert!(!lab.refresh_traits("a", &profile, &offsets, 5));
}
