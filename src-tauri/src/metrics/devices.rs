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

pub(super) fn check_changes(old: &Permissions, new: &Permissions) -> Result<(), &'static str> {
    let mut catalog = None;
    for metric in EXTENSIONS {
        let k = metric.kind();
        let Some(scope) = new.device(k).filter(|id| Some(*id) != old.device(k)) else {
            continue;
        };
        if !catalog.get_or_insert_with(list).iter().any(|d| {
            d.metric == metric && d.status == Status::Ready && d.id.as_deref() == Some(scope)
        }) {
            return Err("设备或计数器不可用，请刷新列表后重试");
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
    #[test]
    fn restricted_capabilities_expose_no_device_identifier_and_cannot_be_granted() {
        for metric in EXTENSIONS {
            for status in [Status::Unsupported, Status::Denied, Status::Missing] {
                let unavailable = Device::absent(metric, status);
                assert_eq!(unavailable.id, None);
                assert!(unavailable.reason.is_some());
            }
        }
        assert!(check_changes(&Permissions::default(), &Permissions::default()).is_ok());
        #[cfg(not(target_os = "linux"))]
        {
            let devices = list();
            assert_eq!(devices.len(), 3);
            assert!(devices
                .iter()
                .all(|d| d.status == Status::Unsupported && d.id.is_none()));
            assert!(check_changes(
                &Permissions::default(),
                &Permissions {
                    gpu: Some("a".repeat(64)),
                    ..Default::default()
                }
            )
            .is_err());
        }
    }
}
