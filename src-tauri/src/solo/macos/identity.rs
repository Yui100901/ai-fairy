//! All paths are fixed. The user's program name and attribution enter the
//! property list as strings, never as XML or executable paths.
use crate::solo::{content::Bundle, scope::Scope, BUILD};
use image::{imageops, ImageFormat, ImageReader, RgbaImage};
use std::io::Cursor;

const INVALID: &str = "无法生成单宠应用的图标或公开清单，请重新预检。";
pub(super) const ENTRY: &str = "fairy-solo";
pub(super) const PET: &str = "Resources/Pet.fairy";

pub fn icon(bundle: &Bundle) -> Result<RgbaImage, &'static str> {
    let bytes = if let Some(key) = &bundle.manifest.icon {
        bundle.file(key).ok_or(INVALID)?
    } else {
        include_bytes!("../../../gen/icons/icon.png")
    };
    let (w, h) = ImageReader::with_format(Cursor::new(bytes), ImageFormat::Png)
        .into_dimensions()
        .map_err(|_| INVALID)?;
    if w != h || !(16..=256).contains(&w) {
        return Err(INVALID);
    }
    let image = image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .map_err(|_| INVALID)?
        .into_rgba8();
    if !image.pixels().any(|p| p[3] >= 16) {
        return Err(INVALID);
    }
    Ok(image)
}

fn icns(source: &RgbaImage) -> Result<Vec<u8>, &'static str> {
    let mut result = b"icns\0\0\0\0".to_vec();
    for (tag, side) in [(b"ic07", 128), (b"ic08", 256)] {
        let resized = imageops::resize(source, side, side, imageops::FilterType::Lanczos3);
        let mut output = Cursor::new(Vec::new());
        resized
            .write_to(&mut output, ImageFormat::Png)
            .map_err(|_| INVALID)?;
        let png = output.into_inner();
        result.extend_from_slice(tag);
        result.extend_from_slice(&((8 + png.len()) as u32).to_be_bytes());
        result.extend_from_slice(&png);
    }
    let len = result.len() as u32;
    result[4..8].copy_from_slice(&len.to_be_bytes());
    Ok(result)
}

pub(super) struct Identity {
    pub id: String,
    pub files: [(&'static str, Vec<u8>); 4],
}

impl Identity {
    pub fn build(bundle: &Bundle) -> Result<Self, &'static str> {
        let manifest = &bundle.manifest;
        let id = Scope::verified(manifest, &bundle.payload)
            .map_err(|_| INVALID)?
            .identifier();
        let mut info = plist::Dictionary::new();
        let build = BUILD.to_string();
        for (key, value) in [
            ("CFBundleIdentifier", id.as_str()),
            ("CFBundleName", manifest.program.as_str()),
            ("CFBundleDisplayName", &manifest.program),
            ("CFBundleExecutable", ENTRY),
            ("CFBundleIconFile", "Pet.icns"),
            ("CFBundlePackageType", "APPL"),
            ("CFBundleInfoDictionaryVersion", "6.0"),
            ("CFBundleShortVersionString", &manifest.edition),
            ("CFBundleVersion", &build),
            ("LSMinimumSystemVersion", "13.0"),
            (
                "NSHumanReadableCopyright",
                "详见 Contents/Resources/Credits.txt",
            ),
        ] {
            info.insert(key.into(), value.into());
        }
        info.insert("NSHighResolutionCapable".into(), true.into());
        let mut xml = Vec::new();
        plist::to_writer_xml(&mut xml, &info).map_err(|_| INVALID)?;
        let credits = format!(
            "{}  v{}\n{}\n",
            manifest.program,
            manifest.edition,
            manifest.credits.join("\n")
        );
        Ok(Self {
            id,
            files: [
                ("Info.plist", xml),
                ("Resources/Pet.icns", icns(&icon(bundle)?)?),
                (
                    "Resources/manifest.json",
                    serde_json::to_vec_pretty(manifest).map_err(|_| INVALID)?,
                ),
                ("Resources/Credits.txt", credits.into_bytes()),
            ],
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Bundle {
        let mut manifest =
            crate::solo::read(include_bytes!("../../../../docs/solo.sample.json")).unwrap();
        manifest.runtime.os = "macos".into();
        manifest.runtime.arch = "arm64".into();
        Bundle::new(manifest).unwrap()
    }

    #[test]
    fn finder_identity_preserves_names_and_credits_without_extra_permissions() {
        let mut bundle = fixture();
        bundle.manifest.program = "小白 & Xiao Bai".into();
        bundle.manifest.credits = vec!["示例 & 伙伴".into()];
        let identity = Identity::build(&bundle).unwrap();
        let info = plist::Value::from_reader_xml(identity.files[0].1.as_slice()).unwrap();
        let info = info.as_dictionary().unwrap();
        assert_eq!(
            info["CFBundleDisplayName"].as_string(),
            Some("小白 & Xiao Bai")
        );
        assert_eq!(info["CFBundleExecutable"].as_string(), Some(ENTRY));
        assert_eq!(
            info["CFBundleIdentifier"].as_string(),
            Some(identity.id.as_str())
        );
        assert_eq!(
            info["CFBundleShortVersionString"].as_string(),
            Some("1.0.0")
        );
        assert_eq!(info["LSMinimumSystemVersion"].as_string(), Some("13.0"));
        assert!(!info
            .keys()
            .any(|k| k.ends_with("UsageDescription") || k == "LSUIElement"));
        assert_eq!(
            crate::solo::read(&identity.files[2].1).unwrap(),
            bundle.manifest
        );
        assert!(std::str::from_utf8(&identity.files[3].1)
            .unwrap()
            .contains("示例 & 伙伴"));
        let data = &identity.files[1].1;
        assert_eq!(&data[..4], b"icns");
        assert_eq!(
            u32::from_be_bytes(data[4..8].try_into().unwrap()) as usize,
            data.len()
        );
        let mut at = 8;
        for (tag, size) in [(b"ic07", 128), (b"ic08", 256)] {
            assert_eq!(&data[at..at + 4], tag);
            let end = at + u32::from_be_bytes(data[at + 4..at + 8].try_into().unwrap()) as usize;
            let frame = image::load_from_memory(&data[at + 8..end]).unwrap();
            assert_eq!((frame.width(), frame.height()), (size, size));
            at = end;
        }
        assert_eq!(at, data.len());
        assert!(!identity.files.iter().any(|(key, _)| *key == PET));
        bundle.manifest.edition = "1.0.1".into();
        assert_ne!(Identity::build(&bundle).unwrap().id, identity.id);
    }

    #[test]
    fn an_invalid_icon_cannot_hide_behind_the_default() {
        let mut bundle = fixture();
        bundle.append("icon.png", b"invalid").unwrap();
        assert!(Identity::build(&bundle).is_err());
    }
}
