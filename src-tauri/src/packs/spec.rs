//! Import-only IR. Paths are resolved by the local picker and never serialized.
use super::{decode::Sheet, Region};
use std::{collections::BTreeMap, path::PathBuf};
pub(super) struct PackSpec {
    pub display_name: String,
    pub attribution: String,
    pub credits: Option<[String; 3]>,
    pub warnings: Vec<String>,
    pub regions: Vec<Region>,
    pub lines: Option<super::lines::Source>,
    pub poster: Option<PathBuf>,
    pub assets: BTreeMap<String, Source>,
    pub actions: BTreeMap<String, Vec<String>>,
}
impl Default for PackSpec {
    fn default() -> Self {
        Self {
            display_name: "本地形象".into(),
            attribution: "未提供授权说明".into(),
            credits: None,
            warnings: Vec::new(),
            regions: Vec::new(),
            lines: None,
            poster: None,
            assets: BTreeMap::new(),
            actions: BTreeMap::new(),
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
