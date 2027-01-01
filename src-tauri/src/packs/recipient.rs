//! Read-only view of one verified release. Unpack only declared public
//! files into a fresh per-run directory. Reuse the normal importer, model
//! validator and renderer, without opening an installation or user catalog.
use super::catalog::shelf::solo::Program;
#[cfg(all(feature = "solo-host", not(test)))]
pub use super::playback::asset_slot;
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
    #[serde(skip_serializing_if = "Option::is_none")]
    behavior: Option<Behavior>,
    catalog: Option<Value>,
    pub(crate) persona: Option<Persona>,
    auto_lines: usize,
    #[serde(skip)]
    pub(crate) lines: BTreeMap<String, String>,
}

impl Summary {
    /// Project the verified release only after the native services have
    /// installed their own line authorization and rule indexes.
    pub fn into_renderer(mut self) -> Self {
        self.behavior = None;
        self.lines.clear();
        if let Some(Value::Object(catalog)) = &mut self.catalog {
            catalog.retain(|key, _| matches!(key.as_str(), "revision" | "items"));
        }
        self
    }
}

pub struct Content {
    pub summary: Summary,
    owner: String,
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
        let program: Program = module(bundle, pet.actions.as_deref())?.unwrap_or_default();
        if pet.bindings.is_some() && (pet.actions.is_none() || pet.pack.is_none()) {
            return Err(BROKEN.into());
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
            owner: format!("pet-{}", bundle.manifest.release),
            install: None,
            book: None,
            clips: BTreeMap::new(),
        };
        if pet.pack.is_none() && pet.lines.is_none() {
            result.check_rules(None)?;
            result.summary.catalog =
                program.install(&bundle.manifest, None, None, &Value::Null, None)?;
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
        let mut book = pet
            .lines
            .as_ref()
            .map(|_| lines::Source::open(raw, 0))
            .transpose()?
            .map(|s| s.book);
        result.check_rules(book.as_ref())?;
        if let Some(book) = book.as_ref() {
            for (index, clip) in book.clips().iter().enumerate() {
                result.clips.insert(
                    format!("{id}:{index}"),
                    bundle.file(clip).ok_or(BROKEN)?.to_vec(),
                );
            }
            result.summary.lines = book.automatic_lines(&pet.voice);
            result.summary.auto_lines = result.summary.lines.len();
            result.book = Some(encode(book.clone().library(&id))?);
            result.summary.library_id = Some(id.clone());
        }
        if pet.pack.is_some() {
            let packs = Packs::new(dir.path().into());
            let target = packs.dir.join(&id);
            fs::create_dir_all(&target).map_err(|_| WRITE_FAILED)?;
            let spec = importers::load(Kind::Native, raw)?;
            let info = normalize::normalize(spec, id.clone(), &target)?;
            info.validate(&id)?;
            if info.model.is_some() != pet.model.is_some()
                || info.action_pack.is_some() != pet.bindings.is_some()
            {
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
            result.summary.catalog = program.install(
                &bundle.manifest,
                Some(&info),
                Some(&packs),
                result.summary.view.as_ref().unwrap_or(&Value::Null),
                book.as_mut(),
            )?;
            result.summary.has_flat = !info.actions.is_empty();
            result.summary.pack_id = Some(id);
            result.install = Some((packs, dir));
        } else {
            result.summary.catalog =
                program.install(&bundle.manifest, None, None, &Value::Null, book.as_mut())?;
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
    /// The optional instance ID is an assertion, never a selector. Use only
    /// this release's verified owner, installed drawings and frozen catalog.
    pub fn window_plan(
        &self,
        id: &str,
        action: &str,
        pet: Option<&str>,
        source: Option<&str>,
        pose: Option<&str>,
    ) -> Result<Value, String> {
        if pet.is_some_and(|p| p != self.owner) {
            return Err(BROKEN.into());
        }
        if let (None | Some("builtin"), Some(pose)) = (source, pose) {
            if let Some(plan) = self.pack(id)?.desktop_pose(id, &self.owner, action, pose)? {
                return encode(plan);
            }
        }
        self.plan(id, action, source)
    }

    pub fn plan(&self, id: &str, action: &str, source: Option<&str>) -> Result<Value, String> {
        let packs = self.pack(id)?;
        if self.summary.catalog.is_some() && action.contains(':') && source.is_some() {
            return encode(packs.atomic_plan(id, action, false, Some(&self.owner), source)?);
        }
        if source.is_some_and(|s| s != id && s != "builtin") {
            return Err(BROKEN.into());
        }
        if action.contains(':') {
            encode(packs.atomic_plan(id, action, false, None, None)?)
        } else {
            encode(packs.plan(id, action, false)?)
        }
    }
    pub fn still(
        &self,
        id: &str,
        asset: Option<u16>,
        revision: Option<u64>,
    ) -> Result<Vec<u8>, String> {
        let pack = self.pack(id)?;
        pack.bound_asset(id, false, revision, || pack.still(id, asset, false))
    }
    pub fn strip(
        &self,
        id: &str,
        asset: u16,
        index: u32,
        revision: Option<u64>,
    ) -> Result<Vec<u8>, String> {
        let pack = self.pack(id)?;
        pack.bound_asset(id, false, revision, || {
            Ok(pack.strip(id, asset, index, false)?.packet())
        })
    }
    pub fn media(
        &self,
        id: &str,
        asset: u16,
        audio: bool,
        cut_start_ms: Option<u32>,
        cut_end_ms: Option<u32>,
    ) -> Result<Vec<u8>, String> {
        let pack = self.pack(id)?;
        pack.bound_asset(id, false, None, || {
            pack.media_packet(id, asset, audio, false, cut_start_ms, cut_end_ms)
        })
    }
    pub fn model(&self, id: &str, asset: u16, revision: Option<&str>) -> Result<Vec<u8>, String> {
        self.pack(id)?.bound_model(id, asset, false, revision)
    }
}

#[test]
fn binary_playback_matches_the_approved_house_pixels_across_tail_seek_and_loop() {
    use image::{Rgba, RgbaImage};
    use serde_json::json;
    let home = tempfile::tempdir().unwrap();
    let src = tempfile::tempdir().unwrap();
    let source = RgbaImage::from_fn(22, 2, |x, y| {
        if y == 0 {
            Rgba([x as u8, 52, 43, 255])
        } else {
            Rgba([0; 4])
        }
    });
    source.save(src.path().join("dance.png")).unwrap();
    let cover = image::imageops::crop_imm(&source, 0, 0, 2, 2).to_image();
    cover.save(src.path().join("cover.png")).unwrap();
    let manifest = src.path().join("manifest.json");
    fs::write(
        &manifest,
        json!({
            "format":"ai-fairy","schemaVersion":2,"name":"测试","appearance":"appearance.json"
        })
        .to_string(),
    )
    .unwrap();
    fs::write(
        src.path().join("appearance.json"),
        json!({
            "regions":[{"id":"head","x":0.1,"y":0.2,"width":0.5,"height":0.4}],
            "poster":"cover.png",
            "assets":{
              "cover":{"type":"image","src":"cover.png"},
              "sheet":{"type":"spritesheet","src":"dance.png","frameWidth":2,"frameHeight":2,
                       "columns":11,"rows":1,"frameCount":11,"fps":12}
            },
            "actions":{"idle":["cover"],"happy":["sheet"]}
        })
        .to_string(),
    )
    .unwrap();
    let packs = Packs::new(home.path().to_owned());
    let id = packs.stage(&manifest, Kind::Native).unwrap().info.pack_id;
    packs.finish(&id, true).unwrap();
    let content = Content {
        summary: Summary {
            pack_id: Some(id.clone()),
            ..Default::default()
        },
        owner: "test".into(),
        install: Some((packs, home)),
        book: None,
        clips: BTreeMap::new(),
    };
    let house = content.pack(&id).unwrap();
    let plan = content.plan(&id, "happy", None).unwrap();
    assert_eq!(plan["regions"][0]["id"], "head");
    assert_eq!(plan, json!(house.plan(&id, "happy", false).unwrap()));
    let sheet = plan["candidates"][0]["assetId"].as_u64().unwrap() as u16;
    let still = house.plan(&id, "idle", false).unwrap().candidates[0].asset_id;
    let rev = Some(house.shelf().unwrap().revision());
    for key in [None, Some(still)] {
        let png = content.still(&id, key, rev).unwrap();
        assert_eq!(png, house.still(&id, key, false).unwrap());
        assert_eq!(image::load_from_memory(&png).unwrap().to_rgba8(), cover);
    }
    for index in [1, 0, 1, 0] {
        let data = content.strip(&id, sheet, index, rev).unwrap();
        assert_eq!(
            data,
            house.strip(&id, sheet, index, false).unwrap().packet()
        );
        let frames = 6 - index;
        assert_eq!(&data[..6], b"AFSP\x01\x00");
        assert_eq!(
            u16::from_le_bytes(data[6..8].try_into().unwrap()),
            frames as u16
        );
        assert_eq!(
            u32::from_le_bytes(data[8..12].try_into().unwrap()) as usize,
            data.len() - 12
        );
        let expected = image::imageops::crop_imm(&source, index * 12, 0, frames * 2, 2).to_image();
        assert_eq!(
            image::load_from_memory(&data[12..]).unwrap().to_rgba8(),
            expected
        );
    }
    assert!(content.strip(&id, sheet, 2, rev).is_err());
    assert!(content.strip(&id, still, 0, rev).is_err());
    assert!(content.strip(&id, sheet, 0, Some(u64::MAX)).is_err());
    assert!(content.still("foreign", None, rev).is_err());
    let file = house.dir.join(&id).join(format!("asset-{sheet}-1.png"));
    fs::write(&file, b"bad png").unwrap();
    assert!(content.strip(&id, sheet, 1, rev).is_err());
}
