use super::*;
use crate::reminders::tests::owner;
use serde_json::json;
use std::sync::{Arc, Mutex};
use tauri::ipc::{Channel, InvokeResponseBody};

const A: PetId = PetId::Codex;
const B: PetId = PetId::Antigravity;
fn rule() -> Rule {
    serde_json::from_value(json!({
        "scope":"machine","enabled":true,"unit":"%","high":85.0,"low":75.0,
        "highSeconds":30,"lowSeconds":30,"cooldown":600,"quiet":null,
        "feedback":{"mode":"motion","voice":true,"silent":false,"trigger":"tired"}
    }))
    .unwrap()
}
fn row() -> Row {
    let mut book = Book::default();
    book.edit(A, Metric::Memory, Some(rule())).unwrap();
    book.0.pop().unwrap()
}
fn reading(second: u64, value: f64) -> Reading {
    Reading::synthetic(Metric::Memory, None, second * 1000, Some(value))
}
fn feed(r: &mut Row, second: u64, value: f64) -> bool {
    r.sample(&reading(second, value), second * 1000)
}

#[test]
fn duration_hysteresis_persistent_high_and_cooldown_are_driven_only_by_sample_time() {
    let mut r = row();
    for second in 0..30 {
        assert!(!feed(&mut r, second, 85.))
    }
    assert!(feed(&mut r, 30, 85.));
    assert_eq!(r.cooldown, 630_000);
    for second in 31..60 {
        assert!(!feed(&mut r, second, 75.))
    }
    assert!(!feed(&mut r, 60, 76.));
    for second in 61..91 {
        assert!(!feed(&mut r, second, 75.))
    }
    assert!(feed(&mut r, 91, 75.));
    for second in 92..630 {
        assert!(!feed(&mut r, second, 90.))
    }
    assert!(feed(&mut r, 630, 90.));
    for second in 631..2431 {
        assert!(!feed(&mut r, second, 95.))
    }
    let mut loaded: Row = serde_json::from_slice(&serde_json::to_vec(&r).unwrap()).unwrap();
    assert!(loaded.live.last.is_none());
    assert!(loaded.high);
    for second in 2700..2800 {
        assert!(!feed(&mut loaded, second, 90.))
    }
    assert_eq!(loaded.motion(), "tired");
    assert!(!feed(&mut loaded, 2800, 99.));
    assert_eq!(loaded.motion(), "idle");
}

#[test]
fn display_clock_skew_never_extends_native_threshold_or_recovery_windows() {
    // The WebView can display a slightly early sample. Only the native
    // sample clock may finish a high or low interval, including after sleep.
    for high in [false, true] {
        let value = if high { 0. } else { 90. };
        let boundary = reading(31, value);
        for now in [
            boundary.sampled_at - 16,
            boundary.sampled_at - 1,
            boundary.expires_at,
            boundary.expires_at + 60_000,
        ] {
            let mut r = row();
            r.high = high;
            for sec in 1..=30 {
                assert!(!feed(&mut r, sec, value));
            }
            assert!(!boundary.current(now));
            assert!(!r.sample(&boundary, now));
            assert_eq!(r.high, high);
            assert!(r.live.since.is_none());
            assert!(r.live.last.is_none());
            assert_eq!(r.cooldown, 0);
            for sec in 120..150 {
                assert!(!feed(&mut r, sec, value));
            }
            assert!(feed(&mut r, 150, value));
            assert_ne!(r.high, high);
        }
        for now in [boundary.sampled_at, boundary.expires_at - 1] {
            let mut r = row();
            r.high = high;
            for sec in 1..=30 {
                assert!(!feed(&mut r, sec, value));
            }
            assert!(r.sample(&boundary, now));
            assert!(!r.sample(&boundary, now));
            assert_ne!(r.high, high);
            assert_eq!(r.cooldown, if high { 0 } else { 631_000 });
        }
    }
}

