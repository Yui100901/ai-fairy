//! Public v3 author data. A position is local to one drawing or model.
//! Responses bind to a semantic part across drawings. Neither form contains
//! a service, consent, a player identity, or unconfirmed editor state.
use super::{
    bindings,
    hotspots::{present, valid_id},
    Info,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

mod design;
mod spatial;
pub(crate) use design::{Design, InputMap};
pub(crate) use spatial::SpatialZone;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Interactions {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parts: Vec<Part>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub zones: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub spatial: Vec<SpatialZone>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rules: Vec<Rule>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Part {
    pub id: String,
    pub name: String,
    pub base: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub parent: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub opposite: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Rule {
    pub id: String,
    pub part_id: String,
    pub gesture: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub disabled: Option<bool>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub stage: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub when_emotion: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub priority: Option<u8>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub weight: Option<u16>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub cooldown_ms: Option<u32>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub action: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub line: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub line_id: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub emotion: Option<String>,
}

// A custom, unmapped ID is also legal. Its fallback is the physical region's
// head/body classification. Named parents must exist and cannot form cycles.
pub(crate) fn parent(id: &str) -> Option<&'static str> {
    Some(match id {
        "crown" | "ear-left" | "ear-right" | "cheek-left" | "cheek-right" | "horn-left"
        | "horn-right" => "head",
        "chest" | "arm-left" | "arm-right" | "leg-left" | "leg-right" | "tail" | "wing-left"
        | "wing-right" | "bag" | "prop" => "body",
        "hand-left" => "arm-left",
        "hand-right" => "arm-right",
        "foot-left" => "leg-left",
        "foot-right" => "leg-right",
        _ => return None,
    })
}

fn standard(id: &str) -> bool {
    matches!(id, "head" | "body") || parent(id).is_some()
}

fn label(text: &str, limit: usize) -> bool {
    !text.is_empty()
        && text.trim() == text
        && !text.chars().any(char::is_control)
        && text.chars().count() <= limit
}

fn emotion(value: &str) -> bool {
    matches!(
        value,
        "joy"
            | "sadness"
            | "anger"
            | "fear"
            | "surprise"
            | "curiosity"
            | "affection"
            | "jealousy"
            | "embarrassment"
            | "boredom"
    )
}

impl Rule {
    pub(super) fn available(&self, info: &Info) -> bool {
        self.action.as_ref().is_none_or(|action| {
            bindings::action_id(action)
                && (action
                    .strip_prefix("core:")
                    .is_some_and(super::valid_action)
                    || info
                        .action_pack
                        .as_ref()
                        .is_some_and(|p| p.bindings.contains_key(action)))
        })
    }

    fn check(&self, info: &Info) -> Result<(), &'static str> {
        if !valid_id(&self.part_id)
            || !matches!(
                self.gesture.as_str(),
                "tap"
                    | "double"
                    | "hold"
                    | "stroke"
                    | "tickle"
                    | "repeat"
                    | "grip"
                    | "release"
                    | "prop"
            )
        {
            return Err("partId 或 gesture 无效");
        }
        if self.stage.as_deref().is_some_and(|v| {
            !matches!(
                v,
                "head"
                    | "clingy"
                    | "soothed"
                    | "body"
                    | "curious"
                    | "weary"
                    | "upset"
                    | "angry"
                    | "lift"
                    | "long"
                    | "swing"
                    | "shake"
                    | "release"
            )
        }) {
            return Err("stage 不是触摸或抓取阶段");
        }
        if self.when_emotion.as_deref().is_some_and(|e| !emotion(e))
            || self.emotion.as_deref().is_some_and(|e| !emotion(e))
        {
            return Err("emotion 或 whenEmotion 无效");
        }
        if self.weight.is_some_and(|v| !(1..=1000).contains(&v))
            || self.cooldown_ms.is_some_and(|v| v > 3_600_000)
        {
            return Err("weight 须为 1–1000，cooldownMs 最多一小时");
        }
        if !self.available(info) {
            return Err("action 不是标准动作或当前形象的绑定");
        }
        if self.line.as_ref().is_some_and(|v| !label(v, 140))
            || self.line_id.as_ref().is_some_and(|v| !valid_id(v))
            || (self.line.is_some() && self.line_id.is_some())
        {
            return Err("line 和 lineId 只能选一个，短句限 140 字");
        }
        let response = self.action.is_some()
            || self.line.is_some()
            || self.line_id.is_some()
            || self.emotion.is_some();
        if self.disabled.unwrap_or(false) == response {
            return Err("启用时至少设置一种反馈，禁用时请清空反馈");
        }
        Ok(())
    }
}

impl Interactions {
    fn validate_parts(&self) -> Result<(), String> {
        if self.parts.len() > 64 {
            return Err("parts 最多 64 个自定义部位".into());
        }
        let mut ids = BTreeMap::new();
        for (i, p) in self.parts.iter().enumerate() {
            if !valid_id(&p.id)
                || standard(&p.id)
                || ids.insert(p.id.as_str(), p).is_some()
                || !label(&p.name, 32)
                || !matches!(p.base.as_str(), "head" | "body")
            {
                return Err(format!(
                    "parts[{i}] 编号重复、与标准部位冲突，或名称、分类无效"
                ));
            }
        }
        for (i, p) in self.parts.iter().enumerate() {
            if let Some(other) = p.opposite.as_deref() {
                if other == p.id
                    || !ids
                        .get(other)
                        .is_some_and(|o| o.opposite.as_deref() == Some(&p.id) && o.base == p.base)
                {
                    return Err(format!("parts[{i}].opposite 须为同类、互相引用的另一侧"));
                }
            }
            let mut chain = BTreeSet::from([p.id.as_str()]);
            let mut cursor = p.parent.as_deref();
            while let Some(key) = cursor {
                if !chain.insert(key) {
                    return Err(format!("parts[{i}].parent 循环引用"));
                }
                if let Some(next) = ids.get(key) {
                    if next.base != p.base {
                        return Err(format!("parts[{i}].parent 分类不同"));
                    }
                    cursor = next.parent.as_deref();
                } else if key == p.base {
                    break;
                } else if let Some(base) = parent(key) {
                    cursor = Some(base)
                } else {
                    return Err(format!("parts[{i}].parent 不存在或分类不同"));
                }
            }
        }
        Ok(())
    }

    pub(super) fn validate(&self, info: &Info) -> Result<(), String> {
        self.validate_parts()?;
        if self.zones.len() > 64
            || self
                .zones
                .iter()
                .any(|(key, value)| !valid_id(value) || !info.hotspots.iter().any(|z| z.id == *key))
        {
            return Err("zones 须引用当前形象的二维热区和有效部位编号".into());
        }
        self.validate_spatial(info)?;
        if self.rules.len() > 128 {
            return Err("rules 最多 128 条".into());
        }
        let mut ids = BTreeSet::new();
        for (i, rule) in self.rules.iter().enumerate() {
            if !valid_id(&rule.id) || !ids.insert(&rule.id) {
                return Err(format!("rules[{i}].id 重复或无效"));
            }
            rule.check(info).map_err(|s| format!("rules[{i}].{s}"))?;
        }
        Ok(())
    }
}
