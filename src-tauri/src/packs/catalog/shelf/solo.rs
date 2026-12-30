//! A publication for one recipient. Resolve the same catalog and layers as
//! the house, then freeze just the reachable graph. The receiver never
//! discovers the house catalog or uses the editor's draft/history files.
use super::*;
use crate::core::studio::snapshot::{Selection, Source as SelectionSource};
use crate::packs::{bindings::ActionPack, lines::Book, model::Info};
use ai_fairy::solo::Manifest;
use patch::RuleOverride;
use serde_json::Value;

const BAD: &str = "独立程序的单宠动作快照无效。";
const LIMIT_ROOTS: usize = 256;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Frozen {
    kind: String,
    origin: SourceRef,
    dependencies: Vec<Dependency>,
    library: Library,
}
#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::packs) struct Program {
    sources: BTreeMap<String, Frozen>,
    roots: BTreeSet<String>,
    layers: Vec<Layer>,
    rules: Vec<RuleOverride>,
}

fn independent(rule: &RuleOverride) -> bool {
    rule.valid()
        && rule.enabled
        && !matches!(rule.condition.as_deref(), Some("near" | "familiar"))
        && rule.event != "pet.arrive"
}
fn supported(step: &actions::Step) -> bool {
    step.slot == Some(0)
        && (matches!(step.kind.as_str(), "body" | "dialogue")
            || step.kind == "prop"
                && matches!(
                    step.prop.as_deref().unwrap_or(&step.id),
                    "star" | "plane" | "cookie"
                ))
}
fn overlap(a: &actions::Step, b: &actions::Step) -> bool {
    a.at_ms < b.at_ms.saturating_add(b.duration_ms)
        && b.at_ms < a.at_ms.saturating_add(a.duration_ms)
}
fn single(l: &Library) -> Result<(), String> {
    if !l.dependencies.is_empty() || !l.rules.is_empty() || !l.hidden.is_empty() {
        return Err(BAD.into());
    }
    for a in &l.atoms {
        if a.required_slots.unwrap_or(1) != 1
            || a.id.starts_with("duet:")
            || a.capabilities.iter().any(|c| c != "body")
        {
            return Err(format!("{} 要求伙伴或额外舞台能力", a.id));
        }
        if !a.entries.iter().any(|e| e != "demo") {
            return Err(format!("{} 仅供演示", a.id));
        }
    }
    for c in &l.composites {
        if c.slots != 1 {
            return Err(format!("{} 需要 {} 个永久角色", c.id, c.slots));
        }
        if !c.entries.iter().any(|e| e != "demo") {
            return Err(format!("{} 仅供演示", c.id));
        }
        let mut body = false;
        // Inspect every branch, even if the default route never reaches it.
        for segment in &c.segments {
            let mut props = vec![];
            for step in &segment.steps {
                if step.kind == "prop" {
                    if props.iter().any(|used| overlap(used, step)) {
                        return Err(format!(
                            "{} → {} → {} 同一时段只能使用一件手持道具",
                            c.id, segment.id, step.id
                        ));
                    }
                    props.push(step.clone())
                }
                if !supported(step) {
                    return Err(format!(
                        "{} → {} → {} 使用无法单独执行的 {} 或其他角色槽",
                        c.id, segment.id, step.id, step.kind
                    ));
                }
                if step.kind == "body" {
                    if !l.atoms.iter().any(|a| Some(&a.id) == step.action.as_ref()) {
                        return Err(format!(
                            "{} → {} → {} 未找到身体动作原子",
                            c.id, segment.id, step.id
                        ));
                    }
                    body = true
                }
            }
        }
        if !body {
            return Err(format!("{} 没有可播放的身体动作", c.id));
        }
    }
    Ok(())
}

fn empty(lib: &Library) -> Library {
    Library {
        atoms: vec![],
        composites: vec![],
        rules: vec![],
        dependencies: vec![],
        hidden: vec![],
        format: lib.format.clone(),
        version: lib.version,
        id: lib.id.clone(),
        name: lib.name.clone(),
        revision: lib.revision,
        major: lib.major,
    }
}
fn appearance(m: &Manifest, packed: bool) -> String {
    if packed {
        format!("pack-{}", &m.release[..24])
    } else {
        m.pet.builtin.clone()
    }
}
fn real_slot(
    info: Option<&Info>,
    id: &str,
    lib: &Library,
    candidates: Option<Vec<Candidate>>,
    view: &Value,
) -> Result<(), String> {
    let available = match info {
        None => id
            .strip_prefix("core:")
            .is_some_and(crate::packs::valid_action),
        Some(i) => i.solo_direct(id, lib, candidates, view)?,
    };
    if !available {
        return Err(format!("{id} 在保留的形象和显示模式中没有有效素材或片段"));
    }
    Ok(())
}
mod program;
mod trace;

#[cfg(test)]
mod tests;
