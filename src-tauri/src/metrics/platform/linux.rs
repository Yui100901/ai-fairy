use super::{Mount, Raw, Status};
use crate::metrics::sample::Counters;
use std::{
    ffi::CString,
    fs,
    io::{self, BufRead, BufReader, Read},
    path::Path,
};

fn ticks(line: &str) -> Result<Raw, Status> {
    let mut fields = line.split_ascii_whitespace();
    if fields.next() != Some("cpu") {
        return Err(Status::Missing);
    }
    let mut ticks = [0u64; 8];
    for count in &mut ticks {
        *count = fields
            .next()
            .and_then(|s| s.parse().ok())
            .ok_or(Status::Missing)?;
    }
    // guest and guest_nice are already part of user and nice. Count iowait
    // as idle. The kernel may revise it downward, so validate both deltas.
    let total = ticks
        .into_iter()
        .try_fold(0u64, u64::checked_add)
        .ok_or(Status::Missing)?;
    Ok(Raw::Cpu {
        total,
        busy: total - ticks[3] - ticks[4],
    })
}

pub(super) fn cpu() -> Result<Raw, Status> {
    let mut first = String::new();
    BufReader::new(fs::File::open("/proc/stat")?).read_line(&mut first)?;
    ticks(&first)
}

pub(super) fn memory() -> Result<Raw, Status> {
    let text = fs::read_to_string("/proc/meminfo")?;
    let bytes = |key: &str| {
        text.lines()
            .find_map(|line| {
                let mut fields = line.strip_prefix(key)?.split_ascii_whitespace();
                let kib = fields.next()?.parse::<u64>().ok()?;
                (fields.next() == Some("kB"))
                    .then_some(kib)?
                    .checked_mul(1024)
            })
            .ok_or(Status::Missing)
    };
    Ok(Raw::Capacity {
        available: bytes("MemAvailable:")?,
        total: bytes("MemTotal:")?,
    })
}

fn number(path: &Path) -> Result<u64, Status> {
    fs::read_to_string(path)?
        .trim()
        .parse()
        .map_err(|_| Status::Missing)
}

pub(super) fn network() -> Result<Counters, Status> {
    let mut counters = Counters::new();
    for entry in fs::read_dir("/sys/class/net")? {
        let dir = entry?.path();
        // A hardware-backed Ethernet/Wi-Fi interface only. Excludes lo,
        // bridge, tun/tap, veth and VLAN layers even when their names vary.
        if !dir.join("device").try_exists()?
            || number(&dir.join("type"))? != 1
            || fs::read_to_string(dir.join("operstate"))?.trim() != "up"
        {
            continue;
        }
        let id = number(&dir.join("ifindex"))?;
        let rx = number(&dir.join("statistics/rx_bytes"))?;
        let tx = number(&dir.join("statistics/tx_bytes"))?;
        if number(&dir.join("ifindex"))? != id {
            return Err(Status::Missing);
        }
        counters.insert(id, (rx, tx));
    }
    Ok(counters)
}

// Linux 6.8+ guarantees this ID is never recycled within the same
// boot. Compare the actual path's device to the mountinfo entry too.
fn unique_mount(root: &str, slot: &str) -> Option<u64> {
    let path = CString::new(root).ok()?;
    let (major, minor) = slot.split_once(':')?;
    // SAFETY: the path remains live and the zeroed record is only used
    // after statx succeeds and confirms support for the requested field.
    let info = unsafe {
        let mut info: libc::statx = std::mem::zeroed();
        if libc::statx(
            libc::AT_FDCWD,
            path.as_ptr(),
            libc::AT_NO_AUTOMOUNT | libc::AT_STATX_DONT_SYNC | libc::AT_SYMLINK_NOFOLLOW,
            libc::STATX_MNT_ID_UNIQUE,
            &mut info,
        ) != 0
        {
            return None;
        }
        info
    };
    (info.stx_mask & libc::STATX_MNT_ID_UNIQUE != 0
        && info.stx_dev_major == major.parse::<u32>().ok()?
        && info.stx_dev_minor == minor.parse::<u32>().ok()?)
    .then_some(info.stx_mnt_id)
}

