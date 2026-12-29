//! Rebuild the public fairy.json format exclusively from the installed copy.
//! No source paths, profile data, private manifest or directory walk is needed.
use super::{
    bytes, child, decode, importers,
    model::{Asset, Info},
    not_link,
    playback::checked_media,
    webm, Kind, Packs, BROKEN, BUSY, EXPIRED, FRAME_BYTES, MAX_JSON, PER_STRIP, STORAGE,
};
use image::{imageops, GenericImageView, RgbaImage};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path, sync::atomic::Ordering};

const WRITE: &str = "无法导出角色包，请检查目标目录权限和可用空间。";
const LARGE: &str = "导出的精灵图超出原生包尺寸或容量限制，请使用原始素材制作角色包。";

fn png(dir: &Path, file: &str, frames: u32) -> Result<RgbaImage, String> {
    let data = bytes(&child(dir, file)?, FRAME_BYTES * u64::from(frames))?;
    if !decode::valid_strip(&data, frames) {
        return Err(BROKEN.into());
    }
    Ok(decode::source(&data, None)?.into_rgba8())
}

// Only the normalized frame dimensions remain. Pick a legal, compact grid
// before allocating, including when a partial final row needs padding.
fn sheet_layout(width: u32, height: u32, count: u32, fps: f64) -> Result<decode::Sheet, String> {
    (1..=count)
        .map(|columns| decode::Sheet {
            frame_width: width,
            frame_height: height,
            columns,
            rows: count.div_ceil(columns),
            frame_count: count,
            fps,
        })
        .filter(|sheet| sheet.preflight().is_ok())
        .min_by_key(|s| {
            (
                s.columns * s.rows,
                (s.columns * width).abs_diff(s.rows * height),
            )
        })
        .ok_or_else(|| LARGE.into())
}

fn spritesheet(dir: &Path, asset: &Asset) -> Result<(Value, Vec<u8>), String> {
    let Asset::Strip {
        still,
        frame_count,
        fps,
        ..
    } = asset
    else {
        return Err(BROKEN.into());
    };
    let first = png(dir, still, 1)?;
    let (w, h) = first.dimensions();
    let layout = sheet_layout(w, h, *frame_count, *fps)?;
    let (columns, rows) = (layout.columns, layout.rows);
    let mut grid = RgbaImage::new(columns * w, rows * h);
    for index in 0..frame_count.div_ceil(PER_STRIP) {
        let (file, frames) = asset.strip(index)?;
        let strip = png(dir, &file, frames)?;
        if strip.dimensions() != (frames * w, h) {
            return Err(BROKEN.into());
        }
        for offset in 0..frames {
            let n = index * PER_STRIP + offset;
            let frame = strip.view(offset * w, 0, w, h);
            imageops::replace(
                &mut grid,
                &*frame,
                (n % columns * w).into(),
                (n / columns * h).into(),
            );
        }
    }
    let data = decode::png(&grid)?;
    if data.len() as u64 > decode::MAX_SOURCE {
        return Err(LARGE.into());
    }
    Ok((
        json!({
            "type": "spritesheet", "frameWidth": w, "frameHeight": h,
            "columns": columns, "rows": rows, "frameCount": frame_count, "fps": fps
        }),
        data,
    ))
}

struct Writer<'a> {
    root: &'a Path,
    used: u64,
}

