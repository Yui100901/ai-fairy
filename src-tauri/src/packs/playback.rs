//! Resolve a pose once. Subsequent reads address a single normalized asset.
mod atomic;
mod peek;
use super::{
    bytes, child, decode,
    duet::flat_action,
    model::{Asset, Info},
    valid_id, Packs, Region, BROKEN, FRAME_BYTES, MAX_MEDIA, PER_STRIP,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::Path;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    #[serde(skip)]
    authored_surface: bool,
    pub(super) resolved_action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    requested_action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    catalog_revision: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<super::avatar::glb::Details>,
    // Plain poses such as idle can share the same checked scene with a
    // bound action. A new installation of the pack has a new revision.
    #[serde(skip_serializing_if = "Option::is_none")]
    model_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_binding: Option<atomic::ModelBinding>,
    #[serde(skip_serializing_if = "Option::is_none")]
    preferred: Option<super::avatar::Preferred>,
    regions: Vec<Region>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    hotspots: Vec<super::hotspots::Hotspot>,
    #[serde(skip_serializing_if = "peek::hidden")]
    peek_touch: Option<peek::PeekTouch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    layers: Option<super::layers::Rig<u16>>,
    pub(super) poster_available: bool,
    pub(super) idle_still_id: Option<u16>,
    pub(super) candidates: Vec<Candidate>,
}
impl Plan {
    pub(in crate::packs) fn use_design(&mut self, local: &super::interactions::Design) {
        // All marked drawings are in the immutable author pack. A fallback
        // or re-bound slot cannot safely reuse those pixel coordinates.
        if self.authored_surface {
            if let Some(zones) = &local.hotspots {
                self.hotspots = zones.clone();
            }
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Candidate {
    pub asset_id: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    variant: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    weight: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cut: Option<atomic::Cut>,
    pub kind: &'static str,
    pub frame_count: u32,
    pub fps: f64,
    pub per_strip: u32,
    pub has_audio: bool,
    pub has_poster: bool,
}

pub(super) struct Strip {
    pub(super) png: Vec<u8>,
    pub(super) frames: u32,
}

impl Strip {
    /// AFSP v1. Little-endian u16 version, u16 actual frames and u32 PNG length.
    pub(super) fn packet(self) -> Vec<u8> {
        // Asset::strip and png already cap the payload at six 1 MiB frames.
        let mut out = Vec::with_capacity(12 + self.png.len());
        out.extend_from_slice(b"AFSP");
        out.extend_from_slice(&1u16.to_le_bytes());
        out.extend_from_slice(&(self.frames as u16).to_le_bytes());
        out.extend_from_slice(&(self.png.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.png);
        out
    }
}

fn related(requested: &str) -> &'static [&'static str] {
    match requested {
        "touched" | "playing" | "done" | "restored" => &["happy", "playing", "touched"],
        "happy" => &["touched", "playing"],
        "dragging" => &["moving", "touched"],
        "moving" => &["dragging"],
        "sleep" | "low" | "empty" => &["tired", "sleep"],
        "tired" => &["sleep"],
        "thinking" => &["listening", "talking"],
        "listening" | "talking" => &["thinking"],
        _ => &[],
    }
}

impl Packs {
    pub(crate) fn story_atom(&self, look: &str, pet: &str, source: &str, id: &str) -> bool {
        if !super::valid_id(look) {
            return id.strip_prefix("core:").is_some_and(super::valid_action);
        }
        self.atomic_plan(look, id, false, Some(pet), Some(source))
            .is_ok_and(|plan| {
                plan.resolved_action == id
                    && (!plan.candidates.is_empty() || plan.model_binding.is_some())
            })
    }
}

impl Candidate {
    fn new(id: u16, asset: &Asset) -> Self {
        let (frame_count, fps) = match asset {
            Asset::Strip {
                frame_count, fps, ..
            } => (*frame_count, *fps),
            _ => (1, 1.0),
        };
        Self {
            asset_id: id,
            kind: asset.kind(),
            frame_count,
            fps,
            per_strip: PER_STRIP,
            has_audio: asset.audio().is_some(),
            has_poster: matches!(
                asset,
                Asset::Video {
                    poster: Some(_),
                    ..
                }
            ),
            variant: None,
            weight: None,
            cut: None,
        }
    }
}

impl Info {
    fn resolve<'a>(&self, requested: &'a str) -> &'a str {
        if self.actions.contains_key(requested) {
            return requested;
        }
        related(requested)
            .iter()
            .copied()
            .find(|s| self.actions.contains_key(*s))
            .unwrap_or("idle")
    }

    fn plan(&self, requested: &str) -> Result<Plan, String> {
        if !flat_action(requested) {
            return Err("未知动作".into());
        }
        let name = if self.actions.is_empty() {
            requested
        } else {
            self.resolve(requested)
        };
        let candidates = self
            .actions
            .get(name)
            .into_iter()
            .flatten()
            .map(|&id| Candidate::new(id, &self.assets[&id]))
            .collect();
        Ok(Plan {
            authored_surface: name == requested,
            resolved_action: name.into(),
            requested_action: None,
            catalog_revision: None,
            reason: None,
            model: self.model.as_ref().map(|m| m.details.clone()),
            model_revision: self.model.as_ref().map(|m| m.revision(&self.pack_id)),
            model_binding: None,
            preferred: self.preferred,
            regions: self.regions.clone(),
            peek_touch: None,
            layers: self.layers.clone(),
            hotspots: if name == requested {
                self.hotspots.clone()
            } else {
                Vec::new()
            },
            poster_available: self.poster.is_some(),
            idle_still_id: self.idle_still(),
            candidates,
        })
    }

    pub(super) fn thumbnail(&self, dir: &Path) -> Result<String, String> {
        let first = self
            .actions
            .get("idle")
            .and_then(|pool| pool.first())
            .and_then(|i| self.assets.get(i));
        let name = first
            .and_then(Asset::still)
            .or(self.poster.as_deref())
            .or_else(|| self.idle_still().and_then(|id| self.assets[&id].still()));
        name.map_or_else(
            || Ok(String::new()),
            |name| png(dir, name, 1).map(|bytes| STANDARD.encode(bytes)),
        )
    }
}

// Combined limit for all windows of this host. Queue only ids, never media.
// Move the permit into the worker so cancelling the future cannot bypass it.
pub async fn asset_slot() -> Result<tokio::sync::SemaphorePermit<'static>, String> {
    use tokio::sync::Semaphore;
    static QUEUE: Semaphore = Semaphore::const_new(64);
    static READS: Semaphore = Semaphore::const_new(4);
    let _queued = QUEUE.try_acquire().map_err(|_| super::BUSY)?;
    READS.acquire().await.map_err(|_| super::BUSY.into())
}

