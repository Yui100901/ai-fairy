//! Read-only view of one verified release. Unpack only declared public
//! files into a fresh per-run directory. Reuse the normal importer, model
//! validator and renderer, without opening an installation or user catalog.
use super::*;
use ai_fairy::solo::content::Bundle;
use serde_json::Value;
use std::io::Write;

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pack_id: Option<String>,
    model: Option<Value>,
    has_flat: bool,
    view: Option<Value>,
    library_id: Option<String>,
    behavior: Option<Behavior>,
    pub(crate) persona: Option<Persona>,
    auto_lines: usize,
    #[serde(skip)]
    pub(crate) lines: BTreeMap<String, String>,
}

pub struct Content {
    pub summary: Summary,
    install: Option<(Packs, tempfile::TempDir)>,
    book: Option<Value>,
    clips: BTreeMap<String, Vec<u8>>,
}

fn encode(value: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|_| BROKEN.into())
}
fn module<T: serde::de::DeserializeOwned>(
    bundle: &Bundle,
    key: Option<&str>,
) -> Result<Option<T>, String> {
    key.map(|name| {
        serde_json::from_slice(bundle.file(name).ok_or(BROKEN)?).map_err(|_| BROKEN.into())
    })
    .transpose()
}

impl Content {
    pub fn open(bundle: &Bundle, cache: &Path) -> Result<Self, String> {
        bundle
            .manifest
            .verify(&bundle.payload)
            .map_err(|_| BROKEN)?;
        let pet = &bundle.manifest.pet;
        if pet.actions.is_some() {
            return Err("当前版本不能读取自定义动作目录。".into());
        }
        let persona: Option<Persona> = module(bundle, pet.persona.as_deref())?;
        if let Some(p) = &persona {
            p.validate()?;
        }
        let behavior: Option<Behavior> = module(bundle, pet.behavior.as_deref())?;
        let mut result = Self {
            summary: Summary {
                behavior,
                persona,
                ..Default::default()
            },
            install: None,
            book: None,
            clips: BTreeMap::new(),
        };
        if pet.pack.is_none() && pet.lines.is_none() {
            result.check_rules(None)?;
            return Ok(result);
        }
        let dir = Builder::new()
            .prefix("play-")
            .tempdir_in(cache)
            .map_err(|_| WRITE_FAILED)?;
        // Drop the source copies as soon as validation and normalization
        // finish. Playback only needs the normalized assets and opaque clips.
        let source = Builder::new()
            .prefix("content-")
            .tempdir_in(dir.path())
            .map_err(|_| WRITE_FAILED)?;
        let raw = source.path();
        for file in &bundle.manifest.files {
            let bytes = bundle.file(&file.key).ok_or(BROKEN)?;
            fs::File::create_new(raw.join(&file.key))
                .and_then(|mut f| f.write_all(bytes))
                .map_err(|_| WRITE_FAILED)?;
        }
        let id = format!("pack-{}", &bundle.manifest.release[..24]);
        let book = pet
            .lines
            .as_ref()
            .map(|_| lines::Source::open(raw, 0))
            .transpose()?
            .map(|s| s.book);
        result.check_rules(book.as_ref())?;
        if let Some(book) = book {
            for (index, clip) in book.clips().iter().enumerate() {
                result.clips.insert(
                    format!("{id}:{index}"),
                    bundle.file(clip).ok_or(BROKEN)?.to_vec(),
                );
            }
            result.summary.lines = book.automatic_lines(&pet.voice);
            result.summary.auto_lines = result.summary.lines.len();
            result.book = Some(encode(book.library(&id))?);
            result.summary.library_id = Some(id.clone());
        }
        if pet.pack.is_some() {
            let packs = Packs::new(dir.path().into());
            let target = packs.dir.join(&id);
            fs::create_dir_all(&target).map_err(|_| WRITE_FAILED)?;
            let spec = importers::load(Kind::Native, raw)?;
            let info = normalize::normalize(spec, id.clone(), &target)?;
            info.validate(&id)?;
            if info.model.is_some() != pet.model.is_some() || info.action_pack.is_some() {
                return Err(BROKEN.into());
            }
            fs::write(
                target.join(MANIFEST),
                serde_json::to_vec(&info).map_err(|_| BROKEN)?,
            )
            .map_err(|_| WRITE_FAILED)?;
            if let Some(model) = &info.model {
                result.summary.model = Some(encode(&model.details)?);
                let view: Value = module(bundle, pet.model_settings.as_deref())?.ok_or(BROKEN)?;
                crate::core::validate_embedded_view(&packs, &id, &view)?;
                result.summary.view = Some(view);
            }
            result.summary.has_flat = !info.actions.is_empty();
            result.summary.pack_id = Some(id);
            result.install = Some((packs, dir));
        }
        Ok(result)
    }

    fn check_rules(&self, book: Option<&lines::Book>) -> Result<(), String> {
        if let Some(behavior) = &self.summary.behavior {
            behavior.check_lines(book)?;
        }
        Ok(())
    }

    pub fn book(&self, id: &str) -> Result<Value, String> {
        self.book
            .as_ref()
            .filter(|_| self.summary.library_id.as_deref() == Some(id))
            .cloned()
            .ok_or_else(|| BROKEN.into())
    }
    pub fn audio(&self, token: &str) -> Result<Vec<u8>, String> {
        self.clips.get(token).cloned().ok_or_else(|| BROKEN.into())
    }
    fn pack(&self, id: &str) -> Result<&Packs, String> {
        self.install
            .as_ref()
            .filter(|_| self.summary.pack_id.as_deref() == Some(id))
            .map(|(packs, _)| packs)
            .ok_or_else(|| BROKEN.into())
    }
    pub fn plan(&self, id: &str, action: &str, source: Option<&str>) -> Result<Value, String> {
        let packs = self.pack(id)?;
        if source.is_some_and(|s| s != id && s != "builtin") {
            return Err(BROKEN.into());
        }
        if action.contains(':') {
            encode(packs.atomic_plan(id, action, false, None, None)?)
        } else {
            encode(packs.plan(id, action, false)?)
        }
    }
    pub fn still(&self, id: &str, asset: Option<u16>) -> Result<String, String> {
        self.pack(id)?.still(id, asset, false)
    }
    pub fn strip(&self, id: &str, asset: u16, index: u32) -> Result<Value, String> {
        encode(self.pack(id)?.strip(id, asset, index, false)?)
    }
    pub fn media(&self, id: &str, asset: u16, audio: bool) -> Result<Vec<u8>, String> {
        self.pack(id)?.media(id, asset, audio, false)
    }
    pub fn model(&self, id: &str, asset: u16, revision: Option<&str>) -> Result<Vec<u8>, String> {
        self.pack(id)?.bound_model(id, asset, false, revision)
    }
}
