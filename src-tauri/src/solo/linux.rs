//! Linux AppDir reader shared by the mounted and extracted application.
//! Resolve immutable resources from the real executable, never APPDIR,
//! command-line arguments or the caller's current working directory.
use super::{archive, content::Bundle};
use std::path::Path;

const PACK: &str = "usr/share/fairy-solo/content.pack";
const INVALID: &str = "独立程序结构或内容有误，请使用完整的 Linux x64 AppImage。";

pub fn open(exe: &Path) -> Result<Bundle, &'static str> {
    if !exe.is_absolute() || !exe.ends_with("usr/bin/fairy-solo") {
        return Err(INVALID);
    }
    let root = exe.ancestors().nth(3).ok_or(INVALID)?;
    let content = root.join(PACK);
    let info = content.symlink_metadata().map_err(|_| INVALID)?;
    if !info.is_file() || info.len() > (super::MAX_MANIFEST + super::MAX_PAYLOAD + 16 + 72) as u64 {
        return Err(INVALID);
    }
    // The host accepts a data resource only, never an appended executable.
    use std::io::Read;
    let mut prefix = [0; 16];
    std::fs::File::open(&content)
        .and_then(|mut file| file.read_exact(&mut prefix))
        .map_err(|_| INVALID)?;
    if &prefix != b"FAIRY-SOLO-DATA1" {
        return Err(INVALID);
    }
    archive::open(&content, &|| false)
}

#[cfg(not(feature = "embed-solo"))]
pub use super::platform::unavailable::export;
#[cfg(feature = "embed-solo")]
use archive::CANCELLED;
#[cfg(feature = "embed-solo")]
const IO: &str = "无法写入 AppImage，请检查可用空间与目标目录的权限。";
#[cfg(feature = "embed-solo")]
mod package;
#[cfg(feature = "embed-solo")]
mod squashfs;
#[cfg(feature = "embed-solo")]
pub use package::{bundled, export};

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn reads_only_its_own_resource_at_a_relocated_executable() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("测试 目录");
        let host = root.join("usr/bin/fairy-solo");
        let path = root.join(PACK);
        fs::create_dir_all(host.parent().unwrap()).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut sample: serde_json::Value =
            serde_json::from_slice(include_bytes!("../../../docs/solo.sample.json")).unwrap();
        sample["runtime"]["os"] = std::env::consts::OS.into();
        sample["runtime"]["arch"] = archive::architecture().into();
        let bundle =
            Bundle::new(crate::solo::read(sample.to_string().as_bytes()).unwrap()).unwrap();
        archive::save_resource(&path, &bundle, &|| false).unwrap();
        assert_eq!(open(&host).unwrap().manifest, bundle.manifest);
        assert!(open(Path::new("usr/bin/fairy-solo")).is_err());
        assert!(open(&root.join("fairy-solo")).is_err());
        let external = temp.path().join("content.pack");
        fs::rename(&path, &external).unwrap();
        assert!(open(&host).is_err());
        symlink(&external, &path).unwrap();
        assert!(open(&host).is_err());
    }
}
