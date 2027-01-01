//! The same closed JSON schema serves standalone books and optional native
//! pack sidecars. Only a validated, content-addressed copy is ever installed.
use super::*;
use serde::Deserializer;
use sha2::{Digest, Sha256};
use std::io::Write;

pub(in crate::packs) const SIDECAR: &str = "lines.json";

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Book {
    pub(in crate::packs) name: String,
    pub(in crate::packs) lines: Vec<Line>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::packs) struct Line {
    pub(in crate::packs) id: String,
    pub(in crate::packs) scene: String,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::packs) stage: Option<String>,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::packs) hotspot: Option<String>,
    pub(in crate::packs) text: String,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    action: Option<String>,
    priority: u8,
    weight: u8,
    cooldown: u16,
    pub(super) voice: String,
    #[serde(
        default,
        deserialize_with = "optional",
        skip_serializing_if = "Option::is_none"
    )]
    audio: Option<String>,
}

impl Line {
    fn condition_valid(&self) -> bool {
        let scene = self.scene.as_str();
        if self.hotspot.as_deref().is_some_and(|zone| {
            !crate::packs::hotspots::valid_id(zone) || !matches!(scene, "head" | "play")
        }) {
            return false;
        }
        match self.stage.as_deref() {
            None => true,
            Some("head" | "clingy" | "soothed") => scene == "head",
            Some("body" | "curious" | "weary" | "upset" | "angry") => scene == "play",
            Some("lift" | "long" | "swing" | "shake" | "release" | "airborne" | "falling") => {
                scene == "play" && self.hotspot.is_none()
            }
            Some("collision" | "land" | "dizzy") => scene == "land",
            Some("sleep-enter" | "sleep-deep" | "sleep-call" | "sleep-rise") => scene == "idle",
            _ => false,
        }
    }
}

// Missing fields are optional. Null, empty paths and unknown types are not.
fn optional<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

#[derive(Serialize)]
pub struct Library {
    pub(super) id: String,
    #[serde(flatten)]
    pub(super) book: Book,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSummary {
    pub(super) id: String,
    pub(super) name: String,
    pub(super) count: usize,
    pub(super) audio_count: usize,
}

// Keep playback's hot manifest small. An unreadable sidecar must not prevent
// a fairy from displaying its normal picture and fallback interactions.
#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::packs) struct Index {
    pub(super) name: String,
    pub(in crate::packs) count: usize,
    pub(in crate::packs) clips: BTreeSet<String>,
    digest: [u8; 32],
}

impl Index {
    pub(in crate::packs) fn valid(&self) -> bool {
        self.name.chars().count() <= 48
            && !self.name.chars().any(char::is_control)
            && importers::valid_name(&self.name)
            && (1..=256).contains(&self.count)
            && self.clips.len() <= self.count
            && self.clips.iter().all(|name| Clip::valid_name(name))
    }
}

pub(in crate::packs) struct Source {
    root: PathBuf,
    pub(in crate::packs) book: Book,
}

impl Source {
    pub(in crate::packs) fn open(root: &Path, used: u64) -> Result<Self, String> {
        Self::from_value(root, importers::metadata(root, SIDECAR)?, used)
    }

    pub(in crate::packs) fn from_value(
        root: &Path,
        data: serde_json::Value,
        used: u64,
    ) -> Result<Self, String> {
        let book = Book::parse(data)?;
        book.check_media(root, used)?;
        Ok(Self {
            root: root.into(),
            book,
        })
    }

    pub(in crate::packs) fn install(self, dir: &Path, used: &mut u64) -> Result<Index, String> {
        self.book
            .write(dir, used, |file| Clip::read(&child(&self.root, file)?))?
            .index()
    }
}

fn charge(total: &mut u64, size: u64) -> Result<(), String> {
    *total = total
        .checked_add(size)
        .filter(|n| *n <= STORAGE)
        .ok_or("台词与素材合计超过 256 MiB。")?;
    Ok(())
}

impl Book {
    pub(in crate::packs) fn line_text(&self, id: &str) -> Option<&str> {
        self.lines
            .iter()
            .find(|line| line.id == id)
            .map(|line| line.text.as_str())
    }

    pub(in crate::packs) fn has_line(&self, scene: &str, id: &str) -> bool {
        self.lines
            .iter()
            .any(|line| line.scene == scene && line.id == id)
    }
    fn validate(&self) -> Result<(), String> {
        if self.name.chars().count() > 48
            || self.name.chars().any(char::is_control)
            || !importers::valid_name(&self.name)
        {
            return Err("请输入 1 至 48 个字符的台词库名称，请勿包含链接或脚本。".into());
        }
        if !(1..=256).contains(&self.lines.len()) {
            return Err("每个台词库需有 1 至 256 句台词。".into());
        }
        let mut ids = BTreeSet::new();
        for (i, line) in self.lines.iter().enumerate() {
            if !crate::packs::hotspots::valid_id(&line.id)
                || !line.condition_valid()
                || !ids.insert(&line.id)
                || !matches!(
                    line.scene.as_str(),
                    "summon" | "head" | "idle" | "play" | "land"
                )
                || line.text.chars().count() > 200
                || line.text.chars().any(|c| c.is_control() && c != '\n')
                || !importers::valid_name(&line.text)
                || line.action.as_deref().is_some_and(|a| {
                    !valid_action(a) && crate::packs::catalog::action_reference(a).is_err()
                })
                || line.priority > 100
                || !(1..=100).contains(&line.weight)
                || line.cooldown > 3600
                || !matches!(
                    line.voice.as_str(),
                    "silent" | "audio" | "tts" | "preferAudio" | "preferTts"
                )
                || line
                    .audio
                    .as_ref()
                    .is_some_and(|a| a.is_empty() || a.len() > 1024)
            {
                return Err(format!("第 {} 句的编号重复或字段无效，请检查台词。", i + 1));
            }
        }
        Ok(())
    }

