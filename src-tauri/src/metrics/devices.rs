//! Explicit capability discovery, never run by the base probes. Device keys
//! do not encode user-supplied paths. A hotplug must not select a substitute.
use super::{Kind, Metric, Permissions, Raw, Status};
use serde::Serialize;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(target_os = "macos", test))]
mod mac;
#[cfg(any(windows, test))]
mod win_disk;
#[cfg(any(windows, test))]
mod win_gpu;
#[cfg(all(test, target_os = "linux"))]
pub(crate) use linux::synthetic_gpu;
pub(super) const EXTENSIONS: [Metric; 3] = [Metric::Gpu, Metric::Vram, Metric::DiskBusy];

#[derive(Serialize)]
pub(crate) struct Device {
    metric: Metric,
    label: String,
    id: Option<String>,
    status: Status,
    reason: Option<&'static str>,
}

impl Device {
    fn absent(metric: Metric, status: Status) -> Self {
        Self {
            metric,
            label: "未检测到受支持设备".into(),
            id: None,
            status,
            reason: status.reason(),
        }
    }
}

pub(super) fn list(requested: &[Metric]) -> Vec<Device> {
    #[cfg(target_os = "linux")]
    {
        linux::list(&linux::System::native(), requested)
    }
    #[cfg(target_os = "macos")]
    {
        catalog(requested, mac::list, mac_disk)
    }
    #[cfg(windows)]
    {
        catalog(requested, win_gpu::list, win_disk::list)
    }
}

#[cfg(any(target_os = "macos", windows, test))]
fn catalog(
    requested: &[Metric],
    graphics: impl FnOnce(&[Metric]) -> Vec<Device>,
    disks: impl FnOnce() -> Vec<Device>,
) -> Vec<Device> {
    let mut devices = Vec::new();
    if requested
        .iter()
        .any(|m| matches!(m, Metric::Gpu | Metric::Vram))
    {
        devices.extend(graphics(requested));
    }
    if requested.contains(&Metric::DiskBusy) {
        devices.extend(disks());
    }
    devices
}

#[cfg(any(target_os = "macos", test))]
fn mac_disk() -> Vec<Device> {
    // IOBlockStorageDriver accounts for each request independently.
    // Concurrent reads and writes overlap, so their durations are not busy time.
    vec![Device {
        label: "物理磁盘".into(),
        reason: Some("macOS 未提供可核实的物理盘忙时，读写耗时可能重叠"),
        ..Device::absent(Metric::DiskBusy, Status::Unsupported)
    }]
}

