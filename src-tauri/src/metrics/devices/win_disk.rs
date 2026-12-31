//! Windows physical-disk time. Slot numbers only select counters for the
//! current call. They are never stored as device identities.
use super::{Device, Metric, Raw, Status};
use crate::metrics::platform::opaque;

#[cfg(windows)]
mod native;

#[derive(Debug, PartialEq)]
enum Identity {
    Key(String),
    Conflict,
}

struct Disk {
    slot: u32,
    path: Vec<u16>,
    key: Result<String, Status>,
}

// PhysicalDisk instances are "0", "0 C:" or "0 C: D:", even when the
// object and counter names are localized. Never use _Total, a volume or a
// prefix match (e.g. 1 vs 10). Don't pass a wildcard on to collection.
fn slot(path: &[u16]) -> Option<u32> {
    let text = String::from_utf16(path).ok()?;
    if text.contains(['*', '?']) {
        return None;
    }
    let (object, _) = text.rsplit_once('\\')?;
    let (_, instance) = object.strip_suffix(')')?.rsplit_once('(')?;
    // PDH appends #n to duplicate instances. Keep the slot visible to
    // the collision check even if the other instance lacks a suffix.
    let instance = instance.split_once('#').map_or(instance, |(name, _)| name);
    let mut parts = instance.split_ascii_whitespace();
    let number = parts.next()?;
    if !number.bytes().all(|b| b.is_ascii_digit())
        || !parts.all(|p| matches!(p.as_bytes(), [letter, b':'] if letter.is_ascii_alphabetic()))
    {
        return None;
    }
    number.parse().ok().filter(|&n| n != u32::MAX)
}

fn disks(
    paths: &[u16],
    key: impl Fn(u32) -> Result<Identity, Status>,
) -> Result<Vec<Disk>, Status> {
    let mut disks = Vec::new();
    for path in paths.split(|&c| c == 0).take_while(|p| !p.is_empty()) {
        let Some(slot) = slot(path) else { continue };
        if disks.len() == 64 {
            // A partial inventory could hide an ambiguous assignment.
            return Err(Status::Unsupported);
        }
        // Windows flags only ONE of two colliding hardware IDs and
        // randomizes its GUID. We cannot tell which other disk is its peer.
        let key = match key(slot) {
            Ok(Identity::Conflict) => return Err(Status::Unsupported),
            Ok(Identity::Key(id)) => Ok(id),
            Err(status) => Err(status),
        };
        disks.push(Disk {
            slot,
            path: path.iter().copied().chain([0]).collect(),
            key: if path.contains(&u16::from(b'#')) {
                Err(Status::Unsupported)
            } else {
                key
            },
        });
    }
    if disks.is_empty() {
        return Err(Status::Unsupported);
    }
    Ok(disks)
}

fn unique(disk: &Disk, disks: &[Disk]) -> bool {
    disks
        .iter()
        .filter(|other| disk.slot == other.slot || (disk.key.is_ok() && disk.key == other.key))
        .nth(1)
        .is_none()
}

fn catalog(disks: Result<Vec<Disk>, Status>) -> Vec<Device> {
    let metric = Metric::DiskBusy;
    let disks = match disks {
        Ok(disks) => disks,
        Err(status) => return vec![Device::absent(metric, status)],
    };
    disks
        .iter()
        .map(|disk| {
            let ambiguous = !unique(disk, &disks);
            let status = if ambiguous {
                Status::Unsupported
            } else {
                disk.key.as_ref().err().copied().unwrap_or(Status::Ready)
            };
            Device {
                metric,
                label: format!("物理磁盘 {}", disk.slot),
                id: disk.key.as_ref().ok().filter(|_| !ambiguous).cloned(),
                status,
                reason: if ambiguous {
                    Some("设备标识不唯一")
                } else {
                    status.reason()
                },
            }
        })
        .collect()
}

