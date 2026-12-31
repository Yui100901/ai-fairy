//! Import-only IR. Paths are resolved by the local picker and never serialized.
use super::{decode::Sheet, Region};
use std::{collections::BTreeMap, path::PathBuf};
pub(super) struct PackSpec {
    // Diagnostic locations only. Neither path is copied to installed metadata.
    pub appearance_file: String,
    pub lines_file: String,
    pub display_name: String,
    pub attribution: String,
    pub credits: Option<[String; 3]>,
    pub description: Option<String>,
    pub persona: Option<super::Persona>,
    pub behavior: Option<super::Behavior>,
    pub psychology: Option<serde_json::Value>,
    pub warnings: Vec<String>,
    pub regions: Vec<Region>,
    pub layers: Option<super::layers::Rig<String>>,
    pub hotspots: Vec<super::hotspots::Hotspot>,
    pub interactions: Option<super::interactions::Interactions>,
    pub lines: Option<super::lines::Source>,
    pub model: Option<super::avatar::install::Source>,
    pub preferred: Option<super::avatar::Preferred>,
    pub poster: Option<PathBuf>,
    pub assets: BTreeMap<String, Source>,
    pub actions: BTreeMap<String, Vec<String>>,
    pub action_pack: Option<super::bindings::ActionPack>,
}
impl Default for PackSpec {
    fn default() -> Self {
        Self {
            appearance_file: "appearance".into(),
            lines_file: super::lines::SIDECAR.into(),
            display_name: "本地形象".into(),
            attribution: String::new(),
            credits: None,
            description: None,
            persona: None,
            behavior: None,
            psychology: None,
            warnings: Vec::new(),
            regions: Vec::new(),
            layers: None,
            hotspots: Vec::new(),
            interactions: None,
            lines: None,
            model: None,
            preferred: None,
            poster: None,
            assets: BTreeMap::new(),
            actions: BTreeMap::new(),
            action_pack: None,
        }
    }
}
pub(super) enum Source {
    Image {
        src: PathBuf,
        audio: Option<PathBuf>,
    },
    Sheet {
        src: PathBuf,
        sheet: Sheet,
        audio: Option<PathBuf>,
    },
    Video {
        src: PathBuf,
        poster: Option<PathBuf>,
    },
}
