use super::*;
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use tokio::{task::yield_now, time::advance};

#[test]
fn rates_use_actual_intervals_and_never_mix_devices_or_reset_counters() {
    let mut b = Baseline::default();
    let mut step = |ms, wall, interfaces: &[(u64, (u64, u64))]| {
        b.update(
            Kind::Network,
            Ok(Raw::Network(interfaces.iter().copied().collect())),
            ms,
            wall,
        )
    };
    let warm = Err(Status::Warming);
    let start = [(2, (0, 12)), (3, (0, 200))];
    let traffic = [(2, (3_000_000, 212)), (3, (1_000_000, 200))];
    assert_eq!(step(0, 0, &start), warm);
    assert_eq!(step(2000, 2000, &traffic), Ok((2_000_000., 100.)));
    assert_eq!(step(3000, 3000, &traffic), Ok((0., 0.)));
    // One counter rolled back even though the sum increased.
    assert_eq!(
        step(4000, 4000, &[(2, (3_000_000, 211)), (3, (1_000_000, 300))]),
        warm
    );
    assert_eq!(step(5000, 5000, &[(3, (1_000_000, 301))]), warm);
    assert_eq!(step(6000, 6000, &[(4, (2_000_000, 700))]), warm);
    assert_eq!(step(7000, 7000, &traffic), warm);
    assert_eq!(step(8000, 8000, &[]), Err(Status::Offline));
    assert_eq!(step(9000, 9000, &traffic), warm);
    assert_eq!(step(10000, 51000, &traffic), warm); // suspend with monotonic paused
    assert_eq!(step(40000, 81000, &traffic), warm); // sample gap
    assert_eq!(step(40001, 81001, &traffic), warm);
    assert_eq!(step(41001, 82001, &traffic), Ok((0., 0.)));
    assert_eq!(
        b.update(Kind::Network, Err(Status::Denied), 42001, 83001),
        Err(Status::Denied)
    );
    assert_eq!(
        b.update(
            Kind::Network,
            Ok(Raw::Network(traffic.into())),
            43001,
            84001
        ),
        warm
    );
}

#[test]
fn cpu_and_capacity_reject_inconsistent_samples_and_expire_without_zeros() {
    let mut b = Baseline::default();
    let mut cpu = |ms, busy, total| b.update(Kind::Cpu, Ok(Raw::Cpu { busy, total }), ms, ms);
    assert_eq!(cpu(0, 100, 1000), Err(Status::Warming));
    assert_eq!(cpu(3000, 130, 1200), Ok((15., 0.)));
    assert_eq!(cpu(6000, 140, 1201), Err(Status::Warming));
    assert_eq!(cpu(9000, 20, 50), Err(Status::Warming));
    let mut capacity =
        |available, total| b.update(Kind::Disk, Ok(Raw::Capacity { available, total }), 0, 0);
    assert_eq!(capacity(0, 0), Err(Status::Missing));
    assert_eq!(capacity(201, 200), Err(Status::Missing));
    let values = capacity(20, 200);
    let pct = Reading::new(Metric::DiskUsed, Some("test"), 1000, values);
    assert_eq!(pct.value, Some(90.));
    let free = Reading::new(Metric::DiskFree, Some("test"), 1000, values);
    assert_eq!(free.value, Some(20.));
    assert!(free.current(90999));
    assert!(!free.current(91000));
    assert!(!free.current(999));
    assert_eq!(
        serde_json::to_value(&free).unwrap(),
        serde_json::json!({
            "metric":"diskFree","unit":"B","scope":"test","value":20.0,
            "grantRevision":0,"sampledAt":1000,"expiresAt":91000,"status":"ready",
        })
    );
}

#[test]
fn projections_stamp_the_live_grant_without_renewing_or_relabeling_cached_data() {
    let mut book = StateBook::default();
    let metric = Metric::Vram;
    let old = "a".repeat(64);
    let next = "b".repeat(64);
    book.grants.vram = Some(old.clone());
    book.grants.revision = 7;
    let item = Reading::synthetic(metric, Some(&old), 1000, Some(0.));
    let expires = item.expires_at;
    book.cache.insert(metric, item);
    let ready = book.snapshot(metric, 1004);
    assert_eq!(ready.value, Some(0.));
    assert_eq!(ready.grant_revision, 7);

    book.grants.revision = 8;
    book.grants.network = true;
    let cached = book.snapshot(metric, expires - 1);
    assert_eq!(cached.grant_revision, 8);
    assert_eq!(cached.sampled_at, 1000);
    assert_eq!(cached.expires_at, expires);
    assert_eq!(book.snapshot(metric, expires).status, Status::Warming);

    book.grants.revision = 9;
    book.grants.vram = Some(next.clone());
    let changed = book.snapshot(metric, 1005);
    assert_eq!(changed.grant_revision, 9);
    assert_eq!(changed.status, Status::Warming);
    assert_eq!(changed.scope, next);
    assert_eq!(changed.value, None);

    book.grants.revision = 10;
    book.grants.vram = None;
    let disabled = book.snapshot(metric, 1006);
    assert_eq!(disabled.grant_revision, 10);
    assert_eq!(disabled.status, Status::Disabled);
    assert_eq!(disabled.value, None);
    assert_eq!(ready.grant_revision, 7);
}

