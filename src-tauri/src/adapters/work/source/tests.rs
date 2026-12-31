use super::*;
use crate::adapters::work::{SoloWork, Work};
use ai_fairy::session::{work::Kind, Runtime};
use serde_json::Value;
use std::{fs, path::PathBuf, sync::atomic::AtomicUsize};

fn target(pet: &str) -> Target {
    Target {
        session_id: None,
        direct: None,
        pet_id: pet.to_owned(),
        runtime: Some(Runtime::Codex),
        generation: 1,
        account_ref: None,
    }
}

fn path(code: &str) -> PathBuf {
    std::env::temp_dir().join(format!("ai-fairy-work-{code}"))
}

fn subscribe(feed: &Feed, lease: &str, consumer: &str) -> Receiver<Value> {
    let (tx, rx) = mpsc::channel();
    feed.watch(
        lease,
        consumer.into(),
        Box::new(move |u| tx.send(serde_json::to_value(u).unwrap()).is_ok()),
        || true,
    )
    .unwrap();
    rx
}

fn next(rx: &Receiver<Value>) -> Value {
    rx.recv_timeout(Duration::from_secs(8))
        .expect("native snapshot")
}

fn signal(task: u16, at: u64, kind: Kind) -> Signal {
    Signal { task, at, kind }
}

#[test]
fn fake_clock_separates_renewal_repair_and_expiry_for_idle_sources() {
    for count in [1, 3] {
        let mut scans = 0;
        let mut renewals = 0;
        for _ in 0..count {
            let mut schedule = Plan::new(0, true);
            for tick in 0..=61_000 {
                let (renew, scan) = schedule.due(tick);
                scans += usize::from(scan);
                renewals += usize::from(renew);
            }
            // Coalesce a burst after a full minute without any viewer query.
            for _ in 0..80 {
                schedule.signal(61_000);
            }
            assert_eq!(schedule.delay(61_000, None), Duration::from_millis(12));
            assert_eq!(
                schedule.delay(61_000, Some(61_004)),
                Duration::from_millis(4)
            );
            assert_eq!(schedule.due(61_012), (false, true));
            // Dropped notification and wake from suspend: one scan, no catch-up loop.
            assert_eq!(schedule.due(63_012), (false, true));
            assert_eq!(schedule.due(300_000), (true, true));
            assert_eq!(schedule.due(300_001), (false, false));
        }
        assert_eq!(renewals, 3 * count);
        assert_eq!(scans, 31 * count);
    }
    let mut fallback = Plan::new(0, false);
    assert_eq!(fallback.due(0), (false, true));
    assert_eq!(fallback.due(1000), (false, true));
}

#[test]
fn two_views_reconnect_and_expiry_emit_only_changes_with_one_opportunity() {
    let (wake, _) = mpsc::sync_channel(1);
    let feed = Feed::new(wake, 0);
    let a = subscribe(&feed, "one", "panel");
    let b = subscribe(&feed, "one", "dashboard");
    assert_eq!(next(&a), next(&b));
    let event = signal(777, 61000, Kind::Done);
    feed.apply(vec![event], 61000).unwrap();
    let main = next(&a);
    let view = next(&b);
    assert_eq!(main["snapshot"], view["snapshot"]);
    assert_eq!(main["resultAt"], 61000);
    assert_eq!(main["phases"].as_array().unwrap().len(), 1);
    assert!(view["resultAt"].is_null() && view["phases"].as_array().unwrap().is_empty());
    let replacement = subscribe(&feed, "one", "panel");
    assert_eq!(next(&replacement), view);
    feed.apply(vec![event], 61010).unwrap();
    feed.apply(vec![], 65499).unwrap();
    assert!(replacement.try_recv().is_err() && b.try_recv().is_err());
    feed.apply(vec![], 65500).unwrap();
    let expired = next(&replacement);
    assert_eq!(expired, next(&b));
    assert!(expired["snapshot"]["phase"].is_null());
    assert_eq!(expired["version"], 3);
    feed.stop();
    assert_eq!(next(&b)["closed"], true);
    assert_eq!(next(&replacement)["closed"], true);
    assert!(feed
        .apply(vec![signal(777, 65501, Kind::Begin)], 65501)
        .is_err());
    assert!(feed.state.lock().unwrap().views.is_empty());
}

