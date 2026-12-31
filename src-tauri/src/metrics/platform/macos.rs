use super::{Mount, Raw, Status};
use crate::metrics::sample::Counters;
use std::{
    ffi::{CStr, CString},
    io, mem, ptr,
};

extern "C" {
    fn mach_port_deallocate(
        task: libc::mach_port_t,
        name: libc::mach_port_t,
    ) -> libc::kern_return_t;
}

pub(super) fn cpu() -> Result<Raw, Status> {
    let mut count = libc::HOST_CPU_LOAD_INFO_COUNT;
    // SAFETY: HOST_CPU_LOAD_INFO returns count integer ticks into this
    // fixed-size array. Release the host send right even on failure.
    let mut ticks = [0u32; libc::CPU_STATE_MAX as usize];
    #[allow(deprecated)]
    unsafe {
        let port = libc::mach_host_self();
        let rc = libc::host_statistics(
            port,
            libc::HOST_CPU_LOAD_INFO,
            ticks.as_mut_ptr().cast(),
            &mut count,
        );
        mach_port_deallocate(libc::mach_task_self(), port);
        if rc != libc::KERN_SUCCESS || count != libc::HOST_CPU_LOAD_INFO_COUNT {
            return Err(Status::Missing);
        }
    }
    let total = ticks.into_iter().map(u64::from).sum::<u64>();
    Ok(Raw::Cpu {
        busy: total - u64::from(ticks[libc::CPU_STATE_IDLE as usize]),
        total,
    })
}

pub(super) fn memory() -> Result<Raw, Status> {
    let mut mib = [libc::CTL_HW, libc::HW_MEMSIZE];
    let mut total = 0u64;
    let mut size = mem::size_of_val(&total);
    // SAFETY: all buffers are zeroed numeric records. Only the counters
    // populated by the supported host_statistics64 revision are read.
    #[allow(deprecated)]
    unsafe {
        if libc::sysctl(
            mib.as_mut_ptr(),
            2,
            ptr::addr_of_mut!(total).cast(),
            &mut size,
            ptr::null_mut(),
            0,
        ) != 0
        {
            return Err(io::Error::last_os_error().into());
        }
        let mut vm: libc::vm_statistics64 = mem::zeroed();
        let mut count = libc::HOST_VM_INFO64_COUNT;
        let port = libc::mach_host_self();
        let rc = libc::host_statistics64(
            port,
            libc::HOST_VM_INFO64,
            ptr::addr_of_mut!(vm).cast(),
            &mut count,
        );
        mach_port_deallocate(libc::mach_task_self(), port);
        let page = libc::sysconf(libc::_SC_PAGESIZE);
        if rc != libc::KERN_SUCCESS
            || page <= 0
            || (count as usize) * 4 < mem::offset_of!(libc::vm_statistics64, throttled_count)
        {
            return Err(Status::Missing);
        }
        let pages = u64::from(vm.active_count)
            + u64::from(vm.wire_count)
            + u64::from(vm.compressor_page_count);
        let used = pages.checked_mul(page as u64).ok_or(Status::Missing)?;
        Ok(Raw::Capacity {
            total,
            available: total.checked_sub(used).ok_or(Status::Missing)?,
        })
    }
}

// Darwin's SIOCGIFMEDIA request from <net/if.h>. Fetch the active status
// without asking for the supported media list or any address information.
// Darwin <net/if.h> wraps ifmediareq in #pragma pack(4), including
// on LP64. Default C pointer alignment would encode the wrong ioctl.
#[repr(C, packed(4))]
struct Media {
    name: [libc::c_char; libc::IFNAMSIZ],
    current: i32,
    mask: i32,
    status: i32,
    active: i32,
    count: i32,
    list: *mut i32,
}

const GET_MEDIA: libc::c_ulong = 0xc000_6938 | ((mem::size_of::<Media>() as libc::c_ulong) << 16);
#[cfg(target_pointer_width = "64")]
const _: () = assert!(mem::size_of::<Media>() == 44 && GET_MEDIA == 0xc02c_6938);