impl Writer<'_> {
    fn put(&mut self, file: String, data: &[u8]) -> Result<Value, String> {
        self.used += data.len() as u64;
        if self.used > STORAGE {
            return Err("导出媒体合计超过 256 MiB。".into());
        }
        fs::File::create_new(self.root.join(&file))
            .and_then(|mut out| out.write_all(data))
            .map_err(|_| WRITE)?;
        Ok(Value::String(file))
    }

    fn still(&mut self, dir: &Path, name: &str, dest: String) -> Result<Value, String> {
        self.put(dest, &decode::png(&png(dir, name, 1)?)?)
    }

    fn asset(&mut self, dir: &Path, id: u16, asset: &Asset) -> Result<Value, String> {
        let mut item = match asset {
            Asset::Still { file, .. } => json!({
                "type":"image", "src": self.still(dir, file, format!("image-{id}.png"))?
            }),
            Asset::Strip { .. } => {
                let (mut sheet, data) = spritesheet(dir, asset)?;
                sheet["src"] = self.put(format!("sheet-{id}.png"), &data)?;
                sheet
            }
            Asset::Video { poster, audio, .. } => {
                let video = checked_media(dir, asset, false)?;
                let movie = if audio.is_some() {
                    webm::join(&video, &checked_media(dir, asset, true)?)?
                } else {
                    webm::split(&video)?.video
                };
                let mut movie =
                    json!({"type":"video","src": self.put(format!("video-{id}.webm"), &movie)?});
                if let Some(file) = poster {
                    movie["poster"] = self.still(dir, file, format!("cover-{id}.png"))?;
                }
                return Ok(movie);
            }
        };
        if asset.audio().is_some() {
            let audio = webm::audio(&checked_media(dir, asset, true)?)?;
            item["audio"] = self.put(format!("audio-{id}.webm"), &audio)?;
        }
        Ok(item)
    }

    fn write(&mut self, dir: &Path, info: &Info) -> Result<(), String> {
        let mut manifest = json!({
            "schemaVersion": 1, "name": info.display_name, "regions": info.regions,
            "assets": {}, "actions": {}
        });
        if let Some(fields) = &info.credits {
            for (key, value) in ["author", "license", "attribution"].into_iter().zip(fields) {
                if !value.is_empty() {
                    manifest[key] = json!(value);
                }
            }
        } else if !info.attribution.is_empty() && info.attribution != "未提供授权说明" {
            // Old imports have a single display label. Never guess a license
            // or silently truncate it to meet the v1 field length limit.
            if info.attribution.chars().count() > 96 {
                return Err("旧副本的合并署名超过 96 个字符，请重新导入原包后再导出。".into());
            }
            manifest["attribution"] = json!(info.attribution);
        }
        if let Some(file) = &info.poster {
            manifest["poster"] = self.still(dir, file, "poster.png".into())?;
        }
        let key = |id: &u16| format!("a{id}");
        for (id, asset) in &info.assets {
            manifest["assets"][key(id)] = self.asset(dir, *id, asset)?;
        }
        for (action, pool) in &info.actions {
            manifest["actions"][action] = json!(pool.iter().map(key).collect::<Vec<_>>());
        }
        let data = serde_json::to_vec_pretty(&manifest).map_err(|_| WRITE)?;
        if data.len() as u64 > MAX_JSON {
            return Err("导出清单超过 1 MiB。".into());
        }
        fs::File::create_new(self.root.join("fairy.json"))
            .and_then(|mut file| file.write_all(&data))
            .map_err(|_| WRITE)?;
        Ok(())
    }
}

impl Packs {
    #[cfg(test)]
    pub(super) fn export(&self, id: &str, destination: &Path) -> Result<String, String> {
        self.export_with(id, destination, None)
    }

    pub(super) fn export_with(
        &self,
        id: &str,
        destination: &Path,
        library_id: Option<&str>,
    ) -> Result<String, String> {
        // Never hold a lock while the user is choosing a directory. Pin the
        // installed files against removal or rename only during conversion.
        let _pending = self.pending.try_lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let info = self.installed(id)?;
        let dir = child(&self.dir, id)?;
        self.publish(destination, &info.display_name, |root| {
            let mut writer = Writer { root, used: 0 };
            writer.write(&dir, &info)?;
            let selected = match library_id {
                Some("none") => None,
                None => info.lines.as_ref().map(|_| id),
                Some(key) => Some(key),
            };
            if let Some(key) = selected {
                let book = self.book(key)?.ok_or("所选台词库不存在。")?;
                self.write_library(key, book, root, &mut writer.used)?;
            }
            // Run the actual reader on the full package before publishing.
            importers::load(Kind::Native, root)?;
            Ok(())
        })
    }

    pub(super) fn export_library(&self, id: &str, destination: &Path) -> Result<String, String> {
        let _pending = self.pending.try_lock().map_err(|_| BUSY)?;
        let book = self.book(id)?.ok_or("所选台词库不存在。")?;
        self.publish(destination, "Lines", |root| {
            self.write_library(id, book, root, &mut 0)?;
            super::lines::Source::open(root, 0)?;
            Ok(())
        })
    }

    pub(super) fn check_destination(&self, destination: &Path) -> Result<(), String> {
        if !not_link(destination)?.is_dir()
            || (self.dir.try_exists().map_err(|_| BROKEN)?
                && destination
                    .canonicalize()
                    .map_err(|_| WRITE)?
                    .starts_with(self.dir.canonicalize().map_err(|_| BROKEN)?))
        {
            return Err("请选择本地形象库之外的导出目录。".into());
        }
        Ok(())
    }

    fn publish(
        &self,
        destination: &Path,
        label: &str,
        write: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<String, String> {
        self.check_destination(destination)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        // The suffix is unique even for two exports of the same copy. No
        // pre-existing destination or user-supplied name is used as a path.
        let label: String = label
            .chars()
            .filter(|c| c.is_alphanumeric() || *c == '-')
            .take(24)
            .collect();
        let prefix = if label.is_empty() {
            "AI-Fairy-".to_owned()
        } else {
            format!("AI-Fairy-{label}-")
        };
        let folder = tempfile::Builder::new()
            .prefix(&prefix)
            .tempdir_in(destination)
            .map_err(|_| WRITE)?;
        let name = folder
            .path()
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(WRITE)?
            .to_owned();
        write(folder.path())?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let _ = folder.keep();
        Ok(name)
    }
}