#[test]
fn cross_batch_burst_skips_foreign_files_and_limits_each_cursor_step() {
    let (_, inbox) = Inbox::new(target("codex")).unwrap();
    let dir = inbox.dir.path();
    let time = now();
    for n in 1..=131 {
        fs::write(dir.join(format!("{n}.{time}.busy.fairy")), []).unwrap();
    }
    for n in 1..=260 {
        fs::write(dir.join(format!("foreign-{n}")), b"keep").unwrap();
    }
    let mut cursor = None;
    let mut total = 0;
    let mut board = Board::new(time);
    loop {
        let batch = inbox.scan(&mut cursor).unwrap();
        assert!(batch.len() <= 64);
        total += batch.len();
        board.apply(batch, time);
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(total, 131);
    assert_eq!(
        serde_json::to_value(board.current()).unwrap()["snapshot"]["active"],
        64
    );
    for n in 1..=260 {
        fs::remove_file(dir.join(format!("foreign-{n}"))).unwrap();
    }
}

#[test]
fn replacement_activity_file_is_never_renewed_or_removed() {
    let (_, inbox) = Inbox::new(target("codex")).unwrap();
    let dir = inbox.dir.path().to_owned();
    let marker = dir.join(".active");
    fs::remove_file(&marker).unwrap();
    fs::write(&marker, []).unwrap();
    assert!(inbox.renew().is_err());
    assert!(inbox.scan(&mut None).is_err());
    drop(inbox);
    assert!(marker.is_file());
    fs::remove_file(marker).unwrap();
    fs::remove_dir(dir).unwrap();
}

#[test]
fn shared_source_has_one_directory_and_closes_after_last_grant() {
    let work = Work::default();
    let a = work.open(target("codex"), Arc::new(|| true)).unwrap();
    let b = work.open(target("codex"), Arc::new(|| true)).unwrap();
    assert_eq!(a.code, b.code);
    assert_ne!(a.lease, b.lease);
    let first = work.get(&a.lease).unwrap();
    let second = work.get(&b.lease).unwrap();
    assert!(Arc::ptr_eq(&first.source, &second.source));
    work.close(&a.lease).unwrap();
    assert!(!first.valid() && second.valid());
    let dir = path(&b.code);
    assert!(dir.join(".active").is_file());
    let rx = subscribe(&second.source.feed, &b.lease, "view");
    assert_eq!(next(&rx)["version"], 1);
    fs::write(dir.join(format!("1.{}.testing.fairy", now())), []).unwrap();
    assert_eq!(next(&rx)["snapshot"]["detail"], "testing");
    work.close(&b.lease).unwrap();
    assert!(!dir.exists() && !second.valid());
    assert!(second.source.worker.lock().unwrap().is_none());
    let c = work.open(target("codex"), Arc::new(|| true)).unwrap();
    assert_ne!(c.code, b.code);
    work.shutdown();
    assert!(!path(&c.code).exists());
    assert!(work.open(target("codex"), Arc::new(|| true)).is_err());
}

#[test]
fn held_worker_cannot_block_a_different_binding_or_commit_after_revocation() {
    let (entered, inside) = mpsc::channel();
    let (resume, wait) = mpsc::channel();
    let wait = Mutex::new(wait);
    let step = AtomicUsize::new(0);
    let current = Arc::new(move || {
        // Stall after scanning, before checking the generation and publishing.
        if thread::current().name() == Some("fairy-work")
            && step.fetch_add(1, Ordering::Relaxed) == 1
        {
            entered.send(()).unwrap();
            wait.lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(12))
                .unwrap();
        }
        true
    });
    let work = Work::default();
    let slow = work.open(target("codex"), current).unwrap();
    let a = work.get(&slow.lease).unwrap();
    inside.recv_timeout(Duration::from_secs(8)).unwrap();
    let fast = work.open(target("antigravity"), Arc::new(|| true)).unwrap();
    let b = work.get(&fast.lease).unwrap();
    let rx = subscribe(&b.source.feed, &fast.lease, "observer");
    next(&rx);
    fs::write(
        path(&fast.code).join(format!("1.{}.waiting.fairy", now())),
        [],
    )
    .unwrap();
    assert_eq!(next(&rx)["snapshot"]["phase"], "waiting");
    work.close(&fast.lease).unwrap();
    let queued = subscribe(&a.source.feed, &slow.lease, "delayed");
    next(&queued);
    a.source.revoke();
    resume.send(()).unwrap();
    work.close(&slow.lease).unwrap();
    assert_eq!(next(&queued)["closed"], true);
    assert!(queued.try_recv().is_err());
    assert!(!path(&slow.code).exists());
}

