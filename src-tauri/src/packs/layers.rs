//! Author keys exist only at import/export. The installation and player use
//! deduplicated, bounded still IDs in the ordinary pack asset table.
use super::{
    hotspots::{present, valid_id},
    model::Asset,
    Info,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const PHASES: [&str; 5] = ["lift", "swing", "shake", "long", "release"];

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Point {
    x: f64,
    y: f64,
}

impl Point {
    fn valid(self) -> bool {
        (0.0..=1.0).contains(&self.x) && (0.0..=1.0).contains(&self.y)
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
#[serde(bound(deserialize = "T: Deserialize<'de>"))]
struct Part<T> {
    id: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    parent: Option<String>,
    pivot: Point,
    joint: Point,
    z: i16,
    visible: bool,
    limit: f64,
    asset: T,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    grips: Vec<String>,
    // Single texture slot, one chosen variant per frame, including hands.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    expressions: BTreeMap<String, T>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Rig<T> {
    version: u8,
    width: u16,
    height: u16,
    actions: Vec<String>,
    fallback: String,
    root_grip: Point,
    foot: Point,
    parts: Vec<Part<T>>,
}

impl<T> Rig<T> {
    pub(super) fn keys(&self) -> impl Iterator<Item = &T> {
        self.parts
            .iter()
            .flat_map(|part| std::iter::once(&part.asset).chain(part.expressions.values()))
    }

    pub(super) fn map<U>(&self, resolve: impl Fn(&T) -> Option<U>) -> Result<Rig<U>, String> {
        let mut parts = Vec::new();
        for (index, p) in self.parts.iter().enumerate() {
            let invalid =
                || format!("layers.parts[{index}].asset 或 expressions 必须引用包内静态图");
            let mut expressions = BTreeMap::new();
            for (phase, key) in &p.expressions {
                expressions.insert(phase.clone(), resolve(key).ok_or_else(invalid)?);
            }
            parts.push(Part {
                id: p.id.clone(),
                parent: p.parent.clone(),
                pivot: p.pivot,
                joint: p.joint,
                z: p.z,
                visible: p.visible,
                limit: p.limit,
                asset: resolve(&p.asset).ok_or_else(invalid)?,
                grips: p.grips.clone(),
                expressions,
            });
        }
        Ok(Rig {
            version: self.version,
            width: self.width,
            height: self.height,
            actions: self.actions.clone(),
            fallback: self.fallback.clone(),
            root_grip: self.root_grip,
            foot: self.foot,
            parts,
        })
    }
}

impl Rig<u16> {
    pub(super) fn retain_grips(&mut self, keep: &BTreeSet<String>) {
        for part in &mut self.parts {
            part.grips.retain(|id| keep.contains(id));
        }
    }

    fn validate(&self, info: &Info) -> Result<(), String> {
        if self.version != 1
            || !(1..=2048).contains(&self.width)
            || !(1..=2048).contains(&self.height)
            || !self.root_grip.valid()
            || !self.foot.valid()
        {
            return Err("layers.version、width、height、rootGrip 或 foot 无效".into());
        }
        let mut phases = BTreeSet::new();
        if self.actions.is_empty()
            || !self
                .actions
                .iter()
                .all(|a| PHASES.contains(&a.as_str()) && phases.insert(a))
        {
            return Err("layers.actions 必须列出不同的提起阶段".into());
        }
        if self.fallback != "core:idle"
            || !info.actions.get("idle").is_some_and(|pool| {
                pool.iter().any(|id| {
                    matches!(
                        info.assets.get(id),
                        Some(Asset::Still { .. } | Asset::Strip { .. })
                    )
                })
            })
        {
            return Err("layers.fallback 需要 core:idle 的整图或精灵图".into());
        }
        if !(1..=16).contains(&self.parts.len()) || !self.parts.iter().any(|p| p.visible) {
            return Err("layers.parts 需要 1 至 16 个部件且至少一个可见".into());
        }
        // At most 16 normalized PNGs of 384 x 384 (2,359,296 pixels).
        // Count unique installed assets, even for aliases and replacements.
        if self.keys().collect::<BTreeSet<_>>().len() > 16
            || self
                .parts
                .iter()
                .map(|p| p.expressions.len())
                .sum::<usize>()
                > 24
        {
            return Err("layers.parts 最多 16 张不同纹理与 24 个替换项".into());
        }
        self.map(|id| matches!(info.assets.get(id), Some(Asset::Still { .. })).then_some(()))?;
        let mut ids = BTreeSet::new();
        let mut grips = BTreeSet::new();
        for (index, part) in self.parts.iter().enumerate() {
            let err = |detail: &str| format!("layers.parts[{index}].{detail}");
            if !valid_id(&part.id) || !ids.insert(&part.id) {
                return Err(err("id 重复或无效"));
            }
            if !part.pivot.valid() || !part.joint.valid() || !(0.0..=60.0).contains(&part.limit) {
                return Err(err("pivot、joint 或 limit 越界"));
            }
            if part.expressions.keys().any(|key| !phases.contains(key)) {
                return Err(err("expressions 缺少对应的提起阶段"));
            }
            for grip in &part.grips {
                if !grips.insert(grip)
                    || !info
                        .hotspots
                        .iter()
                        .any(|spot| &spot.id == grip && spot.accepts.iter().any(|a| a == "grip"))
                {
                    return Err(err("grips 需要不同且可抓取的热区"));
                }
            }
            let mut seen = BTreeSet::from([&part.id]);
            let mut parent = &part.parent;
            while let Some(name) = parent {
                if !seen.insert(name) || seen.len() > 6 {
                    return Err(err("parent 出现循环或深度超过 6"));
                }
                parent = &self
                    .parts
                    .iter()
                    .find(|p| &p.id == name)
                    .ok_or_else(|| err("parent 引用了未知部件"))?
                    .parent;
            }
        }
        Ok(())
    }
}

impl Info {
    pub(super) fn validate_layers(&self) -> Result<(), String> {
        if let Some(rig) = &self.layers {
            rig.validate(self)?;
        }
        Ok(())
    }
}
