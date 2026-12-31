//! Explicit capability discovery, never run by the base probes. Device keys
//! do not encode user-supplied paths. A hotplug must not select a substitute.
use super::{Kind, Metric, Permissions, Raw, Status};
use serde::Serialize;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(all(test, target_os = "linux"))]
pub(crate) use linux::synthetic_gpu;
const EXTENSIONS: [Metric; 3] = [Metric::Gpu, Metric::Vram, Metric::DiskBusy];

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

pub(super) fn list() -> Vec<Device> {
    #[cfg(target_os = "linux")]
    {
        linux::list(&linux::System::native())
    }
    #[cfg(not(target_os = "linux"))]
    {
        EXTENSIONS
            .into_iter()
            .map(|metric| Device::absent(metric, Status::Unsupported))
            .collect()
    }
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
    let mut changed = changed.peekable();
    if changed.peek().is_none() {
        return Ok(());
    }
    let catalog = hub.devices().await?;
    for (metric, scope) in changed {
        if !catalog.iter().any(|d| {
            d.metric == metric && d.status == Status::Ready && d.id.as_deref() == Some(scope)
        }) {
            return Err("设备或计数器不可用，请刷新列表后重试".into());
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub(super) fn probe(kind: Kind, id: &str) -> Result<Raw, Status> {
    linux::probe(&linux::System::native(), kind, id)
}
#[cfg(not(target_os = "linux"))]
pub(super) fn probe(_kind: Kind, _id: &str) -> Result<Raw, Status> {
    Err(Status::Unsupported)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metrics::{Hub, DEADLINE};
    use std::sync::{mpsc, Arc, Mutex};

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
            hub.discover = Arc::new(move || {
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
            assert!(hub.devices().await.is_err());
            assert!(hub.writes.try_lock().is_ok());
            let revoked = hub.save(Permissions::default()).await.unwrap();
            assert_eq!(revoked.revision, 1);
            if expires {
                tokio::time::advance(DEADLINE).await;
                assert_eq!(pending.await.unwrap().unwrap_err(), "扩展设备列表暂不可用");
                assert!(hub.devices().await.is_err());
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
        let hub = Hub::open(dir.path().into());
        assert!(
            check_changes(&hub, &Permissions::default(), &Permissions::default())
                .await
                .is_ok()
        );
        #[cfg(not(target_os = "linux"))]
        {
            let devices = list();
            assert_eq!(devices.len(), 3);
            assert!(devices
                .iter()
                .all(|d| d.status == Status::Unsupported && d.id.is_none()));
            assert!(check_changes(
                &hub,
                &Permissions::default(),
                &Permissions {
                    gpu: Some("a".repeat(64)),
                    ..Default::default()
                }
            )
            .await
            .is_err());
        }
    }
}
