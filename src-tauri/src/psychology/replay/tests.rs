use super::*;

fn slow() -> Value {
    serde_json::from_str(include_str!(
        "../../../../schemas/psychology/slow-warmup.json"
    ))
    .unwrap()
}

fn step(kind: &str, ms: u64) -> Value {
    json!({"kind":kind,"who":"A","peer":"B","waitMs":ms,"outcome":"complete"})
}
fn request(steps: Vec<Value>) -> Value {
    json!({"config":slow(),"until":steps.len(),"script":{"size":3,"version":2,"revision":1,
        "catalogRevision":builtin().revision,"seed":42,"initial":{},"steps":steps}})
}
fn play(input: &Value) -> Value {
    run(input.clone(), || false).unwrap()
}

fn close(v: &Value, expected: f64) {
    let actual = v
        .as_f64()
        .unwrap_or_else(|| panic!("expected {expected}, got {v}"));
    assert!((actual - expected).abs() < 1e-8, "{actual} vs {expected}");
}

// Replay one prefix at a time. The final frame, including source debits,
// mood and rejections, must match the page computed by the full timeline.
fn checked_pages(mut input: Value, cursors: impl IntoIterator<Item = usize>) -> Value {
    let pages = play(&input)["pages"].take();
    for cursor in cursors {
        input["single"] = json!(true);
        input["until"] = json!(cursor);
        assert_eq!(play(&input)["pages"][0], pages[cursor], "cursor {cursor}");
    }
    pages
}

fn fear_rules(input: &mut Value, amount: i32) {
    input["config"]["appraisal"] = json!([
        {"id":"a","on":"social.threat.started","effects":[{"field":"emotion.fear","delta":80}]},
        {"id":"c","on":"social.ball.near","effects":[{"field":"emotion.fear","delta":50}]},
        {"id":"soothe","on":"touch.soothe.confirmed","effects":[{"field":"emotion.fear","delta":-amount}]}
    ]);
}

#[test]
fn saturation_golden_vectors_match_every_step_and_both_orders() {
    for (amount, delay, after) in [(80, 0, 50.), (40, 0, 90.), (80, 15_000, 25.)] {
        for reverse in [true, false] {
            let mut input = request(vec![
                step("social.threat.started", 0),
                step("social.ball.near", 0),
                step("sim.wait", delay),
                step("touch.soothe.confirmed", 0),
            ]);
            fear_rules(&mut input, amount);
            let steps = input["script"]["steps"].as_array_mut().unwrap();
            for s in steps.iter_mut() {
                s["who"] = json!("B");
                s["peer"] = json!("A");
            }
            steps[1]["peer"] = json!("C");
            steps[3]["targeted"] = json!(true);
            if reverse {
                steps.swap(0, 1)
            }
            let pages = checked_pages(input, 1..=4);
            close(
                &pages[2]["left"]["cast"]["B"]["state"]["emotion"]["fear"],
                100.,
            );
            close(
                &pages[if reverse { 1 } else { 2 }]["left"]["frame"]["detail"]["trace"]["changes"]
                    [0]["remaining"],
                50.,
            );
            close(
                &pages[3]["left"]["cast"]["B"]["state"]["emotion"]["fear"],
                if delay == 0 { 100. } else { 65. },
            );
            close(
                &pages[4]["left"]["cast"]["B"]["state"]["emotion"]["fear"],
                after,
            );
        }
    }
}

#[test]
fn signed_fear_cannot_be_spent_by_a_misdirected_soothe() {
    let mut input = request(vec![
        step("social.threat.started", 0),
        step("social.ball.near", 0),
        step("touch.soothe.confirmed", 0),
        step("touch.soothe.confirmed", 0),
        step("sim.wait", 15_000),
        step("sim.wait", 15_000),
    ]);
    fear_rules(&mut input, 80);
    input["config"]["response"]["fear"]["baseline"] = json!(40);
    input["config"]["appraisal"][1]["effects"][0]["delta"] = json!(-70);
    let steps = &mut input["script"]["steps"];
    steps[1]["peer"] = json!("C");
    steps[2]["peer"] = json!("C");
    steps[2]["targeted"] = json!(true);
    steps[3]["targeted"] = json!(true);
    let pages = checked_pages(input, 1..=6);
    for (cursor, value) in [40., 100., 50., 50., 0., 5., 22.5].into_iter().enumerate() {
        close(
            &pages[cursor]["left"]["cast"]["A"]["state"]["emotion"]["fear"],
            value,
        );
    }
    let missed = &pages[3]["left"]["frame"]["detail"]["trace"]["changes"][0];
    assert_eq!(missed["limited"], "no-source");
    close(&missed["remaining"], -70.);
    close(&missed["applied"], 0.);
}