fn png(dir: &Path, name: &str, frames: u32) -> Result<Vec<u8>, String> {
    if !(1..=PER_STRIP).contains(&frames) {
        return Err(BROKEN.into());
    }
    let data = bytes(&child(dir, name)?, FRAME_BYTES * u64::from(frames))?;
    if !decode::valid_strip(&data, frames) {
        return Err(BROKEN.into());
    }
    Ok(data)
}

impl Packs {
    fn read<T>(
        &self,
        id: &str,
        main: bool,
        use_pack: impl FnOnce(&Info, &Path) -> Result<T, String>,
    ) -> Result<T, String> {
        if !valid_id(id) {
            return Err(BROKEN.into());
        }
        if main {
            // A prefetch and a sound request can overlap. Pin the approved
            // draft until this read completes, without locking across I/O.
            let pending = self
                .pending
                .lock()
                .map_err(|_| super::BUSY)?
                .as_ref()
                .filter(|p| p.info.pack_id == id)
                .cloned();
            if let Some(pending) = pending {
                return use_pack(&pending.info, pending.dir.path());
            }
        }
        let info = self.installed(id).map_err(|_| BROKEN)?;
        use_pack(&info, &self.dir.join(id))
    }
    pub(super) fn plan(&self, id: &str, action: &str, main: bool) -> Result<Plan, String> {
        self.read(id, main, |info, _| info.plan(action))
    }
    // A pack id names an immutable installation. Atomic plans also carry a
    // catalog revision. Never retain the shelf or pending lock across I/O.
    pub(super) fn bound_asset<T>(
        &self,
        id: &str,
        main: bool,
        revision: Option<u64>,
        read: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let valid = || {
            !self.exiting.load(std::sync::atomic::Ordering::Acquire)
                && revision.is_none_or(|n| self.current_catalog(n))
        };
        if !valid() {
            return Err(BROKEN.into());
        }
        let result = read()?;
        // Recheck publication after a pinned draft is released or an installed
        // pack is removed. Committing the same immutable draft stays valid.
        self.read(id, main, |_, _| Ok(()))?;
        if !valid() {
            return Err(BROKEN.into());
        }
        Ok(result)
    }