#[test]
fn cooldown_does_not_replay_an_old_crossing_and_gaps_never_mean_recovery() {
    let mut r = row();
    r.cooldown = 60_000;
    for s in 0..59 {
        assert!(!feed(&mut r, s, 90.))
    }
    assert!(!feed(&mut r, 59, 84.));
    for s in 60..90 {
        assert!(!feed(&mut r, s, 85.))
    }
    assert!(feed(&mut r, 90, 85.));
    for s in 91..120 {
        assert!(!feed(&mut r, s, 74.))
    }
    assert!(!r.sample(
        &Reading::synthetic(Metric::Memory, None, 120000, None),
        120000
    ));
    assert!(!feed(&mut r, 121, 0.));
    assert!(!feed(&mut r, 190, 0.));
    assert!(!r.sample(&reading(191, 0.), 200000));
    assert!(!feed(&mut r, 203, 0.));
    assert!(r.high);
    assert!(!feed(&mut r, 202, 0.));
    assert!(r.live.since.is_none());
    assert!(r.high);
}

#[test]
fn rejects_wrong_unit_device_time_nonfinite_or_unordered_thresholds_and_unknown_action() {
    let mut config = rule();
    assert!(!config.valid(Metric::Download));
    assert!(!config.valid(Metric::DiskUsed));
    config.feedback.mode = Mode::Display;
    config.high = f64::INFINITY;
    assert!(!config.valid(Metric::Cpu));
    config.high = config.low;
    assert!(!config.valid(Metric::Memory));
    config.high = 95.;
    config.quiet = Some(Quiet {
        from: 0,
        until: 1440,
    });
    assert!(!config.valid(Metric::Memory));
    config.quiet = Some(Quiet {
        from: 1320,
        until: 480,
    });
    assert!(config.valid(Metric::Cpu));
    let mut r = row();
    r.rule = config;
    assert_eq!(r.suppressed(Some(100)), Some("仅显示读数"));
    r.rule.feedback.mode = Mode::Motion;
    assert_eq!(r.suppressed(Some(100)), Some("安静时段"));
    assert_eq!(r.suppressed(Some(480)), None);
    let mut data = serde_json::to_value(rule()).unwrap();
    data["feedback"]["trigger"] = json!("unlisted");
    assert!(!serde_json::from_value::<Rule>(data)
        .unwrap()
        .valid(Metric::Memory));
}

#[test]
fn rates_are_independent_and_volume_replacement_does_not_satisfy_the_same_run() {
    let mut r = row();
    r.metric = Metric::Download;
    r.rule.unit = "MB/s".into();
    r.rule.high = 20.;
    r.rule.low = 15.;
    for sec in 0..=30 {
        let at = sec * 1000;
        assert_eq!(
            r.sample(
                &Reading::synthetic(r.metric, None, at, Some(20_000_000.)),
                at
            ),
            sec == 30
        );
    }
    assert!(r.high);
    assert!(!r.sample(
        &Reading::synthetic(Metric::Upload, None, 31000, Some(0.)),
        31000
    ));
    assert!(r.high);
    r = row();
    r.metric = Metric::DiskUsed;
    r.rule.scope = "a".repeat(64);
    for vol in ["a", "b", "a"] {
        let at = if vol == "a" && r.live.last.is_some() {
            60000
        } else {
            30000
        };
        assert!(!r.sample(
            &Reading::synthetic(r.metric, Some(&vol.repeat(64)), at, Some(90.)),
            at
        ));
    }
    assert!(!r.high);
}