#[test]
fn a_revoked_binding_and_a_closed_solo_grant_reject_late_snapshots() {
    let valid = Arc::new(AtomicBool::new(true));
    let flag = valid.clone();
    let source = Source::new(
        target("codex"),
        Arc::new(move || flag.load(Ordering::Acquire)),
    )
    .unwrap();
    let rx = subscribe(&source.feed, "house", "view");
    next(&rx);
    valid.store(false, Ordering::Release);
    let _ = source.feed.wake.try_send(());
    assert_eq!(next(&rx)["closed"], true);
    source.close();
    assert!(!path(&source.code).exists());
    let solo = SoloWork::new("codex", Runtime::Codex, 2).unwrap();
    let rx = subscribe(&solo.source.feed, "solo", "pet");
    next(&rx);
    solo.close();
    assert_eq!(next(&rx)["closed"], true);
    assert!(solo
        .source
        .feed
        .apply(vec![signal(2, now(), Kind::Done)], now())
        .is_err());
    assert!(!path(&solo.code).exists());
}

#[test]
fn full_burst_has_two_bounded_scans_and_serializes_only_aggregate_updates() {
    let time = now();
    let (_, inbox) = Inbox::new(target("codex")).unwrap();
    let mut cursor = None;
    let (wake, _) = mpsc::sync_channel(1);
    let feed = Feed::new(wake, time);
    let rx = subscribe(&feed, "one", "view");
    let initial = next(&rx);
    for i in 1..=64 {
        fs::write(inbox.dir.path().join(format!("{i}.{time}.busy.fairy")), []).unwrap();
    }
    let batch = inbox.scan(&mut cursor).unwrap();
    assert_eq!(batch.len(), 64);
    feed.apply(batch, time).unwrap();
    let active = next(&rx);
    assert_eq!(active["snapshot"]["active"], 64);
    assert_eq!(active["phases"].as_array().unwrap().len(), 64);
    // Drain the cursor, then deliver a subsequent completion.
    if cursor.is_some() {
        assert!(inbox.scan(&mut cursor).unwrap().is_empty());
    }
    fs::write(
        inbox.dir.path().join(format!("1.{}.done.fairy", time + 60)),
        [],
    )
    .unwrap();
    let batch = inbox.scan(&mut cursor).unwrap();
    assert_eq!(batch.len(), 1);
    feed.apply(batch, time + 60).unwrap();
    let done = next(&rx);
    assert_eq!(done["snapshot"]["active"], 63);
    assert_eq!(done["snapshot"]["results"]["done"], 1);
    assert!(done.get("resultAt").is_none());
    let bytes = |value: &Value| serde_json::to_vec(value).unwrap().len();
    println!(
        "initial={} busy={} done={} bytes",
        bytes(&initial),
        bytes(&active),
        bytes(&done)
    );
    assert!(bytes(&active) < 8192);
}

