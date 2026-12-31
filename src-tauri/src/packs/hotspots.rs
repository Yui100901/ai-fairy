//! Optional, image-local semantic regions, independent of the head safety mask.
use super::{bindings, model::Asset, Info};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeSet;

// Omitting both endpoints means every frame. Null is not a frame number.
pub(super) fn present<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Hotspot {
    pub id: String,
    pub action: String,
    pub base: String,
    shape: String,
    priority: u8,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    pub accepts: Vec<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub first_frame: Option<u32>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub last_frame: Option<u32>,
}

pub(super) fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

impl Hotspot {
    pub(super) fn check(&self, info: &Info) -> Result<(), &'static str> {
        if !matches!(self.base.as_str(), "head" | "body")
            || !matches!(self.shape.as_str(), "rect" | "ellipse")
            || !(self.x >= 0.
                && self.y >= 0.
                && self.width > 0.
                && self.height > 0.
                && self.x + self.width <= 1.
                && self.y + self.height <= 1.)
        {
            return Err("base、shape 或画布范围无效");
        }
        let mut kinds = BTreeSet::new();
        if self.accepts.is_empty()
            || !self.accepts.iter().all(|kind| {
                matches!(kind.as_str(), "touch" | "grip" | "prop") && kinds.insert(kind)
            })
        {
            return Err("accepts 需要不同的交互类型");
        }
        if !bindings::action_id(&self.action) {
            return Err("action 编号无效");
        }
        let check = |id: u16, start: Option<u32>, end: Option<u32>| {
            let frames = match info.assets.get(&id) {
                Some(Asset::Still { .. }) => 1,
                Some(Asset::Strip { frame_count, .. }) if *frame_count > 0 => *frame_count,
                _ => return Err("action 须使用整图或精灵图"),
            };
            match (self.first_frame, self.last_frame) {
                (None, None) => Ok(()),
                (Some(a), Some(b))
                    if a >= start.unwrap_or(0) && a <= b && b <= end.unwrap_or(frames - 1) =>
                {
                    Ok(())
                }
                _ => Err("firstFrame 与 lastFrame 必须成对并在每个候选的帧段内"),
            }
        };
        if let Some(pack) = &info.action_pack {
            if let Some(pool) = pack.bindings.get(&self.action) {
                let mut found = false;
                for item in pool {
                    if let Some(key) = &item.asset {
                        let &id = pack.assets.get(key).ok_or("action 资产引用无效")?;
                        check(id, item.first_frame, item.last_frame)?;
                        found = true;
                    }
                }
                if found {
                    return Ok(());
                }
            }
        }
        let slot = self
            .action
            .strip_prefix("core:")
            .map(str::to_owned)
            .or_else(|| {
                self.action
                    .strip_prefix("duet:")
                    .map(|key| format!("duet-{key}"))
            });
        let pool = slot
            .and_then(|key| info.actions.get(&key))
            .ok_or("action 缺少二维动作")?;
        for &id in pool {
            check(id, None, None)?;
        }
        Ok(())
    }
}

impl Info {
    pub(super) fn validate_hotspots(&self) -> Result<(), String> {
        if self.hotspots.len() > 64 {
            return Err("hotspots 最多支持 64 项".into());
        }
        let mut ids = BTreeSet::new();
        for (i, spot) in self.hotspots.iter().enumerate() {
            if !valid_id(&spot.id) || !ids.insert(&spot.id) {
                return Err(format!("hotspots[{i}].id 重复或无效"));
            }
            spot.check(self).map_err(|e| format!("hotspots[{i}].{e}"))?;
        }
        if let Some(bindings) = &self.interactions {
            bindings
                .validate(self)
                .map_err(|e| format!("interactions.{e}"))?;
        }
        Ok(())
    }
}
