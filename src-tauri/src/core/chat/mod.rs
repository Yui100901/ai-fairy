//! Chat is independent of follow, official quota lookup, wardrobe and TTS.
//! Only the native resolver chooses the destination and advances generations.
use super::{Config, PetId, Profile, MAX_JS_INTEGER};
use serde::{Deserialize, Serialize, Serializer};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    #[default]
    Official,
    Inherit,
    Direct,
    Off,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Auth {
    None,
    Bearer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Protocol {
    Openai,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Choice {
    pub mode: Mode,
    pub service_id: Option<String>,
    pub model: Option<String>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Binding {
    #[serde(flatten)]
    pub choice: Choice,
    pub generation: u64,
    // Private records are addressed by (pet id, revision), never by skin.
    pub persona_revision: u64,
    pub memory_revision: u64,
    pub authorized: bool,
}

impl Default for Binding {
    fn default() -> Self {
        Self {
            choice: Choice::default(),
            generation: 1,
            persona_revision: 0,
            memory_revision: 0,
            authorized: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Service {
    pub service_id: String,
    pub name: String,
    pub protocol: Protocol,
    pub revision: u64,
    pub target_revision: u64,
    pub base_url: String,
    pub auth: Auth,
    pub enabled: bool,
    pub default_model: String,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Chat {
    pub revision: u64,
    pub default_service_id: Option<String>,
    pub services: Vec<Service>,
}

fn text(s: &str, limit: usize) -> bool {
    !s.is_empty() && s.trim() == s && s.chars().count() <= limit && !s.chars().any(char::is_control)
}

fn valid_id(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
}

fn valid_params(tokens: Option<u32>, temp: Option<f64>) -> bool {
    tokens.is_none_or(|n| (1..=8192).contains(&n)) && temp.is_none_or(|n| (0.0..=2.0).contains(&n))
}

impl Chat {
    pub(crate) fn service(&self, id: &str) -> Option<&Service> {
        self.services.iter().find(|s| s.service_id == id)
    }
    fn validate(&self) -> Result<(), String> {
        if self.revision > MAX_JS_INTEGER
            || self.services.len() > 32
            || self
                .default_service_id
                .as_deref()
                .is_some_and(|s| !valid_id(s))
        {
            return Err("模型服务配置无效或超过 32 项".into());
        }
        for (i, s) in self.services.iter().enumerate() {
            if !valid_id(&s.service_id)
                || self.services[..i]
                    .iter()
                    .any(|p| p.service_id == s.service_id)
                || !(1..=MAX_JS_INTEGER).contains(&s.revision)
                || !(1..=s.revision).contains(&s.target_revision)
                || !text(&s.name, 48)
                || !text(&s.default_model, 160)
                || !text(&s.base_url, 1024)
                || !valid_params(s.max_tokens, s.temperature)
                || s.credential.as_deref().is_some_and(|k| {
                    s.auth != Auth::Bearer
                        || !k.split_once('-').is_some_and(|(kind, t)| {
                            matches!(kind, "session" | "system")
                                && t.len() == 32
                                && t.bytes().all(|b| b.is_ascii_hexdigit())
                        })
                })
            {
                return Err("模型服务版本、标识、名称、参数或凭据引用无效".into());
            }
        }
        Ok(())
    }
}

impl Binding {
    fn validate(&self) -> Result<(), String> {
        let c = &self.choice;
        if !(1..=MAX_JS_INTEGER).contains(&self.generation)
            || self.persona_revision > MAX_JS_INTEGER
            || self.memory_revision > MAX_JS_INTEGER
            || (c.mode == Mode::Direct) != c.service_id.is_some()
            || c.service_id.as_deref().is_some_and(|id| !valid_id(id))
            || c.model.as_deref().is_some_and(|s| !text(s, 160))
            || !valid_params(c.max_tokens, c.temperature)
            || (matches!(c.mode, Mode::Official | Mode::Off)
                && (c.model.is_some()
                    || c.max_tokens.is_some()
                    || c.temperature.is_some()
                    || self.authorized))
        {
            return Err("精灵对话设置或版本无效".into());
        }
        Ok(())
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Effective<'a> {
    Off,
    Official {
        runtime: PetId,
        generation: u64,
    },
    Missing {
        service_id: Option<&'a str>,
    },
    Direct {
        service_id: &'a str,
        revision: u64,
        model: &'a str,
        max_tokens: Option<u32>,
        temperature: Option<f64>,
        enabled: bool,
    },
}

impl Config {
    pub(crate) fn effective(&self, id: PetId) -> Effective<'_> {
        let p = self.pet(id);
        let c = &p.chat.choice;
        let key = match c.mode {
            Mode::Off => return Effective::Off,
            Mode::Official => {
                return Effective::Official {
                    runtime: p.runtime,
                    generation: p.generation,
                }
            }
            Mode::Inherit => self.chat.default_service_id.as_deref(),
            Mode::Direct => c.service_id.as_deref(),
        };
        let Some(s) = key.and_then(|k| self.chat.service(k)) else {
            return Effective::Missing { service_id: key };
        };
        Effective::Direct {
            service_id: &s.service_id,
            revision: s.target_revision,
            model: c.model.as_deref().unwrap_or(&s.default_model),
            max_tokens: s.max_tokens.map(|n| c.max_tokens.unwrap_or(n)),
            temperature: s.temperature.map(|n| c.temperature.unwrap_or(n)),
            enabled: s.enabled,
        }
    }

    pub(super) fn validate_chat(&self) -> Result<(), String> {
        self.chat.validate()?;
        for p in &self.pets {
            p.chat.validate()?;
            if p.chat.authorized
                && (!matches!(
                    self.effective(p.id),
                    Effective::Direct { enabled: true, .. }
                ) || !active(p))
            {
                return Err("对话授权已失效".into());
            }
        }
        Ok(())
    }

    pub(super) fn refresh_chat(&mut self, previous: &Config, recovering: bool) {
        for id in PetId::IDS {
            let p = self.pet(id);
            let old = previous.pet(id);
            if (recovering && p.chat.authorized)
                || active(old) != active(p)
                || previous.effective(id) != self.effective(id)
            {
                let b = &mut self.pet_mut(id).chat;
                b.authorized = false;
                b.generation = if recovering {
                    b.generation.max(old.chat.generation)
                } else {
                    old.chat.generation
                } + 1;
            }
        }
    }
}

fn active(p: &Profile) -> bool {
    p.id != PetId::Dsh || p.dsh_enabled
}

// Disk Config contains native handles. The ordinary IPC projection never does.
pub(super) fn project<S: Serializer>(config: &Config, serializer: S) -> Result<S::Ok, S::Error> {
    let mut json = serde_json::to_value(config).map_err(serde::ser::Error::custom)?;
    for (row, service) in json["chat"]["services"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .zip(&config.chat.services)
    {
        row.as_object_mut().unwrap().remove("credential");
        row["credentialState"] = serde_json::json!(match service.credential.as_deref() {
            Some(key) if key.starts_with("session-") => "session",
            Some(_) => "system",
            None if service.auth == Auth::Bearer => "missing",
            None => "none",
        });
    }
    json["chat"]["targets"] = serde_json::to_value(
        PetId::IDS
            .map(|id| (id, config.effective(id)))
            .into_iter()
            .collect::<std::collections::BTreeMap<_, _>>(),
    )
    .map_err(serde::ser::Error::custom)?;
    json.serialize(serializer)
}

#[cfg(test)]
mod tests;
