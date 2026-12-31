//! Mirror voice/tts.ts at the network boundary. Do not trust parameters,
//! service addresses or credential references supplied by a chat renderer.
use super::model::{Kind, Params, Preferences, Service, TtsConfig};
use std::collections::HashSet;

const MAX_VERSION: u64 = (1 << 53) - 1;

fn text(value: &str, limit: usize) -> bool {
    value.trim() == value && value.chars().count() <= limit && !value.chars().any(char::is_control)
}

impl Params {
    fn validate(&self) -> Result<(), String> {
        if !text(self.voice.as_deref().unwrap_or_default(), 256)
            || !text(self.emotion.as_deref().unwrap_or_default(), 96)
            || !text(self.language.as_deref().unwrap_or_default(), 48)
            || !text(self.instructions.as_deref().unwrap_or_default(), 500)
            || self.speed.is_some_and(|n| !(0.1..=10.).contains(&n))
            || self.volume.is_some_and(|n| !(0.0..=100.).contains(&n))
            || self.pitch.is_some_and(|n| !(0.0..=2.).contains(&n))
        {
            return Err("语音参数超出范围，或文本过长、含控制字符及首尾空白".into());
        }
        Ok(())
    }
}

impl Preferences {
    pub fn migrate(voice: &str) -> Self {
        if voice.is_empty() {
            return Self::default();
        }
        Self {
            voice: Some(voice.to_owned()),
            service_id: Some("system".into()),
            scope: Some(r#"["system",""]"#.into()),
            ..Default::default()
        }
    }

    fn values(&self, scope: Option<&str>) -> Params {
        let compatible = scope.is_none() || self.scope.as_deref() == scope;
        Params {
            voice: self.voice.clone().filter(|_| compatible),
            emotion: self.emotion.clone().filter(|_| compatible),
            instructions: self.instructions.clone().filter(|_| compatible),
            language: self.language.clone(),
            volume: self.volume,
            pitch: self.pitch,
            speed: self.speed,
        }
    }

    pub fn validate(&self, config: &TtsConfig) -> Result<(), String> {
        if self
            .service_id
            .as_deref()
            .is_some_and(|id| config.service(id).is_none())
        {
            return Err("找不到选定的语音服务，请重新选择".into());
        }
        if self.scope.as_deref().is_some_and(|s| !text(s, 640))
            || ((self.voice.is_some() || self.emotion.is_some() || self.instructions.is_some())
                && self.scope.is_none())
        {
            return Err("请重新选择音色或风格".into());
        }
        self.values(None).validate()
    }
}

impl Service {
    pub fn validate(&self) -> Result<(), String> {
        let id = &self.service_id;
        if self.name.is_empty()
            || !text(&self.name, 48)
            || id.is_empty()
            || id.len() > 80
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || self.revision > MAX_VERSION
            || (self.kind == Kind::System) != (id == "system")
        {
            return Err("请检查语音服务的名称、编号与类型".into());
        }
        self.defaults.validate()?;
        if self.kind == Kind::System {
            let local = Self {
                service_id: id.clone(),
                name: self.name.clone(),
                enabled: self.enabled,
                revision: self.revision,
                defaults: self.defaults.clone(),
                ..Self::default()
            };
            if self != &local {
                return Err("系统语音不接受远程服务配置".into());
            }
            return Ok(());
        }
        for (map, limit) in [(&self.voices, 256), (&self.emotions, 96)] {
            if map.as_ref().is_some_and(|m| {
                m.len() > 100
                    || m.iter().any(|(k, v)| {
                        k.is_empty() || !text(k, 64) || v.is_empty() || !text(v, limit)
                    })
            }) {
                return Err("请检查音色或情感映射的名称与值".into());
            }
        }
        super::validate(self)
    }
}

pub(crate) fn placeholder(value: &serde_json::Value, target: &str) -> bool {
    match value {
        serde_json::Value::String(s) => s == target,
        serde_json::Value::Array(a) => a.iter().any(|v| placeholder(v, target)),
        serde_json::Value::Object(o) => o.values().any(|v| placeholder(v, target)),
        _ => false,
    }
}

impl TtsConfig {
    pub fn service(&self, id: &str) -> Option<&Service> {
        self.services.iter().find(|s| s.service_id == id)
    }

    pub fn validate(&self) -> Result<(), String> {
        let mut seen = HashSet::new();
        if self.services.len() > 32
            || self.services.iter().any(|s| !seen.insert(&s.service_id))
            || self.service("system").is_none()
            || self.global.service_id.is_none()
            || self.global.disabled.is_some()
            || self.revision > MAX_VERSION
        {
            return Err("请检查默认服务、服务数量和重复编号".into());
        }
        for s in &self.services {
            s.validate()?
        }
        self.global.validate(self)
    }