type Messages = Arc<Mutex<Vec<serde_json::Value>>>;
fn setup() -> (Engine, Book, Windows, Messages) {
    let out = Arc::new(Mutex::new(vec![]));
    let events = out.clone();
    let channel = Channel::new(move |payload| {
        if let InvokeResponseBody::Json(data) = payload {
            events
                .lock()
                .unwrap()
                .push(serde_json::from_str(&data).unwrap());
        }
        Ok(())
    });
    let engine = Engine {
        watch: Some(5),
        generation: 7,
        active: vec![(0, 17), (1, 17)],
        grants: Some(
            serde_json::from_value(
                json!({"cpu":false,"network":false,"memory":true,"volume":null}),
            )
            .unwrap(),
        ),
        ..Default::default()
    };
    let mut b = Book::default();
    b.edit(A, Metric::Memory, Some(rule())).unwrap();
    b.edit(
        B,
        Metric::Memory,
        Some(Rule {
            high: 88.,
            ..rule()
        }),
    )
    .unwrap();
    (engine, b, Windows::from([(HOUSE.into(), channel)]), out)
}

#[test]
fn same_reading_rechecks_owner_window_falls_back_and_publishes_a_single_voice() {
    let (mut e, mut book, w, out) = setup();
    for sec in 0..=30 {
        assert_eq!(
            e.read(&w, &mut book, 7, false, &[reading(sec, 89.)], sec * 1000),
            sec == 30
        );
    }
    let facts = Facts {
        house: true,
        ..Default::default()
    };
    let mut serial = 0;
    let route = Routing {
        windows: &w,
        facts: &facts,
    };
    e.advance(&w, &mut book, &facts, &mut serial, 30000);
    assert!(!e.respond(route, &mut book, "wrong", 1, true, 30001));
    assert!(!e.respond(route, &mut book, HOUSE, 1, false, 30001));
    e.advance(&w, &mut book, &facts, &mut serial, 30002);
    assert!(e.respond(route, &mut book, HOUSE, 2, true, 30003));
    assert!(!e.respond(route, &mut book, HOUSE, 2, true, 30004));
    assert!(book.0.iter().all(|row| row.by == Some(B)));
    assert_eq!(book.0[0].live.reason, "窗口拒收、静默或读数过期");
    assert_eq!(book.0[1].live.reason, "已送达");
    let messages = out.lock().unwrap();
    let shows: Vec<_> = messages.iter().filter(|m| m["kind"] == "show").collect();
    assert_eq!(shows.len(), 1);
    assert!(shows[0]["voiceUntil"].is_number());
    assert!(shows[0]["resource"].as_str().unwrap().contains("物理内存"));
}

#[test]
fn busy_old_samples_and_withdrawn_permission_cancel_delivery_before_late_ack() {
    let (mut e, mut b, w, _) = setup();
    assert!(!e.read(&w, &mut b, 6, false, &[reading(0, 90.)], 0));
    for sec in 1..=31 {
        e.read(&w, &mut b, 7, false, &[reading(sec, 86.)], sec * 1000);
    }
    assert!(b.0[0].high && !b.0[1].high);
    let mut serial = 0;
    let busy = Facts {
        house: true,
        busy: true,
        ..Default::default()
    };
    e.advance(&w, &mut b, &busy, &mut serial, 31000);
    assert_eq!(serial, 0);
    assert_eq!(b.0[0].live.reason, "勿扰、录音或忙碌");
    let (mut e, mut b, w, _) = setup();
    for sec in 0..=30 {
        e.read(&w, &mut b, 7, false, &[reading(sec, 99.)], sec * 1000);
    }
    let facts = Facts {
        house: true,
        ..Default::default()
    };
    e.advance(&w, &mut b, &facts, &mut serial, 30000);
    let dir = tempfile::tempdir().unwrap();
    let hub = Hub::open(dir.path().into());
    let (tx, _) = tokio::sync::mpsc::channel(4);
    let route = Routing {
        windows: &w,
        facts: &facts,
    };
    e.sync(&hub, &tx, route, &mut b, &[owner(A), owner(B)], &mut serial);
    assert!(!e.respond(route, &mut b, HOUSE, 1, true, 30002));
    assert!(b.0[0].high);
    e.sync(&hub, &tx, route, &mut b, &[], &mut serial);
    assert!(e.watch.is_none());
    assert!(b.0[0].live.reason.contains("离场"));
}

