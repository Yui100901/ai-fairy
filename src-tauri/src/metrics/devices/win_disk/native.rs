//! Query the system's PhysicalDisk provider instead of turning on diskperf
//! or leaving IOCTL_DISK_PERFORMANCE references active between samples.
use super::{descriptor_header, disks, identity, raw, Disk, Identity, Raw, Status, IDLE_TIMER};
use std::{
    mem::{offset_of, size_of},
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr,
};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::{
            GetLastError, ERROR_ACCESS_DENIED, ERROR_INVALID_FUNCTION, ERROR_NOT_SUPPORTED,
            INVALID_HANDLE_VALUE,
        },
        Storage::FileSystem::{
            BusTypeAta, BusTypeNvme, BusTypeSas, BusTypeSata, BusTypeUfs, CreateFileW,
            FILE_DEVICE_DISK, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        },
        System::{
            Ioctl::{
                PropertyStandardQuery, StorageDeviceProperty, IOCTL_STORAGE_GET_DEVICE_NUMBER_EX,
                IOCTL_STORAGE_QUERY_PROPERTY, STORAGE_DEVICE_DESCRIPTOR,
                STORAGE_DEVICE_FLAGS_RANDOM_DEVICEGUID_REASON_CONFLICT,
                STORAGE_DEVICE_FLAGS_RANDOM_DEVICEGUID_REASON_NOHWID, STORAGE_DEVICE_NUMBER_EX,
                STORAGE_PROPERTY_QUERY,
            },
            Performance::*,
            IO::DeviceIoControl,
        },
    },
};

fn error(code: u32) -> Status {
    match code {
        ERROR_ACCESS_DENIED | PDH_ACCESS_DENIED => Status::Denied,
        ERROR_INVALID_FUNCTION
        | ERROR_NOT_SUPPORTED
        | PDH_CSTATUS_NO_COUNTER
        | PDH_CSTATUS_NO_OBJECT
        | PDH_NOT_IMPLEMENTED => Status::Unsupported,
        _ => Status::Missing,
    }
}

fn check(code: u32) -> Result<(), Status> {
    if code == 0 {
        Ok(())
    } else {
        Err(error(code))
    }
}

struct Query(PDH_HQUERY);
impl Query {
    fn open() -> Result<Self, Status> {
        let mut handle = ptr::null_mut();
        // SAFETY: null data source selects local, real-time data.
        check(unsafe { PdhOpenQueryW(ptr::null(), 0, &mut handle) })?;
        Ok(Self(handle))
    }
}

impl Drop for Query {
    fn drop(&mut self) {
        // SAFETY: the query owns every counter added to it.
        unsafe { PdhCloseQuery(self.0) };
    }
}

pub(super) fn inventory() -> Result<Vec<Disk>, Status> {
    let query = Query::open()?;
    let mut counter = ptr::null_mut();
    // SAFETY: the localized path points into the aligned info buffer. Keep
    // that buffer and the query alive through wildcard expansion. Bound both
    // buffers and reject truncated results. No PdhCollectQueryData here.
    unsafe {
        check(PdhAddEnglishCounterW(
            query.0,
            w!(r"\PhysicalDisk(*)\% Idle Time"),
            0,
            &mut counter,
        ))?;
        let mut info = vec![PDH_COUNTER_INFO_W::default(); 128];
        let mut bytes = size_of_val(&*info) as u32;
        check(PdhGetCounterInfoW(
            counter,
            false,
            &mut bytes,
            info.as_mut_ptr(),
        ))?;
        // Providers can defer metadata for a wildcard. In that case
        // validate the exact instance type when taking the first sample.
        if !matches!(info[0].dwType, 0 | IDLE_TIMER) || info[0].szFullPath.is_null() {
            return Err(Status::Unsupported);
        }
        let mut paths = vec![0u16; 32_768];
        let mut len = paths.len() as u32;
        check(PdhExpandWildCardPathW(
            ptr::null(),
            info[0].szFullPath,
            paths.as_mut_ptr(),
            &mut len,
            PDH_REFRESHCOUNTERS,
        ))?;
        let paths = paths.get(..len as usize).ok_or(Status::Missing)?;
        if !paths.ends_with(&[0, 0]) {
            return Err(Status::Missing);
        }
        disks(paths, key)
    }
}

pub(super) fn read(path: &[u16]) -> Result<Raw, Status> {
    if path.last() != Some(&0) {
        return Err(Status::Missing);
    }
    let query = Query::open()?;
    let mut counter = ptr::null_mut();
    let mut kind = 0;
    let mut value = PDH_RAW_COUNTER::default();
    // SAFETY: only an expanded, NUL-terminated local path is accepted.
    // Read exactly one instance, never _Total or all matching counters.
    unsafe {
        check(PdhAddCounterW(query.0, path.as_ptr(), 0, &mut counter))?;
        check(PdhCollectQueryData(query.0))?;
        check(PdhGetRawCounterValue(counter, &mut kind, &mut value))?;
    }
    if !matches!(value.CStatus, PDH_CSTATUS_VALID_DATA | PDH_CSTATUS_NEW_DATA) {
        return Err(error(value.CStatus));
    }
    raw(kind, value.FirstValue, value.SecondValue)
}

