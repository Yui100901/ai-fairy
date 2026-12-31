#[cfg(test)]
mod tests;

// The webview supplies an action and optionally a published source. It cannot
// supply arbitrary asset indices, paths or executable playback definitions.
use super::{related, Candidate, Info, Packs, Plan, BROKEN};
use crate::packs::{
    actions::{self, Library},
    bindings::{self, Contact},
    duet::flat_action,
    valid_action,
};
use serde::Serialize;
use std::collections::BTreeSet;

// Missing = inherit, explicit null = skip this key in every lower layer.
type Layers = [Option<Option<Vec<bindings::Candidate>>>; 2];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Cut {
    #[serde(skip_serializing_if = "Option::is_none")]
    first_frame: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_frame: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    in_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    out_ms: Option<u32>,
    mode: String,
    markers: Vec<Contact>,
}

impl From<&bindings::Candidate> for Cut {
    fn from(c: &bindings::Candidate) -> Self {
        Self {
            first_frame: c.first_frame,
            last_frame: c.last_frame,
            in_ms: c.in_ms,
            out_ms: c.out_ms,
            mode: c.mode.clone(),
            markers: c.markers.clone(),
        }
    }
}

fn legacy(id: &str) -> Option<String> {
    if let Some(slot) = id.strip_prefix("core:").filter(|s| valid_action(s)) {
        return Some(slot.to_string());
    }
    id.strip_prefix("duet:")
        .map(|s| format!("duet-{s}"))
        .filter(|s| flat_action(s))
}

