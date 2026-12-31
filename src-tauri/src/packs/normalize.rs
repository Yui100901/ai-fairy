//! One import path for every pack format. Deduplicate *candidates*, not just
//! their main file: a different frame grid, timing, poster or sound matters.
use super::{
    avatar::{glb, install},
    decode,
    model::{Asset, Info, Sound},
    spec::{PackSpec, Source},
    webm, FRAME_BYTES, MAX_MEDIA, PER_STRIP, STORAGE, WRITE_FAILED,
};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

mod encode;
use encode::Output;

const LIMIT: usize = 256;
type Fingerprint = [u8; 32];

#[derive(Clone, Copy, Eq, Hash, PartialEq)]
enum Layout {
    Image,
    Sheet {
        frame_width: u32,
        frame_height: u32,
        columns: u32,
        rows: u32,
        frame_count: u32,
        fps_bits: u64,
    },
    Video,
}

// Check the path key first to avoid rereading a file used by several actions.
// The digest key also collapses identical files with unrelated local names.
#[derive(Eq, Hash, PartialEq)]
struct Candidate<T> {
    layout: Layout,
    media: T,
    sidecar: Option<T>,
}

fn paths(source: &Source) -> Result<Candidate<&Path>, String> {
    let (layout, media, sidecar) = match source {
        Source::Image { src, audio } => (Layout::Image, src, audio),
        Source::Video { src, poster } => (Layout::Video, src, poster),
        Source::Sheet { src, sheet, audio } => {
            sheet.preflight()?;
            let layout = Layout::Sheet {
                frame_width: sheet.frame_width,
                frame_height: sheet.frame_height,
                columns: sheet.columns,
                rows: sheet.rows,
                frame_count: sheet.frame_count,
                fps_bits: sheet.fps.to_bits(),
            };
            (layout, src, audio)
        }
    };
    Ok(Candidate {
        layout,
        media,
        sidecar: sidecar.as_deref(),
    })
}

fn read_webm(path: &Path) -> Result<Vec<u8>, String> {
    if !path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("webm"))
    {
        return Err("音视频文件应为 WebM 格式。".into());
    }
    decode::bytes(path, MAX_MEDIA)
}

impl Candidate<&Path> {
    fn load(&self) -> Result<Candidate<Vec<u8>>, String> {
        let (media, sidecar) = match self.layout {
            Layout::Video => (
                read_webm(self.media)?,
                self.sidecar.map(decode::image).transpose()?,
            ),
            _ => (
                decode::image(self.media)?,
                self.sidecar.map(read_webm).transpose()?,
            ),
        };
        Ok(Candidate {
            layout: self.layout,
            media,
            sidecar,
        })
    }
}

#[derive(Default)]
struct Sources {
    seen: HashSet<Fingerprint>,
    bytes: u64,
}

impl Sources {
    fn account(&mut self, data: &[u8]) -> Result<Fingerprint, String> {
        let hash = Sha256::digest(data).into();
        if self.seen.insert(hash) {
            self.bytes += data.len() as u64;
            if self.bytes > STORAGE {
                return Err("单个角色的源媒体合计不得超过 256 MiB。".into());
            }
        }
        Ok(hash)
    }

    fn key(&mut self, input: &Candidate<Vec<u8>>) -> Result<Candidate<Fingerprint>, String> {
        Ok(Candidate {
            layout: input.layout,
            media: self.account(&input.media)?,
            sidecar: input
                .sidecar
                .as_deref()
                .map(|data| self.account(data))
                .transpose()?,
        })
    }
}