#[tokio::test]
async fn grants_fail_closed_and_only_the_house_manages_them() {
    assert!(main_only("main").is_ok());
    for owner in ["", "main-1", "fairy-view-1", "solo-settings"] {
        assert!(main_only(owner).is_err())
    }
    let dir = tempfile::tempdir().unwrap();
    let open = || Hub::open(dir.path().into());
    let hub = open();
    assert_eq!(hub.book().grants, Permissions::default());
    let mut grants = Permissions {
        network: true,
        ..Default::default()
    };
    let stale = grants.clone();
    grants = hub.save(grants).await.unwrap();
    assert_eq!(grants.revision, 1);
    assert!(hub.save(stale).await.is_err());
    let busy = hub.writes.lock().await;
    assert!(hub.save(grants.clone()).await.is_err());
    drop(busy);
    assert_eq!(open().book().grants, grants);
    assert!(hub.book().runners.is_empty());
    grants.volume = Some("/private/path".into());
    assert!(hub.save(grants.clone()).await.is_err());
    fs::write(&hub.path, serde_json::to_vec(&grants).unwrap()).unwrap();
    assert_eq!(open().book().grants, Permissions::default());
    fs::remove_file(&hub.path).unwrap();
    fs::create_dir(&hub.path).unwrap();
    assert!(hub
        .save(Permissions {
            revision: 1,
            ..Default::default()
        })
        .await
        .is_err());
    assert!(hub.book().grants.network);
}

// Allow blocking pool jobs to complete without automatically advancing the
// test clock to the next tick or timeout.
async fn until(mut done: impl FnMut() -> bool) {
    let started = std::time::Instant::now();
    while !done() {
        assert!(
            started.elapsed() < Duration::from_secs(10),
            "worker did not advance"
        );
        yield_now().await;
    }
}

fn capture(hub: &Hub, owner: &str, requested: Vec<Metric>) -> (u32, Arc<Mutex<Vec<Reading>>>) {
    let received = Arc::new(Mutex::new(vec![]));
    let dest = received.clone();
    let id = hub
        .subscribe(
            owner.into(),
            requested,
            Box::new(move |data| {
                dest.lock().unwrap().extend(data);
                true
            }),
        )
        .unwrap();
    (id, received)
}

#[tokio::test(start_paused = true)]
async fn three_pets_and_two_house_views_share_one_source_until_last_close_or_revocation() {
    let dir = tempfile::tempdir().unwrap();
    let mut hub = Hub::open(dir.path().into());
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    hub.probe = Arc::new(move |kind, _| {
        assert_eq!(kind, Kind::Network);
        count.fetch_add(1, SeqCst);
        Ok(Raw::Network([(1, (1, 2))].into()))
    });
    let (first, events) = capture(&hub, "pet-a", vec![Metric::Download]);
    capture(&hub, "pet-b", vec![Metric::Upload]);
    capture(&hub, "pet-c", vec![Metric::Download, Metric::Upload]);
    let (view, _) = capture(&hub, "main", vec![Metric::Upload]);
    let (last, latest) = capture(&hub, "main", vec![Metric::Download]);
    assert!(hub.book().runners.is_empty());
    assert_eq!(events.lock().unwrap()[0].status, Status::Disabled);
    let enabled = Permissions {
        network: true,
        ..Default::default()
    };
    hub.apply(enabled.clone());
    until(|| events.lock().unwrap().len() == 3).await;
    assert_eq!(calls.load(SeqCst), 1);
    assert_eq!(hub.book().runners.len(), 1);
    hub.remove("pet-b", Some(first));
    assert_eq!(hub.book().clients.len(), 5);
    hub.remove("pet-a", Some(first));
    hub.remove_window("pet-b");
    hub.remove_window("pet-c");
    hub.remove("main", Some(view));
    assert_eq!(hub.book().clients.len(), 1);
    advance(Duration::from_millis(1000)).await;
    until(|| latest.lock().unwrap().len() == 4).await;
    assert_eq!(calls.load(SeqCst), 2);
    assert!(latest
        .lock()
        .unwrap()
        .iter()
        .all(|item| item.metric == Metric::Download));
    assert_eq!(events.lock().unwrap().len(), 3);
    hub.remove("main", Some(last));
    assert!(hub.book().runners.is_empty());
    assert!(hub.book().cache.is_empty());
    // Churning a subscription cannot bypass the source's rate limit.
    let (_, again) = capture(&hub, "main", vec![Metric::Upload]);
    yield_now().await;
    advance(Duration::from_millis(500)).await;
    yield_now().await;
    assert_eq!(calls.load(SeqCst), 2);
    hub.apply(Permissions::default());
    assert_eq!(
        again.lock().unwrap().last().unwrap().status,
        Status::Disabled
    );
    advance(Duration::from_secs(10)).await;
    yield_now().await;
    assert_eq!(calls.load(SeqCst), 2);
    hub.apply(enabled);
    until(|| calls.load(SeqCst) == 3).await;
    hub.shutdown();
    assert!(hub.book().runners.is_empty());
    assert!(hub.book().clients.is_empty());
    assert!(hub
        .subscribe("new".into(), vec![Metric::Upload], Box::new(|_| true))
        .is_err());
    advance(Duration::from_secs(10)).await;
    yield_now().await;
    assert_eq!(calls.load(SeqCst), 3);
}

