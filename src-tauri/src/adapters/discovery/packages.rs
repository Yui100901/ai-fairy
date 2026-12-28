//! Current-user MSIX registrations. No directory walk of WindowsApps and
//! no dependency on the install volume, desktop process or a shell profile.
use std::{ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf, ptr};
use windows_sys::Win32::{
    Foundation::ERROR_SUCCESS,
    Storage::Packaging::Appx::{GetPackagePathByFullName, GetPackagesByPackageFamily},
};

pub(super) fn roots() -> Vec<PathBuf> {
    let mut paths = Vec::new();
    // Bound both name and path buffers. If an installation changes during
    // discovery or exceeds these limits we can still try other sources.
    let mut path = vec![0u16; 32768];
    for family in [
        "OpenAI.Codex_2p2nqsd0c76g0",
        "OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0",
        "OpenAI.ChatGPT_2p2nqsd0c76g0",
    ] {
        let wide: Vec<_> = family.encode_utf16().chain([0]).collect();
        let mut names = [ptr::null_mut(); 16];
        let mut buffer = vec![0u16; 4096];
        let mut count = names.len() as u32;
        let mut length = buffer.len() as u32;
        // SAFETY: wide is terminated, both output counts match actual writable
        // capacities, and the backing name buffer lives through the inner loop.
        let status = unsafe {
            GetPackagesByPackageFamily(
                wide.as_ptr(),
                &mut count,
                names.as_mut_ptr(),
                &mut length,
                buffer.as_mut_ptr(),
            )
        };
        if status != ERROR_SUCCESS {
            continue;
        }
        for full in names
            .into_iter()
            .take(count as usize)
            .filter(|p| !p.is_null())
        {
            let mut size = path.len() as u32;
            // SAFETY: full points to a terminated name returned by the successful
            // API call above. The output capacity is measured in UTF-16 units.
            let status = unsafe { GetPackagePathByFullName(full, &mut size, path.as_mut_ptr()) };
            if status == ERROR_SUCCESS && size > 1 && size as usize <= path.len() {
                let root = &path[..size as usize - 1]; // excludes the terminating NUL
                if !root.contains(&0) {
                    paths.push(PathBuf::from(OsString::from_wide(root)));
                }
            }
        }
    }
    paths
}