#[cfg(target_os = "linux")]
#[test]
fn synthetic_drm_counter_to_one_high_and_one_recovery_with_real_dispatch() {
    use crate::metrics::synthetic_gpu;
    use std::fs;
    let dir = tempfile::tempdir().unwrap();
    let card = dir.path().join("drm/card0/device");
    fs::create_dir_all(&card).unwrap();
    fs::write(card.join("unique_id"), "cafe").unwrap();
    fs::write(card.join("gpu_busy_percent"), "95").unwrap();
    let scope = synthetic_gpu(dir.path(), 0).scope;
    one_high_and_recovery(Metric::Gpu, scope, |sec| {
        if sec == 75 {
            fs::write(card.join("gpu_busy_percent"), "85").unwrap()
        }
        synthetic_gpu(dir.path(), sec * 1000)
    });
}

#[test]
fn windows_engine_and_idle_timers_each_dispatch_one_high_and_one_recovery() {
    for metric in [Metric::Gpu, Metric::DiskBusy] {
        let mut sample = crate::metrics::synthetic_windows_time(metric);
        let first = sample(0, true);
        assert!(first.value.is_none());
        one_high_and_recovery(metric, first.scope, |sec| {
            sample((sec + 5) * 1000, sec < 75)
        });
    }
}

fn one_high_and_recovery(metric: Metric, scope: String, mut sample: impl FnMut(u64) -> Reading) {
    let (mut engine, mut book, w, out) = setup();
    book.0.clear();
    engine.active.truncate(1);
    let key = if metric == Metric::Gpu {
        "gpu"
    } else {
        "diskBusy"
    };
    engine.grants = Some(
        serde_json::from_value(
            json!({"cpu":false,"network":false,"memory":false,"volume":null,(key):scope}),
        )
        .unwrap(),
    );
    book.edit(
        A,
        metric,
        Some(Rule {
            scope,
            high: 95.,
            low: 85.,
            high_seconds: 60,
            ..rule()
        }),
    )
    .unwrap();
    let facts = Facts {
        house: true,
        ..Default::default()
    };
    let route = Routing {
        windows: &w,
        facts: &facts,
    };
    let mut serial = 0;
    for sec in (0..=110).step_by(5) {
        let reading = sample(sec);
        let now = reading.sampled_at;
        let transition = engine.read(&w, &mut book, 7, false, &[reading], now);
        assert_eq!(transition, sec == 60 || sec == 105);
        engine.advance(&w, &mut book, &facts, &mut serial, now);
        if transition {
            assert!(engine.respond(route, &mut book, HOUSE, serial, true, now + 1));
        }
    }
    assert!(!book.0[0].high);
    let messages = out.lock().unwrap();
    let shows: Vec<_> = messages.iter().filter(|m| m["kind"] == "show").collect();
    assert_eq!(shows.len(), 2);
    assert_eq!(shows[0]["motion"], "idle");
    assert!(shows[0]["resource"].as_str().unwrap().contains("持续超限"));
    assert!(shows[1]["resource"].as_str().unwrap().contains("已回落"));
}

#[test]
fn full_but_idle_volume_and_busy_disk_with_free_space_only_alert_their_own_metric() {
    let mut book = Book::default();
    for metric in [Metric::DiskUsed, Metric::DiskBusy] {
        let scope = (if metric == Metric::DiskUsed { "a" } else { "b" }).repeat(64);
        book.edit(
            A,
            metric,
            Some(Rule {
                scope,
                high: 95.,
                low: 85.,
                ..rule()
            }),
        )
        .unwrap();
    }
    for sec in (0..=65).step_by(5) {
        let now = sec * 1000;
        for row in &mut book.0 {
            let volume = row.metric == Metric::DiskUsed;
            let value = if volume == (sec < 35) { 96. } else { 5. };
            let reading = Reading::synthetic(row.metric, Some(&row.rule.scope), now, Some(value));
            row.sample(&reading, now);
            if sec == 30 {
                assert_eq!(row.high, volume)
            }
            if sec == 65 {
                assert_ne!(row.high, volume)
            }
        }
    }
}

