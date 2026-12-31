//! IOKit only. No Metal device initialization, GPU commands, process
//! enumeration or registry dumps. All handles belong to this worker call.
use super::{slots, Accelerator, Slot, Status, LIMIT};
use objc2_core_foundation::{
    CFBoolean, CFData, CFDictionary, CFNumber, CFRetained, CFString, CFType,
};
use objc2_io_kit::{
    io_object_t, kIOReturnNotPermitted as NOT_PERMITTED, kIOReturnNotPrivileged as NOT_PRIVILEGED,
    kIOReturnSuccess, kIOReturnUnsupported as UNSUPPORTED, IOIteratorIsValid, IOIteratorNext,
    IOObjectRelease, IORegistryEntryCreateCFProperty, IORegistryEntryGetParentEntry,
    IORegistryEntryGetRegistryEntryID, IORegistryEntryInPlane, IOServiceGetMatchingServices,
    IOServiceMatching,
};

pub(super) struct Object(io_object_t);

impl Drop for Object {
    fn drop(&mut self) {
        IOObjectRelease(self.0);
    }
}

fn check(code: libc::kern_return_t) -> Result<(), Status> {
    if code == kIOReturnSuccess {
        return Ok(());
    }
    Err(match code as u32 {
        NOT_PRIVILEGED | NOT_PERMITTED => Status::Denied,
        UNSUPPORTED => Status::Unsupported,
        _ => Status::Missing,
    })
}