#[tokio::test(start_paused = true)]
async fn timeout_contains_blocked_probes_and_disk_change_drops_late_results() {
    let dir = tempfile::tempdir().unwrap();
    let mut hub = Hub::open(dir.path().into());
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    let (release, wait) = std::sync::mpsc::channel();
    let wait = Mutex::new(wait);
    hub.probe = Arc::new(move |kind, id| {
        assert_eq!(kind, Kind::Disk);
        let n = count.fetch_add(1, SeqCst);
        if n == 0 {
            assert!(id.unwrap().starts_with('a'));
            wait.lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(10))
                .unwrap();
            Ok(Raw::Capacity {
                available: 1,
                total: 100,
            })
        } else {
            assert!(id.unwrap().starts_with('b'));
            Ok(Raw::Capacity {
                available: 2,
                total: 100,
            })
        }
    });
    let disk = |letter: &str| Permissions {
        volume: Some(letter.repeat(64)),
        ..Default::default()
    };
    hub.apply(disk("a"));
    let (_, events) = capture(&hub, "main", vec![Metric::DiskFree]);
    until(|| calls.load(SeqCst) == 1).await;
    advance(DEADLINE).await;
    until(|| events.lock().unwrap().len() == 2).await;
    assert_eq!(events.lock().unwrap()[1].status, Status::Timeout);
    hub.apply(disk("b"));
    assert_eq!(events.lock().unwrap().last().unwrap().scope, "b".repeat(64));
    advance(Duration::from_secs(30)).await;
    until(|| events.lock().unwrap().len() == 4).await;
    assert_eq!(events.lock().unwrap()[3].status, Status::Timeout);
    assert_eq!(calls.load(SeqCst), 1);
    release.send(()).unwrap();
    until(|| hub.book().permits[&Kind::Disk].available_permits() == 1).await;
    advance(Duration::from_secs(30)).await;
    until(|| events.lock().unwrap().len() == 5).await;
    assert_eq!(calls.load(SeqCst), 2);
    assert_eq!(events.lock().unwrap().last().unwrap().value, Some(2.));
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .all(|item| item.value != Some(1.)));
    hub.shutdown();
}

#[tokio::test(start_paused = true)]
async fn missing_unmounted_denied_and_unsupported_never_publish_raw_os_errors_or_zero() {
    let dir = tempfile::tempdir().unwrap();
    let mut hub = Hub::open(dir.path().into());
    let calls = AtomicUsize::new(0);
    hub.probe = Arc::new(move |_, _| match calls.fetch_add(1, SeqCst) {
        0 => Err(io::Error::new(io::ErrorKind::PermissionDenied, "private-file").into()),
        1 => Err(Status::Unsupported),
        2 => Err(Status::Missing),
        _ => Ok(Raw::Capacity {
            available: 33,
            total: 100,
        }),
    });
    hub.apply(Permissions {
        volume: Some("a".repeat(64)),
        ..Default::default()
    });
    let (_, events) = capture(&hub, "main", vec![Metric::DiskFree]);
    for (i, status) in [
        Status::Denied,
        Status::Unsupported,
        Status::Missing,
        Status::Ready,
    ]
    .into_iter()
    .enumerate()
    {
        if i != 0 {
            advance(Duration::from_secs(30)).await
        }
        until(|| events.lock().unwrap().len() == i + 2).await;
        let data = events.lock().unwrap();
        let item = data.last().unwrap();
        assert_eq!(item.status, status);
        assert_eq!(item.value, (i == 3).then_some(33.));
        assert!(!serde_json::to_string(item)
            .unwrap()
            .contains("private-file"));
    }
    hub.shutdown();
}