#[test]
fn half_lives_and_expired_peer_do_not_debit_the_fresh_peer() {
    let mut input = request(vec![
        step("social.threat.started", 0),
        step("sim.wait", 15_000),
        step("sim.wait", 15_000),
        step("social.ball.near", 600_000),
        step("touch.soothe.confirmed", 0),
    ]);
    fear_rules(&mut input, 80);
    input["script"]["steps"][3]["peer"] = json!("C");
    input["script"]["steps"][4]["targeted"] = json!(true);
    let pages = checked_pages(input, 1..=5);
    for (cursor, value) in [0., 80., 40., 20., 50., 50.].into_iter().enumerate() {
        close(
            &pages[cursor]["left"]["cast"]["A"]["state"]["emotion"]["fear"],
            value,
        );
    }
    assert_eq!(
        pages[5]["left"]["frame"]["detail"]["trace"]["changes"][0]["limited"],
        "no-source"
    );
}

#[test]
fn session_slots_reject_the_33rd_source_then_accept_after_decay() {
    // Each shake creates its own synthetic lift session. Space them past
    // the repeat discount without waiting long enough to lose a source.
    let mut steps = vec![step("lift.shake.confirmed", 2_000); 33];
    steps.push(step("lift.shake.confirmed", 600_000));
    let mut input = feedback(steps);
    input["script"]["size"] = json!(1);
    input["config"]["appraisal"][0]["effects"] = json!([{"field":"emotion.fear","delta":1}]);
    let pages = checked_pages(input, [1, 32, 33, 34]);
    let change = |i: usize| &pages[i]["left"]["frame"]["detail"]["trace"]["changes"][0];
    close(&change(32)["applied"], 1.);
    assert_eq!(change(33)["limited"], "source-limit");
    close(&change(33)["applied"], 0.);
    close(&change(34)["applied"], 1.);
    close(&change(34)["after"], 1.);
}

#[test]
fn slow_warmup_matches_native_host_and_cursor_seeks() {
    let mut input = request(vec![
        step("lift.shake.confirmed", 0),
        step("pet.idle", 0),
        step("pet.idle", 30_000),
    ]);
    input["contrast"] = json!({"field":"courage","value":90});
    let both = play(&input);
    assert_eq!(both, play(&input));
    assert_eq!(both["difference"], 0);
    let pages = &both["pages"];
    close(
        &pages[1]["left"]["cast"]["A"]["state"]["emotion"]["fear"],
        50.7,
    );
    close(
        &pages[1]["right"]["cast"]["A"]["state"]["emotion"]["fear"],
        23.4,
    );
    close(
        &pages[3]["left"]["cast"]["A"]["state"]["emotion"]["fear"],
        12.675,
    );
    let mut live = Host::default();
    let snapshot = Snapshot {
        module: Some(slow()),
        enabled: true,
        ..Default::default()
    };
    let module = &resolve(&snapshot, &Value::Null)["module"];
    for i in 1..=3 {
        let now = if i < 3 { 0 } else { 30_000 };
        let event = MindEvent::new(
            "A",
            if i == 1 {
                "lift.shake.confirmed"
            } else {
                "pet.idle"
            },
            &format!("trial-{i}"),
            now,
        );
        let mut context = options(None, None);
        context["seedRandom"] = json!(super::super::state::trial_draw(
            42,
            (i as u64).saturating_sub(2)
        ));
        let result = live.report(&event, module, 1, now, &context).unwrap();
        let detail = &pages[i]["left"]["frame"]["detail"];
        for key in ["candidates", "chosen", "reason", "chance", "quiet", "draw"] {
            assert_eq!(result["decision"][key], detail["decision"][key]);
        }
        if i > 1 {
            assert_eq!(
                detail["decision"]["draw"],
                pages[i]["right"]["frame"]["detail"]["decision"]["draw"]
            );
            let probability = detail["decision"]["candidates"][0]["conditional"]
                .as_f64()
                .unwrap();
            assert!((probability - if i == 2 { 0.7392 } else { 0.2245 }).abs() < 0.0001);
        }
        if !result["decision"]["chosen"].is_null() {
            execute(&mut live, module, 1, "A", now, &result["decision"], false).unwrap();
        }
        input["until"] = json!(i);
        input["single"] = json!(true);
        input.as_object_mut().unwrap().remove("contrast");
        assert_eq!(play(&input)["pages"][0]["left"], pages[i]["left"]);
    }
    input["single"] = json!(false);
    input["contrast"] = json!({"field":"halfLifeMs","value":5000});
    assert_eq!(play(&input)["difference"], 2);
}

