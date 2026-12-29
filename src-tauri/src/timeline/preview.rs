//! Read-only projection for the main window. Input describes virtual material
//! availability, never a window identity, live grant, or playable session.
use super::{inspect, Actor, Error};
use crate::actions::{Library, Segment, MAX_ATOMS, MAX_SLOTS};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Material {
    pub variants: BTreeMap<String, u16>,
    pub contacts: BTreeSet<(String, String)>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Projection {
    pub order: Vec<usize>,
    pub segments: Vec<Segment>,
    pub substitute: bool,
}

pub fn project(
    library: &Library,
    action: &str,
    materials: Vec<Material>,
) -> Result<Projection, String> {
    if !(1..=usize::from(MAX_SLOTS)).contains(&materials.len())
        || materials.iter().any(|m| {
            m.variants.len() > MAX_ATOMS
                || m.contacts.len() > MAX_ATOMS * 32
                || m.variants.keys().any(|id| id.len() > 65)
        })
    {
        return Err("仅能预演一到三只精灵的有效素材".into());
    }
    let actors: Vec<_> = materials
        .into_iter()
        .enumerate()
        .map(|(i, m)| Actor {
            id: i.to_string(),
            window: "virtual".into(),
            revision: library.revision,
            permitted: true,
            busy: false,
            capabilities: ["body", "dialogue", "prop"].map(str::to_owned).into(),
            variants: m.variants,
            contacts: m.contacts,
        })
        .collect();
    let plan = inspect(library, action, &actors, &[], 0).map_err(|e| match e {
        Error::Unsupported(reason) => format!("缺少所需动作、接点或能力（{reason}）"),
        Error::InvalidSelection => "请检查出场人数与分工".to_owned(),
        _ => "无法为这项动作生成有效时间线".to_owned(),
    })?;
    let mut segments = Vec::new();
    for part in plan.parts() {
        let mut segment = part.segment.clone();
        segment.steps.clear();
        for cue in &part.cues {
            // There is no host, live audio or motion channel in this view.
            if !matches!(cue.step.kind.as_str(), "body" | "dialogue" | "prop") {
                return Err("预演舞台没有所需的宿主能力".into());
            }
            let mut step = cue.step.clone();
            if let Some(choice) = &cue.choice {
                step.action = choice.chain.last().cloned();
            }
            segment.steps.push(step);
        }
        segments.push(segment);
    }
    Ok(Projection {
        order: plan
            .roles()
            .iter()
            .map(|a| {
                actors
                    .iter()
                    .position(|p| p.id == a.id)
                    .expect("inspected actor")
            })
            .collect(),
        substitute: plan.needs_confirmation(),
        segments,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::actions::validate_json;
    fn fixture() -> Library {
        validate_json(include_str!("../../../src/play/starMail.json")).unwrap()
    }
    #[test]
    fn projection_uses_the_compiler_for_roles_and_substitutions() {
        let lib = fixture();
        let id = &lib.composites.iter().find(|a| a.slots == 2).unwrap().id;
        let material = || Material {
            variants: lib
                .atoms
                .iter()
                .filter(|a| a.id.starts_with("core:"))
                .map(|a| (a.id.clone(), 1))
                .collect(),
            ..Material::default()
        };
        let result = project(&lib, id, vec![material(), material()]).unwrap();
        assert_eq!(result.order, [0, 1]);
        assert!(result.substitute);
        assert!(result
            .segments
            .iter()
            .flat_map(|s| &s.steps)
            .filter_map(|s| s.action.as_ref())
            .all(|id| id.starts_with("core:")));
        assert!(project(&lib, id, vec![material()]).is_err());
        assert!(project(&lib, id, vec![]).is_err());
    }
    #[test]
    fn projection_cannot_request_an_external_command() {
        let mut lib = fixture();
        let action = &mut lib.composites[0];
        let id = action.id.clone();
        let slots = action.slots;
        let mut host = action.segments[0].steps[0].clone();
        host.id = "external".into();
        host.kind = "host".into();
        host.action = None;
        host.slot = None;
        action.segments[0].steps.push(host);
        let materials = (0..slots)
            .map(|_| Material {
                variants: lib.atoms.iter().map(|a| (a.id.clone(), 1)).collect(),
                ..Material::default()
            })
            .collect();
        assert!(project(&lib, &id, materials).is_err());
    }
}
