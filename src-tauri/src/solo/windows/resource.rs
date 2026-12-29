use super::*;
use std::{os::windows::ffi::OsStrExt, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{FreeLibrary, HANDLE},
    Storage::FileSystem::GetDiskFreeSpaceExW,
    System::LibraryLoader::{
        BeginUpdateResourceW, EndUpdateResourceW, FindResourceW, LoadLibraryExW, LoadResource,
        LockResource, SizeofResource, UpdateResourceW, LOAD_LIBRARY_AS_DATAFILE_EXCLUSIVE,
    },
};

const RESOURCE: &str = "无法设置或验证程序名称、版本和图标。";
const UNAVAILABLE: &str = "无法确认输出位置的可用空间。";
const ICON_ID: u16 = 32512;
const LANG: u16 = 0x0409;

fn path_z(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}

pub(super) fn space(dir: &Path) -> Result<u64, &'static str> {
    let mut available = 0;
    // SAFETY: the UTF-16 path and output live for the entire system call.
    let ok = unsafe {
        GetDiskFreeSpaceExW(path_z(dir).as_ptr(), &mut available, null_mut(), null_mut())
    };
    if ok == 0 {
        return Err(UNAVAILABLE);
    }
    Ok(available)
}

fn wide(text: &str) -> Vec<u8> {
    text.encode_utf16()
        .chain(Some(0))
        .flat_map(u16::to_le_bytes)
        .collect()
}

fn pad(bytes: &mut Vec<u8>) {
    bytes.resize(bytes.len().next_multiple_of(4), 0);
}

// VERSIONINFO uses UTF-16 lengths for strings and byte lengths for binary
// blocks. A child starts on a DWORD boundary; padding is outside its length.
fn block(key: &str, text: bool, value: &[u8], children: &[Vec<u8>]) -> Vec<u8> {
    let mut bytes = vec![0, 0];
    bytes.extend(((if text { value.len() / 2 } else { value.len() }) as u16).to_le_bytes());
    bytes.extend(u16::from(text).to_le_bytes());
    bytes.extend(wide(key));
    pad(&mut bytes);
    bytes.extend(value);
    for child in children {
        pad(&mut bytes);
        bytes.extend(child);
    }
    let len = (bytes.len() as u16).to_le_bytes();
    bytes[..2].copy_from_slice(&len);
    bytes
}

fn version(manifest: &Manifest) -> Result<Vec<u8>, &'static str> {
    let parts = manifest
        .edition
        .split('.')
        .map(str::parse::<u16>)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| RESOURCE)?;
    let [major, minor, patch] = parts.as_slice() else {
        return Err(RESOURCE);
    };
    let high = (u32::from(*major) << 16) | u32::from(*minor);
    let low = u32::from(*patch) << 16;
    let fixed = [
        0xfeef04bd, 0x10000, high, low, high, low, 0x3f, 0, 0x40004, 1, 0, 0, 0,
    ]
    .into_iter()
    .flat_map(u32::to_le_bytes)
    .collect::<Vec<_>>();
    let name = manifest.program.as_str();
    let edition = manifest.edition.as_str();
    let file = format!("{name}.exe");
    let fields = [
        ("FileDescription", name),
        ("ProductName", name),
        ("OriginalFilename", file.as_str()),
        ("InternalName", name),
        ("FileVersion", edition),
        ("ProductVersion", edition),
        ("Comments", "本地生成 · 未签名"),
    ]
    .map(|(key, value)| block(key, true, &wide(value), &[]));
    let table = block("040904B0", true, &[], &fields);
    let strings = block("StringFileInfo", true, &[], &[table]);
    let translation = block("Translation", false, &[9, 4, 0xb0, 4], &[]);
    let vars = block("VarFileInfo", true, &[], &[translation]);
    Ok(block("VS_VERSION_INFO", false, &fixed, &[strings, vars]))
}

pub(super) struct Identity {
    png: Vec<u8>,
    group: Vec<u8>,
    version: Vec<u8>,
}
impl Identity {
    pub(super) fn for_bundle(bundle: &Bundle) -> Result<Self, &'static str> {
        let icon = if let Some(key) = &bundle.manifest.icon {
            bundle.file(key).ok_or(RESOURCE)?
        } else {
            include_bytes!("../../../gen/icons/icon.png")
        };
        let (width, height) =
            image::ImageReader::with_format(std::io::Cursor::new(icon), image::ImageFormat::Png)
                .into_dimensions()
                .map_err(|_| RESOURCE)?;
        if !(16..=256).contains(&width) || width != height {
            return Err("请选择 16 至 256 像素的正方形 PNG 图标。");
        }
        let rgba = image::load_from_memory_with_format(icon, image::ImageFormat::Png)
            .map_err(|_| RESOURCE)?
            .into_rgba8();
        let mut png = std::io::Cursor::new(Vec::new());
        rgba.write_to(&mut png, image::ImageFormat::Png)
            .map_err(|_| RESOURCE)?;
        let png = png.into_inner();
        let mut group = vec![
            0,
            0,
            1,
            0,
            1,
            0,
            width as u8,
            height as u8,
            0,
            0,
            1,
            0,
            32,
            0,
        ];
        group.extend((png.len() as u32).to_le_bytes());
        group.extend(1u16.to_le_bytes());
        Ok(Self {
            png,
            group,
            version: version(&bundle.manifest)?,
        })
    }
    fn entries(&self) -> [(u16, u16, &[u8]); 3] {
        [
            (3, 1, &self.png),
            (14, ICON_ID, &self.group),
            (16, 1, &self.version),
        ]
    }
    pub(super) fn apply(&self, path: &Path) -> Result<(), &'static str> {
        // SAFETY: update the private, closed, same-volume template copy only.
        // Resource IDs use Win32 MAKEINTRESOURCEW; all buffers live through commit.
        unsafe {
            let handle = BeginUpdateResourceW(path_z(path).as_ptr(), 0);
            if handle.is_null() {
                return Err(RESOURCE);
            }
            let ok = self.entries().into_iter().all(|(kind, id, data)| {
                UpdateResourceW(
                    handle,
                    kind as *const u16,
                    id as *const u16,
                    LANG,
                    data.as_ptr().cast(),
                    data.len() as u32,
                ) != 0
            });
            if EndUpdateResourceW(handle, i32::from(!ok)) == 0 || !ok {
                return Err(RESOURCE);
            }
        }
        Ok(())
    }
    pub(super) fn verify(&self, path: &Path) -> Result<(), &'static str> {
        // SAFETY: map as data only, never resolve imports or run its entry point.
        // No resource pointers escape the lifetime of the mapping.
        unsafe {
            let handle = LoadLibraryExW(
                path_z(path).as_ptr(),
                null_mut(),
                LOAD_LIBRARY_AS_DATAFILE_EXCLUSIVE,
            );
            if handle.is_null() {
                return Err(RESOURCE);
            }
            let valid = self.entries().into_iter().all(|(kind, id, data)| {
                let resource = FindResourceW(handle, id as *const u16, kind as *const u16);
                if resource.is_null() || SizeofResource(handle, resource) as usize != data.len() {
                    return false;
                }
                let loaded: HANDLE = LoadResource(handle, resource);
                if loaded.is_null() {
                    return false;
                }
                let ptr = LockResource(loaded).cast::<u8>();
                !ptr.is_null() && std::slice::from_raw_parts(ptr, data.len()) == data
            });
            FreeLibrary(handle);
            if !valid {
                return Err(RESOURCE);
            }
        }
        Ok(())
    }
}