#[test]
fn touch_round_missing_media_work_and_relay_cancellation() {
    let mut steps = vec![step("touch.poke.confirmed", 500); 7];
    steps.push(step("touch.soothe.confirmed", 500));
    let mut missing = step("pet.idle", 50);
    missing["outcome"] = json!("missing");
    steps.push(missing);
    let mut work = step("pet.idle", 10);
    work["outcome"] = json!("work-takeover");
    steps.push(work);
    steps.push(step("social.relay.completed", 200));
    let mut cancelled = step("social.relay.completed", 800);
    cancelled["who"] = json!("C");
    cancelled["outcome"] = json!("interrupt");
    steps.push(cancelled);
    let mut input = request(steps);
    input["config"]["behavior"] =
        json!({"chance":1,"patience":7,"anger":0.85,"cling":0.35,"comfort":1});
    let out = play(&input);
    let page = |i: usize| &out["pages"][i]["left"];
    assert_eq!(page(6)["frame"]["touch"]["locked"], false);
    assert_eq!(page(7)["frame"]["touch"]["locked"], true);
    assert_eq!(page(7)["frame"]["touch"]["count"], 7);
    close(&page(7)["frame"]["touch"]["anger"], 0.85);
    assert_eq!(page(8)["frame"]["touch"]["mood"], "soothed");
    assert_eq!(page(9)["frame"]["status"], "empty");
    assert_eq!(page(10)["frame"]["status"], "work-takeover");
    assert_eq!(page(12)["frame"]["status"], "interrupt");
    close(&page(12)["cast"]["A"]["trust"]["B"], 2.);
    close(&page(12)["cast"]["B"]["trust"]["A"], 1.);
    assert_eq!(page(12)["cast"]["C"]["trust"], json!({}));
}

#[test]
fn day_and_partner_evidence_uses_the_shared_settlement_rules() {
    let mut steps = Vec::new();
    for i in 0..5 {
        let mut s = step(
            "social.cooperation.completed",
            if i == 0 {
                0
            } else if i % 2 == 0 {
                DAY
            } else {
                60_000
            },
        );
        if i % 2 == 1 {
            s["peer"] = json!("C")
        }
        steps.push(s);
    }
    let mut input = request(steps);
    input["config"]["development"] = json!([{"id":"cooperation","on":"social.cooperation.completed","trait":"extraversion",
        "minSessions":5,"minDays":3,"minPartners":2,"step":1,"limit":15,"halfLifeMs":10*DAY}]);
    input["contrast"] = json!({"field":"growth","value":0});
    let result = play(&input);
    assert_eq!(result["difference"], 4);
    let page = &result["pages"][5];
    close(
        &page["left"]["cast"]["A"]["state"]["traits"]["extraversion"],
        51.,
    );
    close(
        &page["right"]["cast"]["A"]["state"]["traits"]["extraversion"],
        50.,
    );
    assert_eq!(
        page["left"]["cast"]["B"]["development"]["offsets"],
        json!({})
    );
    assert_eq!(
        page["left"]["cast"]["C"]["development"]["offsets"],
        json!({})
    );
}

