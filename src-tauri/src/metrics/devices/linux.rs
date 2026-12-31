use super::*;
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
};

pub(super) struct System {
    drm: PathBuf,
    block: PathBuf,
    boot: PathBuf,
}
impl System {
    pub(super) fn native() -> Self {
        Self {
            drm: "/sys/class/drm".into(),
            block: "/sys/block".into(),
            boot: "/proc/sys/kernel/random/boot_id".into(),
        }
    }
}

fn read(path: &Path) -> Result<String, Status> {
    let mut value = String::new();
    fs::File::open(path)?
        .take(4096)
        .read_to_string(&mut value)?;
    Ok(value.trim().to_owned())
}
fn number(dir: &Path, file: &str) -> Result<u64, Status> {
    read(&dir.join(file))?.parse().map_err(|_| Status::Missing)
}
fn key(sys: &System, dir: &Path, disk: bool) -> Result<String, Status> {
    // DRM card numbers and block names can both be recycled. Require the
    // hardware ID for GPUs and the kernel's boot-scoped disk sequence for disks.
    let identity = if disk {
        let seq = number(dir, "diskseq")?;
        let boot = read(&sys.boot)?;
        if boot.is_empty() || seq == 0 {
            return Err(Status::Unsupported);
        }
        format!("disk:{boot}:{seq}")
    } else {
        let unique = read(&dir.join("unique_id"))?;
        let digits = unique.trim_start_matches("0x");
        if digits.is_empty()
            || !digits.bytes().all(|b| b.is_ascii_hexdigit())
            || digits.bytes().all(|b| b == b'0')
        {
            return Err(Status::Unsupported);
        }
        format!("drm:{digits}")
    };
    Ok(crate::metrics::platform::opaque(identity))
}

struct Slot {
    label: String,
    dir: PathBuf,
}
fn slots(sys: &System, disk: bool) -> Result<Vec<Slot>, Status> {
    let mut slots = Vec::new();
    for entry in fs::read_dir(if disk { &sys.block } else { &sys.drm })?.take(4096) {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if disk {
            if !path.join("device").is_dir()
                || path.join("partition").exists()
                || name.len() > 40
                || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                continue;
            }
            slots.push(Slot {
                label: format!("物理磁盘 {name}"),
                dir: path,
            });
        } else if let Some(index) = name
            .strip_prefix("card")
            .and_then(|s| s.parse::<u32>().ok())
        {
            slots.push(Slot {
                label: format!("GPU {index}"),
                dir: path.join("device"),
            });
        }
        if slots.len() == 64 {
            break;
        }
    }
    slots.sort_by(|a, b| a.label.cmp(&b.label));
    Ok(slots)
}

fn support(sys: &System, metric: Metric, dir: &Path) -> Result<String, Status> {
    let fields: &[&str] = match metric {
        Metric::Gpu => &["gpu_busy_percent", "unique_id"],
        Metric::Vram => &["mem_info_vram_used", "mem_info_vram_total", "unique_id"],
        Metric::DiskBusy => &["diskseq", "stat"],
        _ => return Err(Status::Unsupported),
    };
    for field in fields {
        match fs::File::open(dir.join(field)) {
            Ok(_) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(Status::Unsupported),
            Err(e) => return Err(e.into()),
        }
    }
    key(sys, dir, metric == Metric::DiskBusy)
}
pub(super) fn list(sys: &System) -> Vec<Device> {
    let mut devices = vec![];
    for metric in EXTENSIONS {
        match slots(sys, metric == Metric::DiskBusy) {
            Err(status) => devices.push(Device::absent(metric, status)),
            Ok(slots) if slots.is_empty() => {
                devices.push(Device::absent(metric, Status::Unsupported))
            }
            Ok(slots) => {
                for slot in slots {
                    let key = support(sys, metric, &slot.dir);
                    let status = key.as_ref().err().copied().unwrap_or(Status::Ready);
                    devices.push(Device {
                        metric,
                        label: slot.label,
                        id: key.ok(),
                        status,
                        reason: status.reason(),
                    });
                }
            }
        }
    }
    let mut seen = std::collections::BTreeSet::new();
    let duplicates: std::collections::BTreeSet<_> = devices
        .iter()
        .filter_map(|d| d.id.clone().map(|id| (d.metric, id)))
        .filter(|v| !seen.insert(v.clone()))
        .collect();
    for d in &mut devices {
        if d.id
            .as_ref()
            .is_some_and(|id| duplicates.contains(&(d.metric, id.clone())))
        {
            d.id = None;
            d.status = Status::Unsupported;
            d.reason = Some("设备标识不唯一");
        }
    }
    devices
}

fn locate(sys: &System, disk: bool, id: &str) -> Result<PathBuf, Status> {
    let mut found = None;
    let mut missing = Status::Missing;
    for slot in slots(sys, disk)? {
        match key(sys, &slot.dir, disk) {
            Ok(key) if key == id => {
                if found.is_some() {
                    return Err(Status::Unsupported);
                }
                found = Some(slot.dir);
            }
            Err(Status::Denied) => missing = Status::Denied,
            _ => (),
        }
    }
    found.ok_or(missing)
}
pub(super) fn probe(sys: &System, kind: Kind, id: &str) -> Result<Raw, Status> {
    let disk = kind == Kind::DiskBusy;
    let dir = locate(sys, disk, id)?;
    let raw = match kind {
        Kind::Gpu => Raw::Gpu(number(&dir, "gpu_busy_percent")?),
        Kind::Vram => Raw::Vram {
            used: number(&dir, "mem_info_vram_used")?,
            total: number(&dir, "mem_info_vram_total")?,
        },
        Kind::DiskBusy => {
            // Field 10 is milliseconds with I/O in progress. Field 11 is
            // queue-weighted time and can legitimately exceed wall time.
            let stat = read(&dir.join("stat"))?;
            Raw::DiskBusy(
                stat.split_ascii_whitespace()
                    .nth(9)
                    .and_then(|v| v.parse().ok())
                    .ok_or(Status::Missing)?,
            )
        }
        _ => return Err(Status::Unsupported),
    };
    if key(sys, &dir, disk)?.as_str() != id {
        return Err(Status::Missing);
    }
    Ok(raw)
}