#[test]
#[ignore = "synthetic latency measurement, not a time threshold"]
fn measure_work_source() {
    let mut delivery = vec![];
    let mut wait = vec![];
    let mut hold = vec![];
    let mut cleanup = vec![];
    for round in 0..23 {
        let work = Work::default();
        let handle = work.open(target("codex"), Arc::new(|| true)).unwrap();
        let owner = work.get(&handle.lease).unwrap();
        let rx = subscribe(&owner.source.feed, &handle.lease, "presenter");
        next(&rx);
        let dir = path(&handle.code);
        // The first event can race startup calibration; time only the second.
        fs::write(dir.join(format!("1.{}.busy.fairy", now())), []).unwrap();
        next(&rx);
        let file = dir.join(format!("2.{}.waiting.fairy", now()));
        let sent = Instant::now();
        fs::write(file, []).unwrap();
        let msg = next(&rx);
        let elapsed = sent.elapsed().as_nanos();
        assert_eq!(msg["snapshot"]["active"], 2);
        for _ in 0..50 {
            let (acquire, held) = work.measure_lookup(&handle.lease);
            if round >= 3 {
                wait.push(acquire);
                hold.push(held);
            }
        }
        let stop = Instant::now();
        work.close(&handle.lease).unwrap();
        let stopped = stop.elapsed().as_nanos();
        assert!(!dir.exists() && !owner.valid());
        if round >= 3 {
            delivery.push(elapsed);
            cleanup.push(stopped);
        }
    }
    for (label, mut samples) in [
        ("delivery", delivery),
        ("cleanup", cleanup),
        ("registry wait", wait),
        ("registry hold", hold),
    ] {
        samples.sort_unstable();
        let n = samples.len();
        println!(
            "{label} n={n} p50/p95/max {} / {} / {} ns",
            samples[n / 2 - 1],
            samples[95 * n / 100 - 1],
            samples[n - 1]
        );
    }
}

#[test]
fn shutdown_retires_an_opening_candidate_before_returning() {
    let work = Arc::new(Work::default());
    let opens = work.clone();
    let (entered, held) = mpsc::channel();
    let (release, barrier) = mpsc::channel();
    let barrier = Mutex::new(barrier);
    let step = AtomicUsize::new(0);
    let pending = thread::spawn(move || {
        opens.open(
            target("codex"),
            Arc::new(move || {
                if thread::current().name() != Some("fairy-work")
                    && step.fetch_add(1, Ordering::Relaxed) == 1
                {
                    entered.send(()).unwrap();
                    barrier
                        .lock()
                        .unwrap()
                        .recv_timeout(Duration::from_secs(8))
                        .unwrap();
                }
                true
            }),
        )
    });
    held.recv_timeout(Duration::from_secs(8)).unwrap();
    let closing = work.clone();
    let stop = thread::spawn(move || closing.shutdown());
    // A second open either lands before shutdown and is immediately retired,
    // or observes the shutdown flag. No new source can then be admitted.
    loop {
        match work.open(target("antigravity"), Arc::new(|| true)) {
            Err("closed" | "stale") => break,
            Ok(opened) => work.close(&opened.lease).unwrap(),
            Err(_) => thread::yield_now(),
        }
    }
    release.send(()).unwrap();
    stop.join().unwrap();
    assert!(pending.join().unwrap().is_err());
    assert!(work.sources("codex").is_empty());
}

#[test]
fn navigation_without_page_cleanup_retires_all_leases_and_rejects_stale_opens() {
    let work = Work::default();
    let old_page = work.page().unwrap();
    let a = work.open(target("codex"), Arc::new(|| true)).unwrap();
    let b = work.open(target("codex"), Arc::new(|| true)).unwrap();
    let old = work.get(&a.lease).unwrap();
    let rx = subscribe(&old.source.feed, &a.lease, "retired");
    next(&rx);
    assert_eq!(a.code, b.code);
    // No JavaScript callback or unwatch/close is needed to invalidate these.
    work.retire_page();
    assert!(!old.valid());
    assert!(work.get(&a.lease).is_err() && work.get(&b.lease).is_err());
    assert!(matches!(
        work.open_at(old_page, target("codex"), Arc::new(|| true)),
        Err("stale")
    ));
    let new = work.open(target("codex"), Arc::new(|| true)).unwrap();
    assert_ne!(a.code, new.code);
    work.close(&a.lease).unwrap();
    assert!(work.get(&new.lease).is_ok());
    assert_eq!(next(&rx)["closed"], true);
    assert!(old
        .source
        .feed
        .apply(vec![signal(1, now(), Kind::Done)], now())
        .is_err());
    work.retire_page();
    work.shutdown();
    assert!(!path(&a.code).exists() && !path(&new.code).exists());
}