// Only declared atomic fallback edges are followed. Entering the historic
// table is terminal: related actions are never resolved recursively.
fn keys(request: &str, library: Option<&Library>) -> Result<Vec<String>, String> {
    if !bindings::action_id(request) {
        return Err("动作编号无效".into());
    }
    let mut result = Vec::new();
    let mut visited = BTreeSet::new();
    let mut key = request;
    loop {
        if !visited.insert(key) {
            return Err("动作回退出现循环".into());
        }
        result.push(key.to_owned());
        if let Some(slot) = legacy(key) {
            for name in related(&slot) {
                if *name != slot {
                    result.push(format!("core:{name}"))
                }
            }
            break;
        }
        let atom = library
            .and_then(|l| l.atoms.iter().find(|a| a.id == key))
            .ok_or("未找到经过验证的原子动作")?;
        let Some(next) = atom.fallback.as_deref() else {
            break;
        };
        key = next;
    }
    if !visited.contains("core:idle") {
        result.push("core:idle".into())
    }
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ModelBinding {
    pack_id: String,
    revision: String,
    slots: Vec<ModelSlot>,
}
#[derive(Serialize)]
struct ModelSlot {
    action: String,
    clips: Vec<ModelCut>,
}
#[derive(Serialize)]
struct ModelCut {
    index: u16,
    weight: u16,
    cut: Cut,
}

// Hanging without two locatable hand contacts would leave the body floating.
// Other poses can degrade to a conventional, unanchored drawing.
fn supported_contacts(id: &str, markers: &[Contact]) -> bool {
    id != "interaction:ledge-hang"
        || ["left-hand", "right-hand"].iter().all(|hand| {
            markers.iter().any(|m| {
                m.id == *hand
                    && ((m.x.is_some() && m.y.is_some()) || m.node.is_some() || m.bone.is_some())
            })
        })
}

impl Info {
    // Optional drawings only. Never execute a shortcut, rule, composite or
    // marker as an event. The ordinary pose remains the fallback.
    fn local_pose(&self, request: &str, pose: &str) -> Option<Plan> {
        if self.model.is_some() {
            return None;
        }
        let pack = self.action_pack.as_ref()?;
        let library = pack.library.as_ref()?;
        let slot = match (request, pose) {
            ("interaction:goodnight", "goodnight-left" | "goodnight-right")
            | ("interaction:ledge-sit", "bar-seat")
            | ("interaction:collision", "bar-bump")
            | ("touched", "bar-tap-left" | "bar-tap-right")
            | ("idle", "bar-leave") => pose,
            ("idle" | "touched", _) => {
                let id = pose.strip_prefix("touch:")?;
                if !self
                    .hotspots
                    .iter()
                    .any(|spot| spot.id == id && spot.accepts.iter().any(|a| a == "touch"))
                {
                    return None;
                }
                match id {
                    "chest" => "tickle",
                    "bag" => "pouch-touch",
                    "tail" => "tail-touch",
                    _ => id,
                }
            }
            _ => return None,
        };
        let key = format!("{}:{slot}", library.id);
        let atom = library.atoms.iter().find(|a| a.id == key)?;
        if atom.required_slots != Some(1)
            || atom.capabilities != ["body"]
            || !atom.entries.iter().any(|e| e == "shortcut")
            || library.hidden.contains(&key)
            || atom.duration_ms > 2_000
            || !pack.bindings.contains_key(&key)
        {
            return None;
        }
        let mut plan = self.atomic(&key, None, |_| Ok([None, None])).ok()?;
        if plan.resolved_action != key
            || plan.candidates.is_empty()
            || plan
                .candidates
                .iter()
                .any(|c| c.has_audio || !matches!(c.kind, "still" | "strip"))
        {
            return None;
        }
        // A seat remains at rest for the lifetime of its support. One-shot
        // drawings never repeat on a timer. Do not borrow the base hotspots.
        for cut in plan.candidates.iter_mut().filter_map(|c| c.cut.as_mut()) {
            cut.mode = if pose == "bar-seat" { "hold" } else { "once" }.into();
        }
        if pose.starts_with("touch:") {
            // A follow-up tap can only hit a zone drawn on the reaction itself.
            plan.hotspots.retain(|spot| spot.action == key);
        } else {
            plan.requested_action = Some(request.into());
            plan.hotspots.clear();
            plan.authored_surface = false;
        }
        Some(plan)
    }

    fn model_slot(
        &self,
        id: &str,
        choices: Option<&[bindings::Candidate]>,
    ) -> Result<ModelSlot, String> {
        let model = self.model.as_ref().ok_or(BROKEN)?;
        let mut clips = Vec::new();
        if let Some(pool) = choices {
            if !(1..=16).contains(&pool.len()) {
                return Err("自定义候选数量无效".into());
            }
            for binding in pool {
                let Some(index) = binding.clip else { continue };
                if binding
                    .check(&Default::default(), &self.assets, Some(model))
                    .is_err()
                {
                    continue;
                }
                let mut cut = Cut::from(binding);
                // A clip can still be shown without a usable contact. Retain
                // its time marker without advertising a precise handoff.
                for marker in &mut cut.markers {
                    if marker
                        .node
                        .as_ref()
                        .is_some_and(|n| !model.joints.nodes.contains(n))
                    {
                        marker.node = None
                    }
                    if marker
                        .bone
                        .as_ref()
                        .is_some_and(|n| !model.joints.bones.contains(n))
                    {
                        marker.bone = None
                    }
                }
                if !supported_contacts(id, &cut.markers) {
                    continue;
                }
                clips.push(ModelCut {
                    index,
                    weight: binding.weight,
                    cut,
                });
            }
        }
        if clips.is_empty() {
            if let Some(index) = legacy(id).and_then(|slot| model.details.clips.get(&slot)) {
                clips.push(ModelCut {
                    index: u16::from(*index),
                    weight: 1,
                    cut: Cut {
                        first_frame: None,
                        last_frame: None,
                        in_ms: None,
                        out_ms: None,
                        mode: "loop".into(),
                        markers: vec![],
                    },
                });
            }
        }
        Ok(ModelSlot {
            action: id.into(),
            clips,
        })
    }

    pub(in crate::packs) fn atomic(
        &self,
        request: &str,
        source: Option<&Library>,
        mut overrides: impl FnMut(&str) -> Result<Layers, String>,
    ) -> Result<Plan, String> {
        let author = self.action_pack.as_ref();
        let library = source.or_else(|| author.and_then(|p| p.library.as_ref()));
        let chain = keys(request, library)?;
        let mut plan = self.plan("idle")?;
        plan.requested_action = Some(request.into());
        plan.candidates.clear();
        plan.model_binding = self.model.as_ref().map(|model| ModelBinding {
            pack_id: self.pack_id.clone(),
            revision: model.revision(&self.pack_id),
            slots: vec![],
        });
        let assets = self.asset_keys();
        let mut reason = vec![];
        for id in chain {
            let layers = overrides(&id)?;
            let selected = layers.into_iter().flatten().next();
            let authored = author.and_then(|p| p.bindings.get(&id));
            let choices = match &selected {
                Some(None) => {
                    reason.push(format!("{id} 已清空"));
                    continue;
                }
                Some(Some(pool)) => Some(pool),
                None => authored,
            };
            // Resolve 2D and 3D independently. A first-choice strip may
            // coexist with a fallback clip, and conversely.
            if let Some(binding) = plan.model_binding.as_mut() {
                binding
                    .slots
                    .push(self.model_slot(&id, choices.map(Vec::as_slice))?);
            }
            if !plan.candidates.is_empty() {
                continue;
            }
            if let Some(pool) = choices {
                if !(1..=16).contains(&pool.len()) {
                    return Err("自定义候选数量无效".into());
                }
                for (index, binding) in pool.iter().enumerate() {
                    let Some(key) = &binding.asset else { continue };
                    if binding
                        .check(&assets, &self.assets, self.model.as_ref())
                        .is_err()
                    {
                        continue;
                    }
                    if !supported_contacts(&id, &binding.markers) {
                        reason.push(format!("{id} 缺少双手接点"));
                        continue;
                    }
                    let asset_id = *assets.get(key).ok_or(BROKEN)?;
                    let mut item =
                        Candidate::new(asset_id, self.assets.get(&asset_id).ok_or(BROKEN)?);
                    item.cut = Some(binding.into());
                    item.variant = Some(index as u16);
                    item.weight = Some(binding.weight);
                    plan.candidates.push(item);
                }
            } else if let Some(slot) = legacy(&id) {
                if let Some(pool) = self.actions.get(&slot) {
                    plan.candidates = pool
                        .iter()
                        .map(|&id| Candidate::new(id, &self.assets[&id]))
                        .collect()
                }
            }
            if !plan.candidates.is_empty() {
                // User remapping can change the picture even on an exact action.
                if selected.is_some() || id != request {
                    plan.hotspots.clear();
                    plan.authored_surface = false;
                }
                plan.resolved_action = id;
                if !reason.is_empty() {
                    plan.reason = Some(format!(
                        "{}，改用 {}。",
                        reason.join("，"),
                        plan.resolved_action
                    ))
                }
                if plan.model_binding.is_none() {
                    break;
                }
                continue;
            }
            reason.push(format!("{id} 无可用二维素材"));
        }
        if plan.candidates.is_empty() {
            plan.hotspots.clear();
            plan.authored_surface = false;
            plan.resolved_action = "core:idle".into();
            plan.reason = Some(format!("{}。", reason.join("，")));
        }
        Ok(plan)
    }
}

impl Plan {
    pub(in crate::packs) fn scene_target(
        &self,
        view: &serde_json::Value,
        requested: &str,
    ) -> Option<&str> {
        let model = view["mode"].as_str().map_or_else(
            || serde_json::to_value(self.preferred).is_ok_and(|mode| mode == "3d"),
            |mode| mode == "3d",
        );
        if self.model.is_some() && (self.candidates.is_empty() || model) {
            if let Some(slot) = requested
                .strip_prefix("core:")
                .and_then(|k| view.get("clips")?.get(k))
            {
                return slot.is_u64().then_some(self.requested_action.as_deref()?);
            }
            return self
                .model_binding
                .as_ref()?
                .slots
                .iter()
                .find(|s| !s.clips.is_empty())
                .map(|s| s.action.as_str());
        }
        (!self.candidates.is_empty()).then_some(&self.resolved_action)
    }
}

impl Packs {
    pub(in crate::packs) fn desktop_pose(
        &self,
        pack_id: &str,
        pet: &str,
        request: &str,
        pose: &str,
    ) -> Result<Option<Plan>, String> {
        self.read(pack_id, false, |info, _| {
            let Some(mut plan) = info.local_pose(request, pose) else {
                return Ok(None);
            };
            let shelf = self.shelf()?;
            let base = if request.contains(':') {
                request.to_owned()
            } else {
                format!("core:{request}")
            };
            // A user mapping, including an explicitly cleared layer, wins.
            if [("builtin", &base), (pack_id, &plan.resolved_action)]
                .iter()
                .any(|(source, id)| {
                    shelf
                        .layers_for(Some(source), pet, pack_id, id)
                        .iter()
                        .any(Option::is_some)
                })
            {
                return Ok(None);
            }
            plan.catalog_revision = Some(shelf.revision());
            Ok(Some(plan))
        })
    }

    pub(in crate::packs) fn atomic_plan(
        &self,
        pack_id: &str,
        request: &str,
        main: bool,
        pet_id: Option<&str>,
        source_id: Option<&str>,
    ) -> Result<Plan, String> {
        self.read(pack_id, main, |info, _| {
            // Resolve all fallback keys from a single published revision. A
            // pending wardrobe import can still audition its own package.
            let shelf = self.shelf()?;
            // A bindings-only v3 pack does not need a private copy of the
            // protocol. Resolve its builtin IDs against the same shelf revision.
            let builtin = source_id.is_none()
                && request.starts_with("interaction:")
                && actions::builtin()
                    .atoms
                    .iter()
                    .any(|atom| atom.id == request)
                && !info
                    .action_pack
                    .as_ref()
                    .and_then(|pack| pack.library.as_ref())
                    .is_some_and(|lib| lib.atoms.iter().any(|atom| atom.id == request));
            let mut peek = pet_id.filter(|_| {
                !main
                    && source_id == Some("builtin")
                    && matches!(
                        request,
                        "interaction:edge-peek-left" | "interaction:edge-peek-right"
                    )
            });
            let source_id = source_id.or(builtin.then_some("builtin"));
            let library = source_id.map(|id| shelf.library(id)).transpose()?;
            let source = source_id.unwrap_or_else(|| {
                if legacy(request).is_some() {
                    "builtin"
                } else {
                    pack_id
                }
            });
            let mut plan = info.atomic(request, library, |key| {
                let layers =
                    shelf.layers_for(Some(source), pet_id.unwrap_or_default(), pack_id, key);
                // A clear is an override too, even when the last choice is still idle.
                if peek.is_some() && layers.iter().any(Option::is_some) {
                    peek = None;
                }
                Ok(layers)
            })?;
            if let Some(owner) = peek {
                plan.prepare_peek(info, owner, request);
            }
            plan.catalog_revision = Some(shelf.revision());
            Ok(plan)
        })
    }
}

impl Info {
    /// Check the same first display path as displayOrder/modelChoices.
    /// Historic related slots and implicit idle are never proof that the
    /// requested authored action is actually present.
    pub(in crate::packs) fn solo_direct(
        &self,
        id: &str,
        library: &Library,
        selected: Option<Vec<bindings::Candidate>>,
        view: &serde_json::Value,
    ) -> Result<bool, String> {
        let plan = self.atomic(id, Some(library), |key| {
            Ok([
                if key == id {
                    selected.clone().map(Some)
                } else {
                    None
                },
                None,
            ])
        })?;
        let preferred = serde_json::to_value(plan.preferred).map_err(|_| BROKEN)?;
        let flat = !plan.candidates.is_empty();
        if self.model.is_some() && (!flat || view.get("mode").unwrap_or(&preferred) == "3d") {
            if let Some(index) = id
                .strip_prefix("core:")
                .and_then(|name| view.get("clips")?.get(name))
            {
                return Ok(index.is_u64());
            }
            return Ok(plan
                .model_binding
                .as_ref()
                .and_then(|b| b.slots.first())
                .is_some_and(|s| s.action == id && !s.clips.is_empty()));
        }
        Ok(flat && plan.resolved_action == id)
    }
}