fn sample(
    disks: &[Disk],
    id: &str,
    read: impl FnOnce(&[u16]) -> Result<Raw, Status>,
    verify: impl FnOnce(u32) -> Result<Identity, Status>,
) -> Result<Raw, Status> {
    let Some(disk) = disks.iter().find(|d| d.key.as_deref() == Ok(id)) else {
        return Err(if disks.iter().any(|d| d.key == Err(Status::Denied)) {
            Status::Denied
        } else {
            Status::Missing
        });
    };
    if !unique(disk, disks) {
        return Err(Status::Unsupported);
    }
    let raw = read(&disk.path)?;
    match verify(disk.slot)? {
        Identity::Conflict => Err(Status::Unsupported),
        Identity::Key(key) if key == id => Ok(raw),
        Identity::Key(_) => Err(Status::Missing),
    }
}

fn identity(guid: u128, random: bool) -> Result<Identity, Status> {
    if random || guid == 0 {
        return Err(Status::Unsupported);
    }
    Ok(Identity::Key(opaque(format!(
        "windows:physical-disk:{guid:032x}"
    ))))
}

// STORAGE_DEVICE_DESCRIPTOR.Version is the size of the fixed structure,
// Size includes any appended properties. Reject even a plausible bus type
// if the driver didn't return a complete, internally consistent descriptor.
fn descriptor_header(data: &[u8], required: usize) -> Result<(), Status> {
    if data.len() < 8 {
        return Err(Status::Unsupported);
    }
    let version = u32::from_le_bytes(data[..4].try_into().unwrap()) as usize;
    let size = u32::from_le_bytes(data[4..8].try_into().unwrap()) as usize;
    if version < required || version > size || size > data.len() {
        return Err(Status::Unsupported);
    }
    Ok(())
}

// PERF_PRECISION_100NS_TIMER (PhysicalDisk.PercentIdleTime). Both fields
// are ticks from the provider. FILETIME is just the collection timestamp.
const IDLE_TIMER: u32 = 542_573_824;
fn raw(kind: u32, idle: i64, query: i64) -> Result<Raw, Status> {
    if kind != IDLE_TIMER {
        return Err(Status::Unsupported);
    }
    if idle < 0 || query <= 0 || idle > query {
        return Err(Status::Missing);
    }
    Ok(Raw::DiskIdle {
        idle: idle as u64,
        query: query as u64,
    })
}

#[cfg(windows)]
pub(super) fn list() -> Vec<Device> {
    catalog(native::inventory())
}