pub(super) fn key(slot: u32) -> Result<Identity, Status> {
    let path: Vec<_> = format!(r"\\.\PhysicalDrive{slot}")
        .encode_utf16()
        .chain([0])
        .collect();
    // SAFETY: only a locally enumerated number can enter this path. Access
    // zero allows metadata queries, never reads or writes disk contents.
    let handle = unsafe {
        CreateFileW(
            path.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            ptr::null(),
            OPEN_EXISTING,
            0,
            ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return Err(error(unsafe { GetLastError() }));
    }
    // SAFETY: this successful CreateFileW handle is owned exactly once.
    let disk = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut number = STORAGE_DEVICE_NUMBER_EX::default();
    let size = size_of::<STORAGE_DEVICE_NUMBER_EX>() as u32;
    let mut bytes = 0;
    // SAFETY: synchronous metadata request with no input. The output
    // structure consists only of integers and a GUID.
    if unsafe {
        DeviceIoControl(
            disk.as_raw_handle(),
            IOCTL_STORAGE_GET_DEVICE_NUMBER_EX,
            ptr::null(),
            0,
            ptr::from_mut(&mut number).cast(),
            size,
            &mut bytes,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err(error(unsafe { GetLastError() }));
    }
    if bytes != size
        || number.Version != size
        || number.Size != size
        || number.DeviceType != FILE_DEVICE_DISK
        || number.DeviceNumber != slot
        || !matches!(number.PartitionNumber, 0 | u32::MAX)
    {
        return Err(Status::Unsupported);
    }
    if number.Flags & STORAGE_DEVICE_FLAGS_RANDOM_DEVICEGUID_REASON_CONFLICT != 0 {
        return Ok(Identity::Conflict);
    }
    fixed_bus(&disk)?;
    let random = number.Flags & STORAGE_DEVICE_FLAGS_RANDOM_DEVICEGUID_REASON_NOHWID != 0;
    let id = number.DeviceGuid;
    let guid = (u128::from(id.data1) << 96)
        | (u128::from(id.data2) << 80)
        | (u128::from(id.data3) << 64)
        | u128::from(u64::from_be_bytes(id.data4));
    identity(guid, random)
}

fn fixed_bus(disk: &OwnedHandle) -> Result<(), Status> {
    let request = STORAGE_PROPERTY_QUERY {
        PropertyId: StorageDeviceProperty,
        QueryType: PropertyStandardQuery,
        AdditionalParameters: [0],
    };
    let mut bytes = 0;
    let mut data = [0u8; 4096];
    // SAFETY: both buffers are live for this synchronous call. The variable
    // length descriptor stays bytes, including its driver-supplied BOOLEANs.
    if unsafe {
        DeviceIoControl(
            disk.as_raw_handle(),
            IOCTL_STORAGE_QUERY_PROPERTY,
            ptr::from_ref(&request).cast(),
            size_of::<STORAGE_PROPERTY_QUERY>() as u32,
            data.as_mut_ptr().cast(),
            data.len() as u32,
            &mut bytes,
            ptr::null_mut(),
        )
    } == 0
    {
        return Err(error(unsafe { GetLastError() }));
    }
    fixed_descriptor(data.get(..bytes as usize).ok_or(Status::Missing)?)
}

fn fixed_descriptor(data: &[u8]) -> Result<(), Status> {
    const BUS: usize = offset_of!(STORAGE_DEVICE_DESCRIPTOR, BusType);
    descriptor_header(data, BUS + 4)?;
    if data[offset_of!(STORAGE_DEVICE_DESCRIPTOR, RemovableMedia)] != 0
        || data[offset_of!(STORAGE_DEVICE_DESCRIPTOR, DeviceType)] != 0
    {
        return Err(Status::Unsupported);
    }
    let bus = i32::from_le_bytes(data[BUS..BUS + 4].try_into().unwrap());
    if [BusTypeAta, BusTypeSata, BusTypeNvme, BusTypeSas, BusTypeUfs].contains(&bus) {
        Ok(())
    } else {
        Err(Status::Unsupported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::Storage::FileSystem::{
        BusTypeFileBackedVirtual, BusTypeSpaces, BusTypeVirtual,
    };

    #[test]
    fn only_fixed_direct_access_disks_can_be_granted() {
        const BUS: usize = offset_of!(STORAGE_DEVICE_DESCRIPTOR, BusType);
        let mut data = [0u8; size_of::<STORAGE_DEVICE_DESCRIPTOR>()];
        data[BUS..BUS + 4].copy_from_slice(&BusTypeNvme.to_le_bytes());
        assert_eq!(fixed_descriptor(&data), Err(Status::Unsupported));
        let size = (data.len() as u32).to_le_bytes();
        data[..4].copy_from_slice(&size);
        data[4..8].copy_from_slice(&size);
        for bus in [BusTypeFileBackedVirtual, BusTypeSpaces, BusTypeVirtual] {
            data[BUS..BUS + 4].copy_from_slice(&bus.to_le_bytes());
            assert_eq!(fixed_descriptor(&data), Err(Status::Unsupported));
        }
        data[BUS..BUS + 4].copy_from_slice(&BusTypeNvme.to_le_bytes());
        assert_eq!(fixed_descriptor(&data), Ok(()));
        assert_eq!(fixed_descriptor(&data[..BUS + 3]), Err(Status::Unsupported));
        data[offset_of!(STORAGE_DEVICE_DESCRIPTOR, RemovableMedia)] = 1;
        assert_eq!(fixed_descriptor(&data), Err(Status::Unsupported));
    }
}
