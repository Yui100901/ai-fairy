//! Select the public fields while holding the profile lock, then release it
//! before decoding media. No serializable Profile, Work or private store enters
//! the pack writer.
use super::*;
use ai_fairy::solo::{
    content::Bundle, digest, Manifest, Pet, Preflight, Runtime, BUILD, FEATURES, FORMAT, VERSION,
};
use serde_json::Value;

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Source {
    Work { id: String },
    Pet { id: PetId },
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    pub source: Source,
    pub preset: Option<String>,
    pub program: String,
    pub nickname: Option<String>,
    pub edition: String,
    pub persona: bool,
    pub lines: bool,
    pub audio: bool,
    pub behavior: bool,
    pub model: Option<crate::packs::ModelDecision>,
    #[serde(default)]
    pub extras: Vec<String>,
    #[serde(default)]
    pub remove_unavailable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub manifest: Manifest,
    pub report: Preflight,
    pub modules: BTreeMap<String, Value>,
    pub excluded: Vec<String>,
}

#[derive(Default, Serialize)]
pub(crate) struct Overrides {
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<crate::packs::DisplayMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lightweight: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    view: Option<crate::packs::ModelView>,
    #[serde(skip_serializing_if = "crate::packs::ClipOverrides::is_empty")]
    clips: crate::packs::ClipOverrides,
}

pub(crate) struct PublicLook {
    pub pack_id: Option<String>,
    pub model_overrides: Overrides,
    pub library: Option<String>,
    pub persona: Option<crate::packs::Persona>,
    pub behavior: Option<crate::packs::Behavior>,
    pub revision: String,
    pub pet: Pet,
}

fn string(value: impl Serialize) -> Result<String, String> {
    serde_json::to_value(value)
        .ok()
        .and_then(|v| v.as_str().map(String::from))
        .ok_or("不支持的语音策略".into())
}

impl Config {
    fn solo_look(&self, options: &Selection) -> Result<PublicLook, String> {
        let (
            name,
            appearance,
            pack,
            scale,
            shortcuts,
            dialogue,
            persona,
            behavior,
            settings,
            revision,
        ) = match &options.source {
            Source::Work { id } => {
                let work = self
                    .studio
                    .works
                    .iter()
                    .find(|w| &w.id == id)
                    .ok_or("所选作品已移除")?;
                work.validate()?;
                (
                    &work.name,
                    work.appearance,
                    &work.pack_id,
                    work.scale,
                    &work.shortcuts,
                    &work.dialogue,
                    work.persona.clone(),
                    work.behavior.clone(),
                    work.model_settings.as_ref(),
                    self.studio.revision,
                )
            }
            Source::Pet { id } => {
                let p = self.require(*id)?;
                (
                    &p.name,
                    p.appearance,
                    &p.pack_id,
                    p.scale,
                    &p.shortcuts,
                    &p.dialogue,
                    None,
                    p.behavior.clone(),
                    p.model_settings.as_ref(),
                    p.revision,
                )
            }
        };
        crate::core::validate_look(pack.as_deref(), settings)?;
        // A receiving pack has a new local id. Preserve explicit nulls in
        // clip overrides and omit inherited fields without copying the id.
        let model_overrides = settings
            .map(|s| Overrides {
                mode: s.mode,
                lightweight: s.lightweight,
                view: s.view.clone(),
                clips: s.clips.clone(),
            })
            .unwrap_or_default();
        let key = pack.as_deref().unwrap_or(appearance.as_str());
        let library = dialogue
            .selection(&self.studio, key)
            .or(pack.as_deref())
            .filter(|id| *id != "none" && options.lines);
        let revision = digest(
            &serde_json::to_vec(&(options, revision, self.studio.revision, pack, library))
                .map_err(|_| "无法检查来源修订")?,
        );
        let shortcuts = shortcuts
            .iter()
            .map(string)
            .collect::<Result<Vec<_>, _>>()?;
        let pet = Pet {
            name: options.nickname.clone().unwrap_or_else(|| name.clone()),
            builtin: appearance.as_str().into(),
            scale,
            shortcuts,
            voice: string(dialogue.voice)?,
            idle_seconds: dialogue.idle_seconds,
            pack: None,
            appearance: None,
            model: None,
            model_settings: None,
            actions: None,
            bindings: None,
            lines: None,
            persona: None,
            behavior: None,
            assets: vec![],
        };
        Ok(PublicLook {
            pack_id: pack.clone(),
            model_overrides,
            library: library.map(str::to_owned),
            persona,
            behavior,
            revision,
            pet,
        })
    }
}