fn boot() -> Result<String, Status> {
    let mut bytes = [0_u8; 37];
    let mut size = bytes.len();
    // SAFETY: the fixed buffer includes the trailing NUL of uuid_string_t.
    // A null newp and zero newlen make this a read-only sysctl.
    if unsafe {
        libc::sysctlbyname(
            c"kern.bootsessionuuid".as_ptr(),
            bytes.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    if size != bytes.len() || bytes[36] != 0 {
        return Err(Status::Unsupported);
    }
    String::from_utf8(bytes[..36].to_vec()).map_err(|_| Status::Unsupported)
}

pub(super) fn cards() -> Result<Vec<Slot<Object>>, Status> {
    let boot = boot()?;
    let mut raw = 0;
    // SAFETY: class name is NUL terminated. IOServiceGetMatchingServices
    // consumes the matching dictionary (upcast to immutable CFDictionary)
    // and writes a single owned iterator. Zero selects the default port.
    unsafe {
        let dictionary = IOServiceMatching(c"IOAccelerator".as_ptr()).ok_or(Status::Missing)?;
        let matching = CFRetained::cast_unchecked::<CFDictionary>(dictionary);
        check(IOServiceGetMatchingServices(0, Some(matching), &mut raw))?;
    }
    if raw == 0 {
        return Ok(Vec::new());
    }
    let iter = Object(raw);
    let mut entries = Vec::new();
    loop {
        let next = IOIteratorNext(iter.0);
        if next == 0 {
            if !IOIteratorIsValid(iter.0) {
                return Err(Status::Missing);
            }
            return slots(&boot, entries);
        }
        entries.push(Object(next));
        if entries.len() > LIMIT {
            return Err(Status::Unsupported);
        }
    }
}

type Dictionary = CFRetained<CFDictionary<CFType, CFType>>;

// The generated binding models io_name_t as a pointer to a fixed array.
fn service_plane() -> [libc::c_char; 128] {
    let mut plane = [0; 128];
    for (dst, src) in plane.iter_mut().zip(b"IOService") {
        *dst = *src as libc::c_char;
    }
    plane
}

impl Object {
    fn property(&self, name: &str) -> Option<CFRetained<CFType>> {
        // SAFETY: valid entry and key, default allocator and no flags.
        unsafe { IORegistryEntryCreateCFProperty(self.0, Some(&CFString::from_str(name)), None, 0) }
    }

    fn dictionary(&self, name: &str) -> Option<Dictionary> {
        let dict = self.property(name)?.downcast::<CFDictionary>().ok()?;
        // SAFETY: IOKit creates a property-list snapshot. All keys and
        // values are CF objects. Individual number types are checked below.
        Some(unsafe { CFRetained::cast_unchecked(dict) })
    }

    fn vendor(&self) -> Result<u32, Status> {
        let value = match self.property("vendor-id") {
            Some(value) => value,
            None => {
                let mut parent = 0;
                // SAFETY: one immediate IOService provider and an owned
                // result on success. Do not search unrelated PCI ancestors.
                check(unsafe {
                    IORegistryEntryGetParentEntry(self.0, &mut service_plane(), &mut parent)
                })?;
                if parent == 0 {
                    return Err(Status::Unsupported);
                }
                Object(parent)
                    .property("vendor-id")
                    .ok_or(Status::Unsupported)?
            }
        };
        if let Some(data) = value.downcast_ref::<CFData>() {
            if data.len() == 4 {
                return Ok(u32::from_le_bytes(
                    data.to_vec().try_into().map_err(|_| Status::Unsupported)?,
                ));
            }
        }
        value
            .downcast::<CFNumber>()
            .ok()
            .and_then(Self::read)
            .and_then(|v| v.try_into().ok())
            .ok_or(Status::Unsupported)
    }
}

impl Accelerator for Object {
    type Stats = Dictionary;
    type Number = CFRetained<CFNumber>;

    fn registry_id(&self) -> Result<u64, Status> {
        let mut id = 0;
        // SAFETY: valid entry and an aligned u64 out pointer.
        check(unsafe { IORegistryEntryGetRegistryEntryID(self.0, &mut id) })?;
        Ok(id)
    }

    fn stats(&self) -> Result<Self::Stats, Status> {
        self.dictionary("PerformanceStatistics")
            .ok_or(Status::Unsupported)
    }

    fn number(stats: &Self::Stats, key: &str) -> Option<Self::Number> {
        stats
            .get(&CFString::from_str(key))?
            .downcast::<CFNumber>()
            .ok()
            .filter(|n| !n.is_float_type())
    }

    fn read(number: Self::Number) -> Option<u64> {
        if number.is_float_type() {
            return None;
        }
        number.as_i64()?.try_into().ok()
    }

    fn vram_info(&self) -> Result<(u32, u64), Status> {
        let limit = self
            .property("VRAM,totalMB")
            .and_then(|value| value.downcast::<CFNumber>().ok())
            .and_then(Self::read)
            .ok_or(Status::Unsupported)?;
        Ok((self.vendor()?, limit))
    }

    fn active(&self) -> bool {
        // A powered-down discrete card can retain stale counters.
        if let Some(info) = self.dictionary("AGCInfo") {
            if !powered(&info) {
                return false;
            }
        }
        // SAFETY: verify the same owned service is still attached.
        unsafe { IORegistryEntryInPlane(self.0, &mut service_plane()) }
    }
}

fn powered(info: &Dictionary) -> bool {
    let Some(off) = info.get(&CFString::from_str("poweredOffByAGC")) else {
        return true;
    };
    if let Some(flag) = off.downcast_ref::<CFBoolean>() {
        return !flag.as_bool();
    }
    off.downcast::<CFNumber>().ok().and_then(Object::read) == Some(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_values_must_be_integer_cf_numbers_and_power_flags_are_not_usage() {
        let key = CFString::from_str("Device Utilization %");
        let flag = CFString::from_str("poweredOffByAGC");
        let dict = |busy: &CFType, off: &CFType| {
            CFDictionary::<CFType, CFType>::from_slices(&[&key, &flag], &[busy, off])
        };
        let usage = |stats: &Dictionary| {
            Object::number(stats, "Device Utilization %").and_then(Object::read)
        };
        let stats = dict(&CFNumber::new_i64(0), CFBoolean::new(true));
        assert_eq!(usage(&stats), Some(0));
        assert!(!powered(&stats));
        let stats = dict(CFBoolean::new(true), &CFNumber::new_i32(0));
        assert_eq!(usage(&stats), None);
        assert!(powered(&stats));
        let stats = dict(&CFNumber::new_f64(55.5), &CFNumber::new_i64(1));
        assert_eq!(usage(&stats), None);
        assert!(!powered(&stats));
        assert_eq!(check(NOT_PERMITTED as i32), Err(Status::Denied));
        assert_eq!(check(NOT_PRIVILEGED as i32), Err(Status::Denied));
        assert_eq!(check(UNSUPPORTED as i32), Err(Status::Unsupported));
    }
}