fn mounted(
    line: &str,
    boot: Option<&str>,
    unique: impl FnOnce(&str, &str) -> Option<u64>,
) -> Option<Mount> {
    let (fields, device) = line.split_once(" - ")?;
    let mut cols = fields.split_ascii_whitespace();
    let slot = cols.nth(2)?;
    let root = cols
        .nth(1)?
        .replace(r"\040", " ")
        .replace(r"\011", "\t")
        .replace(r"\012", "\n")
        .replace(r"\134", "\\");
    let mut source = device.split_ascii_whitespace();
    let kind = source.next()?;
    let device = source.next()?;
    if !device.starts_with("/dev/") && !(root == "/" && kind == "overlay" && device == "overlay") {
        return None;
    }
    if root == "/" {
        // The selected scope is the system root itself, even on kernels
        // that cannot prove the identity of an additional mount.
        return Some(Mount::new(root, "系统卷 /".into(), "linux:system"));
    }
    let epoch = boot?;
    let identity = unique(&root, slot)?;
    Some(Mount::new(
        root,
        format!("本地卷 {slot}"),
        format!("linux:mount:{epoch}:{identity}"),
    ))
}

pub(super) fn mounts() -> Result<Vec<Mount>, Status> {
    let mut mounts = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    // The boot nonce is only an input to the opaque local ID. Neither it
    // nor a device path is stored, logged, or returned over IPC.
    let epoch = fs::read_to_string("/proc/sys/kernel/random/boot_id").ok();
    let boot = epoch.as_deref().map(str::trim).filter(|id| id.len() == 36);
    const MAX_TABLE: usize = 4 * 1024 * 1024;
    let mut table = Vec::new();
    fs::File::open("/proc/self/mountinfo")?
        .take(MAX_TABLE as u64 + 1)
        .read_to_end(&mut table)?;
    if table.len() > MAX_TABLE {
        return Err(Status::Unsupported);
    }
    // An unrelated non-UTF-8 mount must not hide all local volumes.
    for line in table
        .split(|b| *b == b'\n')
        .filter_map(|line| std::str::from_utf8(line).ok())
    {
        if let Some(m) = mounted(line, boot, unique_mount) {
            if !seen.insert(m.volume.label.clone()) {
                continue;
            }
            if m.root == "/" {
                mounts.insert(0, m);
            } else {
                mounts.push(m);
            }
            if mounts.len() == 128 {
                break;
            }
        }
    }
    Ok(mounts)
}

pub(super) fn capacity(path: &str) -> Result<Raw, Status> {
    let root = CString::new(path).map_err(|_| Status::Missing)?;
    let mut fs = std::mem::MaybeUninit::uninit();
    // SAFETY: the string remains live and statvfs initializes the entire
    // output record on success. No filesystem contents are opened.
    let fs = unsafe {
        if libc::statvfs(root.as_ptr(), fs.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error().into());
        }
        fs.assume_init()
    };
    let bytes = |count| {
        u64::try_from(u128::from(fs.f_frsize) * u128::from(count)).map_err(|_| Status::Missing)
    };
    Ok(Raw::Capacity {
        available: bytes(fs.f_bavail)?,
        total: bytes(fs.f_blocks)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn linux_ignores_guest_duplicates_and_never_exports_mount_paths() {
        assert!(matches!(
            ticks("cpu 1 2 3 40 5 6 7 8 9 10"),
            Ok(Raw::Cpu {
                total: 72,
                busy: 27
            })
        ));
        assert!(ticks("cpu 0 1 x").is_err());
        let line = r"300 20 8:1 / /mnt/secret\040folder rw - ext4 /dev/sda1 rw";
        let m = mounted(line, Some("boot-a"), |_, _| Some(42)).unwrap();
        assert_eq!(m.root, "/mnt/secret folder");
        assert!(!serde_json::to_string(&m.volume).unwrap().contains("secret"));
        assert!(mounted(
            "300 20 0:1 / /mnt rw - nfs server:/folder rw",
            None,
            unique_mount
        )
        .is_none());
        assert!(mounted(line, None, |_, _| Some(42)).is_none());
        assert!(mounted(line, Some("boot-a"), |_, _| None).is_none());
        for (epoch, id) in [("boot-a", 43), ("boot-b", 42)] {
            let replacement = mounted(line, Some(epoch), |_, _| Some(id)).unwrap();
            assert_ne!(m.volume.id, replacement.volume.id);
        }
        assert!(mounted("1 0 8:1 / / rw - ext4 /dev/sda1 rw", None, |_, _| None).is_some());
    }
}