#[test]
fn navigation_between_directory_creation_and_commit_rejects_the_old_candidate() {
    let work = Work::default();
    let opens = work.clone();
    let (entered, held) = mpsc::channel();
    let (release, wait) = mpsc::channel();
    let gate = Mutex::new(wait);
    let checks = AtomicUsize::new(0);
    let pending = thread::spawn(move || {
        opens.open(
            target("codex"),
            Arc::new(move || {
                if thread::current().name() != Some("fairy-work")
                    && checks.fetch_add(1, Ordering::Relaxed) == 1
                {
                    entered.send(()).unwrap();
                    gate.lock()
                        .unwrap()
                        .recv_timeout(Duration::from_secs(8))
                        .unwrap();
                }
                true
            }),
        )
    });
    held.recv_timeout(Duration::from_secs(8)).unwrap();
    work.retire_page();
    let current = work.open(target("codex"), Arc::new(|| true)).unwrap();
    release.send(()).unwrap();
    assert!(matches!(pending.join().unwrap(), Err("stale")));
    assert_eq!(work.sources("codex").len(), 1);
    assert!(work.get(&current.lease).is_ok());
    work.close(&current.lease).unwrap();
    assert!(!path(&current.code).exists());
}

#[test]
fn disconnected_presenter_cannot_swallow_the_single_live_edge() {
    let (wake, _) = mpsc::sync_channel(1);
    let feed = Feed::new(wake, 0);
    let old = subscribe(&feed, "one", "stale");
    let live = subscribe(&feed, "two", "active");
    let other = subscribe(&feed, "two", "second");
    drop(old);
    next(&live);
    next(&other);
    feed.apply(
        vec![signal(1, 100, Kind::Begin), signal(1, 160, Kind::Done)],
        160,
    )
    .unwrap();
    let active = next(&live);
    assert_eq!(active["resultAt"], 160);
    assert_eq!(active["pulse"], "thinking");
    assert_eq!(active["phases"].as_array().unwrap().len(), 2);
    let snapshot = next(&other);
    assert_eq!(snapshot["snapshot"], active["snapshot"]);
    assert!(snapshot["resultAt"].is_null() && snapshot["pulse"].is_null());
    assert!(snapshot["phases"].as_array().unwrap().is_empty());
    assert_eq!(feed.state.lock().unwrap().views.len(), 2);
}

#[test]
fn solo_pet_reload_frees_view_slots_but_keeps_the_grant_and_snapshot() {
    let solo = SoloWork::new("codex", Runtime::Codex, 7).unwrap();
    let dir = path(&solo.code);
    let feed = &solo.source.feed;
    // Initial navigation runs before the first attachment.
    solo.retire_view();
    let mut current = subscribe(feed, "solo", "first");
    assert_eq!(next(&current)["version"], 1);
    fs::write(dir.join(format!("1.{}.waiting.fairy", now())), []).unwrap();
    let waiting = next(&current);
    assert_eq!(waiting["snapshot"]["phase"], "waiting");
    for i in 0..=MAX_VIEWS {
        solo.retire_view();
        assert!(matches!(
            current.try_recv(),
            Err(mpsc::TryRecvError::Disconnected)
        ));
        assert!(solo.live() && dir.join(".active").is_file());
        assert_eq!(solo.generation, 7);
        current = subscribe(feed, "solo", &format!("view-{i}"));
        let initial = next(&current);
        assert_eq!(initial["snapshot"], waiting["snapshot"]);
        assert!(initial["phases"].as_array().unwrap().is_empty());
    }
    fs::write(dir.join(format!("1.{}.done.fairy", now())), []).unwrap();
    let result = next(&current);
    assert_eq!(result["snapshot"]["phase"], "done");
    assert_eq!(result["snapshot"]["results"]["done"], 1);
    solo.close();
    assert_eq!(next(&current)["closed"], true);
    assert!(!dir.exists());
}
