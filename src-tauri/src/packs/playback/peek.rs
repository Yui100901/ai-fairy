//! A held edge peek can translate the exact original still. This never
//! changes the selected pose, the motion receipt or the prop/grip surface.
use super::{Info, Plan};
use crate::packs::{hotspots::Hotspot, interactions::Design};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PeekTouch {
    pet_id: String,
    revision: Option<u64>,
    asset_id: u16,
    hotspots: Vec<Hotspot>,
    zones: BTreeMap<String, String>,
}

pub(super) fn hidden(proof: &Option<PeekTouch>) -> bool {
    proof
        .as_ref()
        .is_none_or(|p| p.revision.is_none() || p.zones.is_empty())
}

impl Plan {
    pub(super) fn prepare_peek(&mut self, info: &Info, owner: &str, request: &str) {
        let [asset] = self.candidates.as_slice() else {
            return;
        };
        if self.resolved_action != "core:idle"
            || asset.kind != "still"
            || info.model.is_some()
            || info.layers.is_some()
            || info.assets.len() != 1
            || info
                .actions
                .get("idle")
                .is_none_or(|ids| ids.as_slice() != [asset.asset_id])
        {
            return;
        }
        if let Some(pack) = &info.action_pack {
            // A declared but unusable dedicated pose is a failure, too.
            // A single authored idle binding may refer to the same original.
            if pack.bindings.contains_key(request)
                || pack.bindings.contains_key("interaction:edge-peek")
                || pack
                    .bindings
                    .get("core:idle")
                    .is_some_and(|pool| pool.len() != 1)
            {
                return;
            }
        }
        self.peek_touch = Some(PeekTouch {
            pet_id: owner.into(),
            revision: None,
            asset_id: asset.asset_id,
            hotspots: info.hotspots.clone(),
            zones: info
                .interactions
                .as_ref()
                .map(|i| i.zones.clone())
                .unwrap_or_default(),
        });
    }

    pub(in crate::packs) fn bind_desktop(&mut self, revision: u64, design: Option<&Design>) {
        if let Some(d) = design {
            self.use_design(d);
            if let (Some(p), Some(zones)) = (&mut self.peek_touch, &d.hotspots) {
                p.hotspots.clone_from(zones);
                p.zones.clone_from(&d.interactions.zones);
            }
        }
        let Some(p) = &mut self.peek_touch else {
            return;
        };
        // Keep occluding marks for priority resolution, but only offer
        // explicitly mapped, touchable regions on the one original frame.
        p.hotspots.retain(|h| h.action == "core:idle");
        p.zones.retain(|id, _| {
            p.hotspots
                .iter()
                .any(|h| &h.id == id && h.accepts.iter().any(|a| a == "touch"))
        });
        p.revision = Some(revision);
    }
}