#[test]
fn cross_525_alternate_preserves_a_busy_reason_but_untried_candidates_are_merged() {
    for blocked in [true, false] {
        let (mut engine, mut book, w, out) = setup();
        for sec in 0..=30 {
            engine.read(&w, &mut book, 7, false, &[reading(sec, 90.)], sec * 1000);
        }
        let facts = Facts {
            house: true,
            blocked: blocked.then_some(A).into_iter().collect(),
            ..Default::default()
        };
        let route = Routing {
            windows: &w,
            facts: &facts,
        };
        let mut serial = 0;
        engine.advance(&w, &mut book, &facts, &mut serial, 30000);
        assert!(engine.respond(route, &mut book, HOUSE, serial, true, 30001));
        engine.advance(&w, &mut book, &facts, &mut serial, 30002);
        let messages = out.lock().unwrap();
        let rows = &messages.last().unwrap()["rows"];
        let winner = if blocked { B } else { A };
        assert_eq!(rows[0]["by"], winner.as_str());
        assert_eq!(rows[1]["by"], winner.as_str());
        if blocked {
            assert_eq!(rows[0]["reason"], "目标忙碌或已离场");
            assert_eq!(rows[1]["reason"], "已送达");
        } else {
            assert_eq!(rows[0]["reason"], "已送达");
            assert_eq!(rows[1]["reason"], "同一读数合并播报");
        }
        assert_eq!(messages.iter().filter(|e| e["kind"] == "show").count(), 1);
    }
}

#[test]
fn cross_525_work_occupancy_blocks_idle_and_encounter_but_another_original_can_accept() {
    use ai_fairy::{
        psychology::state::{Host, MindEvent},
        social::{Member, Proximity, Rect},
    };
    let facts = Facts {
        house: true,
        blocked: BTreeSet::from([A]),
        ..Default::default()
    };
    let module: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../schemas/psychology/slow-warmup.json"
    ))
    .unwrap();
    let mut minds = Host::default();
    let mut control = Proximity::default();
    let mut occupied = Proximity::default();
    let mut control_count = 0;
    for at in (28_000..=30_000).step_by(500) {
        let mut members = [A, B].map(|id| Member {
            id: id.as_str().into(),
            label: id.as_str().into(),
            screen: "screen".into(),
            scale: 1.,
            sampled_at: at,
            body: Rect {
                x: if id == A { 0. } else { 110. },
                y: 0.,
                width: 100.,
                height: 100.,
            },
            initiate: true,
            respond: true,
            ..Default::default()
        });
        control_count += control.observe(at, &members).len();
        if at == 30_000 {
            members[0].busy = facts.blocked.contains(&A);
        }
        assert!(occupied.observe(at, &members).is_empty());
    }
    assert_eq!(control_count, 1);
    let idle = MindEvent::new(A.as_str(), "pet.idle", "idle-1", 30_000);
    let decision = minds
        .report(&idle, &module, 1, 30_000, &json!({"blocked":"busy"}))
        .unwrap();
    assert_eq!(decision["decision"]["reason"], "busy");
    assert!(decision["decision"]["chosen"].is_null());
    assert!(decision["decision"].get("draw").is_none());

    let (mut engine, mut book, w, out) = setup();
    for t in 0..=30 {
        engine.read(&w, &mut book, 7, false, &[reading(t, 90.)], t * 1000);
    }
    let mut serial = 0;
    engine.advance(&w, &mut book, &facts, &mut serial, 30_000);
    let route = Routing {
        windows: &w,
        facts: &facts,
    };
    assert!(engine.respond(route, &mut book, HOUSE, serial, true, 30_001));
    assert!(!engine.respond(route, &mut book, HOUSE, serial, true, 30_002));
    assert_eq!(book.0[0].live.reason, "目标忙碌或已离场");
    assert_eq!(book.0[0].by, Some(B));
    let events = out.lock().unwrap();
    let offers: Vec<_> = events
        .iter()
        .filter(|m| m["kind"] == "offer" || m["kind"] == "show")
        .collect();
    assert_eq!(offers.len(), 2);
    assert_eq!(offers[0]["monitor"], true);
    assert!(offers.iter().all(|m| m["id"] == B.as_str()));
}

