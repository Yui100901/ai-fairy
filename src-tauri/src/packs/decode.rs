use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use serde::Deserialize;
use std::{
    fs::{self, File},
    io::{Cursor, Read},
    path::{Component, Path, PathBuf},
};

pub const MAX_JSON: u64 = 1024 * 1024;
pub(super) const MAX_SOURCE: u64 = 32 * 1024 * 1024;
const MAX_DECODED: u64 = 384 * 1024 * 1024;
const MAX_SIDE: u32 = 16_384;
const TARGET: u32 = 384;

pub fn not_link(path: &Path) -> Result<fs::Metadata, String> {
    let metadata = path.symlink_metadata().map_err(|_| "文件或目录不存在")?;
    if metadata.is_symlink() {
        return Err("角色包不支持符号链接".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err("角色包不支持重解析点".into());
        }
    }
    Ok(metadata)
}

// Apply Windows device-name rules on all platforms so a portable pack
// cannot silently switch an ordinary file for a device when copied.
fn invalid_name(component: &str) -> bool {
    if component.is_empty() || component.ends_with(['.', ' ']) {
        return true;
    }
    let base = component
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        base.as_str(),
        "CON" | "NUL" | "AUX" | "PRN" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    base.strip_prefix("COM")
        .or_else(|| base.strip_prefix("LPT"))
        .is_some_and(|n| {
            matches!(
                n,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

pub fn child(dir: &Path, relative: &str) -> Result<PathBuf, String> {
    // Reject alternate Windows separators, drive letters, streams and URL schemes
    // on every OS. Check each component before descending into it.
    if relative.is_empty()
        || relative.contains([':', '\\', '*', '?', '"', '<', '>', '|'])
        || relative.chars().any(char::is_control)
        || relative.len() > 1024
        || relative.split('/').any(invalid_name)
    {
        return Err("仅允许包内相对路径".into());
    }
    not_link(dir)?;
    let mut path = dir.to_path_buf();
    for part in Path::new(relative).components() {
        let Component::Normal(name) = part else {
            return Err("路径超出角色目录".into());
        };
        path.push(name);
        not_link(&path)?;
    }
    Ok(path)
}

pub fn bytes(path: &Path, max: u64) -> Result<Vec<u8>, String> {
    let meta = not_link(path)?;
    if !meta.is_file() || meta.len() > max {
        return Err("文件类型或大小超出限制".into());
    }
    let mut data = Vec::new();
    File::open(path)
        .and_then(|file| file.take(max + 1).read_to_end(&mut data))
        .map_err(|_| "无法读取文件")?;
    if data.len() as u64 > max {
        return Err("文件大小超出限制".into());
    }
    super::receipt::record(path, &data)?;
    Ok(data)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub(super) frame_width: u32,
    pub(super) frame_height: u32,
    pub(super) columns: u32,
    pub(super) rows: u32,
    pub(super) frame_count: u32,
    pub(super) fps: f64,
}

impl Sheet {
    pub fn preflight(&self) -> Result<(), String> {
        let width = self
            .frame_width
            .checked_mul(self.columns)
            .ok_or("精灵图列数溢出")?;
        let height = self
            .frame_height
            .checked_mul(self.rows)
            .ok_or("精灵图行数溢出")?;
        check_size(width, height)?;
        self.check(width, height)
    }

    pub(super) fn check(&self, width: u32, height: u32) -> Result<(), String> {
        if self.frame_width == 0
            || self.frame_height == 0
            || self.columns == 0
            || self.rows == 0
            || !(1..=4096).contains(&self.frame_count)
            || !(1.0..=60.0).contains(&self.fps)
            || self.frame_width.checked_mul(self.columns) != Some(width)
            || self.frame_height.checked_mul(self.rows) != Some(height)
            || self.frame_count > self.columns.saturating_mul(self.rows)
        {
            return Err("精灵图的帧尺寸、行列、帧数或帧率无效".into());
        }
        Ok(())
    }
}

pub(super) fn check_size(width: u32, height: u32) -> Result<(), String> {
    if width == 0
        || height == 0
        || width > MAX_SIDE
        || height > MAX_SIDE
        || u64::from(width) * u64::from(height) * 4 > MAX_DECODED
    {
        return Err("图片尺寸超限或展开超过 384 MiB，请缩小后再试".into());
    }
    Ok(())
}

// Check each input's extension and signature *before* content deduplication.
pub(super) fn image(path: &Path) -> Result<Vec<u8>, String> {
    let format = match path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("webp") => ImageFormat::WebP,
        Some("png") => ImageFormat::Png,
        _ => return Err("仅支持 PNG 和 WebP 图片".into()),
    };
    let data = bytes(path, MAX_SOURCE)?;
    if image::guess_format(&data).ok() != Some(format) {
        return Err("图片格式与文件头不符".into());
    }
    Ok(data)
}

// Decode exactly the bytes checked and hashed by the normalizer. No second
// read of a mutable pack path, and no copying compressed metadata to the UI.
pub(super) fn source(data: &[u8], sheet: Option<&Sheet>) -> Result<DynamicImage, String> {
    let format = image::guess_format(data).map_err(|_| "图片文件头无效")?;
    let mut reader = ImageReader::with_format(Cursor::new(data), format);
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_DECODED);
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    reader.limits(limits);
    let decoder = reader.into_decoder().map_err(|_| "图片头损坏或超出限制")?;
    let (width, height) = decoder.dimensions();
    check_size(width, height)?;
    if decoder.total_bytes() > MAX_DECODED {
        return Err("解码内存超限".into());
    }
    if let Some(sheet) = sheet {
        sheet.check(width, height)?;
    }
    DynamicImage::from_decoder(decoder).map_err(|_| "图片无法解码".into())
}

pub(super) fn scaled(image: DynamicImage) -> image::RgbaImage {
    if image.width().max(image.height()) > TARGET {
        image.thumbnail(TARGET, TARGET).into_rgba8()
    } else {
        image.into_rgba8()
    }
}

pub(super) fn frame(data: &[u8]) -> Result<Vec<u8>, String> {
    png(&scaled(source(data, None)?))
}

pub(super) fn png(image: &image::RgbaImage) -> Result<Vec<u8>, String> {
    let mut out = Cursor::new(Vec::new());
    image
        .write_to(&mut out, ImageFormat::Png)
        .map_err(|_| "生成预览失败")?;
    Ok(out.into_inner())
}

pub fn valid_strip(data: &[u8], count: u32) -> bool {
    if count == 0 {
        return false;
    }
    ImageReader::with_format(Cursor::new(data), ImageFormat::Png)
        .into_dimensions()
        .is_ok_and(|(w, h)| {
            w.is_multiple_of(count)
                && (1..=TARGET).contains(&(w / count))
                && (1..=TARGET).contains(&h)
        })
}

#[test]
fn preflight_rejects_oversize_and_zero_sized_images() {
    assert!(check_size(0, 1).is_err());
    assert!(check_size(16384, 6144).is_ok());
    assert!(check_size(16384, 6145).is_err());
    assert!(check_size(u32::MAX, u32::MAX).is_err());
}

#[test]
fn relative_paths_exclude_ambiguous_names_on_every_os() {
    for name in [
        "",
        ".",
        "..",
        "nul",
        "PRN .png",
        "COM1.webp",
        "lpt².data",
        "pose.png ",
    ] {
        assert!(invalid_name(name), "{name}");
    }
    for name in ["pet.webp", "idle-1.png", "a.b.c", "composition", "动作"] {
        assert!(!invalid_name(name), "{name}");
    }
    assert!(!valid_strip(b"", 0));
}