    pub fn resolve(&self, prefs: &Preferences) -> Result<(&Service, Params), String> {
        let id = prefs
            .service_id
            .as_ref()
            .or(self.global.service_id.as_ref())
            .ok_or("ttsStale")?;
        let service = self.service(id).ok_or("ttsStale")?;
        if !service.enabled || prefs.disabled == Some(true) {
            return Err("ttsDisabled".into());
        }
        let scope = serde_json::to_string(&(id, service.model.as_deref().unwrap_or("")))
            .map_err(|_| "ttsInvalid")?;
        let pet = prefs.values(Some(&scope));
        let global = self.global.values(Some(&scope));
        let base = &service.defaults;
        let system = service.kind == Kind::System;
        let ai = service.kind == Kind::Openai;
        let template: serde_json::Value = if service.kind == Kind::Http {
            serde_json::from_str(service.template.as_deref().unwrap_or(""))
                .map_err(|_| "ttsInvalid")?
        } else {
            serde_json::Value::Null
        };
        let has = |key: &str| placeholder(&template, key);
        macro_rules! pick {
            ($key:ident, $fallback:expr) => {
                pet.$key
                    .or(global.$key)
                    .or_else(|| base.$key.clone())
                    .unwrap_or($fallback)
            };
        }
        let mut voice = if system || ai || has("{{voice}}") {
            pick!(voice, String::new())
        } else {
            String::new()
        };
        if ai && voice.is_empty() {
            voice = base.voice.clone().ok_or("ttsVoice")?;
        }
        if !voice.is_empty()
            && service
                .voices
                .as_ref()
                .is_some_and(|m| !m.is_empty() && !m.values().any(|v| v == &voice))
        {
            return Err("ttsVoice".into());
        }
        let (low, high) = match service.kind {
            Kind::System => (0.1, 10.0),
            Kind::Openai => (0.25, 4.0),
            Kind::Http => (
                service.min_speed.unwrap_or(0.25),
                service.max_speed.unwrap_or(4.0),
            ),
        };
        let style = ai && service.instructions == Some(true);
        let params = Params {
            voice: Some(voice),
            language: Some(if system || has("{{language}}") {
                pick!(language, String::new())
            } else {
                String::new()
            }),
            speed: Some(
                if system || (ai && service.speed == Some(true)) || has("{{speed}}") {
                    pet.speed
                        .or(global.speed)
                        .or(base.speed)
                        .unwrap_or(1.)
                        .clamp(low, high)
                } else {
                    1.
                },
            ),
            volume: Some(pet.volume.or(global.volume).or(base.volume).unwrap_or(100.)),
            pitch: Some(if system || has("{{pitch}}") {
                pet.pitch.or(global.pitch).or(base.pitch).unwrap_or(1.)
            } else {
                1.
            }),
            emotion: Some(if style || has("{{emotion}}") {
                pick!(emotion, String::new())
            } else {
                String::new()
            }),
            instructions: Some(if style || has("{{instructions}}") {
                pick!(instructions, String::new())
            } else {
                String::new()
            }),
        };
        Ok((service, params))
    }
}

// Only automatic lines with a separate expression grant may vary from the
// current saved parameters. Never accept a new model, voice or free text.
impl TtsConfig {
    pub(crate) fn allows_expression(
        &self,
        service: &Service,
        prefs: &Preferences,
        base: &Params,
        request: &Params,
    ) -> bool {
        let Ok(scope) =
            serde_json::to_string(&(&service.service_id, service.model.as_deref().unwrap_or("")))
        else {
            return false;
        };
        let pet = prefs.values(Some(&scope));
        let global = self.global.values(Some(&scope));
        let ai = service.kind == Kind::Openai;
        let template: serde_json::Value = if service.kind == Kind::Http {
            let Ok(value) = serde_json::from_str(service.template.as_deref().unwrap_or("")) else {
                return false;
            };
            value
        } else {
            serde_json::Value::Null
        };
        let has = |key: &str| placeholder(&template, key);
        let mut allowed = base.clone();
        if pet.speed.is_none()
            && global.speed.is_none()
            && ((ai && service.speed == Some(true)) || has("{{speed}}"))
            && request.speed.is_some_and(|n| {
                (0.75..=1.25).contains(&n)
                    && (ai
                        || (service.min_speed.unwrap_or(0.25)..=service.max_speed.unwrap_or(4.))
                            .contains(&n))
            })
        {
            allowed.speed = request.speed;
        }
        if pet.pitch.is_none()
            && global.pitch.is_none()
            && has("{{pitch}}")
            && request.pitch.is_some_and(|n| (0.0..=2.).contains(&n))
        {
            allowed.pitch = request.pitch;
        }
        let emotion = (ai && service.instructions == Some(true)) || has("{{emotion}}");
        let instructions = (ai && service.instructions == Some(true)) || has("{{instructions}}");
        let locked = emotion && (pet.emotion.is_some() || global.emotion.is_some())
            || instructions && (pet.instructions.is_some() || global.instructions.is_some());
        if !locked && (emotion || instructions) {
            let (value, target) = if emotion {
                (&request.emotion, &mut allowed.emotion)
            } else {
                (&request.instructions, &mut allowed.instructions)
            };
            if let Some(style) = value {
                if matches!(style.as_str(), "" | "轻快" | "温柔" | "平静" | "认真")
                    && (style.is_empty()
                        || service.emotions.as_ref().is_none_or(|choices| {
                            choices.is_empty() || choices.values().any(|item| item == style)
                        }))
                {
                    target.clone_from(value);
                }
            }
        }
        &allowed == request
    }
}
