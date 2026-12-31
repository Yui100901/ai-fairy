use super::{Mount, Raw, Status};
use crate::metrics::sample::Counters;
use std::{io, ptr};
use windows_sys::Win32::{
    Foundation::FILETIME,
    NetworkManagement::{
        IpHelper::*,
        Ndis::{IfOperStatusUp, MediaConnectStateConnected},
    },
    Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeNameForVolumeMountPointW,
    },
    System::{
        SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX},
        Threading::{GetActiveProcessorGroupCount, GetSystemTimes},
    },
};

fn check(ok: i32) -> Result<(), Status> {
    if ok == 0 {
        Err(io::Error::last_os_error().into())
    } else {
        Ok(())
    }
}

pub(super) fn cpu() -> Result<Raw, Status> {
    // GetSystemTimes reports only the calling processor group.
    if unsafe { GetActiveProcessorGroupCount() } != 1 {
        return Err(Status::Unsupported);
    }
    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    // SAFETY: each pointer refers to a separate writable FILETIME.
    check(unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) })?;
    let ticks = |t: FILETIME| u64::from(t.dwLowDateTime) | (u64::from(t.dwHighDateTime) << 32);
    let total = ticks(kernel)
        .checked_add(ticks(user))
        .ok_or(Status::Missing)?;
    Ok(Raw::Cpu {
        total,
        busy: total.checked_sub(ticks(idle)).ok_or(Status::Missing)?,
    })
}

pub(super) fn memory() -> Result<Raw, Status> {
    let mut m = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: the structure length matches the output buffer.
    check(unsafe { GlobalMemoryStatusEx(&mut m) })?;
    Ok(Raw::Capacity {
        available: m.ullAvailPhys,
        total: m.ullTotalPhys,
    })
}

pub(super) fn network() -> Result<Counters, Status> {
    let mut table = ptr::null_mut();
    let mut counters = Counters::new();
    // SAFETY: IP Helper owns the successful table through FreeMibTable.
    // Read only its documented variable-length row count and numeric fields.
    unsafe {
        let code = GetIfTable2(&mut table);
        if code != 0 {
            return Err(io::Error::from_raw_os_error(code as i32).into());
        }
        if table.is_null() {
            return Err(Status::Missing);
        }
        let rows = ptr::addr_of!((*table).Table).cast::<MIB_IF_ROW2>();
        for index in 0..(*table).NumEntries {
            let row = &*rows.add(index as usize);
            if matches!(
                row.Type,
                IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211 | IF_TYPE_WWANPP | IF_TYPE_WWANPP2
            ) && row.InterfaceAndOperStatusFlags._bitfield & 1 != 0
                && row.OperStatus == IfOperStatusUp
                && row.MediaConnectState == MediaConnectStateConnected
            {
                counters.insert(row.InterfaceLuid.Value, (row.InOctets, row.OutOctets));
            }
        }
        FreeMibTable(table.cast());
    }
    Ok(counters)
}

fn wide(root: &str) -> Vec<u16> {
    root.encode_utf16().chain([0]).collect()
}

pub(super) fn mounts() -> Result<Vec<Mount>, Status> {
    let mut mounts = Vec::new();
    // SAFETY: each path is a NUL-terminated drive root, guid is an owned
    // 64-wide-character buffer, never passed to the frontend.
    unsafe {
        let drives = GetLogicalDrives();
        if drives == 0 {
            return Err(io::Error::last_os_error().into());
        }
        for i in 0..26 {
            if drives & (1 << i) == 0 {
                continue;
            }
            let root = format!("{}:\\", char::from(b'A' + i));
            let name = wide(&root);
            let mut guid = [0u16; 64];
            if matches!(GetDriveTypeW(name.as_ptr()), 2 | 3)
                && GetVolumeNameForVolumeMountPointW(name.as_ptr(), guid.as_mut_ptr(), 64) != 0
            {
                mounts.push(Mount::new(
                    root.clone(),
                    root,
                    String::from_utf16_lossy(&guid),
                ));
            }
        }
    }
    Ok(mounts)
}

pub(super) fn capacity(path: &str) -> Result<Raw, Status> {
    let mut available = 0;
    let mut total = 0;
    // SAFETY: the root comes from local enumeration. The third output is optional.
    check(unsafe {
        GetDiskFreeSpaceExW(
            wide(path).as_ptr(),
            &mut available,
            &mut total,
            ptr::null_mut(),
        )
    })?;
    Ok(Raw::Capacity { available, total })
}