fn connected(name: [libc::c_char; libc::IFNAMSIZ]) -> Result<bool, Status> {
    // SAFETY: the socket is local to the ioctl and is never connected.
    // The _IOWR request encodes sizeof(ifmediareq), 'i' and command 56.
    unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_DGRAM, 0);
        if fd < 0 {
            return Err(io::Error::last_os_error().into());
        }
        let mut media = Media {
            name,
            ..mem::zeroed()
        };
        let rc = libc::ioctl(fd, GET_MEDIA, &mut media);
        let error = io::Error::last_os_error();
        libc::close(fd);
        if rc < 0 {
            return Err(error.into());
        }
        // IFM_AVALID and IFM_ACTIVE
        Ok(media.status & 3 == 3)
    }
}

pub(super) fn network() -> Result<Counters, Status> {
    let mut devices = Vec::new();
    // SAFETY: this list ends with index 0 and is freed before any other
    // fallible operation. Keep only BSD indices matching en<number>.
    unsafe {
        let list = libc::if_nameindex();
        if list.is_null() {
            return Err(io::Error::last_os_error().into());
        }
        let mut entry = list;
        while (*entry).if_index != 0 {
            let name = CStr::from_ptr((*entry).if_name).to_bytes();
            if name
                .strip_prefix(b"en")
                .is_some_and(|suffix| !suffix.is_empty() && suffix.iter().all(u8::is_ascii_digit))
            {
                devices.push((*entry).if_index);
            }
            entry = entry.add(1);
        }
        libc::if_freenameindex(list);
    }
    let mut counters = Counters::new();
    for index in devices {
        let mut mib = [
            libc::CTL_NET,
            libc::PF_LINK,
            libc::NETLINK_GENERIC,
            libc::IFMIB_IFDATA,
            index as i32,
            libc::IFDATA_GENERAL,
        ];
        let mut size = mem::size_of::<libc::ifmibdata>();
        // SAFETY: IFDATA_GENERAL writes one ifmibdata struct of size bytes.
        let info = unsafe {
            let mut info: libc::ifmibdata = mem::zeroed();
            if libc::sysctl(
                mib.as_mut_ptr(),
                6,
                ptr::addr_of_mut!(info).cast(),
                &mut size,
                ptr::null_mut(),
                0,
            ) != 0
            {
                return Err(io::Error::last_os_error().into());
            }
            if size != mem::size_of_val(&info) {
                return Err(Status::Missing);
            }
            info
        };
        let flags = (libc::IFF_UP | libc::IFF_RUNNING) as u32;
        if matches!(info.ifmd_data.ifi_type, 6 | 71)
            && info.ifmd_flags & flags == flags
            && connected(info.ifmd_name)?
        {
            counters.insert(
                u64::from(index),
                (info.ifmd_data.ifi_ibytes, info.ifmd_data.ifi_obytes),
            );
        }
    }
    Ok(counters)
}

fn string(buf: &[libc::c_char]) -> Option<String> {
    let bytes: Vec<_> = buf
        .iter()
        .take_while(|&&b| b != 0)
        .map(|&b| b as u8)
        .collect();
    String::from_utf8(bytes).ok()
}

// getattrlist returns the total byte length followed by the returned
// attribute bitmap and the requested fixed-width volume UUID.
#[repr(C)]
struct VolumeInfo {
    length: u32,
    returned: libc::attribute_set_t,
    uuid: libc::uuid_t,
}

fn volume_uuid(root: &str) -> Option<libc::uuid_t> {
    let path = CString::new(root).ok()?;
    // SAFETY: both structures contain only integer fields, and the output
    // buffer is sized for all requested attributes with 4-byte alignment.
    unsafe {
        let mut attrs: libc::attrlist = mem::zeroed();
        attrs.bitmapcount = libc::ATTR_BIT_MAP_COUNT;
        attrs.commonattr = libc::ATTR_CMN_RETURNED_ATTRS;
        attrs.volattr = libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID;
        let mut info: VolumeInfo = mem::zeroed();
        let size = mem::size_of_val(&info);
        if libc::getattrlist(
            path.as_ptr(),
            ptr::addr_of_mut!(attrs).cast(),
            ptr::addr_of_mut!(info).cast(),
            size,
            libc::FSOPT_NOFOLLOW,
        ) != 0
            || info.length as usize != size
            || info.returned.volattr & libc::ATTR_VOL_UUID == 0
            || info.uuid == [0; 16]
        {
            return None;
        }
        Some(info.uuid)
    }
}