pub(super) fn normalize(spec: PackSpec, pack_id: String, dir: &Path) -> Result<Info, String> {
    let only_model = spec.model.is_some() && spec.assets.is_empty() && spec.actions.is_empty();
    if !only_model
        && (spec.assets.is_empty()
            || spec.assets.len() > LIMIT
            || !spec.actions.contains_key("idle"))
    {
        return Err("角色包须包含待机动作和 1 至 256 个资产。".into());
    }
    let mut output = Output::new(dir);
    let mut sources = Sources::default();
    let module = &spec.appearance_file;
    let mut poster = if let Some(file) = spec.poster {
        let context = |e: String| format!("{module}.poster · {e}");
        let image = decode::image(&file).map_err(context)?;
        sources.account(&image)?;
        Some(output.still("poster.png".into(), &image).map_err(context)?)
    } else {
        None
    };

    let mut display_name = spec.display_name;
    let model = if let Some(source) = spec.model {
        let context = |e| format!("{module}.model · {e}");
        let data = decode::bytes(&source.path, glb::MAX_FILE)
            .map_err(|e| format!("{module}.model.src · {e}（单模型最多 64 MiB）"))?;
        let (details, thumbnail, joints) =
            glb::inspect_model(&data, &source.model).map_err(context)?;
        let sha256 = sources.account(&data)?;
        if poster.is_none() {
            if let Some(thumbnail) = thumbnail {
                poster = Some(output.still("poster.png".into(), thumbnail)?);
            }
        }
        if source.standalone {
            let name = details
                .title
                .chars()
                .filter(|c| !c.is_control())
                .take(96)
                .collect::<String>();
            if super::importers::valid_name(&name) {
                display_name = name.trim().into();
            }
        }
        output.save(install::FILE, &data, glb::MAX_FILE)?;
        Some(install::Installed {
            details,
            sha256,
            joints,
        })
    } else {
        None
    };

    let mut by_path = HashMap::new();
    let mut by_content = HashMap::new();
    let mut assets = BTreeMap::new();
    let mut actions = BTreeMap::new();
    // The first idle candidate is always asset 0. For every pool retain the
    // first occurrence of each distinct candidate, in the author's order.
    let mut ordered = spec.actions;
    let idle = ordered.remove_entry("idle");
    let mut action_pack = spec.action_pack;
    let bound = action_pack.as_ref().map(|p| p.keys()).unwrap_or_default();
    // The extra pool is never part of the legacy action map. It shares the
    // same frame limits, deduplication and aggregate source/storage budgets.
    let mut all = bound.clone();
    let mut local = BTreeMap::new();
    if let Some(rig) = &spec.layers {
        all.extend(rig.keys().cloned());
    }
    let extra = (!all.is_empty()).then(|| (None, all.into_iter().collect::<Vec<_>>()));
    let normal = idle
        .into_iter()
        .chain(ordered)
        .map(|(key, v)| (Some(key), v));
    for (action, names) in normal.chain(extra) {
        if names.is_empty() || names.len() > LIMIT {
            return Err("每个动作须包含 1 至 256 个候选。".into());
        }
        let mut pool = Vec::new();
        for name in names {
            let source = spec.assets.get(&name).ok_or("动作引用了未知资产。")?;
            let context = |e: String| format!("{module}.assets.{name} · {e}");
            let key = paths(source).map_err(context)?;
            let id = if let Some(id) = by_path.get(&key) {
                *id
            } else {
                let input = key.load().map_err(context)?;
                let digest = sources.key(&input)?;
                let id = if let Some(id) = by_content.get(&digest) {
                    *id
                } else {
                    // Each candidate comes from one of at most 256 declarations.
                    let id = assets.len() as u16;
                    let asset = output.write(id, source, input).map_err(context)?;
                    assets.insert(id, asset);
                    by_content.insert(digest, id);
                    id
                };
                by_path.insert(key, id);
                id
            };
            if action.is_none() {
                local.insert(name.clone(), id);
                if let Some(custom) = action_pack.as_mut().filter(|_| bound.contains(&name)) {
                    custom.assets.insert(name, id);
                }
            }
            if !pool.contains(&id) {
                pool.push(id);
            }
        }
        if let Some(action) = action {
            actions.insert(action, pool);
        }
    }
    let mut warnings = spec.warnings;
    if output.muted {
        warnings.push("部分音轨无法读取，相应动作将静音播放。".into());
    }
    let lines = spec
        .lines
        .map(|source| {
            source
                .install(dir, &mut output.bytes)
                .map_err(|e| format!("{} · {e}", spec.lines_file))
        })
        .transpose()?;
    if let Some(custom) = &action_pack {
        custom.validate(&assets, model.as_ref())?;
    }
    let info = Info {
        action_pack,
        lines,
        schema_version: 2,
        pack_id,
        display_name,
        model,
        preferred: spec.preferred,
        attribution: spec.attribution,
        credits: spec.credits,
        description: spec.description,
        persona: spec.persona,
        behavior: spec.behavior,
        psychology: spec.psychology,
        bytes: output.bytes,
        warnings,
        regions: spec.regions,
        hotspots: spec.hotspots,
        interactions: spec.interactions,
        layers: spec
            .layers
            .map(|rig| rig.map(|key| local.get(key).copied()))
            .transpose()?,
        poster,
        assets,
        actions,
    };
    info.validate_hotspots()
        .map_err(|reason| format!("{module}.{reason}"))?;
    info.validate_layers()
        .map_err(|reason| format!("{module}.{reason}"))?;
    Ok(info)
}

#[cfg(test)]
mod tests;
