//! Windows exports are always made from the bundled build. No caller can
//! substitute a file as a template or ask the exporter to patch an original.
use super::{
    archive::{self, Template, CANCELLED},
    content::Bundle,
    Manifest, Receipt,
};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
mod resource;
use resource::Identity;

const INVALID: &str = "需要未签名的 Windows x64 独立运行时模板。";
const EXISTS: &str = "同名文件已存在，请更改程序名或输出文件夹。";
const IO: &str = "无法写入目标文件夹，请检查权限和可用空间。";

// Tauri patches the first bundle-type marker in the linked house. The nested
// executable contains its own marker. Keep its actual bytes (not a pointer)
// after the house's ordinary .rdata strings using COFF subsection ordering.
// SAFETY: this is immutable byte data in a read-only data section.
#[cfg(feature = "embed-solo")]
#[unsafe(link_section = ".rdata$zzFairySolo")]
static WINDOWS_HOST: [u8; include_bytes!("../../gen/solo-template/windows-x64.exe").len()] =
    *include_bytes!("../../gen/solo-template/windows-x64.exe");

#[cfg(feature = "embed-solo")]
pub fn bundled() -> Template {
    Template {
        bytes: &WINDOWS_HOST,
        sha256: env!("FAIRY_SOLO_SHA256"),
        build: super::BUILD,
        system: "windows",
        arch: "x64",
    }
}

pub fn filename(program: &str) -> Result<String, &'static str> {
    let stem = program
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["LPT", "COM"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|tail| {
            matches!(
                tail,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if reserved
        || stem.is_empty()
        || program.trim() != program
        || program.ends_with('.')
        || program.to_ascii_lowercase().ends_with(".exe")
        || program.chars().any(|c| {
            c.is_control()
                || matches!(
                    c,
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\u{202e}' | '\u{202d}'
                )
        })
    {
        return Err("程序名无效或属于 Windows 保留名称，请勿填写 .exe 后缀。");
    }
    Ok(format!("{program}.exe"))
}

pub fn check_image<R: Read + Seek>(file: &mut R) -> Result<(), &'static str> {
    // Only PE32+ x64 GUI applications, never DLLs, installers or signed inputs.
    let mut dos = [0; 64];
    file.rewind().map_err(|_| INVALID)?;
    file.read_exact(&mut dos).map_err(|_| INVALID)?;
    if &dos[..2] != b"MZ" {
        return Err(INVALID);
    }
    let offset = u32::from_le_bytes(dos[60..64].try_into().unwrap());
    if !(64..=1024 * 1024).contains(&offset) {
        return Err(INVALID);
    }
    file.seek(SeekFrom::Start(u64::from(offset)))
        .map_err(|_| INVALID)?;
    let mut pe = [0u8; 176];
    file.read_exact(&mut pe).map_err(|_| INVALID)?;
    let word = |i: usize| u16::from_le_bytes(pe[i..i + 2].try_into().unwrap());
    if &pe[..4] != b"PE\0\0"
        || word(4) != 0x8664
        || word(6) == 0
        || word(20) < 152
        || word(22) & 0x2002 != 2
        || word(24) != 0x20b
        || word(92) != 2
        || pe[168..176].iter().any(|b| *b != 0)
    {
        return Err(INVALID);
    }
    Ok(())
}

fn room(
    dir: &Path,
    available: u64,
    template: usize,
    content: &Bundle,
) -> Result<PathBuf, &'static str> {
    let name = filename(&content.manifest.program)?;
    let path = dir.join(name);
    if path.try_exists().map_err(|_| IO)? {
        return Err(EXISTS);
    }
    if (template as u64) * 2 + content.payload.len() as u64 + 2 * 1024 * 1024 > available {
        return Err("目标卷可用空间不足，请选择其他文件夹。");
    }
    Ok(path)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Output {
    pub name: String,
    pub bytes: u64,
    pub signed: bool,
    pub receipt: Receipt,
}

impl Template {
    pub fn export_windows(
        &self,
        dir: &Path,
        bundle: &Bundle,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Output, &'static str> {
        self.export_windows_with_progress(dir, bundle, cancelled, &|_| {})
    }
    pub fn export_windows_with_progress(
        &self,
        dir: &Path,
        bundle: &Bundle,
        cancelled: &impl Fn() -> bool,
        progress: &impl Fn(&'static str),
    ) -> Result<Output, &'static str> {
        if cancelled() {
            return Err(CANCELLED);
        }
        self.check(&bundle.manifest)?;
        let receipt = bundle
            .manifest
            .verify(&bundle.payload)
            .map_err(|_| "公开内容校验失败，请重新预检。")?;
        check_image(&mut std::io::Cursor::new(self.bytes))?;
        if self.bytes.windows(12).any(|b| b == b"NullsoftInst") {
            return Err(INVALID);
        }
        let identity = Identity::for_bundle(bundle)?;
        if !dir.is_absolute() || !dir.is_dir() {
            return Err(IO);
        }
        let path = room(dir, resource::space(dir)?, self.bytes.len(), bundle)?;
        progress("writing");
        let mut tmp = tempfile::Builder::new()
            .prefix(".fairy-export-")
            .suffix(".tmp")
            .tempfile_in(dir)
            .map_err(|_| IO)?;
        for chunk in self.bytes.chunks(64 * 1024) {
            if cancelled() {
                return Err(CANCELLED);
            }
            tmp.write_all(chunk).map_err(|_| IO)?;
        }
        tmp.as_file().sync_all().map_err(|_| IO)?;
        let tmp = tmp.into_temp_path();
        if cancelled() {
            return Err(CANCELLED);
        }
        identity.apply(&tmp)?;
        archive::append(&tmp, bundle, cancelled)?;
        progress("checking");
        let result = archive::open(&tmp, cancelled)?;
        if result.manifest != bundle.manifest || result.payload != bundle.payload {
            return Err("成品回读不一致。");
        }
        check_image(&mut File::open(&tmp).map_err(|_| IO)?)?;
        identity.verify(&tmp)?;
        let bytes = fs::metadata(&tmp).map_err(|_| IO)?.len();
        if cancelled() {
            return Err(CANCELLED);
        }
        tmp.persist_noclobber(&path).map_err(|e| {
            if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                EXISTS
            } else {
                IO
            }
        })?;
        Ok(Output {
            name: filename(&bundle.manifest.program)?,
            bytes,
            signed: false,
            receipt,
        })
    }
}

#[cfg(test)]
mod tests;