    pub(in crate::packs) fn remove_audio(&mut self) {
        for line in &mut self.lines {
            line.audio = None;
        }
    }

    pub(super) fn read(root: &Path) -> Result<Self, String> {
        Self::parse(importers::metadata(root, SIDECAR)?)
    }

    fn parse(data: serde_json::Value) -> Result<Self, String> {
        let book: Self = serde_json::from_value(data)
            .map_err(|_| "台词库格式错误，请检查必填项、类型和多余字段。")?;
        book.validate()?;
        Ok(book)
    }

    pub(in crate::packs) fn clips(&self) -> BTreeSet<String> {
        self.lines
            .iter()
            .filter_map(|line| line.audio.clone())
            .collect()
    }

    pub(super) fn index(&self) -> Result<Index, String> {
        Ok(Index {
            name: self.name.clone(),
            count: self.lines.len(),
            clips: self.clips(),
            digest: Sha256::digest(serde_json::to_vec(self).map_err(|_| INVALID)?).into(),
        })
    }

    pub(super) fn check_media(&self, root: &Path, mut used: u64) -> Result<u64, String> {
        for file in self.clips() {
            let path = child(root, &file).map_err(|e| format!("lines[].audio · {file} · {e}"))?;
            Clip::format(&path)?;
            let meta = not_link(&path)?;
            if !meta.is_file() || !(1..=MAX_AUDIO).contains(&meta.len()) {
                return Err(AUDIO_ERROR.into());
            }
            charge(&mut used, meta.len())?;
        }
        Ok(used)
    }

    // Source paths and UI tokens are resolved by distinct loaders. Memoize
    // repeated references, then collapse identical content across filenames.
    pub(super) fn write(
        mut self,
        root: &Path,
        used: &mut u64,
        mut load: impl FnMut(&str) -> Result<Clip, String>,
    ) -> Result<Self, String> {
        self.validate()?;
        let mut names = BTreeMap::new();
        let mut written = BTreeSet::new();
        let mut put = |file: &str, data: &[u8]| -> Result<(), String> {
            charge(used, data.len() as u64)?;
            fs::File::create_new(root.join(file))
                .and_then(|mut f| f.write_all(data))
                .map_err(|_| WRITE_FAILED.into())
        };
        for token in self.clips() {
            let clip = load(&token).map_err(|e| format!("lines[].audio · {e}"))?;
            let file = clip.name();
            if written.insert(file.clone()) {
                put(&file, &clip.data)?;
            }
            names.insert(token, file);
        }
        for line in &mut self.lines {
            if let Some(audio) = &mut line.audio {
                *audio = names[audio].clone();
            }
        }
        let bytes = serde_json::to_vec_pretty(&self).map_err(|_| WRITE_FAILED)?;
        if bytes.len() as u64 > MAX_JSON {
            return Err("台词清单超过 1 MiB。".into());
        }
        put(SIDECAR, &bytes)?;
        Ok(self)
    }

    pub(in crate::packs) fn library(mut self, id: &str) -> Library {
        let tokens: BTreeMap<_, _> = self
            .clips()
            .into_iter()
            .enumerate()
            .map(|(i, file)| (file, format!("{id}:{i}")))
            .collect();
        for line in &mut self.lines {
            if let Some(audio) = &mut line.audio {
                *audio = tokens[audio].clone();
            }
        }
        Library {
            id: id.into(),
            book: self,
        }
    }
}

impl Book {
    pub(in crate::packs) fn map_single_actions(
        &mut self,
        mut resolve: impl FnMut(&str, &str) -> Result<Option<String>, String>,
    ) -> Result<(), String> {
        for line in &mut self.lines {
            if let Some(key) = line.action.as_deref().filter(|key| key.contains('/')) {
                line.action = resolve(&line.id, key)?;
            }
        }
        Ok(())
    }
}

#[cfg(any(test, feature = "solo-host"))]
impl Book {
    /// Never upgrade missing or unplayable original audio to a paid request.
    pub(in crate::packs) fn automatic_lines(&self, policy: &str) -> BTreeMap<String, String> {
        self.lines
            .iter()
            .filter_map(|line| {
                let mode = if policy == "line" {
                    &line.voice
                } else {
                    policy
                };
                matches!(mode, "tts" | "preferTts").then(|| (line.id.clone(), line.text.clone()))
            })
            .collect()
    }
}