#[cfg(test)]
pub(crate) fn synthetic_gpu(root: &Path, at: u64) -> crate::metrics::Reading {
    use crate::metrics::{Baseline, Reading};
    let sys = System {
        drm: root.join("drm"),
        block: root.join("block"),
        boot: root.join("boot"),
    };
    let id = key(&sys, &sys.drm.join("card0/device"), false).unwrap();
    let raw = probe(&sys, Kind::Gpu, &id);
    let values = Baseline::default().update(Kind::Gpu, raw, at, at);
    Reading::new(Metric::Gpu, Some(&id), at, values)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metrics::Baseline;
    fn fixture() -> (tempfile::TempDir, System) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sys = System {
            drm: root.join("drm"),
            block: root.join("block"),
            boot: root.join("boot"),
        };
        fs::write(&sys.boot, "test-boot").unwrap();
        for (card, id, busy) in [("card0", "a01", "15"), ("card2", "b02", "88")] {
            let item = sys.drm.join(card).join("device");
            fs::create_dir_all(&item).unwrap();
            fs::write(item.join("unique_id"), id).unwrap();
            fs::write(item.join("gpu_busy_percent"), busy).unwrap();
            if card == "card2" {
                fs::write(item.join("mem_info_vram_used"), "900").unwrap();
                fs::write(item.join("mem_info_vram_total"), "1000").unwrap();
            }
        }
        let disk = sys.block.join("nvme0n1");
        fs::create_dir_all(disk.join("device")).unwrap();
        fs::write(disk.join("diskseq"), "7").unwrap();
        fs::write(
            disk.join("stat"),
            "1 42 500000 5000 0 0 2222 10 4 1200 88000",
        )
        .unwrap();
        (dir, sys)
    }
    #[test]
    fn gpu_identity_cannot_move_to_a_second_card_or_to_an_ambiguous_slot() {
        let (_dir, sys) = fixture();
        let first = sys.drm.join("card0/device");
        let other = sys.drm.join("card2/device");
        let a = key(&sys, &first, false).unwrap();
        let b = key(&sys, &other, false).unwrap();
        assert_ne!(a, b);
        assert!(matches!(probe(&sys, Kind::Gpu, &a), Ok(Raw::Gpu(15))));
        assert!(matches!(probe(&sys, Kind::Gpu, &b), Ok(Raw::Gpu(88))));
        assert_eq!(
            support(&sys, Metric::Vram, &first),
            Err(Status::Unsupported)
        );
        assert!(list(&sys)
            .iter()
            .any(|d| d.metric == Metric::Vram && d.id.as_ref() == Some(&b)));
        fs::write(first.join("unique_id"), "b02").unwrap();
        assert!(matches!(probe(&sys, Kind::Gpu, &a), Err(Status::Missing)));
        assert!(matches!(
            probe(&sys, Kind::Gpu, &b),
            Err(Status::Unsupported)
        ));
        assert!(list(&sys)
            .iter()
            .filter(|d| d.metric == Metric::Gpu)
            .all(|d| d.id.is_none()));
        fs::remove_dir_all(&first).unwrap();
        assert!(matches!(probe(&sys, Kind::Gpu, &b), Ok(Raw::Gpu(88))));
        fs::remove_file(other.join("gpu_busy_percent")).unwrap();
        assert_eq!(support(&sys, Metric::Gpu, &other), Err(Status::Unsupported));
        assert!(support(&sys, Metric::Vram, &other).is_ok());
    }
    #[test]
    fn vram_requires_an_explicit_limit_and_disk_busy_uses_elapsed_time_only() {
        let (_dir, sys) = fixture();
        let card = sys.drm.join("card2/device");
        let gpu = key(&sys, &card, false).unwrap();
        let mut b = Baseline::default();
        assert_eq!(
            b.update(Kind::Vram, probe(&sys, Kind::Vram, &gpu), 0, 0),
            Ok((90., 0.))
        );
        fs::write(card.join("mem_info_vram_total"), "0").unwrap();
        assert_eq!(
            b.update(Kind::Vram, probe(&sys, Kind::Vram, &gpu), 0, 0),
            Err(Status::Unsupported)
        );
        let disk = sys.block.join("nvme0n1");
        let id = key(&sys, &disk, true).unwrap();
        let mut sample = |at| b.update(Kind::DiskBusy, probe(&sys, Kind::DiskBusy, &id), at, at);
        assert_eq!(sample(0), Err(Status::Warming));
        assert_eq!(sample(5000), Ok((0., 0.)));
        fs::write(disk.join("stat"), "1 0 0 0 0 0 0 0 0 5950 0").unwrap();
        assert_eq!(sample(10000), Ok((95., 0.)));
        fs::write(disk.join("stat"), "1 0 0 0 0 0 0 0 0 42 0").unwrap();
        assert_eq!(sample(15000), Err(Status::Warming));
        fs::write(disk.join("diskseq"), "8").unwrap();
        assert_eq!(sample(20000), Err(Status::Missing));
        fs::remove_file(disk.join("stat")).unwrap();
        assert_eq!(
            support(&sys, Metric::DiskBusy, &disk),
            Err(Status::Unsupported)
        );
    }
}
