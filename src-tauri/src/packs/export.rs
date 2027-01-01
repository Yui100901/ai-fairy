//! Rebuild the public manifest.json format exclusively from the installed copy.
//! No source paths, profile data, private manifest or directory walk is needed.
use super::{
    bytes, child, decode, importers,
    model::{Asset, Info},
    not_link,
    playback::checked_media,
    webm, Kind, Packs, PublicModules, BROKEN, BUSY, EXPIRED, FRAME_BYTES, MAX_JSON, PER_STRIP,
    STORAGE,
};
use image::{imageops, GenericImageView, RgbaImage};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path, sync::atomic::Ordering};

mod solo;

use super::{part_review::Approval, Profiles};
type Review<'a> = (&'a Approval, &'a PartSource, &'a Profiles);
use crate::core::studio::{PartSource, STALE_EXPORT};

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
    keys: std::collections::BTreeSet<String>,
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
        self.keys.insert(file.clone());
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

    fn json(&mut self, file: &str, value: impl serde::Serialize) -> Result<Value, String> {
        let data = serde_json::to_vec_pretty(&value).map_err(|_| WRITE)?;
        if data.len() as u64 > MAX_JSON {
            return Err(format!("{file} 导出清单超过 1 MiB。"));
        }
        self.put(file.into(), &data)
    }

    fn write(
        &mut self,
        dir: &Path,
        info: &Info,
        has_lines: bool,
        modules: PublicModules,
        solo_model: Option<Value>,
    ) -> Result<(), String> {
        let mut manifest = json!({
            "format":"ai-fairy", "schemaVersion": 3, "name": info.display_name,
        });
        if let Some(description) = &info.description {
            manifest["description"] = json!(description);
        }
        if let Some(fields) = &info.credits {
            for (key, value) in ["author", "license", "attribution"].into_iter().zip(fields) {
                if !value.is_empty() {
                    manifest[key] = json!(value);
                }
            }
        }
        let mut appearance = json!({"assets":{}, "actions":{}});
        if let Some(model) = solo_model {
            if info.actions.is_empty() {
                appearance = json!({});
            }
            appearance["model"] = model;
            if let Some(preferred) = info.preferred {
                appearance["preferred"] = json!(preferred);
            }
        }
        if !info.hotspots.is_empty() {
            appearance["hotspots"] = json!(info.hotspots);
        }
        if let Some(interactions) = &info.interactions {
            appearance["interactions"] = json!(interactions);
        }
        if !info.regions.is_empty() {
            appearance["regions"] = json!(info.regions);
        }
        if let Some(file) = &info.poster {
            appearance["poster"] = self.still(dir, file, "poster.png".into())?;
        }
        let keys = info.asset_keys();
        if let Some(custom) = &info.action_pack {
            if let Some(lib) = &custom.library {
                manifest["actionLibrary"] = self.json("actions.json", lib)?;
            }
            if !custom.bindings.is_empty() {
                manifest["actionBindings"] = self.json("bindings.json", &custom.bindings)?;
            }
        }
        let mut names = std::collections::BTreeMap::new();
        for (id, asset) in &info.assets {
            let exported = self.asset(dir, *id, asset)?;
            for (key, local) in &keys {
                if local == id {
                    appearance["assets"][key] = exported.clone();
                    names.entry(*id).or_insert(key);
                }
            }
        }
        if let Some(rig) = &info.layers {
            appearance["layers"] = json!(rig.map(|id| names.get(id).copied())?);
        }
        for (action, pool) in &info.actions {
            appearance["actions"][action] =
                json!(pool.iter().map(|id| names[id]).collect::<Vec<_>>());
        }
        manifest["appearance"] = self.json("appearance.json", appearance)?;
        if has_lines {
            manifest["lines"] = json!(super::lines::SIDECAR);
        }
        if let Some(persona) = modules.persona {
            manifest["persona"] = self.json("persona.json", persona)?;
        }
        if let Some(behavior) = modules.behavior {
            manifest["behavior"] = self.json("behavior.json", behavior)?;
        }
        if let Some(module) = modules.psychology {
            super::public::validate_psychology(&module)?;
            // Use the compact representation checked by the public 128 KiB
            // limit so that a valid recipe always fits its own reader.
            let bytes = serde_json::to_vec(&module).map_err(|_| WRITE)?;
            self.put("psychology.json".into(), &bytes)?;
        }
        self.json("manifest.json", manifest)?;
        Ok(())
    }
}

impl Info {
    pub(super) fn ensure_version(&self, requested: Option<u8>) -> Result<(), String> {
        if let Some(version) = requested.filter(|&v| v != 3) {
            if version < 3 {
                if let Some(custom) = &self.action_pack {
                    return Err(format!("不支持导出 v{version}。将丢失 {} 个动作库、{} 个自定义映射和仅由它们引用的素材。请使用 v3。",usize::from(custom.library.is_some()),custom.bindings.len()));
                }
            }
            return Err(format!(
                "不支持导出 v{version}。请选择角色包 v3 或使用默认导出。"
            ));
        }
        self.ensure_shareable()
    }

