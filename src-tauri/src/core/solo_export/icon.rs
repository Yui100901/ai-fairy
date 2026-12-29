//! The browser can select an embedded image, render one of its built-ins,
//! or refer to a local selection by digest. Paths never enter the API.
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{imageops, ImageFormat, ImageReader, RgbaImage};
use std::io::{Cursor, Read};

const LIMIT: u64 = 4 * 1024 * 1024;
const INVALID: &str = "请选择 16 至 2048 像素、4 MiB 以内且有可见内容的 PNG。";
const NO_COVER: &str = "当前形象没有可分发的静态封面或待机帧，请换用默认或本地图标。";

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Choice {
    Default,
    Portrait { builtin: Option<String> },
    Local { token: String },
}

#[derive(Clone)]
pub struct Icon {
    png: Vec<u8>,
    transparent: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub token: String,
    png: String,
    transparent: bool,
}

impl Icon {
    pub fn from_file(path: &Path) -> Result<Self, String> {
        let file = std::fs::File::open(path).map_err(|_| INVALID)?;
        if !file
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= LIMIT)
        {
            return Err(INVALID.into());
        }
        let mut data = Vec::new();
        file.take(LIMIT + 1)
            .read_to_end(&mut data)
            .map_err(|_| INVALID)?;
        if data.len() as u64 > LIMIT {
            return Err(INVALID.into());
        }
        let (w, h) = ImageReader::with_format(Cursor::new(&data), ImageFormat::Png)
            .into_dimensions()
            .map_err(|_| INVALID)?;
        if w.min(h) < 16 {
            return Err(INVALID.into());
        }
        Self::png(&data, None)
    }
    fn png(data: &[u8], frame: Option<(u32, u32)>) -> Result<Self, String> {
        let (w, h) = ImageReader::with_format(Cursor::new(data), ImageFormat::Png)
            .into_dimensions()
            .map_err(|_| INVALID)?;
        if !(1..=8192).contains(&w)
            || !(1..=8192).contains(&h)
            || u64::from(w) * u64::from(h) > 16 * 1024 * 1024
            || frame.is_none() && w.max(h) > 2048
        {
            return Err(INVALID.into());
        }
        let mut image =
            image::load_from_memory_with_format(data, ImageFormat::Png).map_err(|_| INVALID)?;
        if let Some((x, y)) = frame {
            if x == 0 || x > w || y == 0 || y > h {
                return Err(NO_COVER.into());
            }
            image = image.crop_imm(0, 0, x, y);
        }
        let thumb = image
            .resize(256, 256, imageops::FilterType::Lanczos3)
            .to_rgba8();
        let mut canvas = RgbaImage::new(256, 256);
        imageops::replace(
            &mut canvas,
            &thumb,
            i64::from((256 - thumb.width()) / 2),
            i64::from((256 - thumb.height()) / 2),
        );
        if !canvas.pixels().any(|p| p.0[3] >= 16) {
            return Err(INVALID.into());
        }
        let transparent = canvas.pixels().any(|p| p.0[3] < 255);
        let mut file = Cursor::new(Vec::new());
        canvas
            .write_to(&mut file, ImageFormat::Png)
            .map_err(|_| INVALID)?;
        Ok(Self {
            png: file.into_inner(),
            transparent,
        })
    }
    pub fn preview(&self) -> Preview {
        Preview {
            token: ai_fairy::solo::digest(&self.png),
            png: STANDARD.encode(&self.png),
            transparent: self.transparent,
        }
    }
}

impl Choice {
    pub fn apply(
        &self,
        selected: Option<&Icon>,
        bundle: &mut Bundle,
        review: &Review,
    ) -> Result<Preview, String> {
        let icon = match self {
            Self::Default => {
                return Ok(
                    Icon::png(include_bytes!("../../../gen/icons/icon.png"), None)?.preview(),
                )
            }
            Self::Local { token } => selected
                .filter(|icon| ai_fairy::solo::digest(&icon.png) == *token)
                .ok_or("本地图标选择已过期，请重新选择。")?
                .clone(),
            Self::Portrait { builtin } if bundle.manifest.pet.pack.is_none() => {
                let data = builtin
                    .as_deref()
                    .filter(|s| s.len() < 512 * 1024)
                    .ok_or(NO_COVER)?;
                let bytes = STANDARD.decode(data).map_err(|_| INVALID)?;
                Icon::png(&bytes, None)?
            }
            Self::Portrait { .. } => {
                let look = review.modules.get("appearance.json").ok_or(NO_COVER)?;
                let (key, frame) = if let Some(poster) = look["poster"].as_str() {
                    (poster, None)
                } else {
                    let id = look["actions"]["idle"][0].as_str().ok_or(NO_COVER)?;
                    let asset = &look["assets"][id];
                    let frame = match asset["type"].as_str() {
                        Some("spritesheet") => {
                            let dim = |key: &str| {
                                asset[key]
                                    .as_u64()
                                    .and_then(|n| u32::try_from(n).ok())
                                    .ok_or(NO_COVER)
                            };
                            Some((dim("frameWidth")?, dim("frameHeight")?))
                        }
                        _ => None,
                    };
                    (
                        asset["poster"]
                            .as_str()
                            .or_else(|| asset["src"].as_str())
                            .filter(|k| k.ends_with(".png"))
                            .ok_or(NO_COVER)?,
                        frame,
                    )
                };
                Icon::png(bundle.file(key).ok_or(NO_COVER)?, frame)?
            }
        };
        bundle
            .append("icon.png", &icon.png)
            .map_err(|_| "图标超过独立程序的容量限制。")?;
        Ok(icon.preview())
    }
}
