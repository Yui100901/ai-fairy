//! A strip is a horizontal PNG containing at most six normalized frames.
//! The single-frame preview is retained separately for old installs and reduced motion.
use super::{child, decode, Info, Pending, Region, BROKEN, FRAME_BYTES, STORAGE, WRITE_FAILED};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{imageops, RgbaImage};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};

const PER_STRIP: u32 = 6;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Clip {
    frame_count: u32,
    fps: f64,
}

impl Clip {
    pub(super) fn valid(&self) -> bool {
        (2..=4096).contains(&self.frame_count) && (1.0..=60.0).contains(&self.fps)
    }

    pub(super) fn files(&self, action: &str) -> impl Iterator<Item = String> {
        let prefix = action.to_owned();
        (0..self.frame_count.div_ceil(PER_STRIP)).map(move |i| format!("{prefix}-{i}.png"))
    }

    fn length(&self, index: u32) -> Result<u32, String> {
        let offset = index
            .checked_mul(PER_STRIP)
            .filter(|&n| n < self.frame_count)
            .ok_or("无效动作分片")?;
        Ok((self.frame_count - offset).min(PER_STRIP))
    }
}

// Downsample individual frames, never a whole sheet. Otherwise interpolation
// blends neighbouring poses at cell boundaries.
pub(super) fn import(
    pack: &mut Pending,
    action: &str,
    file: &Path,
    sheet: &decode::Sheet,
) -> Result<(), String> {
    let source = decode::source(file, Some(sheet))?;
    let clip = Clip {
        frame_count: sheet.frame_count,
        fps: sheet.fps,
    };
    let crop = |index: u32| {
        let x = (index % sheet.columns) * sheet.frame_width;
        let y = (index / sheet.columns) * sheet.frame_height;
        decode::scaled(source.crop_imm(x, y, sheet.frame_width, sheet.frame_height))
    };
    let first = crop(0);
    let (width, height) = first.dimensions();
    pack.frames.insert(action.into(), decode::png(&first)?);
    if clip.frame_count == 1 {
        return Ok(());
    }
    for (index, name) in clip.files(action).enumerate() {
        let count = clip.length(index as u32)?;
        let mut strip = RgbaImage::new(count * width, height);
        for offset in 0..count {
            let n = index as u32 * PER_STRIP + offset;
            let x = i64::from(width * offset);
            if n == 0 {
                imageops::replace(&mut strip, &first, x, 0);
            } else {
                imageops::replace(&mut strip, &crop(n), x, 0);
            }
        }
        let bytes = decode::png(&strip)?;
        pack.info.bytes += bytes.len() as u64;
        if pack.info.bytes > STORAGE || bytes.len() as u64 > FRAME_BYTES * u64::from(count) {
            return Err("动作数据超出容量，请缩减动作或图片尺寸。".into());
        }
        fs::write(pack.strips.path().join(name), bytes).map_err(|_| WRITE_FAILED)?;
    }
    pack.info.clips.insert(action.into(), clip);
    Ok(())
}

// A requested action may fall back to a closely related one, then idle.
pub(super) fn resolve<'a>(info: &Info, requested: &'a str) -> &'a str {
    let has = |name: &str| info.actions.iter().any(|s| s == name);
    if has(requested) {
        return requested;
    }
    let related: &[&str] = match requested {
        "touched" | "playing" | "done" | "restored" => &["happy", "playing", "touched"],
        "happy" => &["touched", "playing"],
        "dragging" => &["moving", "touched"],
        "moving" => &["dragging"],
        "sleep" | "low" | "empty" => &["tired", "sleep"],
        "tired" => &["sleep"],
        "thinking" => &["listening", "talking"],
        "listening" | "talking" => &["thinking"],
        _ => &[],
    };
    related.iter().copied().find(|s| has(s)).unwrap_or("idle")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chunk {
    pub(super) png: Option<String>,
    frame_count: u32,
    fps: f64,
    per_strip: u32,
    pub(super) frames: u32,
    regions: Vec<Region>,
    #[serde(skip_serializing_if = "Option::is_none")]
    videos: Option<Vec<super::dsh::Choice>>,
}

pub(super) fn read(
    dir: &Path,
    info: &Info,
    action: &str,
    index: u32,
    reduced: bool,
) -> Result<Chunk, String> {
    let name = resolve(info, action);
    let mut result = Chunk {
        png: None,
        frame_count: 1,
        fps: 1.0,
        per_strip: PER_STRIP,
        frames: 1,
        regions: info.regions.clone(),
        videos: info.videos.as_ref().map(|v| v.options(name)),
    };
    if let Some(clip) = info.clips.get(name) {
        result.frames = clip.length(index)?;
        result.frame_count = clip.frame_count;
        result.fps = clip.fps;
        if reduced {
            return Ok(result);
        }
        let path = child(dir, &format!("{name}-{index}.png"))?;
        let data = decode::bytes(&path, FRAME_BYTES * u64::from(result.frames))?;
        if !decode::valid_strip(&data, result.frames) {
            return Err(BROKEN.into());
        }
        result.png = Some(STANDARD.encode(data));
    } else if index != 0 {
        return Err("无效动作分片".into());
    }
    Ok(result)
}