    pub(super) fn ensure_shareable(&self) -> Result<(), String> {
        if self.model.is_some() {
            return Err("含模型的角色包不能直接导出。请先确认再分发授权并自行制作分享包。".into());
        }
        Ok(())
    }
}

impl Packs {
    #[cfg(test)]
    pub(super) fn export(&self, id: &str, destination: &Path) -> Result<String, String> {
        self.export_with(id, destination, None)
    }

    #[cfg(test)]
    pub(super) fn export_with(
        &self,
        id: &str,
        destination: &Path,
        library_id: Option<&str>,
    ) -> Result<String, String> {
        self.export_modules(id, destination, library_id, None)
    }

    #[cfg(test)]
    pub(super) fn export_modules(
        &self,
        id: &str,
        destination: &Path,
        library_id: Option<&str>,
        modules: Option<PublicModules>,
    ) -> Result<String, String> {
        self.export_with_design(id, destination, library_id, modules, None)
    }

    #[cfg(test)]
    pub(super) fn export_with_design(
        &self,
        id: &str,
        destination: &Path,
        library_id: Option<&str>,
        modules: Option<PublicModules>,
        design: Option<&super::interactions::Design>,
    ) -> Result<String, String> {
        self.export_checked(id, destination, library_id, modules, design, None)
    }

    pub(super) fn export_checked(
        &self,
        id: &str,
        destination: &Path,
        library_id: Option<&str>,
        modules: Option<PublicModules>,
        design: Option<&super::interactions::Design>,
        review: Option<Review<'_>>,
    ) -> Result<String, String> {
        // Never hold a lock while the user is choosing a directory. Pin the
        // installed files against removal or rename only during conversion.
        let _pending = self.pending.try_lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let mut info = self.installed(id)?;
        info.ensure_shareable()?;
        if let Some(d) = design {
            d.apply(&mut info)?;
        }
        let dir = child(&self.dir, id)?;
        self.publish_checked(destination, &info.display_name, review, |root| {
            let mut writer = Writer {
                root,
                used: 0,
                keys: Default::default(),
            };
            let modules = modules.unwrap_or_else(|| PublicModules {
                persona: info.persona.clone(),
                behavior: info.behavior.clone(),
                psychology: None,
            });
            let selected = match library_id {
                Some("none") => None,
                None => info.lines.as_ref().map(|_| id),
                Some(key) => Some(key),
            };
            // Reject invalid author fields and crossed library references before
            // any user-provided text reaches the destination, even in staging.
            let library = if let Some(key) = selected {
                Some((key, self.book(key)?.ok_or("所选台词库不存在。")?))
            } else {
                None
            };
            if let Some((approval, source, _)) = review {
                let target = library.as_ref().map(|(id, _)| *id);
                let expected = source
                    .target
                    .as_deref()
                    .filter(|key| *key != id || info.lines.is_some());
                if target != expected
                    || modules.behavior != source.behavior
                    || design != Some(&source.design)
                {
                    return Err(STALE_EXPORT.into());
                }
                let result = self.part_review(
                    &approval.input,
                    source,
                    &info,
                    library.as_ref().map(|(_, b)| b),
                )?;
                approval.check(&result)?;
            }
            if let Some(persona) = &modules.persona {
                persona.validate()?;
            }
            if let Some(behavior) = &modules.behavior {
                behavior.check_lines(library.as_ref().map(|(_, book)| book))?;
            }
            writer.write(&dir, &info, library.is_some(), modules, None)?;
            if let Some((key, book)) = library {
                self.write_library(key, book, root, &mut writer.used)?;
            }
            // Run the actual reader on the full package before publishing.
            let spec = importers::load(Kind::Native, root)?;
            let scratch = tempfile::tempdir().map_err(|_| WRITE)?;
            super::normalize::normalize(spec, id.into(), scratch.path())?.validate(id)?;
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

    pub(super) fn publish(
        &self,
        destination: &Path,
        label: &str,
        write: impl FnOnce(&Path) -> Result<(), String>,
    ) -> Result<String, String> {
        self.publish_checked(destination, label, None, write)
    }

    fn publish_checked(
        &self,
        destination: &Path,
        label: &str,
        review: Option<Review<'_>>,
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
            .prefix(".fairy-stage-")
            .tempdir_in(destination)
            .map_err(|_| WRITE)?;
        let suffix = folder
            .path()
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix(".fairy-stage-"))
            .ok_or(WRITE)?;
        let name = format!("{prefix}{suffix}");
        write(folder.path())?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let target = destination.join(&name);
        if target.try_exists().map_err(|_| WRITE)? {
            return Err(WRITE.into());
        }
        let commit = || {
            fs::rename(folder.path(), target).map_err(|_| WRITE)?;
            Ok(name)
        };
        if let Some((approval, source, profiles)) = review {
            profiles.with_part_export_source(&approval.input, |current| {
                if &current != source {
                    return Err(STALE_EXPORT.into());
                }
                commit()
            })
        } else {
            commit()
        }
    }
}
