//! Pure aggregation. Only final readings cross IPC. Raw counters, OS failures
//! and device identifiers stay local to the worker for the active source.
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Metric {
    Cpu,
    Memory,
    DiskUsed,
    DiskFree,
    Download,
    Upload,
    Gpu,
    Vram,
    DiskBusy,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Kind {
    Cpu,
    Memory,
    Disk,
    Network,
    Gpu,
    Vram,
    DiskBusy,
}

impl Kind {
    pub(super) fn interval(self) -> u64 {
        match self {
            Self::Network => 1_000,
            Self::Cpu | Self::Memory => 3_000,
            Self::Gpu | Self::Vram | Self::DiskBusy => 5_000,
            Self::Disk => 30_000,
        }
    }
}

impl Metric {
    pub(super) fn kind(self) -> Kind {
        match self {
            Self::Cpu => Kind::Cpu,
            Self::Memory => Kind::Memory,
            Self::DiskUsed | Self::DiskFree => Kind::Disk,
            Self::Download | Self::Upload => Kind::Network,
            Self::Gpu => Kind::Gpu,
            Self::Vram => Kind::Vram,
            Self::DiskBusy => Kind::DiskBusy,
        }
    }
    fn unit(self) -> &'static str {
        match self {
            Self::Download | Self::Upload => "B/s",
            Self::DiskFree => "B",
            _ => "%",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Status {
    Ready,
    Warming,
    Disabled,
    Offline,
    Missing,
    Denied,
    Unsupported,
    Timeout,
}
impl Status {
    pub(super) fn reason(self) -> Option<&'static str> {
        Some(match self {
            Self::Ready => return None,
            Self::Warming => "正在建立采样基线",
            Self::Disabled => "未获授权",
            Self::Offline => "没有已连接的物理网卡",
            Self::Missing => "设备不可用或读数缺失",
            Self::Denied => "系统拒绝访问",
            Self::Unsupported => "此系统或设备暂不支持",
            Self::Timeout => "本次采样超时",
        })
    }
}

impl From<std::io::Error> for Status {
    fn from(error: std::io::Error) -> Self {
        match error.kind() {
            std::io::ErrorKind::PermissionDenied => Self::Denied,
            std::io::ErrorKind::Unsupported => Self::Unsupported,
            _ => Self::Missing,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reading {
    pub(crate) metric: Metric,
    pub(crate) scope: String,
    pub(super) unit: &'static str,
    pub(super) grant_revision: u32,
    pub(crate) sampled_at: u64,
    pub(crate) expires_at: u64,
    pub(super) status: Status,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) used_bytes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) total_bytes: Option<u64>,
}

pub(super) type Values = Result<(f64, f64), Status>;

impl Reading {
    #[cfg(test)]
    pub(crate) fn synthetic(
        metric: Metric,
        volume: Option<&str>,
        at: u64,
        value: Option<f64>,
    ) -> Self {
        Self::new(
            metric,
            volume,
            at,
            value.map(|v| (v, v)).ok_or(Status::Missing),
        )
    }
    pub(super) fn new(
        metric: Metric,
        volume: Option<&str>,
        sampled_at: u64,
        values: Values,
    ) -> Self {
        let (status, value) = match values {
            Ok((a, b)) => (
                Status::Ready,
                Some(if matches!(metric, Metric::Upload | Metric::DiskFree) {
                    b
                } else {
                    a
                }),
            ),
            Err(status) => (status, None),
        };
        let scope = match metric.kind() {
            Kind::Disk => volume.unwrap_or("volume"),
            Kind::Gpu | Kind::Vram | Kind::DiskBusy => volume.unwrap_or("device"),
            _ => "machine",
        };
        Self {
            metric,
            scope: scope.into(),
            unit: metric.unit(),
            grant_revision: 0,
            sampled_at,
            expires_at: sampled_at.saturating_add(3 * metric.kind().interval()),
            status,
            reason: status.reason(),
            used_bytes: None,
            total_bytes: None,
            value,
        }
    }

    pub(crate) fn current(&self, now: u64) -> bool {
        self.sampled_at <= now && now < self.expires_at
    }
}

pub(super) type Counters = BTreeMap<u64, (u64, u64)>;

#[derive(Debug)]
pub(super) enum Raw {
    Cpu {
        busy: u64,
        total: u64,
    },
    Network(Counters),
    #[cfg(any(target_os = "linux", target_os = "macos", test))]
    Gpu(u64),
    // Global running times in node order. Overlapping engines must not be added.
    #[cfg(any(windows, test))]
    GpuEngines(Vec<u64>),
    Vram {
        used: u64,
        total: u64,
    },
    #[cfg(target_os = "linux")]
    DiskBusy(u64),
    // PhysicalDisk precision timer. Both ticks come from the same provider.
    #[cfg(any(windows, test))]
    DiskIdle {
        idle: u64,
        query: u64,
    },
    // Physical memory and user-available capacity are instantaneous.
    Capacity {
        available: u64,
        total: u64,
    },
}

#[derive(Default)]
pub(super) struct Baseline(Option<(Raw, u64, u64)>);

impl Baseline {
    pub(super) fn update(
        &mut self,
        kind: Kind,
        raw: Result<Raw, Status>,
        mono: u64,
        wall: u64,
    ) -> Values {
        let previous = self.0.take();
        let current = raw?;
        match current {
            Raw::Capacity { available, total } => {
                if total == 0 || available > total {
                    return Err(Status::Missing);
                }
                return Ok((
                    (total - available) as f64 * 100. / total as f64,
                    available as f64,
                ));
            }
            #[cfg(any(target_os = "linux", target_os = "macos", test))]
            Raw::Gpu(busy) => {
                return if busy <= 100 {
                    Ok((busy as f64, 0.))
                } else {
                    Err(Status::Missing)
                }
            }
            Raw::Vram { used, total } => {
                if total == 0 {
                    return Err(Status::Unsupported);
                }
                if used > total || total > 1 << 53 {
                    return Err(Status::Missing);
                }
                return Ok((used as f64 * 100. / total as f64, 0.));
            }
            Raw::Network(ref counters) if counters.is_empty() => return Err(Status::Offline),
            _ => (),
        }
        self.0 = Some((current, mono, wall));
        let (before, timestamp, epoch) = previous.ok_or(Status::Warming)?;
        let elapsed = mono.checked_sub(timestamp).ok_or(Status::Warming)?;
        // Linux monotonic time may stop in suspend. Also reject a wall-clock
        // discontinuity, so a resume cannot look like one giant burst.
        if !(250..=kind.interval() * 4).contains(&elapsed)
            || wall
                .checked_sub(epoch)
                .is_none_or(|delta| delta.abs_diff(elapsed) > 1_000)
        {
            return Err(Status::Warming);
        }
        #[cfg(any(windows, test))]
        const TICKS_PER_MS: u64 = 10_000;
        match (&self.0.as_ref().unwrap().0, before) {
            #[cfg(any(windows, test))]
            (Raw::GpuEngines(now), Raw::GpuEngines(old))
                if !now.is_empty() && now.len() == old.len() =>
            {
                // Validate every node, even when a different node is busiest.
                let mut peak = 0;
                for (ticks, prior) in now.iter().zip(old) {
                    peak = peak.max(ticks.checked_sub(prior).ok_or(Status::Warming)?);
                }
                let window = elapsed * TICKS_PER_MS;
                if peak > window + 50 * TICKS_PER_MS {
                    return Err(Status::Warming);
                }
                Ok((peak.min(window) as f64 * 100. / window as f64, 0.))
            }
            #[cfg(any(windows, test))]
            (
                Raw::DiskIdle { idle, query },
                Raw::DiskIdle {
                    idle: old,
                    query: start,
                },
            ) => {
                let total = query.checked_sub(start).ok_or(Status::Warming)?;
                let free = idle.checked_sub(old).ok_or(Status::Warming)?;
                // Use PDH's own clock as denominator. Reject stale or reset
                // clocks even if the idle delta alone would look plausible.
                if total == 0
                    || free > total
                    || total.abs_diff(elapsed * TICKS_PER_MS) > 1_000 * TICKS_PER_MS
                {
                    return Err(Status::Warming);
                }
                Ok(((total - free) as f64 * 100. / total as f64, 0.))
            }
            (
                Raw::Cpu { busy, total },
                Raw::Cpu {
                    busy: old,
                    total: prior,
                },
            ) => {
                let ticks = total.checked_sub(prior).ok_or(Status::Warming)?;
                let active = busy.checked_sub(old).ok_or(Status::Warming)?;
                if ticks == 0 || active > ticks {
                    return Err(Status::Warming);
                }
                Ok((active as f64 * 100. / ticks as f64, 0.))
            }
            #[cfg(target_os = "linux")]
            (Raw::DiskBusy(now), Raw::DiskBusy(old)) => {
                let busy = now.checked_sub(old).ok_or(Status::Warming)?;
                // Kernel accounting rounds to ticks. Larger discrepancies
                // indicate an invalid interval rather than sustained activity.
                if busy > elapsed + 50 {
                    return Err(Status::Warming);
                }
                Ok((busy.min(elapsed) as f64 * 100. / elapsed as f64, 0.))
            }
            (Raw::Network(now), Raw::Network(old)) if now.keys().eq(old.keys()) => {
                let mut rx = 0u64;
                let mut tx = 0u64;
                for (id, &(down, up)) in now {
                    let (a, b) = old[id];
                    rx = rx
                        .checked_add(down.checked_sub(a).ok_or(Status::Warming)?)
                        .ok_or(Status::Warming)?;
                    tx = tx
                        .checked_add(up.checked_sub(b).ok_or(Status::Warming)?)
                        .ok_or(Status::Warming)?;
                }
                Ok((
                    rx as f64 * 1000. / elapsed as f64,
                    tx as f64 * 1000. / elapsed as f64,
                ))
            }
            _ => Err(Status::Warming),
        }
    }
}
