//! Public action bindings keep the author's asset keys. The local index is
//! reconstructed by normalization and is never exported.
use super::{
    actions::{self, Library},
    avatar::{install::Installed, ModelType},
    model::Asset,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Contact {
    pub id: String,
    pub at_ms: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bone: Option<String>,
}
fn once() -> String {
    "once".into()
}
fn one() -> u16 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Candidate {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clip: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_frame: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_frame: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub in_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub out_ms: Option<u32>,
    #[serde(default = "once")]
    pub mode: String,
    #[serde(default = "one")]
    pub weight: u16,
    #[serde(default)]
    pub markers: Vec<Contact>,
}

pub(crate) type Bindings = BTreeMap<String, Vec<Candidate>>;
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ActionPack {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub library: Option<Library>,
    pub bindings: Bindings,
    pub assets: BTreeMap<String, u16>,
}

fn local(s: &str) -> bool {
    (1..=32).contains(&s.len())
        && s.as_bytes()[0].is_ascii_lowercase()
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
}

pub(super) fn action_id(id: &str) -> bool {
    id.split_once(':')
        .is_some_and(|(a, b)| local(a) && local(b))
}

fn label(s: &str) -> bool {
    !s.trim().is_empty()
        && s.chars().count() <= 96
        && !s.contains(['/', '\\', ':'])
        && !s.chars().any(char::is_control)
}

impl Candidate {
    fn timed(&self, limit: u32) -> Result<(u32, u32), String> {
        let start = self.in_ms.unwrap_or(0);
        let end = self.out_ms.unwrap_or(limit);
        if self.first_frame.is_some() || self.last_frame.is_some() || start >= end || end > limit {
            return Err("时间裁剪越界或混用了帧区间".into());
        }
        Ok((start, end))
    }

    pub(super) fn check(
        &self,
        mapping: &BTreeMap<String, u16>,
        assets: &BTreeMap<u16, Asset>,
        model: Option<&Installed>,
    ) -> Result<(), String> {
        if !(1..=1000).contains(&self.weight)
            || !matches!(self.mode.as_str(), "once" | "loop" | "hold")
            || self.markers.len() > 64
        {
            return Err("权重、播放模式或标记数量无效".into());
        }
        let (start, end) = match (&self.asset, self.clip) {
            (Some(key), None) => {
                let media = mapping
                    .get(key)
                    .and_then(|id| assets.get(id))
                    .ok_or("未知资产")?;
                match media {
                    Asset::Still { .. } => {
                        if self.first_frame.is_some()
                            || self.last_frame.is_some()
                            || self.in_ms.is_some()
                            || self.out_ms.is_some()
                            || !self.markers.is_empty()
                        {
                            return Err("静图不能声明裁剪或精确标记".into());
                        }
                        (0, 0)
                    }
                    Asset::Strip {
                        frame_count, fps, ..
                    } => {
                        let first = self.first_frame.unwrap_or(0);
                        let last = self.last_frame.unwrap_or(frame_count.saturating_sub(1));
                        if first > last
                            || last >= *frame_count
                            || self.in_ms.is_some()
                            || self.out_ms.is_some()
                        {
                            return Err("精灵图帧区间越界或混用了时间裁剪".into());
                        }
                        (
                            (f64::from(first) * 1000.0 / fps).ceil() as u32,
                            (f64::from(last + 1) * 1000.0 / fps).ceil() as u32,
                        )
                    }
                    Asset::Video { .. } => {
                        if !self.markers.is_empty() {
                            return Err("视频不支持精确标记".into());
                        }
                        self.timed(600_000)?
                    }
                }
            }
            (None, Some(index)) => {
                let clip = model
                    .and_then(|m| m.details.animations.get(index as usize))
                    .ok_or("模型片段索引越界")?;
                self.timed((clip.duration * 1000.0).round() as u32)?
            }
            _ => return Err("只能指定一个包内资产或模型片段".into()),
        };
        let mut seen = BTreeSet::new();
        let mut previous = None;
        for m in &self.markers {
            let valid_anchor = if self.asset.is_some() {
                m.node.is_none()
                    && m.bone.is_none()
                    && match (m.x, m.y) {
                        (Some(x), Some(y)) => (0.0..=1.0).contains(&x) && (0.0..=1.0).contains(&y),
                        (None, None) => true,
                        _ => false,
                    }
            } else {
                m.x.is_none()
                    && m.y.is_none()
                    && match (&m.node, &m.bone) {
                        (Some(n), None) => label(n),
                        (None, Some(b)) => {
                            model.is_some_and(|model| model.details.kind == ModelType::Vrm)
                                && label(b)
                        }
                        (None, None) => true,
                        _ => false,
                    }
            };
            if !valid_anchor
                || !local(&m.id)
                || !seen.insert(&m.id)
                || !(start..end).contains(&m.at_ms)
                || previous.is_some_and(|v| m.at_ms <= v)
            {
                return Err("标记重复、越界、逆序或接点无效".into());
            }
            previous = Some(m.at_ms)
        }
        Ok(())
    }
}

impl ActionPack {
    pub fn keys(&self) -> BTreeSet<String> {
        self.bindings
            .values()
            .flatten()
            .filter_map(|c| c.asset.clone())
            .collect()
    }

    pub(super) fn validate(
        &self,
        assets: &BTreeMap<u16, Asset>,
        model: Option<&Installed>,
    ) -> Result<(), String> {
        if let Some(lib) = &self.library {
            actions::validate(lib.clone()).map_err(|errors| {
                format!("actionLibrary · {} · {}", errors[0].path, errors[0].message)
            })?;
        }
        if self.assets.len() > 256
            || self.keys() != self.assets.keys().cloned().collect::<BTreeSet<_>>()
            || self.bindings.len() > 256
        {
            return Err("actionBindings · 资产索引不匹配或候选数量超限".into());
        }
        for (key, pool) in &self.bindings {
            if !action_id(key) || !(1..=16).contains(&pool.len()) {
                return Err(format!(
                    "actionBindings.{key} · 动作 ID 无效或候选数量不在 1 至 16 之间"
                ));
            }
            for (i, c) in pool.iter().enumerate() {
                c.check(&self.assets, assets, model)
                    .map_err(|e| format!("actionBindings.{key}[{i}] · {e}"))?;
            }
        }
        Ok(())
    }
}
