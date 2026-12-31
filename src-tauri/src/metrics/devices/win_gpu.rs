//! System-wide WDDM counters. No rendering device or process handles.
use super::{Device, Kind, Metric, Raw, Status};
use crate::metrics::platform::opaque;

#[cfg(windows)]
mod native;

#[derive(Clone, Copy)]
struct Id {
    guid: u128,
    luid: u64,
}
impl Id {
    fn key(self) -> String {
        opaque(format!("wddm:{}:{}", self.guid, self.luid))
    }
}

// D3DKMT_ADAPTERTYPE.Value bit positions from d3dkmthk.h.
const RENDER: u32 = 1;
const SOFTWARE: u32 = 1 << 2;
const HYBRID_INTEGRATED: u32 = 1 << 5;
const INDIRECT: u32 = 1 << 6;
const PARAVIRTUAL: u32 = 1 << 7;
const TEST_ONLY: u32 = 1 << 14;

#[derive(Clone, Copy)]
struct Layout {
    flags: u32,
    physical: u32,
    nodes: u32,
    segments: u32,
}

#[derive(Clone, Copy)]
struct Sizes {
    video: u64,
    dedicated_system: u64,
    local: u64,
    nonlocal: u64,
}

trait Adapter {
    fn id(&self) -> Result<Id, Status>;
    fn layout(&self) -> Result<Layout, Status>;
    fn sizes(&self) -> Result<Sizes, Status>;
    fn running_time(&self, node: u32) -> Result<i64, Status>;
    fn resident(&self, segment: u32) -> Result<(u32, u64), Status>;
}

enum Source {
    Engines(u32),
    Dedicated { segments: u32, total: u64 },
}

// Discover static limits and topology without querying activity. Failure of
// either counter family must leave the other available for the same adapter.
fn source(card: &impl Adapter, layout: Layout, kind: Kind) -> Result<Source, Status> {
    let flags = layout.flags;
    if flags & RENDER == 0
        || flags & (SOFTWARE | INDIRECT | PARAVIRTUAL | TEST_ONLY) != 0
        || layout.physical != 1
    {
        return Err(Status::Unsupported);
    }
    match kind {
        Kind::Gpu if (1..=64).contains(&layout.nodes) => Ok(Source::Engines(layout.nodes)),
        Kind::Vram if flags & HYBRID_INTEGRATED == 0 && (1..=64).contains(&layout.segments) => {
            let sizes = card.sizes()?;
            // UMA may report a local segment group. Require a separate
            // non-local group and unambiguous, bounded dedicated video RAM.
            if sizes.local == 0
                || sizes.nonlocal == 0
                || sizes.dedicated_system != 0
                || !(1..=1 << 53).contains(&sizes.video)
            {
                return Err(Status::Unsupported);
            }
            Ok(Source::Dedicated {
                segments: layout.segments,
                total: sizes.video,
            })
        }
        _ => Err(Status::Unsupported),
    }
}

fn keys(cards: &[impl Adapter]) -> Vec<Result<String, Status>> {
    let ids: Vec<_> = cards.iter().map(Adapter::id).collect();
    ids.iter()
        .map(|&id| {
            let id = id?;
            // LUID routes the statistics request. Neither an enumeration
            // index nor a LUID alone is a persistent device identity.
            if id.guid == 0
                || id.luid == 0
                || ids
                    .iter()
                    .flatten()
                    .filter(|v| v.guid == id.guid || v.luid == id.luid)
                    .count()
                    != 1
            {
                Err(Status::Unsupported)
            } else {
                Ok(id.key())
            }
        })
        .collect()
}

fn catalog<A: Adapter>(
    requested: &[Metric],
    enumerate: impl FnOnce() -> Result<Vec<A>, Status>,
) -> Vec<Device> {
    let metrics = [Metric::Gpu, Metric::Vram]
        .into_iter()
        .filter(|m| requested.contains(m));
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
    let mut out = Vec::with_capacity(2 * cards.len());
    for (i, (card, id)) in cards.iter().zip(keys(&cards)).enumerate() {
        let layout = id.as_ref().map_err(|&e| e).and_then(|_| card.layout());
        for metric in metrics.clone() {
            let status = layout
                .and_then(|l| source(card, l, metric.kind()))
                .err()
                .unwrap_or(Status::Ready);
            let scope = if metric == Metric::Gpu {
                "最忙引擎"
            } else {
                "专用显存"
            };
            out.push(Device {
                metric,
                label: format!("GPU {i} · {scope}"),
                id: id
                    .as_ref()
                    .ok()
                    .filter(|_| status == Status::Ready)
                    .cloned(),
                status,
                reason: status.reason(),
            });
        }
    }
    out
}

fn sample(cards: &[impl Adapter], kind: Kind, key: &str) -> Result<Raw, Status> {
    let ids = keys(cards);
    let index = ids
        .iter()
        .position(|v| v.as_deref() == Ok(key))
        .ok_or_else(|| {
            if ids.contains(&Err(Status::Denied)) {
                Status::Denied
            } else {
                Status::Missing
            }
        })?;
    let card = &cards[index];
    let raw = match source(card, card.layout()?, kind)? {
        Source::Engines(count) => {
            let mut times = Vec::with_capacity(count as usize);
            for i in 0..count {
                times.push(u64::try_from(card.running_time(i)?).map_err(|_| Status::Missing)?);
            }
            Raw::GpuEngines(times)
        }
        Source::Dedicated { segments, total } => {
            let mut used = None;
            for i in 0..segments {
                let (aperture, bytes) = card.resident(i)?;
                match aperture {
                    0 => {
                        used = Some(
                            used.unwrap_or(0u64)
                                .checked_add(bytes)
                                .ok_or(Status::Missing)?,
                        );
                    }
                    1 => (), // Apertures address system memory.
                    _ => return Err(Status::Missing),
                }
            }
            let used = used.ok_or(Status::Unsupported)?;
            if used > total {
                return Err(Status::Missing);
            }
            Raw::Vram { used, total }
        }
    };
    if card.id()?.key() != key {
        return Err(Status::Missing);
    }
    Ok(raw)
}

#[cfg(windows)]
pub(super) fn list(requested: &[Metric]) -> Vec<Device> {
    catalog(requested, native::enumerate)
}

#[cfg(windows)]
pub(super) fn probe(kind: Kind, id: &str) -> Result<Raw, Status> {
    sample(&native::enumerate()?, kind, id)
}

#[cfg(test)]
mod tests;