fn identified(root: String, slot: &str, uuid: Option<libc::uuid_t>) -> Option<Mount> {
    // A system role is explicitly selected as such. A removable mount
    // never inherits permission from a recycled device slot or path.
    let (label, role) = match root.as_str() {
        "/" => ("系统卷 /".into(), "darwin:system"),
        "/System/Volumes/Data" => ("本机数据卷".into(), "darwin:data"),
        _ if root.starts_with("/Volumes/") && uuid.is_some() => {
            (format!("本地卷 disk{slot}"), "darwin:volume")
        }
        _ => return None,
    };
    let mut key = role.as_bytes().to_vec();
    if let Some(id) = uuid {
        key.extend_from_slice(&id)
    }
    Some(Mount::new(root, label, key))
}

pub(super) fn mounts() -> Result<Vec<Mount>, Status> {
    let mut entries: Vec<libc::statfs> = Vec::new();
    // SAFETY: getfsstat fills at most the allocated count. MNT_NOWAIT
    // uses cached mount metadata without refreshing all disks.
    unsafe {
        let count = libc::getfsstat(ptr::null_mut(), 0, libc::MNT_NOWAIT);
        if count < 0 {
            return Err(io::Error::last_os_error().into());
        }
        if count > 16384 {
            return Err(Status::Unsupported);
        }
        entries.reserve(count as usize + 1);
        let size = (count + 1) * mem::size_of::<libc::statfs>() as i32;
        let len = libc::getfsstat(entries.as_mut_ptr(), size, libc::MNT_NOWAIT);
        if len < 0 || len > count + 1 {
            return Err(Status::Missing);
        }
        entries.set_len(len as usize);
    }
    let mut mounts = Vec::new();
    for fs in entries {
        if fs.f_flags & libc::MNT_LOCAL as u32 == 0 {
            continue;
        }
        let (Some(root), Some(source)) = (string(&fs.f_mntonname), string(&fs.f_mntfromname))
        else {
            continue;
        };
        let Some(slot) = source.strip_prefix("/dev/disk") else {
            continue;
        };
        if !slot.bytes().all(|b| b.is_ascii_digit() || b == b's') {
            continue;
        }
        if root != "/" && root != "/System/Volumes/Data" && !root.starts_with("/Volumes/") {
            continue;
        }
        let uuid = volume_uuid(&root);
        if let Some(mount) = identified(root, slot, uuid) {
            mounts.push(mount)
        }
        if mounts.len() == 128 {
            break;
        }
    }
    Ok(mounts)
}

pub(super) fn capacity(path: &str) -> Result<Raw, Status> {
    let root = CString::new(path).map_err(|_| Status::Missing)?;
    // SAFETY: statfs writes one record on success for the local mount.
    let fs = unsafe {
        let mut fs = mem::MaybeUninit::uninit();
        if libc::statfs(root.as_ptr(), fs.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error().into());
        }
        fs.assume_init()
    };
    let bytes = |blocks: u64| {
        blocks
            .checked_mul(u64::from(fs.f_bsize))
            .ok_or(Status::Missing)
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
    fn recycled_slots_require_the_original_volume_uuid() {
        let volume = |uuid| identified("/Volumes/USB".into(), "3s1", uuid);
        assert!(volume(None).is_none());
        let first = volume(Some([1; 16])).unwrap();
        let other = volume(Some([2; 16])).unwrap();
        assert_ne!(first.volume.id, other.volume.id);
        assert!(!serde_json::to_string(&first.volume)
            .unwrap()
            .contains("USB"));
        assert!(identified("/".into(), "1s1", None).is_some());
    }
}