#[test]
fn witness_uses_the_guests_trust_for_the_helper() {
    let mut input = request(vec![step("social.retreat.completed", 0)]);
    let example: Value =
        serde_json::from_str(include_str!("../../../../schemas/psychology/comfort.json")).unwrap();
    input["config"]["social"] = example["social"].clone();
    input["script"]["initial"] = json!({"A":{"comfort":true,"trust":{"C":75}},"C":{"comfort":true,"friendliness":80,"trust":{"A":10}}});
    input["contrast"] = json!({"field":"trust","value":0});
    let result = play(&input);
    assert_eq!(
        result["pages"][1]["left"]["frame"]["observation"]["reason"],
        "eligible"
    );
    assert_eq!(
        result["pages"][1]["right"]["frame"]["observation"]["reason"],
        "refused"
    );
    for actor in ["A", "C"] {
        let mut changed = input.clone();
        changed["script"]["initial"][actor]["comfort"] = json!(false);
        assert_eq!(
            play(&changed)["pages"][1]["left"]["frame"]["observation"],
            json!({"reason":"program-disabled"})
        );
        changed["script"]["initial"][actor]
            .as_object_mut()
            .unwrap()
            .remove("comfort");
        assert_eq!(
            play(&changed)["pages"][1]["left"]["frame"]["observation"],
            json!({"reason":"program-unbound"})
        );
    }
}

#[test]
fn hundred_samples_cancel_and_preserve_a_separate_host() {
    use std::cell::Cell;
    let mut live = Host::default();
    live.report(
        &MindEvent::new("A", "pet.head", "live", 0),
        &slow(),
        1,
        0,
        &Value::Null,
    )
    .unwrap();
    let before = json!(live.view("A", 0, 1, true));
    let mut input = request(vec![]);
    input["config"]["intents"][0]["fixedWeight"] = json!(0);
    input["config"]["behavior"] = json!({"chance":1});
    for continuous in [false, true] {
        input["batch"] = json!({"actor":"A","total":100,"continuous":continuous});
        let checks = Cell::new(0);
        let result = run(input.clone(), || {
            checks.set(checks.get() + 1);
            checks.get() == 20
        });
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert_eq!(checks.get(), 20);
        let start = std::time::Instant::now();
        let reply = play(&input);
        eprintln!(
            "100 trials continuous={continuous}, {:?}, JSON bytes in/out {}/{}",
            start.elapsed(),
            input.to_string().len(),
            reply.to_string().len()
        );
        assert_eq!(
            reply["stats"]["counts"],
            json!({"total":100,"eligible":100,"quiet":0,"selected":100,"started":100,"completed":100,"interrupted":0})
        );
        assert_eq!(reply["stats"]["rows"][0][0], "play");
        assert_eq!(reply["stats"]["rows"].as_array().unwrap().len(), 1);
        assert_eq!(reply, play(&input));
        assert_eq!(before, json!(live.view("A", 0, 1, true)));
    }
}
#[test]
fn rejects_invalid_and_private_fields_and_limits_worker_admission() {
    let a = Job::reserve("a".into()).unwrap();
    let b = Job::reserve("b".into()).unwrap();
    assert!(Job::reserve("a".into()).is_err());
    assert!(Job::reserve("c".into()).is_err());
    cancel("a");
    assert_eq!(a.run(request(vec![])).unwrap_err(), CANCELLED);
    assert!(Job::reserve("a".into()).is_ok());
    drop(b);
    // Repeated open/close cycles must reclaim permits, even when a batch
    // is cancelled while the native pool is still handing it to a worker.
    let mut batch = request(vec![]);
    batch["batch"] = json!({"actor":"A","total":100,"continuous":true});
    for _ in 0..100 {
        let job = Job::reserve("rapid-edit".into()).unwrap();
        cancel("rapid-edit");
        assert_eq!(job.run(batch.clone()).unwrap_err(), CANCELLED);
    }
    assert!(ACTIVE.lock().unwrap().is_empty());
    cancel_running_batches(batch);
    let mut input = request(vec![]);
    input["copy"] = json!({"owner":"private"});
    assert!(run(input, || false).is_err());
    let mut input = request(vec![]);
    input["script"]["revision"] = json!(2);
    assert!(run(input, || false).is_err());
    assert!(run(request(vec![step("pet.idle", 0); 65]), || false).is_err());
}