#[tokio::test]
async fn channel_delivery_releases_book_and_retires_failed_sinks() {
    let dir = tempfile::tempdir().unwrap();
    let hub = Hub::open(dir.path().into());
    let state = hub.state.clone();
    hub.subscribe(
        "main".into(),
        vec![Metric::Cpu],
        Box::new(move |_| {
            assert!(
                state.try_lock().is_ok(),
                "must not send IPC under the hub lock"
            );
            false
        }),
    )
    .unwrap();
    let book = hub.book();
    assert!(book.clients.is_empty() && book.dirty.is_empty() && !book.draining);
}

#[tokio::test(start_paused = true)]
async fn extensions_share_one_reader_per_counter_and_device_failures_do_not_stop_memory() {
    let dir = tempfile::tempdir().unwrap();
    let mut hub = Hub::open(dir.path().into());
    let probes = Arc::new(AtomicUsize::new(0));
    let calls = probes.clone();
    hub.probe = Arc::new(move |kind, _| match kind {
        Kind::Memory => Ok(Raw::Capacity {
            available: 20,
            total: 100,
        }),
        Kind::Gpu => {
            calls.fetch_add(1, SeqCst);
            Err(Status::Denied)
        }
        Kind::Vram => Ok(Raw::Vram {
            used: 80,
            total: 100,
        }),
        _ => panic!("unexpected probe"),
    });
    let grants = Permissions {
        memory: true,
        gpu: Some("a".repeat(64)),
        vram: Some("b".repeat(64)),
        ..Default::default()
    };
    hub.apply(grants.clone());
    let (_, memory) = capture(&hub, "main", vec![Metric::Memory]);
    until(|| memory.lock().unwrap().iter().any(|v| v.value == Some(80.))).await;
    assert_eq!(probes.load(SeqCst), 0);
    let (_, gpu) = capture(&hub, "main", vec![Metric::Gpu, Metric::Vram]);
    let (_, again) = capture(&hub, "main", vec![Metric::Gpu]);
    until(|| {
        gpu.lock().unwrap().iter().any(|v| v.used_bytes == Some(80))
            && again
                .lock()
                .unwrap()
                .iter()
                .any(|v| v.status == Status::Denied)
    })
    .await;
    assert_eq!(probes.load(SeqCst), 1);
    let values = gpu.lock().unwrap().clone();
    assert!(values
        .iter()
        .any(|v| v.total_bytes == Some(100) && v.value == Some(80.)));
    assert!(values
        .iter()
        .filter(|v| v.metric == Metric::Gpu)
        .all(|v| v.value.is_none()));
    advance(Duration::from_secs(5)).await;
    until(|| memory.lock().unwrap().len() >= 3).await;
    assert_eq!(probes.load(SeqCst), 1);
    hub.apply(Permissions {
        gpu: None,
        vram: None,
        ..grants
    });
    assert_eq!(
        hub.book().runners.keys().copied().collect::<Vec<_>>(),
        [Kind::Memory]
    );
    assert_eq!(
        again.lock().unwrap().last().unwrap().status,
        Status::Disabled
    );
    advance(Duration::from_secs(65)).await;
    yield_now().await;
    assert_eq!(probes.load(SeqCst), 1);
    hub.shutdown();
}

// Feed the real native sampler/owner boundary from a virtual event clock.
// Calls run without yielding to the OS probe loop. No host device is queried.
impl Hub {
    pub(crate) fn cross_525_hub(path: PathBuf) -> Self {
        let mut hub = Self::open(path);
        hub.probe =
            Arc::new(|_, _| panic!("unexpected system query in synthetic subscription test"));
        hub.apply(Permissions {
            network: true,
            memory: true,
            ..Default::default()
        });
        for original in ["a", "b"] {
            capture(&hub, original, vec![Metric::Download, Metric::Upload]);
        }
        hub
    }
    pub(crate) fn cross_525_network(&self, at: u64, value: Option<f64>) {
        let mut book = self.book();
        let reading = Reading::new(
            Metric::Download,
            None,
            at,
            value.map(|v| (v, 0.)).ok_or(Status::Offline),
        );
        book.cache.insert(Metric::Download, reading);
        book.notify(None, Some(Kind::Network));
        drop(book);
        self.flush();
    }
    pub(crate) fn cross_525_counts(&self) -> (usize, usize) {
        let state = self.book();
        (state.clients.len(), state.runners.len())
    }
}