#[tokio::test(start_paused = true)]
async fn cross_525_two_originals_share_sampler_with_reminders_and_tray_reconnect_never_replays() {
    let dir = tempfile::tempdir().unwrap();
    let hub = Hub::cross_525_hub(dir.path().into());
    assert_eq!(hub.cross_525_counts(), (2, 1));
    let (_, mut book, w, out) = setup();
    let mut engine = Engine::default();
    for pet in [A, B] {
        book.edit(
            pet,
            Metric::Download,
            Some(Rule {
                unit: "MB/s".into(),
                high: 20.,
                low: 15.,
                high_seconds: 1,
                low_seconds: 1,
                ..rule()
            }),
        )
        .unwrap();
    }
    let mut facts = Facts {
        house: true,
        windows: [A, B].map(|id| (id, id.as_str().into())).into(),
        ..Default::default()
    };
    let roster = [owner(A), owner(B)];
    let mut serial = 0;
    let (tx, mut rx) = tokio::sync::mpsc::channel(8);
    engine.sync(
        &hub,
        &tx,
        Routing {
            windows: &w,
            facts: &facts,
        },
        &mut book,
        &roster,
        &mut serial,
    );
    assert_eq!(hub.cross_525_counts(), (3, 2));
    // Warming pushes are not observations.
    assert!(matches!(rx.try_recv(), Ok(Message::Metrics(..))));
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let mut feed = |at, value, engine: &mut Engine, book: &mut Book| {
        hub.cross_525_network(at, value);
        let Message::Metrics(generation, gap, batch) = rx.try_recv().unwrap() else {
            panic!("missing native sample")
        };
        engine.read(&w, book, generation, gap, &batch, at)
    };
    assert!(!feed(now - 2000, Some(20_000_000.), &mut engine, &mut book));
    assert!(feed(now - 1000, Some(20_000_000.), &mut engine, &mut book));
    engine.advance(&w, &mut book, &facts, &mut serial, now - 1000);
    assert!(engine.respond(
        Routing {
            windows: &w,
            facts: &facts
        },
        &mut book,
        HOUSE,
        serial,
        true,
        now - 999
    ));
    facts.house = false;
    engine.advance(&w, &mut book, &facts, &mut serial, now - 800);
    assert!(!feed(now - 500, None, &mut engine, &mut book));
    facts.house = true;
    engine.sync(
        &hub,
        &tx,
        Routing {
            windows: &w,
            facts: &facts,
        },
        &mut book,
        &roster,
        &mut serial,
    );
    assert!(!feed(now, Some(23_000_000.), &mut engine, &mut book));
    engine.advance(&w, &mut book, &facts, &mut serial, now);
    assert!(book
        .0
        .iter()
        .filter(|r| r.metric == Metric::Download)
        .all(|r| r.high && r.by == Some(A)));
    assert_eq!(
        out.lock()
            .unwrap()
            .iter()
            .filter(|m| m["kind"] == "show")
            .count(),
        1
    );
    hub.remove_window("a");
    hub.remove_window("b");
    assert_eq!(hub.cross_525_counts(), (1, 2));
    engine.stop(&hub, &w);
    assert_eq!(hub.cross_525_counts(), (0, 0));
}
