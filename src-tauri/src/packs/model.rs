use super::Region;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Sound {
    pub file: String,
    #[serde(with = "digest")]
    pub sha256: [u8; 32],
}

#[derive(Deserialize, Serialize, Clone, Debug, PartialEq)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Asset {
    Still {
        file: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        audio: Option<Sound>,
    },
    Strip {
        still: String,
        frame_count: u32,
        fps: f64,
        per_strip: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        audio: Option<Sound>,
    },
    Video {
        picture: String,
        #[serde(with = "digest")]
        picture_sha256: [u8; 32],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        audio: Option<Sound>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        poster: Option<String>,
    },
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Info {
    pub schema_version: u8,
    pub pack_id: String,
    pub display_name: String,
    pub attribution: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credits: Option<[String; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub persona: Option<super::Persona>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub behavior: Option<super::Behavior>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub psychology: Option<serde_json::Value>,
    pub bytes: u64,
    pub warnings: Vec<String>,
    pub regions: Vec<Region>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hotspots: Vec<super::hotspots::Hotspot>,
    #[serde(
        default,
        deserialize_with = "super::hotspots::present",
        skip_serializing_if = "Option::is_none"
    )]
    pub interactions: Option<super::interactions::Interactions>,
    #[serde(
        default,
        deserialize_with = "super::hotspots::present",
        skip_serializing_if = "Option::is_none"
    )]
    pub layers: Option<super::layers::Rig<u16>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<super::avatar::install::Installed>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred: Option<super::avatar::Preferred>,
    pub poster: Option<String>,
    pub assets: BTreeMap<u16, Asset>,
    pub actions: BTreeMap<String, Vec<u16>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_pack: Option<super::bindings::ActionPack>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lines: Option<super::lines::Index>,
}

use super::{duet::flat_action, BROKEN, MANIFEST, PER_STRIP, STORAGE};
use std::collections::BTreeSet;

impl Asset {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Still { .. } => "still",
            Self::Strip { .. } => "strip",
            Self::Video { .. } => "video",
        }
    }

    pub fn still(&self) -> Option<&str> {
        match self {
            Self::Still { file, .. } => Some(file),
            Self::Strip { still, .. } => Some(still),
            Self::Video { poster, .. } => poster.as_deref(),
        }
    }

    pub fn audio(&self) -> Option<&Sound> {
        match self {
            Self::Still { audio, .. } | Self::Strip { audio, .. } | Self::Video { audio, .. } => {
                audio.as_ref()
            }
        }
    }

    // No manifest-controlled path is used to construct a strip. Only the
    // normalized, checked name of a still is valid.
    pub fn strip(&self, index: u32) -> Result<(String, u32), String> {
        let Self::Strip {
            still, frame_count, ..
        } = self
        else {
            return Err(BROKEN.into());
        };
        let offset = index
            .checked_mul(PER_STRIP)
            .filter(|n| n < frame_count)
            .ok_or("无效动作分片")?;
        let prefix = still.strip_suffix(".png").ok_or(BROKEN)?;
        Ok((
            format!("{prefix}-{index}.png"),
            (*frame_count - offset).min(PER_STRIP),
        ))
    }

    fn valid(&self, id: u16) -> bool {
        if id >= 256
            || self
                .audio()
                .is_some_and(|track| track.file != format!("sound-{id}.webm"))
        {
            return false;
        }
        let named = |name: &str| name == format!("asset-{id}.png");
        match self {
            Self::Still { file, .. } => named(file),
            Self::Strip {
                still,
                frame_count,
                per_strip,
                fps,
                ..
            } => {
                named(still)
                    && *per_strip == PER_STRIP
                    && (1..=4096).contains(frame_count)
                    && (1.0..=60.0).contains(fps)
            }
            Self::Video {
                picture, poster, ..
            } => {
                *picture == format!("movie-{id}.webm")
                    && poster
                        .as_ref()
                        .is_none_or(|name| *name == format!("poster-{id}.png"))
            }
        }
    }
}

impl Info {
    /// Stable author keys take precedence. Legacy assets receive an alias
    /// that cannot collide with an unrelated custom binding.
    pub fn asset_keys(&self) -> BTreeMap<String, u16> {
        let mut keys = self
            .action_pack
            .as_ref()
            .map(|p| p.assets.clone())
            .unwrap_or_default();
        for &id in self.assets.keys() {
            if keys.values().any(|&other| other == id) {
                continue;
            }
            let mut name = format!("a{id}");
            let mut suffix = 0;
            while keys.contains_key(&name) {
                suffix += 1;
                name = format!("a{id}_{suffix}");
            }
            keys.insert(name, id);
        }
        keys
    }

