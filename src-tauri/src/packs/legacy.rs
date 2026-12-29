//! Read-only adaptation for installed v1 copies. Names are derived from
//! validated actions and numeric media IDs, never taken from a source pack.
use super::{
    model::{Asset, Info, Sound},
    valid_action, Region, BROKEN, PER_STRIP,
};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Legacy {
    pack_id: String,
    display_name: String,
    attribution: String,
    bytes: u64,
    actions: Vec<String>,
    warnings: Vec<String>,
    regions: Vec<Region>,
    #[serde(default)]
    clips: BTreeMap<String, Clip>,
    videos: Option<Videos>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Clip {
    frame_count: u32,
    fps: f64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Videos {
    photo: bool,
    pools: BTreeMap<String, Vec<Movie>>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Movie {
    id: u16,
    picture: [u8; 32],
    sound: Option<[u8; 32]>,
}

pub(super) fn adapt(raw: &[u8]) -> Result<Info, String> {
    let old: Legacy = serde_json::from_slice(raw).map_err(|_| BROKEN)?;
    if old.actions.len() > 15
        || !old.actions.iter().all(|s| valid_action(s))
        || !old.clips.keys().all(|s| old.actions.contains(s))
    {
        return Err(BROKEN.into());
    }
    let mut info = Info {
        schema_version: 2,
        pack_id: old.pack_id,
        display_name: old.display_name,
        attribution: old.attribution,
        credits: None,
        bytes: old.bytes,
        warnings: old.warnings,
        regions: old.regions,
        poster: None,
        assets: BTreeMap::new(),
        actions: BTreeMap::new(),
        lines: None,
        legacy: true,
    };
    if let Some(videos) = old.videos {
        if !old.clips.is_empty() || videos.pools.len() != old.actions.len() {
            return Err(BROKEN.into());
        }
        if videos.photo {
            info.poster = Some("idle.png".into());
        }
        for (name, movies) in videos.pools {
            if !old.actions.contains(&name) || movies.len() > 256 {
                return Err(BROKEN.into());
            }
            let mut pool = Vec::new();
            let mut seen = BTreeSet::new();
            for movie in movies {
                let id = movie.id;
                let asset = Asset::Video {
                    picture: format!("movie-{id}.webm"),
                    picture_sha256: movie.picture,
                    audio: movie.sound.map(|sha256| Sound {
                        file: format!("sound-{id}.webm"),
                        sha256,
                    }),
                    poster: None,
                };
                if info.assets.get(&id).is_some_and(|old| *old != asset) {
                    return Err(BROKEN.into());
                }
                info.assets.insert(id, asset);
                if seen.insert(id) {
                    pool.push(id);
                }
            }
            info.actions.insert(name, pool);
        }
    } else {
        for (i, name) in old.actions.into_iter().enumerate() {
            let id = i as u16;
            let file = format!("{name}.png");
            let asset = match old.clips.get(&name) {
                Some(clip) => Asset::Strip {
                    still: file,
                    frame_count: clip.frame_count,
                    per_strip: PER_STRIP,
                    fps: clip.fps,
                    audio: None,
                },
                None => Asset::Still { file, audio: None },
            };
            info.assets.insert(id, asset);
            info.actions.insert(name, vec![id]);
        }
    }
    Ok(info)
}
