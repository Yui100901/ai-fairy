use super::{
    decode, webm, Asset, Candidate, Sha256, Sound, Source, FRAME_BYTES, MAX_MEDIA, PER_STRIP,
    STORAGE, WRITE_FAILED,
};
use image::{DynamicImage, GenericImage, GenericImageView, RgbaImage};
use sha2::Digest;
use std::{fs::File, io::Write, path::Path};

#[cfg(test)]
mod tests;

pub(super) struct Output<'a> {
    dir: &'a Path,
    pub(super) bytes: u64,
    pub(super) muted: bool,
}

impl<'a> Output<'a> {
    pub(super) fn new(dir: &'a Path) -> Self {
        Self {
            dir,
            bytes: 0,
            muted: false,
        }
    }

    pub(super) fn save(&mut self, file: &str, data: &[u8], limit: u64) -> Result<(), String> {
        let size = data.len() as u64;
        if size == 0 || size > limit || size > STORAGE - self.bytes {
            return Err("动作数据超出容量，请缩减动作或图片尺寸。".into());
        }
        File::create_new(self.dir.join(file))
            .and_then(|mut out| out.write_all(data))
            .map_err(|_| WRITE_FAILED)?;
        self.bytes += size;
        Ok(())
    }

    pub(super) fn still(&mut self, file: String, image: &[u8]) -> Result<String, String> {
        self.save(&file, &decode::frame(image)?, FRAME_BYTES)?;
        Ok(file)
    }

    fn sound(&mut self, id: u16, data: &[u8]) -> Result<Sound, String> {
        let file = format!("sound-{id}.webm");
        self.save(&file, data, MAX_MEDIA)?;
        Ok(Sound {
            file,
            sha256: Sha256::digest(data).into(),
        })
    }

    fn strip(
        &mut self,
        id: u16,
        image: &[u8],
        sheet: &decode::Sheet,
        audio: Option<Sound>,
    ) -> Result<Asset, String> {
        let source = decode::source(image, Some(sheet))?;
        let (w, h) = (sheet.frame_width, sheet.frame_height);
        let position = |n: u32| (n % sheet.columns * w, n / sheet.columns * h);
        // The decoded dimensions and every cell were checked by decode::source.
        // Keep the crop before downsampling, including for non-RGBA inputs.
        let crop = |n: u32| -> Result<_, String> {
            let (x, y) = position(n);
            let frame = if let Some(grid) = source.as_rgba8() {
                let cell = grid.view(x, y, w, h);
                let mut frame = cell.buffer_like();
                frame.copy_from(&*cell, 0, 0).map_err(|_| WRITE_FAILED)?;
                DynamicImage::ImageRgba8(frame)
            } else {
                source.crop_imm(x, y, w, h)
            };
            Ok(decode::scaled(frame))
        };
        let first = crop(0)?;
        let (width, height) = first.dimensions();
        let native = source.as_rgba8().filter(|_| (w, h) == (width, height));
        let still = format!("asset-{id}.png");
        let png = decode::png(&first)?;
        self.save(&still, &png, FRAME_BYTES)?;
        // A single-frame sheet still has two independently budgeted files.
        let single = (sheet.frame_count == 1).then_some(png);
        // Release the standalone pixels as soon as their first slot is filled.
        let mut first = Some(first);
        for index in 0..sheet.frame_count.div_ceil(PER_STRIP) {
            if let Some(bytes) = &single {
                self.save(&format!("asset-{id}-{index}.png"), bytes, FRAME_BYTES)?;
                continue;
            }
            let start = index * PER_STRIP;
            let count = (sheet.frame_count - start).min(PER_STRIP);
            let mut strip = RgbaImage::new(count * width, height);
            for offset in 0..count {
                let n = start + offset;
                let at = width * offset;
                if let Some(first) = first.take() {
                    strip.copy_from(&first, at, 0)
                } else if let Some(grid) = native {
                    // Copy rows directly from the sheet into their final slot.
                    let (x, y) = position(n);
                    strip.copy_from(&*grid.view(x, y, w, h), at, 0)
                } else {
                    strip.copy_from(&crop(n)?, at, 0)
                }
                .map_err(|_| WRITE_FAILED)?;
            }
            self.save(
                &format!("asset-{id}-{index}.png"),
                &decode::png(&strip)?,
                FRAME_BYTES * u64::from(count),
            )?;
        }
        Ok(Asset::Strip {
            still,
            frame_count: sheet.frame_count,
            fps: sheet.fps,
            per_strip: PER_STRIP,
            audio,
        })
    }

    pub(super) fn write(
        &mut self,
        id: u16,
        source: &Source,
        input: Candidate<Vec<u8>>,
    ) -> Result<Asset, String> {
        let Candidate { media, sidecar, .. } = input;
        if let Source::Video { .. } = source {
            let tracks = webm::split(&media)?;
            self.muted |= tracks.muted;
            let picture = format!("movie-{id}.webm");
            self.save(&picture, &tracks.video, MAX_MEDIA)?;
            let audio = tracks
                .audio
                .as_deref()
                .map(|track| self.sound(id, track))
                .transpose()?;
            let poster = sidecar
                .as_deref()
                .map(|image| self.still(format!("poster-{id}.png"), image))
                .transpose()?;
            return Ok(Asset::Video {
                picture,
                picture_sha256: Sha256::digest(&tracks.video).into(),
                audio,
                poster,
            });
        }

        // A declared sidecar must be a standalone audio WebM. A movie with
        // an embedded audio stream cannot be used as an audio-only source.
        let audio = sidecar
            .as_deref()
            .map(|bytes| self.sound(id, &webm::audio(bytes)?))
            .transpose()?;
        if let Source::Sheet { sheet, .. } = source {
            self.strip(id, &media, sheet, audio)
        } else {
            let file = self.still(format!("asset-{id}.png"), &media)?;
            Ok(Asset::Still { file, audio })
        }
    }
}