    pub(super) fn still(
        &self,
        id: &str,
        asset_id: Option<u16>,
        main: bool,
    ) -> Result<Vec<u8>, String> {
        self.read(id, main, |info, dir| {
            let name = match asset_id {
                Some(id) => info.assets.get(&id).and_then(Asset::still),
                None => info.poster.as_deref(),
            }
            .ok_or(BROKEN)?;
            png(dir, name, 1)
        })
    }
    pub(super) fn strip(
        &self,
        id: &str,
        asset_id: u16,
        index: u32,
        main: bool,
    ) -> Result<Strip, String> {
        self.read(id, main, |info, dir| {
            let (name, frames) = info.assets.get(&asset_id).ok_or(BROKEN)?.strip(index)?;
            Ok(Strip {
                png: png(dir, &name, frames)?,
                frames,
            })
        })
    }
    pub(super) fn model(&self, id: &str, asset_id: u16, main: bool) -> Result<Vec<u8>, String> {
        self.bound_model(id, asset_id, main, None)
    }
    pub(super) fn bound_model(
        &self,
        id: &str,
        asset_id: u16,
        main: bool,
        revision: Option<&str>,
    ) -> Result<Vec<u8>, String> {
        let bytes = self.read(id, main, |info, dir| {
            let model = info
                .model
                .as_ref()
                .filter(|m| m.details.asset_id == asset_id)
                .ok_or(BROKEN)?;
            if revision.is_some_and(|r| r != model.revision(id)) {
                return Err("模型已更换，请重新预检。".into());
            }
            model.read(dir)
        })?;
        if main {
            // Cancellation (or a new selection) revokes even an in-flight
            // draft. A successful commit keeps the same immutable pack id.
            self.read(id, true, |_, _| Ok(()))?;
        }
        Ok(bytes)
    }

    pub(super) fn media_packet(
        &self,
        id: &str,
        asset_id: u16,
        audio: bool,
        main: bool,
        cut_start_ms: Option<u32>,
        cut_end_ms: Option<u32>,
    ) -> Result<Vec<u8>, String> {
        if audio && (cut_start_ms.is_some() || cut_end_ms.is_some()) {
            return Err(BROKEN.into());
        }
        let data = self.media(id, asset_id, audio, main)?;
        Ok(super::webm::playback(data, cut_start_ms, cut_end_ms))
    }

    pub(super) fn media(
        &self,
        id: &str,
        asset_id: u16,
        audio: bool,
        main: bool,
    ) -> Result<Vec<u8>, String> {
        if audio && !main {
            return Err("仅小屋可以试听音频".into());
        }
        self.read(id, main, |info, dir| {
            let asset = info.assets.get(&asset_id).ok_or(BROKEN)?;
            checked_media(dir, asset, audio)
        })
    }
}

pub(super) fn checked_media(dir: &Path, asset: &Asset, audio: bool) -> Result<Vec<u8>, String> {
    let (file, hash) = if audio {
        let track = asset.audio().ok_or(BROKEN)?;
        (&track.file, track.sha256)
    } else if let Asset::Video {
        picture,
        picture_sha256,
        ..
    } = asset
    {
        (picture, *picture_sha256)
    } else {
        return Err(BROKEN.into());
    };
    let data = bytes(&child(dir, file)?, MAX_MEDIA)?;
    if <[u8; 32]>::from(Sha256::digest(&data)) != hash {
        return Err(BROKEN.into());
    }
    Ok(data)
}

#[test]
fn concurrent_preview_reads_are_independent_and_cancel_revokes_new_reads() {
    use std::sync::mpsc::channel;
    let home = tempfile::tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let path = home.path().join("idle.png");
    image::RgbaImage::new(2, 2).save(&path).unwrap();
    let draft = store.stage(&path, super::Kind::Image).unwrap();
    let id = &draft.info.pack_id;
    std::thread::scope(|scope| {
        let (started, ready) = channel();
        let (resume, paused) = channel();
        let packs = &store;
        let first = scope.spawn(move || {
            packs.bound_asset(id, true, None, || {
                packs.read(id, true, |_, dir| {
                    started.send(dir.to_owned()).unwrap();
                    paused.recv().unwrap();
                    png(dir, "asset-0.png", 1)
                })
            })
        });
        let preview_dir = ready.recv().unwrap();
        assert_eq!(
            STANDARD.encode(store.still(id, Some(0), true).unwrap()),
            draft.preview
        );
        store.finish(id, false).unwrap();
        assert!(store.plan(id, "idle", true).is_err());
        resume.send(()).unwrap();
        assert!(first.join().unwrap().is_err());
        assert!(!preview_dir.exists());
    });
}
