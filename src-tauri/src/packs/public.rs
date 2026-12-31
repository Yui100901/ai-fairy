//! Only shareable, declarative fields cross the authoring boundary.
//! These types do not refer to profiles, private memory or a model service.
use super::{importers, lines::Book, valid_action, Packs};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::{BTreeMap, BTreeSet};

// An omitted field inherits. JSON null is not an instruction to erase data.
fn supplied<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(d).map(Some)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(transparent)]
pub struct Persona(pub BTreeMap<String, String>);

impl Persona {
    pub fn validate(&self) -> Result<(), String> {
        if self.0.is_empty() {
            return Err("persona 至少填写一项公开内容".into());
        }
        for (field, value) in &self.0 {
            let max = match field.as_str() {
                "address" => 64,
                "relationship" => 128,
                "personality" | "style" | "boundaries" => 500,
                "instructions" | "examples" => 1000,
                _ => return Err(format!("persona.{field} 不是公开人设字段")),
            };
            if !importers::valid_name(value)
                || value.chars().count() > max
                || value
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            {
                return Err(format!("persona.{field} 请填写 1 至 {max} 个有效字符"));
            }
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub enabled: Option<bool>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub action: Option<String>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub line_ids: Option<Vec<String>>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub cooldown: Option<u16>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Behavior {
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub idle_seconds: Option<u16>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub events: BTreeMap<String, Rule>,
}

impl Behavior {
    pub fn validate(&self) -> Result<(), String> {
        if self
            .idle_seconds
            .is_some_and(|v| !matches!(v, 0 | 10..=3600))
        {
            return Err("behavior.idleSeconds 仅允许 0 或 10 至 3600 秒".into());
        }
        for (scene, rule) in &self.events {
            let prefix = format!("behavior.events.{scene}");
            if !matches!(scene.as_str(), "summon" | "head" | "idle" | "play" | "land")
                || *rule == Rule::default()
            {
                return Err(format!("{prefix} 未知场景或空规则"));
            }
            if rule
                .action
                .as_deref()
                .is_some_and(|name| !valid_action(name))
            {
                return Err(format!("{prefix}.action 不是标准动作"));
            }
            if rule.cooldown.is_some_and(|v| v > 3600) {
                return Err(format!("{prefix}.cooldown 须为 0 至 3600 秒"));
            }
            if let Some(ids) = &rule.line_ids {
                let mut seen = BTreeSet::new();
                if !(1..=256).contains(&ids.len())
                    || ids.iter().any(|id| {
                        !seen.insert(id)
                            || !(1..=64).contains(&id.len())
                            || !id
                                .bytes()
                                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                    })
                {
                    return Err(format!("{prefix}.lineIds 须为 1 至 256 个不同的台词编号"));
                }
            }
        }
        Ok(())
    }

    pub(super) fn check_lines(&self, book: Option<&Book>) -> Result<(), String> {
        self.validate()?;
        for (scene, rule) in &self.events {
            for (index, id) in rule.line_ids.iter().flatten().enumerate() {
                if !book.is_some_and(|b| b.has_line(scene, id)) {
                    return Err(format!("behavior.events.{scene}.lineIds[{index}] 缺少同场景的台词，请先调整候选或台词库"));
                }
            }
        }
        Ok(())
    }
}

// A companion file has the public schema only. Local settings, permissions
// and live state are never accepted, including for previously installed packs.
pub(super) fn validate_psychology(module: &serde_json::Value) -> Result<(), String> {
    if let Some(issue) = ai_fairy::psychology::validate(module).first() {
        return Err(format!(
            "psychology.json · {} · {}",
            issue.path, issue.message
        ));
    }
    Ok(())
}

#[derive(Default, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PublicModules {
    #[serde(default, deserialize_with = "supplied")]
    pub persona: Option<Persona>,
    #[serde(default, deserialize_with = "supplied")]
    pub behavior: Option<Behavior>,
    #[serde(default, deserialize_with = "supplied")]
    pub psychology: Option<serde_json::Value>,
}

impl Packs {
    pub(crate) fn behavior(&self, pack_id: &str) -> Result<Option<Behavior>, String> {
        Ok(self.installed(pack_id)?.behavior)
    }
    pub(crate) fn validate_behavior(
        &self,
        behavior: &Behavior,
        library: Option<&str>,
    ) -> Result<(), String> {
        let book = if behavior.events.values().any(|rule| rule.line_ids.is_some()) {
            library
                .filter(|v| *v != "none")
                .map(|id| self.book(id))
                .transpose()?
                .flatten()
        } else {
            None
        };
        behavior.check_lines(book.as_ref())
    }
}
