//! Private, per-owner overlays. A pack id is an immutable installation,
//! never the display name. Only a validated projection may leave the device.
use super::*;
use crate::packs::{hotspots::Hotspot, Packs};

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Design {
    pub pack_id: String,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub hotspots: Option<Vec<Hotspot>>,
    #[serde(default)]
    pub replace_spatial: bool,
    pub interactions: Interactions,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub notes: BTreeMap<String, Note>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Note {
    source: Source,
    locked: bool,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Source {
    Author,
    Offline,
    Ai,
    Manual,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InputMap {
    #[serde(skip_serializing_if = "Option::is_none")]
    hotspot_revision: Option<String>,
    zones: BTreeMap<String, String>,
    spatial: Vec<SpatialZone>,
    gestures: BTreeMap<String, BTreeSet<String>>,
}

impl Design {
    pub(crate) fn bounded(&self) -> bool {
        let local = &self.interactions;
        self.hotspots.as_ref().is_none_or(|h| h.len() <= 64)
            && local.rules.len() <= 128
            && local.parts.len() <= 64
            && local.zones.len() <= 64
            && local.spatial.len() <= 64
            && (self.hotspots.is_some() || local.zones.is_empty())
            && (self.replace_spatial || local.spatial.is_empty())
            && self.notes.len() <= 128
            && self.notes.keys().all(|key| valid_id(key))
            && serde_json::to_vec(self).is_ok_and(|v| v.len() <= 192 * 1024)
    }

    pub(in crate::packs) fn apply(&self, info: &mut Info) -> Result<(), String> {
        if self.pack_id != info.pack_id || !self.bounded() {
            return Err("部位互动的形象已更换、字段超限或缺少对应区域".into());
        }
        let local = &self.interactions;
        let mut merged = info.interactions.take().unwrap_or_default();
        if let Some(zones) = &self.hotspots {
            info.hotspots = zones.clone();
            merged.zones = local.zones.clone();
        }
        if self.replace_spatial {
            merged.spatial = local.spatial.clone();
        }
        // Replace a whole (part,gesture) pool, never interleave the author's
        // weights with the wearer's custom conditions or explicit disable.
        merged.rules.retain(|author| {
            !local
                .rules
                .iter()
                .any(|r| r.part_id == author.part_id && r.gesture == author.gesture)
        });
        merged.rules.extend_from_slice(&local.rules);
        merged
            .parts
            .retain(|p| !local.parts.iter().any(|q| p.id == q.id));
        merged.parts.extend_from_slice(&local.parts);
        if !self.notes.keys().all(|key| {
            info.hotspots.iter().any(|z| &z.id == key)
                || merged.spatial.iter().any(|z| &z.id == key)
        }) {
            return Err("标注来源或锁定状态引用了已删除的区域".into());
        }
        info.interactions = Some(merged);
        info.validate_hotspots()?;
        info.validate_layers()?;
        Ok(())
    }
}

impl Interactions {
    pub(in crate::packs) fn parents(&self) -> BTreeMap<String, String> {
        let mut result = BTreeMap::new();
        for p in &self.parts {
            result.insert(p.id.clone(), p.parent.as_ref().unwrap_or(&p.base).clone());
        }
        for id in self
            .zones
            .values()
            .chain(self.spatial.iter().map(|s| &s.part_id))
            .chain(self.parts.iter().filter_map(|p| p.parent.as_ref()))
            .chain(self.rules.iter().map(|r| &r.part_id))
        {
            let mut cursor = id.as_str();
            while let Some(to) = parent(cursor) {
                result.insert(cursor.into(), to.into());
                cursor = to;
            }
        }
        result
    }

    fn input(&self) -> InputMap {
        let parents = self.parents();
        let mut gestures = BTreeMap::<String, BTreeSet<String>>::new();
        for id in self
            .zones
            .values()
            .map(String::as_str)
            .chain(self.spatial.iter().map(|s| s.part_id.as_str()))
            .chain(["head", "body"])
        {
            let mut cursor = Some(id);
            while let Some(key) = cursor {
                for r in self.rules.iter().filter(|r| r.part_id == key) {
                    gestures
                        .entry(id.to_owned())
                        .or_default()
                        .insert(r.gesture.clone());
                }
                cursor = parents.get(key).map(String::as_str);
            }
        }
        InputMap {
            hotspot_revision: None,
            zones: self.zones.clone(),
            spatial: self.spatial.clone(),
            gestures,
        }
    }

    fn index(&self) -> serde_json::Value {
        let mut zones = self.zones.clone();
        for item in &self.spatial {
            zones.insert(item.id.clone(), item.part_id.clone());
        }
        serde_json::json!({"zones":zones,"parents":self.parents(),"rules":self.rules})
    }
}

impl Packs {
    fn with_design(&self, id: &str, design: Option<&Design>) -> Result<Info, String> {
        let mut info = self.installed(id)?;
        if let Some(overlay) = design {
            overlay.apply(&mut info)?;
        }
        Ok(info)
    }
    pub(crate) fn check_design(&self, design: &Design) -> Result<(), String> {
        self.with_design(&design.pack_id, Some(design)).map(|_| ())
    }
    pub(crate) fn input_map(&self, id: &str, design: Option<&Design>) -> Option<InputMap> {
        let info = self.with_design(id, design).ok()?;
        let mut input = info.interactions?.input();
        // Installed packs are immutable. A local replacement (even an
        // explicitly empty list) can change the live frame without changing
        // its pack, action, zone IDs or gesture list. Exclude private notes
        // and dialogue so editing those never restarts an unchanged player.
        if let Some(zones) = design.and_then(|d| d.hotspots.as_ref()) {
            let bytes = serde_json::to_vec(zones).ok()?;
            input.hotspot_revision = Some(crate::packs::catalog::digest(&bytes));
        }
        Some(input)
    }
    pub(crate) fn part_index(
        &self,
        id: &str,
        design: Option<&Design>,
    ) -> Option<serde_json::Value> {
        self.with_design(id, design)
            .ok()?
            .interactions
            .map(|v| v.index())
    }

    /// Resolve the hit against one validated, in-memory overlay. In particular
    /// a removed zone must not silently match a same-named part or a base rule.
    pub(crate) fn preview_part(
        &self,
        mut index: ai_fairy::psychology::scene::SceneIndex,
        design: Option<&Design>,
        zone: &str,
        gesture: &str,
        active: &[String],
        draw: impl FnMut() -> f64,
    ) -> Result<serde_json::Value, String> {
        let pack = index.profile["pack"]
            .as_str()
            .ok_or("请先选择已安装的形象")?;
        let info = self.with_design(pack, design)?;
        let map = info.interactions.unwrap_or_default();
        let (base, accepts) = info
            .hotspots
            .iter()
            .map(|h| (&h.id, &h.base, &h.accepts))
            .chain(map.spatial.iter().map(|z| (&z.id, &z.base, &z.accepts)))
            .find_map(|(id, base, accepts)| (id == zone).then_some((base, accepts)))
            .ok_or("试触区域已变化，请重新选择")?;
        index.profile["interactions"] = map.index();
        // Use the very same gesture set supplied to partSignal in the pet
        // window. Unknown custom IDs cannot synthesize new desktop gestures.
        let part = index.profile["interactions"]["zones"][zone]
            .as_str()
            .unwrap_or(base);
        if !map
            .input()
            .gestures
            .get(part)
            .is_some_and(|set| set.contains(gesture))
        {
            return Ok(serde_json::json!({"partId":part, "source":"fallback",
                "reason":"此部位和上级均未设置该手势的回应"}));
        }
        let mut result = index.preview_part(zone, base, accepts, gesture, active, draw)?;
        // IDs are unique across the merged rule table, even when the
        // matched rule belongs to a parent or explicitly disables a gesture.
        result["source"] = serde_json::json!(match result["ruleId"].as_str() {
            Some(id) if design.is_some_and(|d| d.interactions.rules.iter().any(|r| r.id == id)) =>
                "owner",
            Some(_) => "author",
            None => "fallback",
        });
        Ok(result)
    }
}