    pub fn manifest(&self) -> &'static str {
        MANIFEST
    }

    pub fn validate(&self, id: &str) -> Result<(), String> {
        if self.schema_version != 2
            || self.pack_id != id
            || self.bytes > STORAGE
            || self.lines.as_ref().is_some_and(|index| !index.valid())
            || self.display_name.trim().is_empty()
            || self.display_name.chars().count() > 96
            || self.model.as_ref().is_some_and(|m| !m.valid())
            || (self.actions.is_empty() && self.model.is_none())
            || (!self.actions.is_empty() && !self.actions.contains_key("idle"))
            || self.actions.len() > 15 + super::duet::SLOTS.len()
            || self.assets.len() > 256
            || self.regions.len() > 2
            || !self.regions.iter().all(Region::valid)
            || (self.regions.len() == 2 && self.regions[0].id == self.regions[1].id)
            || self
                .poster
                .as_deref()
                .is_some_and(|file| file != "poster.png")
            || self
                .psychology
                .as_ref()
                .is_some_and(|m| super::public::validate_psychology(m).is_err())
            || self.persona.as_ref().is_some_and(|v| v.validate().is_err())
            || self
                .behavior
                .as_ref()
                .is_some_and(|v| v.validate().is_err())
            || !self.assets.iter().all(|(&id, asset)| asset.valid(id))
        {
            return Err(BROKEN.into());
        }
        let mut used = BTreeSet::new();
        for (action, pool) in &self.actions {
            let mut members = BTreeSet::new();
            if !flat_action(action)
                || pool.is_empty()
                || pool.len() > 256
                || pool
                    .iter()
                    .any(|id| !members.insert(*id) || !self.assets.contains_key(id))
            {
                return Err(BROKEN.into());
            }
            used.extend(members);
        }
        if let Some(custom) = &self.action_pack {
            custom.validate(&self.assets, self.model.as_ref())?;
            used.extend(custom.assets.values().copied());
        }
        self.validate_hotspots()?;
        self.validate_layers()?;
        if let Some(rig) = &self.layers {
            used.extend(rig.keys().copied());
        }
        if used.len() != self.assets.len() {
            return Err(BROKEN.into());
        }
        Ok(())
    }

    pub fn files(&self) -> Result<BTreeSet<String>, String> {
        let mut names: BTreeSet<_> = self.poster.iter().cloned().collect();
        if self.model.is_some() {
            names.insert(super::avatar::install::FILE.into());
        }
        if let Some(index) = &self.lines {
            names.insert(super::lines::SIDECAR.into());
            names.extend(index.clips.iter().cloned());
        }
        for asset in self.assets.values() {
            if let Some(file) = asset.still() {
                names.insert(file.to_owned());
            }
            if let Some(track) = asset.audio() {
                names.insert(track.file.clone());
            }
            match asset {
                Asset::Strip { frame_count, .. } => {
                    for index in 0..frame_count.div_ceil(PER_STRIP) {
                        names.insert(asset.strip(index)?.0);
                    }
                }
                Asset::Video { picture, .. } => {
                    names.insert(picture.clone());
                }
                Asset::Still { .. } => (),
            }
        }
        Ok(names)
    }

    pub fn idle_still(&self) -> Option<u16> {
        self.actions
            .get("idle")?
            .iter()
            .copied()
            .find(|id| !matches!(self.assets[id], Asset::Video { .. }))
    }
}

pub(super) mod digest {
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(bytes: &[u8; 32], ser: S) -> Result<S::Ok, S::Error> {
        use std::fmt::Write;
        let mut output = String::with_capacity(64);
        for byte in bytes {
            write!(&mut output, "{byte:02x}").unwrap();
        }
        ser.serialize_str(&output)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(de: D) -> Result<[u8; 32], D::Error> {
        let text = String::deserialize(de)?;
        if text.len() != 64 || !text.is_ascii() {
            return Err(serde::de::Error::custom("invalid digest"));
        }
        let mut result = [0; 32];
        for (i, byte) in result.iter_mut().enumerate() {
            *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16)
                .map_err(serde::de::Error::custom)?;
        }
        Ok(result)
    }
}
