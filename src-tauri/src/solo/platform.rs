//! Pick the local template and packaging backend from the host target.
//! Neither paths to executables nor a target OS are accepted from IPC.
use super::{archive::Template, content::Bundle, Receipt};
use std::path::Path;

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Signature {
    AdHoc,
    Developer,
    Notarized,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    pub name: String,
    pub bytes: u64,
    pub signed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub signature: Option<Signature>,
    pub receipt: Receipt,
}

#[cfg(any(not(feature = "embed-solo"), not(windows)))]
const MISSING: &str = "当前小屋构建未附带此平台的独立运行时。";

#[cfg(windows)]
mod native {
    use super::*;
    use crate::solo::{archive, windows};
    #[cfg(feature = "embed-solo")]
    pub fn bundled() -> Result<Template, &'static str> {
        Ok(windows::bundled())
    }

    pub fn open(exe: &Path) -> Result<Bundle, &'static str> {
        windows::check_image(&mut std::fs::File::open(exe).map_err(|_| "无法读取程序信息。")?)?;
        archive::open(exe, &|| false)
    }

    #[cfg(feature = "embed-solo")]
    pub fn export(
        template: &Template,
        dir: &Path,
        bundle: &Bundle,
        cancelled: &impl Fn() -> bool,
        progress: &impl Fn(&'static str),
    ) -> Result<Output, &'static str> {
        let result = template.export_windows_with_progress(dir, bundle, cancelled, progress)?;
        Ok(Output {
            name: result.name,
            bytes: result.bytes,
            signed: result.signed,
            signature: None,
            receipt: result.receipt,
        })
    }

    // A debug host can still use the Windows reader, but it does not contain
    // the trusted runtime template. Keep the public platform entry fail-closed
    // so callers cannot reach the writer with an arbitrary (or installer)
    // image when `embed-solo` was not enabled.
    #[cfg(not(feature = "embed-solo"))]
    pub fn export(
        _template: &Template,
        _dir: &Path,
        _bundle: &Bundle,
        _cancelled: &impl Fn() -> bool,
        _progress: &impl Fn(&'static str),
    ) -> Result<Output, &'static str> {
        Err(MISSING)
    }
}

#[cfg(target_os = "linux")]
use super::linux as native;
#[cfg(target_os = "macos")]
use super::macos as native;
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
use unavailable as native;

#[cfg(feature = "embed-solo")]
pub use native::bundled;
pub use native::{export, open};

#[cfg(not(feature = "embed-solo"))]
pub fn bundled() -> Result<Template, &'static str> {
    Err(MISSING)
}

// Unsupported hosts never offer a template. Retain the original standalone
// reader for existing development builds with an appended archive.
#[cfg(not(windows))]
#[doc(hidden)]
pub mod unavailable {
    use super::*;
    pub fn open(exe: &Path) -> Result<Bundle, &'static str> {
        crate::solo::archive::open(exe, &|| false)
    }
    #[cfg(feature = "embed-solo")]
    pub fn bundled() -> Result<Template, &'static str> {
        Err(MISSING)
    }
    pub fn export(
        _: &Template,
        _: &Path,
        _: &Bundle,
        _: &impl Fn() -> bool,
        _: &impl Fn(&'static str),
    ) -> Result<Output, &'static str> {
        Err(MISSING)
    }
}

#[cfg(windows)]
pub use super::windows::filename;
#[cfg(not(windows))]
pub fn filename(program: &str) -> Result<String, &'static str> {
    portable_name(program, std::env::consts::OS)
}

#[cfg(any(not(windows), test))]
fn portable_name(program: &str, os: &str) -> Result<String, &'static str> {
    let suffix = match os {
        "macos" => ".app",
        "linux" => ".AppImage",
        _ => return Err("当前系统不支持独立程序导出。"),
    };
    if !super::safe(program, 48)
        || program.starts_with('.')
        || program.ends_with('.')
        || program.contains([':', '/', '*', '?', '"', '|', '\u{202e}', '\u{202d}'])
        || program
            .to_ascii_lowercase()
            .ends_with(&suffix.to_ascii_lowercase())
    {
        return Err("请输入有效程序名，去掉路径、特殊符号和文件后缀。");
    }
    Ok(format!("{program}{suffix}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filename_belongs_to_the_local_backend_only() {
        for (os, suffix) in [("macos", ".app"), ("linux", ".AppImage")] {
            assert_eq!(
                portable_name("小白 2.1", os).unwrap(),
                format!("小白 2.1{suffix}")
            );
            for bad in [
                "",
                " .",
                ".隐藏",
                "..",
                "路径/分隔",
                r"..\路径",
                "x\0",
                "x\u{202e}",
                "X.",
                " A",
            ] {
                assert!(portable_name(bad, os).is_err());
            }
            assert!(portable_name(&format!("小白{suffix}").to_ascii_uppercase(), os).is_err());
        }
        assert!(portable_name("测试", "unknown").is_err());
        assert_eq!(
            serde_json::to_string(&Signature::AdHoc).unwrap(),
            r#""adHoc""#
        );
    }

    #[cfg(not(feature = "embed-solo"))]
    #[test]
    fn house_without_a_template_cannot_offer_an_export() {
        assert_eq!(bundled().err(), Some(MISSING));
    }

    #[cfg(not(feature = "embed-solo"))]
    #[test]
    fn house_without_a_template_never_calls_a_platform_writer() {
        let bundle = crate::solo::content::Bundle::new(
            crate::solo::read(include_bytes!("../../../docs/solo.sample.json")).unwrap(),
        )
        .unwrap();
        let template = Template {
            // This marker is intentionally an installer-like fixture. The
            // non-embedded entry must reject it before inspecting any bytes.
            bytes: b"NullsoftInst",
            sha256: "",
            system: "windows",
            arch: "x64",
            build: 0,
        };
        assert_eq!(
            export(
                &template,
                Path::new("/not-used"),
                &bundle,
                &|| false,
                &|_| {},
            )
            .err(),
            Some(MISSING)
        );
    }
}