// Keep this in the admission test so tests sharing ACTIVE cannot race.
// Handshake after several completed samples, without relying on sleeps or
// scheduling speed. Cancellation goes through the same ID lookup as desktop.
fn cancel_running_batches(mut batch: Value) {
    use std::{cell::Cell, sync::mpsc::sync_channel, time::Duration};
    let (entered, running) = sync_channel(0);
    let (resume, resumed) = sync_channel(0);
    let timeout = Duration::from_secs(10);
    let worker = std::thread::spawn(move || {
        for i in 0..100 {
            batch["batch"]["continuous"] = json!(i % 2 == 0);
            let job = Job::reserve("running".into()).unwrap();
            let checks = Cell::new(0);
            let result = job.run_with_checkpoint(batch.clone(), || {
                checks.set(checks.get() + 1);
                if checks.get() == 6 {
                    entered.send(i).unwrap();
                    resumed.recv_timeout(timeout).unwrap();
                }
            });
            assert_eq!(result.unwrap_err(), CANCELLED);
            assert_eq!(checks.get(), 6);
        }
    });
    for i in 0..100 {
        assert_eq!(running.recv_timeout(timeout).unwrap(), i);
        assert!(Job::reserve("running".into()).is_err());
        cancel("running");
        resume.send(()).unwrap();
    }
    worker.join().unwrap();
    assert!(ACTIVE.lock().unwrap().is_empty());
}

#[test]
fn portable_social_recipes_retain_origins_and_observer_decay() {
    let recipe: Value = serde_json::from_str(include_str!(
        "../../../../docs/psychology-social/comfort.json"
    ))
    .unwrap();
    let mut live = Host::simulation(initial("guest", &recipe, 1, 0), 1);
    let feed = |live: &mut Host, kind: &str, session: &str, subject: &str, at: u64| {
        let mut e = MindEvent::new("guest", kind, &format!("event-{at}"), at);
        e.root_id = Some(session.into());
        e.session_id = Some(session.into());
        e.subject = Some(subject.into());
        e.role = Some("responder".into());
        live.report(&e, &recipe, 1, at, &Value::Null)
    };
    feed(&mut live, "social.threat.started", "warning-1", "a", 0).unwrap();
    feed(&mut live, "social.threat.started", "warning-2", "d", 1).unwrap();
    let first = live.current("guest").unwrap().emotion["fear"];
    feed(&mut live, "social.comfort.completed", "warning-1", "c", 2).unwrap();
    assert!((live.current("guest").unwrap().emotion["fear"] - (first - 25.)).abs() < 0.005);
    assert_eq!(
        feed(&mut live, "social.comfort.completed", "warning-1", "c", 3).unwrap_err(),
        "duplicate"
    );
    assert!((live.current("guest").unwrap().emotion["fear"] - (first - 25.)).abs() < 0.005);
    let mut input = request(vec![
        step("social.watch.started", 0),
        step("sim.wait", 120_000),
    ]);
    input["config"] = serde_json::from_str(include_str!(
        "../../../../docs/psychology-social/watch.json"
    ))
    .unwrap();
    let pages = &play(&input)["pages"];
    close(
        &pages[1]["left"]["cast"]["A"]["state"]["emotion"]["jealousy"],
        14.,
    );
    close(
        &pages[2]["left"]["cast"]["A"]["state"]["emotion"]["jealousy"],
        3.5,
    );
}