pub(super) async fn check_changes(
    hub: &super::Hub,
    old: &Permissions,
    new: &Permissions,
) -> Result<(), String> {
    let changed = EXTENSIONS.into_iter().filter_map(|metric| {
        let k = metric.kind();
        let scope = new.device(k).filter(|id| Some(*id) != old.device(k))?;
        Some((metric, scope))
    });
    let changed: Vec<_> = changed.collect();
    if changed.is_empty() {
        return Ok(());
    }
    // A disk driver should never be needed to authorize a graphics counter.
    // Keep a single deadline and a single revision check for a batch edit.
    let catalog = hub
        .devices(changed.iter().map(|(m, _)| *m).collect())
        .await?;
    for (metric, scope) in changed {
        let mut matches = catalog
            .iter()
            .filter(|d| d.metric == metric && d.id.as_deref() == Some(scope));
        if !matches.next().is_some_and(|d| d.status == Status::Ready) || matches.next().is_some() {
            return Err("设备或计数器不可用，请刷新列表后重试".into());
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub(super) fn probe(kind: Kind, id: &str) -> Result<Raw, Status> {
    linux::probe(&linux::System::native(), kind, id)
}
#[cfg(target_os = "macos")]
pub(super) fn probe(kind: Kind, id: &str) -> Result<Raw, Status> {
    match kind {
        Kind::Gpu | Kind::Vram => mac::probe(kind, id),
        _ => Err(Status::Unsupported),
    }
}
#[cfg(windows)]
pub(super) fn probe(kind: Kind, id: &str) -> Result<Raw, Status> {
    match kind {
        Kind::Gpu | Kind::Vram => win_gpu::probe(kind, id),
        Kind::DiskBusy => win_disk::probe(id),
        _ => Err(Status::Unsupported),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metrics::{Hub, DEADLINE};
    use std::sync::{mpsc, Arc, Mutex};

    #[test]
    fn mac_disk_time_is_never_guessed_and_needs_no_graphics_query() {
        let disks = catalog(
            &[Metric::DiskBusy],
            |_| panic!("unrelated graphics query"),
            mac_disk,
        );
        assert_eq!(disks.len(), 1);
        assert_eq!(disks[0].status, Status::Unsupported);
        assert!(disks[0].id.is_none() && disks[0].reason.unwrap().contains("重叠"));
        let cards = catalog(
            &[Metric::Vram],
            |metrics| {
                assert_eq!(metrics, [Metric::Vram]);
                vec![Device::absent(Metric::Vram, Status::Unsupported)]
            },
            || panic!("unrelated disk query"),
        );
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].metric, Metric::Vram);
    }

    #[tokio::test(start_paused = true)]
    async fn discovery_shares_one_permit_but_revocation_wins_over_slow_or_timed_out_grants() {
        for expires in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let mut hub = Hub::open(dir.path().into());
            hub.apply(Permissions {
                gpu: Some("a".repeat(64)),
                ..Default::default()
            });
            let (started, ready) = tokio::sync::oneshot::channel();
            let started = Mutex::new(Some(started));
            let (release, wait) = mpsc::channel();
            let wait = Mutex::new(wait);
            hub.discover = Arc::new(move |metrics| {
                assert_eq!(metrics, [Metric::Gpu]);
                started.lock().unwrap().take().unwrap().send(()).unwrap();
                wait.lock()
                    .unwrap()
                    .recv_timeout(std::time::Duration::from_secs(10))
                    .unwrap();
                vec![Device {
                    metric: Metric::Gpu,
                    label: "GPU 2".into(),
                    id: Some("b".repeat(64)),
                    status: Status::Ready,
                    reason: None,
                }]
            });
            let editing = hub.clone();
            let pending = tokio::spawn(async move {
                editing
                    .save(Permissions {
                        gpu: Some("b".repeat(64)),
                        ..Default::default()
                    })
                    .await
            });
            ready.await.unwrap();
            assert!(hub.devices(EXTENSIONS.to_vec()).await.is_err());
            assert!(hub.writes.try_lock().is_ok());
            let revoked = hub.save(Permissions::default()).await.unwrap();
            assert_eq!(revoked.revision, 1);
            if expires {
                tokio::time::advance(DEADLINE).await;
                assert_eq!(pending.await.unwrap().unwrap_err(), "扩展设备列表暂不可用");
                assert!(hub.devices(EXTENSIONS.to_vec()).await.is_err());
                release.send(()).unwrap();
            } else {
                release.send(()).unwrap();
                assert_eq!(
                    pending.await.unwrap().unwrap_err(),
                    "授权已变更，请重新读取"
                );
            }
            let _done = hub.list.acquire().await.unwrap();
            assert_eq!(hub.grants(), revoked);
            assert_eq!(Permissions::load(&hub.path), Some(revoked));
        }
    }

    #[tokio::test]
    async fn restricted_capabilities_expose_no_device_identifier_and_cannot_be_granted() {
        for metric in EXTENSIONS {
            for status in [Status::Unsupported, Status::Denied, Status::Missing] {
                let unavailable = Device::absent(metric, status);
                assert_eq!(unavailable.id, None);
                assert!(unavailable.reason.is_some());
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let mut hub = Hub::open(dir.path().into());
        hub.discover = Arc::new(|metrics| {
            assert_eq!(metrics, [Metric::Gpu]);
            vec![Device::absent(Metric::Gpu, Status::Unsupported)]
        });
        assert!(
            check_changes(&hub, &Permissions::default(), &Permissions::default())
                .await
                .is_ok()
        );
        assert!(hub
            .save(Permissions {
                gpu: Some("a".repeat(64)),
                ..Default::default()
            })
            .await
            .is_err());
        assert_eq!(hub.grants(), Permissions::default());
    }

    #[tokio::test]
    async fn only_new_grants_are_checked_together_and_ambiguous_results_cannot_commit() {
        use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
        let dir = tempfile::tempdir().unwrap();
        let mut hub = Hub::open(dir.path().into());
        let calls = Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        hub.discover = Arc::new(move |metrics| {
            let n = count.fetch_add(1, SeqCst);
            assert_eq!(metrics, [Metric::Gpu, Metric::Vram]);
            let entry = |metric| Device {
                metric,
                label: "GPU 0".into(),
                id: Some("a".repeat(64)),
                status: Status::Ready,
                reason: None,
            };
            let mut entries = vec![entry(Metric::Gpu), entry(Metric::Vram)];
            if n == 0 {
                entries.push(entry(Metric::Vram));
            }
            entries
        });
        let mut current = Permissions {
            disk_busy: Some("b".repeat(64)),
            ..Default::default()
        };
        hub.apply(current.clone());
        current.gpu = Some("a".repeat(64));
        current.vram = current.gpu.clone();
        assert!(hub.save(current.clone()).await.is_err());
        assert!(hub.grants().gpu.is_none() && !hub.path.exists());
        let mut saved = hub.save(current).await.unwrap();
        saved.gpu = None;
        saved.memory = true;
        let saved = hub.save(saved).await.unwrap();
        assert!(saved.gpu.is_none() && saved.vram.is_some() && saved.memory);
        assert_eq!(calls.load(SeqCst), 2);
    }
}