#[cfg(windows)]
pub(super) fn probe(id: &str) -> Result<Raw, Status> {
    sample(&native::inventory()?, id, native::read, native::key)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(instances: &[&str]) -> Vec<u16> {
        let mut buf = vec![];
        for instance in instances {
            buf.extend(format!(r"\物理磁盘({instance})\% 空闲时间").encode_utf16());
            buf.push(0);
        }
        buf.push(0);
        buf
    }

    #[test]
    fn localized_catalog_hides_drive_letters_and_only_reads_the_granted_device() {
        let paths = paths(&["_Total", "C:", "1 C: D:", "10", "2 *", "3", "x", "9"]);
        let records = || {
            disks(&paths, |n| match n {
                3 => Err(Status::Denied),
                9 => identity(909, true),
                _ => identity(n.into(), false),
            })
        };
        let items = catalog(records());
        assert_eq!(items.len(), 4);
        assert_eq!(items[0].label, "物理磁盘 1");
        let id = items[0].id.as_ref().unwrap();
        assert_eq!(id.len(), 64);
        assert_ne!(items[0].id, items[1].id);
        assert_eq!(items[2].status, Status::Denied);
        assert_eq!(items[3].status, Status::Unsupported);
        assert!(items[2..]
            .iter()
            .all(|d| d.id.is_none() && d.reason.is_some()));
        let result = sample(
            &records().unwrap(),
            id,
            |path| {
                assert_eq!(slot(&path[..path.len() - 1]), Some(1));
                raw(IDLE_TIMER, 0, 10)
            },
            |n| identity(n.into(), false),
        );
        assert!(matches!(result, Ok(Raw::DiskIdle { idle: 0, query: 10 })));
    }

    #[test]
    fn ambiguous_or_reassigned_devices_cannot_substitute_another_disk() {
        let id = "selected".to_owned();
        for names in [["0", "1"], ["0 C:", "0 D:"], ["0 C:", "0 C:#1"]] {
            let rows = disks(&paths(&names), |_| Ok(Identity::Key(id.clone()))).unwrap();
            assert!(matches!(
                sample(&rows, &id, |_| panic!(), |_| panic!()),
                Err(Status::Unsupported)
            ));
            assert!(catalog(Ok(rows)).iter().all(|d| d.id.is_none()));
        }
        let rows = disks(&paths(&["0"]), |_| Ok(Identity::Key(id.clone()))).unwrap();
        assert!(matches!(
            sample(
                &rows,
                &id,
                |_| raw(IDLE_TIMER, 1, 2),
                |_| identity(43, false)
            ),
            Err(Status::Missing)
        ));
        assert!(matches!(
            sample(&rows, "absent", |_| panic!(), |_| panic!()),
            Err(Status::Missing)
        ));
        assert_eq!(identity(0, false), Err(Status::Unsupported));
        assert!(matches!(
            disks(
                &paths(&["_Total", "1xyz", "*", "C:", "2 *", "-1", "4294967295"]),
                |_| panic!()
            ),
            Err(Status::Unsupported)
        ));
        assert!(matches!(
            disks(&paths(&["0"; 65]), |_| Ok(Identity::Key(id.clone()))),
            Err(Status::Unsupported)
        ));
    }

    #[test]
    fn conflict_blocks_the_unflagged_peer_in_either_order() {
        for flagged in [0, 1] {
            let rows = disks(&paths(&["0", "1"]), |slot| {
                if slot == flagged {
                    Ok(Identity::Conflict)
                } else {
                    identity(42, false)
                }
            });
            assert!(matches!(rows, Err(Status::Unsupported)));
        }
        let rows = disks(&paths(&["0"]), |_| Ok(Identity::Key("selected".into()))).unwrap();
        assert!(matches!(
            sample(
                &rows,
                "selected",
                |_| raw(IDLE_TIMER, 1, 2),
                |_| Ok(Identity::Conflict)
            ),
            Err(Status::Unsupported)
        ));
    }

    #[test]
    fn descriptor_lengths_must_cover_the_bus_and_fit_the_returned_bytes() {
        let mut data = [0u8; 48];
        for (version, size) in [(0u32, 0u32), (31, 40), (40, 39), (40, 49), (49, 49)] {
            data[..4].copy_from_slice(&version.to_le_bytes());
            data[4..8].copy_from_slice(&size.to_le_bytes());
            assert_eq!(descriptor_header(&data, 32), Err(Status::Unsupported));
        }
        data[..4].copy_from_slice(&40u32.to_le_bytes());
        data[4..8].copy_from_slice(&48u32.to_le_bytes());
        assert_eq!(descriptor_header(&data, 32), Ok(()));
        assert_eq!(descriptor_header(&data[..7], 32), Err(Status::Unsupported));
    }

    #[test]
    fn unsupported_counter_types_and_invalid_raw_values_never_produce_zero() {
        assert!(matches!(raw(0, 1, 2), Err(Status::Unsupported)));
        for (idle, query) in [(-1, 1), (0, 0), (2, 1)] {
            assert!(matches!(raw(IDLE_TIMER, idle, query), Err(Status::Missing)));
        }
        let item = catalog(Err(Status::Denied)).pop().unwrap();
        assert_eq!(item.status, Status::Denied);
        assert!(item.id.is_none());
    }
}