#[test]
fn instant_graphics_readings_distinguish_zero_from_bad_percentages_and_limits() {
    let mut baseline = Baseline::default();
    for (value, expected) in [
        (0, Ok((0., 0.))),
        (100, Ok((100., 0.))),
        (101, Err(Status::Missing)),
    ] {
        assert_eq!(
            baseline.update(Kind::Gpu, Ok(Raw::Gpu(value)), 0, 0),
            expected
        );
    }
    let mut vram = |used, total| baseline.update(Kind::Vram, Ok(Raw::Vram { used, total }), 0, 0);
    assert_eq!(vram(0, 100), Ok((0., 0.)));
    assert_eq!(vram(1, 0), Err(Status::Unsupported));
    assert_eq!(vram(101, 100), Err(Status::Missing));
    assert_eq!(vram(0, u64::MAX), Err(Status::Missing));
}

#[test]
fn busiest_engine_is_not_a_sum_and_all_nodes_need_consecutive_counters() {
    let mut baseline = Baseline::default();
    let mut next =
        |ms, nodes: &[u64]| baseline.update(Kind::Gpu, Ok(Raw::GpuEngines(nodes.to_vec())), ms, ms);
    let warm = Err(Status::Warming);
    assert_eq!(next(0, &[0, 0]), warm);
    assert_eq!(next(5000, &[40_000_000, 30_000_000]), Ok((80., 0.)));
    assert_eq!(next(9000, &[40_000_000, 68_000_000]), Ok((95., 0.)));
    assert_eq!(next(14000, &[0, 118_000_000]), warm); // non-peak engine reset
    assert_eq!(next(19000, &[50_000_000]), warm); // topology changed
    assert_eq!(next(24000, &[50_000_000]), Ok((0., 0.)));
    assert_eq!(next(29000, &[110_000_000]), warm); // invalid >100%
    assert_eq!(next(34000, &[]), warm);
    assert_eq!(next(39000, &[]), warm);
    assert_eq!(next(44000, &[0]), warm);
    assert_eq!(next(65000, &[10_000_000]), warm);
    assert_eq!(next(70000, &[60_000_000]), Ok((100., 0.)));
}

#[test]
fn physical_idle_deltas_follow_the_provider_clock_and_reject_discontinuities() {
    let mut baseline = Baseline::default();
    let mut next = |ms, idle, query| {
        baseline.update(Kind::DiskBusy, Ok(Raw::DiskIdle { idle, query }), ms, ms)
    };
    let warm = Err(Status::Warming);
    assert_eq!(next(0, 0, 1), warm);
    assert_eq!(next(5000, 2_400_000, 48_000_001), Ok((95., 0.)));
    assert_eq!(next(10000, 52_400_000, 98_000_001), Ok((0., 0.)));
    assert_eq!(next(15000, 52_400_000, 148_000_001), Ok((100., 0.)));
    assert_eq!(next(20000, 52_400_000, 148_000_001), warm);
    assert_eq!(next(25000, 1, 198_000_001), warm);
    assert_eq!(next(30000, 2, 3), warm);
    assert_eq!(next(35000, 2, 10), warm);
    assert_eq!(next(40000, 51_000_000, 50_000_010), warm);
    assert_eq!(
        baseline.update(Kind::DiskBusy, Err(Status::Denied), 45000, 45000),
        Err(Status::Denied)
    );
    assert_eq!(
        baseline.update(
            Kind::DiskBusy,
            Ok(Raw::DiskIdle { idle: 1, query: 2 }),
            50000,
            50000
        ),
        warm
    );
}

// Feed the same cumulative-counter aggregation as a five-second WDDM or
// PDH probe into the real alert evaluator, without accessing the host.
pub(crate) fn synthetic_windows_time(metric: Metric) -> impl FnMut(u64, bool) -> Reading {
    let mut baseline = Baseline::default();
    let mut busy = 0;
    let mut clock = 0;
    move |now, high| {
        if now != 0 {
            clock += 50_000_000;
            busy += if high { 47_500_000 } else { 42_500_000 };
        }
        let raw = match metric {
            Metric::Gpu => Raw::GpuEngines(vec![clock / 2, busy]),
            Metric::DiskBusy => Raw::DiskIdle {
                idle: clock - busy,
                query: clock + 1,
            },
            _ => unreachable!(),
        };
        let values = baseline.update(metric.kind(), Ok(raw), now, now);
        Reading::new(metric, Some(&"b".repeat(64)), now, values)
    }
}