#[test]
fn legacy_artwork_touch_samples_use_the_shared_round() {
    let phases = |gesture: &str| {
        play(&json!({"gesture":gesture}))["gesture"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["stage"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(&phases("slow")[5..], ["weary", "weary", "soothed", "idle"]);
    assert_eq!(&phases("rapid")[12..14], ["upset", "upset"]);
}

#[test]
#[ignore = "manual wall-clock sample; no timing threshold in CI"]
fn benchmark_hundred_samples() {
    let mut input = request(vec![]);
    input["script"]["size"] = json!(1);
    input["config"]["intents"][0]["fixedWeight"] = json!(0);
    input["config"]["behavior"] = json!({"chance":1});
    for continuous in [false, true] {
        input["batch"] = json!({"actor":"A","total":100,"continuous":continuous});
        let result = play(&input);
        let mut times = vec![];
        for _ in 0..15 {
            let start = std::time::Instant::now();
            let sample = play(&input);
            times.push(start.elapsed().as_micros());
            assert_eq!(sample, result);
        }
        times.sort_unstable();
        eprintln!(
            "continuous={continuous} JSON bytes in/out {}/{} times (µs) {times:?}",
            input.to_string().len(),
            result.to_string().len()
        );
    }
}

fn feedback(steps: Vec<Value>) -> Value {
    let mut input = request(steps);
    input["config"] = serde_json::from_str(include_str!(
        "../../../../schemas/psychology/slow-warmup-feedback.json"
    ))
    .unwrap();
    input["script"]["fixture"] = json!("slow-warmup-feedback");
    input["script"]["draw"] = json!(0.5);
    input
}

#[test]
fn landing_feedback_uses_the_same_stimulus_then_the_actual_idle_clock() {
    for (rate, interval) in [(1., 90_000), (0.75, 120_000), (1.5, 60_000), (0., 90_000)] {
        let mut input = feedback(vec![
            step("lift.shake.confirmed", 0),
            step("sim.handoff", 2000),
            step("pet.idle", 0),
            step("sim.finish", 1000),
            step("pet.idle", interval - 1),
            step("pet.idle", 1),
        ]);
        if rate == 0. {
            input["local"] = json!({"overrides":{"idleRate":{"mode":"off"}}});
        } else {
            input["config"]["behavior"]["idleRate"] = json!(rate);
        }
        let pages = &play(&input)["pages"];
        let frame = |n: usize| &pages[n]["left"]["frame"];
        let fear = |n: usize| {
            pages[n]["left"]["cast"]["A"]["state"]["emotion"]["fear"]
                .as_f64()
                .unwrap()
        };
        assert_eq!(frame(1)["status"], "feedback-only");
        assert!(frame(1)["detail"]["decision"].get("draw").is_none());
        assert!((fear(1) - 50.7).abs() < 0.0001);
        assert_eq!(frame(2)["status"], "playing");
        let first = &frame(2)["detail"];
        assert_eq!(
            first["trace"]["traceId"],
            frame(1)["detail"]["trace"]["traceId"]
        );
        assert_eq!(first["trace"]["changes"], json!([]));
        assert!((fear(2) - 46.2243).abs() < 0.0001);
        assert_eq!(
            first["decision"]["chosen"]["intentId"],
            "after-shake-observe"
        );
        assert!(
            (first["decision"]["candidates"][0]["conditional"]
                .as_f64()
                .unwrap()
                - 0.6843)
                .abs()
                < 0.0001
        );
        assert_eq!(frame(3)["status"], "feedback-pending");
        assert_eq!(frame(4)["status"], "completed");
        assert_eq!(frame(5)["status"], "idle-wait");
        if rate == 0. {
            assert_eq!(frame(6)["status"], "idle-wait");
            continue;
        }
        let idle = &frame(6)["detail"]["decision"];
        assert_eq!(idle["randomIndex"], 1);
        assert_eq!(idle["chosen"]["intentId"], "play");
        if rate == 1. {
            assert!((fear(6) - 0.6896).abs() < 0.0001);
            assert!(
                (idle["candidates"][0]["conditional"].as_f64().unwrap() - 0.1236).abs() < 0.0001
            );
        }
    }
}

#[test]
fn feedback_is_opt_in_and_consumed_once_even_for_silent_or_stale_tickets() {
    for (next, delay, reason) in [
        ("sim.handoff", 3000, "expired"),
        ("sim.handoff", 6000, "expired"),
        ("sim.handled", 1000, "feedback-handled"),
        ("lift.start", 500, "empty"),
        ("work.started", 500, "empty"),
        ("sim.costume", 500, "costume"),
    ] {
        let input = feedback(vec![
            step("lift.shake.confirmed", 0),
            step(next, delay),
            step("sim.handoff", 0),
            step("sim.finish", 0),
            step("pet.idle", 90_000),
        ]);
        let pages = &play(&input)["pages"];
        let frame = |n: usize| &pages[n]["left"]["frame"];
        assert_eq!(frame(2)["status"], reason);
        assert_eq!(frame(3)["status"], "no-feedback");
        assert_eq!(frame(4)["status"], "no-playback");
        assert_eq!(frame(5)["detail"]["decision"]["randomIndex"], 0);
    }
    let steps = vec![
        step("lift.shake.confirmed", 0),
        step("sim.handoff", 2000),
        step("sim.handoff", 10),
    ];
    let original = request(steps.clone());
    assert_eq!(
        play(&original)["pages"][2]["left"]["frame"]["status"],
        "no-feedback"
    );
    let mut quiet = feedback(steps);
    quiet["config"]["behavior"]["chance"] = json!(0);
    let pages = &play(&quiet)["pages"];
    assert_eq!(pages[2]["left"]["frame"]["status"], "quiet");
    assert_eq!(pages[3]["left"]["frame"]["status"], "no-feedback");
    quiet["script"]["draw"] = json!(1);
    assert!(run(quiet, || false).is_err());
}

#[test]
fn unavailable_and_blocked_candidates_do_not_advance_an_actors_stream() {
    let mut busy = step("pet.idle", 0);
    busy["outcome"] = json!("busy");
    let mut missing = step("pet.idle", 0);
    missing["outcome"] = json!("missing");
    let mut input = request(vec![busy, missing, step("pet.idle", 10)]);
    let only = request(vec![step("pet.idle", 10)]);
    let pages = &play(&input)["pages"];
    let last = &pages[3]["left"]["frame"]["detail"]["decision"];
    assert_eq!(last["randomIndex"], 0);
    assert_eq!(
        last["draw"],
        play(&only)["pages"][1]["left"]["frame"]["detail"]["decision"]["draw"]
    );
    input["config"]["dependencies"][0]["actions"][0] = json!("core:unknown");
    input["config"]["expressions"][0]["variants"][0]["actionId"] = json!("core:unknown");
    let pages = &play(&input)["pages"];
    assert!(pages[3]["left"]["frame"]["detail"]["decision"]["excluded"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["reason"] == "unavailable"));
}

#[test]
fn need_readings_match_in_single_step_and_timeline_results() {
    let mut input = request(vec![step("sim.wait", 25 * 60_000)]);
    let without = play(&input);
    assert_eq!(
        without["pages"][0]["left"]["cast"]["A"]["state"]["needReadings"],
        json!({})
    );
    input["config"]["needs"] = json!({"rest":{"initial":20,"perMinute":2,"enter":70,"exit":32}});
    let pages = checked_pages(input, [1]);
    let rest = |i: usize| &pages[i]["left"]["cast"]["A"]["state"]["needReadings"]["rest"];
    assert_eq!(rest(0)["etaMs"], 1_500_000);
    assert_eq!(rest(1)["edge"], "exit");
    assert_eq!(rest(1)["threshold"], 32.);
    assert!(rest(1)["etaMs"].is_null());
}

#[test]
fn role_capabilities_are_validated_and_shared_by_steps_and_samples() {
    let mut second = step("pet.idle", 0);
    second["who"] = json!("B");
    let mut input = request(vec![step("pet.idle", 0), second]);
    input["script"]["initial"] = json!({"A":{"actions":[]},"B":{"actions":["core:thinking"]}});
    let pages = checked_pages(input.clone(), [1, 2]);
    assert_eq!(pages[1]["left"]["frame"]["status"], "empty");
    let candidates = &pages[2]["left"]["frame"]["detail"]["decision"]["candidates"];
    assert_eq!(candidates.as_array().unwrap().len(), 1);
    input["batch"] = json!({"actor":"A","total":100,"continuous":false});
    let result = play(&input);
    assert_eq!(result["stats"]["counts"]["eligible"], 0);
    for actions in [
        json!(["core:unknown"]),
        json!(["duet:give"]),
        json!(["core:idle", "core:idle"]),
    ] {
        input["script"]["initial"]["A"]["actions"] = actions;
        assert!(run(input.clone(), || false).is_err());
    }
}

#[test]
fn timed_awake_recovery_matches_seeking_and_stops_at_the_last_frame() {
    for (outcome, status) in [("complete", "completed"), ("interrupt", "cancelled")] {
        let mut stop = step("sim.finish", 15_000);
        stop["outcome"] = json!(outcome);
        let mut input = feedback(vec![
            step("lift.shake.confirmed", 0),
            step("sim.handoff", 2000),
            step("sim.wait", 15_000),
            stop,
            step("sim.wait", 15_000),
        ]);
        input["config"]["needs"] = json!({"attention":{"initial":80,"intents":["after-shake-observe"],
            "recoveryPerMinute":4,"recovery":50}});
        let pages = checked_pages(input, 2..=5);
        let state = |n: usize| &pages[n]["left"]["cast"]["A"]["state"];
        assert_eq!(pages[2]["left"]["frame"]["status"], "playing");
        assert_eq!(state(2)["needReadings"]["attention"]["perMinute"], -4.);
        close(&state(3)["needs"]["attention"], 79.);
        assert_eq!(pages[4]["left"]["frame"]["status"], status);
        for n in [4, 5] {
            close(&state(n)["needs"]["attention"], 78.);
            assert_eq!(state(n)["needReadings"]["attention"]["perMinute"], 0.);
        }
    }
}

#[test]
fn idle_limits_apply_before_selection_and_count_even_interrupted_starts() {
    let mut missing = step("pet.idle", 60_000);
    missing["outcome"] = json!("missing");
    let mut interrupted = step("pet.idle", 60_000);
    interrupted["outcome"] = json!("interrupt");
    let mut other = step("pet.idle", 0);
    other["who"] = json!("B");
    other["peer"] = json!("A");
    let mut input = request(vec![
        step("pet.idle", 0),
        missing,
        interrupted,
        step("pet.idle", 60_000),
        other,
        step("pet.idle", 86_400_000),
    ]);
    input["config"]["intents"][0]["fixedWeight"] = json!(0);
    input["config"]["behavior"] = json!({"chance":1});
    input["local"] = json!({"idlePolicy":{"window":{"startMinute":1,"endMinute":5},"maxPerDay":1}});
    let pages = &play(&input)["pages"];
    assert_eq!(pages[1]["left"]["frame"]["status"], "idle-window");
    assert!(pages[2]["left"]["frame"]["detail"]["decision"]["chosen"].is_null());
    assert_eq!(pages[3]["left"]["frame"]["status"], "interrupt");
    assert_eq!(
        pages[3]["left"]["frame"]["detail"]["decision"]["randomIndex"],
        0
    );
    assert_eq!(pages[4]["left"]["frame"]["status"], "idle-daily-limit");
    assert_eq!(pages[5]["left"]["frame"]["status"], "completed");
    assert_eq!(pages[6]["left"]["frame"]["status"], "completed");
    input["script"]["steps"] = json!([]);
    input["until"] = json!(0);
    input["batch"] = json!({"actor":"A","total":100,"continuous":true});
    assert_eq!(play(&input)["stats"]["counts"]["started"], 1);
    input["batch"]["continuous"] = json!(false);
    assert_eq!(play(&input)["stats"]["counts"]["started"], 0);
    input["local"]["idlePolicy"]["window"]["startMinute"] = json!(0);
    assert_eq!(play(&input)["stats"]["counts"]["started"], 100);
}
