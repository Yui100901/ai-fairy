use super::{
    decode, webm, Asset, Candidate, Sha256, Sound, Source, FRAME_BYTES, MAX_MEDIA, PER_STRIP,
    STORAGE, WRITE_FAILED,
};
use image::{imageops, RgbaImage};
use sha2::Digest;
use std::{fs::File, io::Write, path::Path};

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
        // Crop before downsampling to avoid bleeding across cell boundaries.
        let crop = |n: u32| {
            let x = (n % sheet.columns) * sheet.frame_width;
            let y = (n / sheet.columns) * sheet.frame_height;
            decode::scaled(source.crop_imm(x, y, sheet.frame_width, sheet.frame_height))
        };
        let first = crop(0);
        let (width, height) = first.dimensions();
        let still = format!("asset-{id}.png");
        self.save(&still, &decode::png(&first)?, FRAME_BYTES)?;
        for index in 0..sheet.frame_count.div_ceil(PER_STRIP) {
            let start = index * PER_STRIP;
            let count = (sheet.frame_count - start).min(PER_STRIP);
            let mut strip = RgbaImage::new(count * width, height);
            for offset in 0..count {
                let n = start + offset;
                if n == 0 {
                    imageops::replace(&mut strip, &first, 0, 0);
                } else {
                    imageops::replace(&mut strip, &crop(n), i64::from(width * offset), 0);
                }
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
