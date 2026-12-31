//! IOAccelerator registry snapshots. Match the selected driver instance
//! before requesting statistics, never a card's ordinal or model name.
use super::{Device, Kind, Metric, Raw, Status};

#[cfg(target_os = "macos")]
mod iokit;
const LIMIT: usize = 64;

trait Accelerator {
    type Stats;
    type Number;

    fn registry_id(&self) -> Result<u64, Status>;
    fn stats(&self) -> Result<Self::Stats, Status>;
    fn number(stats: &Self::Stats, key: &str) -> Option<Self::Number>;
    fn read(number: Self::Number) -> Option<u64>;
    fn vram_info(&self) -> Result<(u32, u64), Status>;
    fn active(&self) -> bool;
}

struct Slot<T> {
    id: Result<String, Status>,
    service: T,
}

// IORegistryEntryGetRegistryEntryID is unique only until reboot. Never
// fall back to a reusable service name when the boot session is unavailable.
fn slots<T: Accelerator>(boot: &str, entries: Vec<T>) -> Result<Vec<Slot<T>>, Status> {
    if entries.len() > LIMIT
        || boot.len() != 36
        || !boot.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
        || boot.bytes().all(|b| b == b'-' || b == b'0')
    {
        return Err(Status::Unsupported);
    }
    let mut counts = std::collections::BTreeMap::new();
    let mut cards = Vec::with_capacity(entries.len());
    for service in entries {
        let id = service.registry_id().and_then(|entry| {
            if entry == 0 {
                return Err(Status::Unsupported);
            }
            Ok(crate::metrics::platform::opaque(format!(
                "ioaccel:{boot}:{entry}"
            )))
        });
        if let Ok(id) = &id {
            *counts.entry(id.clone()).or_insert(0) += 1;
        }
        cards.push(Slot { id, service });
    }
    for slot in &mut cards {
        if slot.id.as_ref().is_ok_and(|id| counts[id] > 1) {
            slot.id = Err(Status::Unsupported);
        }
    }
    Ok(cards)
}

enum Counter<N> {
    Activity(N),
    Dedicated { used: N, total: u64 },
}

// Discovery checks field names and CF types without decoding utilization
// or used bytes. The entire PerformanceStatistics dictionary is one IOKit
// property. Its other keys (including system memory) are never inspected.
fn counter<T: Accelerator>(
    card: &T,
    stats: &T::Stats,
    kind: Kind,
) -> Result<Counter<T::Number>, Status> {
    match kind {
        Kind::Gpu => ["Device Utilization %", "GPU Activity(%)"]
            .into_iter()
            .find_map(|name| T::number(stats, name))
            .map(Counter::Activity)
            .ok_or(Status::Unsupported),
        Kind::Vram => {
            let used = T::number(stats, "vramUsedBytes").ok_or(Status::Unsupported)?;
            let (vendor, mib) = card.vram_info()?;
            // Require both the dedicated counter and an explicit fixed
            // VRAM,totalMB on an AMD/NVIDIA device. Never infer capacity
            // from a working-set budget, system memory or free + used.
            const MAX_MIB: u64 = (1_u64 << 53) >> 20; // exact IPC bytes
            if !matches!(vendor, 0x1002 | 0x10de) || !(1..=MAX_MIB).contains(&mib) {
                return Err(Status::Unsupported);
            }
            Ok(Counter::Dedicated {
                used,
                total: mib << 20,
            })
        }
        _ => Err(Status::Unsupported),
    }
}

fn catalog<T: Accelerator>(
    requested: &[Metric],
    enumerate: impl FnOnce() -> Result<Vec<Slot<T>>, Status>,
) -> Vec<Device> {
    let metrics = [Metric::Gpu, Metric::Vram]
        .into_iter()
        .filter(|metric| requested.contains(metric));
    if metrics.clone().next().is_none() {
        return Vec::new();
    }
    let cards = match enumerate() {
        Ok(cards) if !cards.is_empty() => cards,
        other => {
            let status = other.err().unwrap_or(Status::Unsupported);
            return metrics.map(|m| Device::absent(m, status)).collect();
        }
    };
    let mut devices = Vec::with_capacity(cards.len() * 2);
    for (index, Slot { id, service }) in cards.into_iter().enumerate() {
        // A sleeping or detached driver can retain a statistics dictionary.
        // A stale snapshot must not make a new grant look available.
        let stats = id.as_ref().map_err(|e| *e).and_then(|_| {
            let stats = service.stats()?;
            service.active().then_some(stats).ok_or(Status::Missing)
        });
        for metric in metrics.clone() {
            let status = stats
                .as_ref()
                .map_err(|e| *e)
                .and_then(|s| counter(&service, s, metric.kind()))
                .err()
                .unwrap_or(Status::Ready);
            let reason = match (metric, status) {
                (Metric::Vram, Status::Unsupported) => Some("没有可核验的独立显存用量和容量"),
                _ => status.reason(),
            };
            devices.push(Device {
                metric,
                label: format!("GPU {index}"),
                id: id
                    .as_ref()
                    .ok()
                    .filter(|_| status == Status::Ready)
                    .cloned(),
                status,
                reason,
            });
        }
    }
    devices
}

fn sample<T: Accelerator>(cards: Vec<Slot<T>>, kind: Kind, id: &str) -> Result<Raw, Status> {
    let mut missing = Status::Missing;
    for Slot { id: key, service } in cards {
        if key == Err(Status::Denied) {
            missing = Status::Denied;
        }
        if key.as_deref() != Ok(id) {
            continue;
        }
        let stats = service.stats()?;
        let raw = match counter(&service, &stats, kind)? {
            Counter::Activity(n) => {
                Raw::Gpu(T::read(n).filter(|&v| v <= 100).ok_or(Status::Missing)?)
            }
            Counter::Dedicated { used, total } => Raw::Vram {
                used: T::read(used)
                    .filter(|&v| v <= total)
                    .ok_or(Status::Missing)?,
                total,
            },
        };
        return service.active().then_some(raw).ok_or(Status::Missing);
    }
    Err(missing)
}

#[cfg(target_os = "macos")]
pub(super) fn list(requested: &[Metric]) -> Vec<Device> {
    catalog(requested, iokit::cards)
}

#[cfg(target_os = "macos")]
pub(super) fn probe(kind: Kind, id: &str) -> Result<Raw, Status> {
    if !matches!(kind, Kind::Gpu | Kind::Vram) {
        return Err(Status::Unsupported);
    }
    sample(iokit::cards()?, kind, id)
}

#[cfg(test)]
mod tests;