fn target() -> Result<Runtime, String> {
    let os = std::env::consts::OS;
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err("暂不支持当前架构".into()),
    };
    Ok(Runtime {
        build: BUILD,
        min: BUILD,
        max: BUILD,
        os: os.into(),
        arch: arch.into(),
    })
}

impl Profiles {
    fn selected(&self, input: &Selection) -> Result<PublicLook, String> {
        let store = self.store()?;
        if store.snapshot.status != Status::Ready {
            return Err("请先恢复精灵设置".into());
        }
        store.snapshot.config.solo_look(input)
    }

    pub(crate) fn prepare_solo(
        &self,
        packs: &Packs,
        input: &Selection,
        release: String,
    ) -> Result<(Bundle, Review), String> {
        let _binding = PACK_WRITES.lock().map_err(|_| "精灵正在换装，请稍后重试")?;
        let look = self.selected(input)?;
        if matches!(
            input.model,
            Some(crate::packs::ModelDecision::Include { .. })
        ) {
            let id = look.pack_id.as_deref().ok_or("模型已移除，请重新预检。")?;
            let settings = &look.model_overrides;
            packs.check_model_settings(id, settings.mode, &settings.clips)?;
        }
        let preset = input.preset.as_deref().unwrap_or("offline");
        let required = match preset {
            "offline" => vec!["play".into()],
            "ai" | "full" => {
                let mut features = vec![
                    "play".into(),
                    "chat".into(),
                    "memory".into(),
                    "networkVoice".into(),
                ];
                if preset == "full" {
                    features.extend([
                        "follow".into(),
                        "autoStart".into(),
                        "work".into(),
                        "quota".into(),
                    ]);
                }
                features
            }
            _ => return Err("当前模板不支持此预设。".into()),
        };
        let manifest = Manifest {
            format: FORMAT.into(),
            version: VERSION,
            release,
            program: input.program.clone(),
            edition: input.edition.clone(),
            runtime: target()?,
            preset: preset.into(),
            required,
            optional: vec!["audio".into(), "systemVoice".into()],
            icon: None,
            pet: look.pet.clone(),
            credits: vec![],
            files: vec![],
        };
        let mut bundle = Bundle::new(manifest).map_err(|e| format!("{} · {}", e.path, e.code))?;
        let excluded = packs.solo_modules(&mut bundle, &look, input)?;
        if self.selected(input)?.revision != look.revision {
            return Err("来源已更改，请重新预检".into());
        }
        let report = bundle
            .manifest
            .preflight(look.revision, FEATURES)
            .map_err(|e| format!("{} · {}", e.path, e.code))?;
        let mut modules = BTreeMap::new();
        for f in &bundle.manifest.files {
            if f.kind == "json" {
                let data = bundle.file(&f.key).ok_or("公开内容已更改")?;
                let value = serde_json::from_slice(data).map_err(|_| "公开内容格式无效")?;
                modules.insert(f.key.clone(), value);
            }
        }
        let review = Review {
            manifest: bundle.manifest.clone(),
            report,
            modules,
            excluded,
        };
        Ok((bundle, review))
    }
}

#[tauri::command]
pub async fn review_solo_model(
    window: WebviewWindow,
    input: Selection,
) -> Result<Option<crate::packs::SoloTerms>, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let look = window.state::<Profiles>().selected(&input)?;
        window.state::<Packs>().model_terms(look.pack_id.as_deref())
    })
    .await
    .map_err(|_| "检查模型许可中断")?
}

#[tauri::command]
pub async fn preflight_solo(window: WebviewWindow, input: Selection) -> Result<Review, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut release = [0; 16];
        getrandom::fill(&mut release).map_err(|_| "无法生成独立发布标识")?;
        let (_, review) = window.state::<Profiles>().prepare_solo(
            &window.state::<Packs>(),
            &input,
            format!("{:032x}", u128::from_le_bytes(release)),
        )?;
        Ok(review)
    })
    .await
    .map_err(|_| "预检中断")?
}

#[cfg(test)]
mod tests;
