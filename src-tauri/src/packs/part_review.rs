//! Review the public result of Design::apply using the same immutable books
//! as the writer. No player notes, credentials or media handles in the reply.
use super::{lines::Book, *};
use crate::core::studio::{PartExportInput, PartSource, STALE_EXPORT};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Approval {
    pub(super) input: PartExportInput,
    fingerprint: String,
    confirmed: bool,
}

impl Approval {
    pub(super) fn source(&self, profiles: &Profiles) -> Result<PartSource, String> {
        if self.fingerprint.len() != 64 || self.input.work_id.len() > 64 {
            return Err(STALE_EXPORT.into());
        }
        profiles.part_export_source(&self.input)
    }

    pub(super) fn check(&self, result: &Value) -> Result<(), String> {
        if result["fingerprint"] != self.fingerprint {
            return Err(STALE_EXPORT.into());
        }
        if result["changed"] == true && !self.confirmed {
            return Err("请先确认同编号台词的正文变化。".into());
        }
        Ok(())
    }
}

// Report static constraints, never decide which rule will play. Stage,
// gesture, emotion, priority and cooldown still belong to the scene owner.
fn inspect(
    source: &PartSource,
    info: &Info,
    original: Option<&Book>,
    target: Option<&Book>,
) -> Value {
    let mut changed = false;
    let mut references = serde_json::Map::new();
    let Some(parts) = &info.interactions else {
        return json!({});
    };
    let parents = parts.parents();
    for rule in &parts.rules {
        let Some(id) = &rule.line_id else { continue };
        let before = original.and_then(|b| b.lines.iter().find(|l| &l.id == id));
        let after = target.and_then(|b| b.lines.iter().find(|l| &l.id == id));
        let different = before.zip(after).is_some_and(|(a, b)| a.text != b.text);
        changed |= different;
        let problem = after.and_then(|line| {
            let event = source
                .behavior
                .as_ref()
                .and_then(|b| b.events.get(&line.scene));
            if !matches!(line.scene.as_str(), "head" | "play") {
                Some("台词场景不支持部位互动")
            } else if event.is_some_and(|e| {
                e.enabled == Some(false) || e.line_ids.as_ref().is_some_and(|ids| !ids.contains(id))
            }) {
                Some("作品行为已停用场景或排除此编号")
            } else if line
                .stage
                .as_deref()
                .is_some_and(|s| !interactions::valid_stage(s))
            {
                Some("台词限定的阶段不支持部位互动")
            } else if rule
                .stage
                .as_ref()
                .zip(line.stage.as_ref())
                .is_some_and(|(a, b)| a != b)
                || rule.stage.as_deref().is_some_and(|s| {
                    matches!(s, "head" | "clingy" | "soothed") != (line.scene == "head")
                })
            {
                Some("规则与台词的阶段或场景不一致")
            } else {
                let base = if line.scene == "head" { "head" } else { "body" };
                if line.hotspot.is_none() && rule.part_id == base {
                    return None;
                }
                let reachable = info.hotspots.iter().any(|h| {
                    if h.base != base || line.hotspot.as_ref().is_some_and(|id| id != &h.id) {
                        return false;
                    }
                    let mut part = parts.zones.get(&h.id).map_or(base, String::as_str);
                    for _ in 0..68 {
                        if part == rule.part_id {
                            return true;
                        }
                        if matches!(part, "head" | "body") {
                            break;
                        }
                        part = parents.get(part).map_or(base, String::as_str);
                    }
                    false
                });
                (!reachable).then_some("台词场景或限定热区与部位绑定不符")
            }
        });
        references.insert(rule.id.clone(), json!({
            "before":before.map(|l| &l.text), "text":after.map(|l| &l.text), "changed":different,
            "scene":after.map(|l| &l.scene), "stage":after.and_then(|l| l.stage.as_ref()),
            "hotspot":after.and_then(|l| l.hotspot.as_ref()), "problem":problem
        }));
    }
    json!({"interactions":parts,"hotspots":info.hotspots,"changed":changed,"references":references,
        "original":original.map(|b| &b.name), "originalId":source.original,
        "target":target.map(|b| &b.name), "targetId":target.and(source.target.as_ref())})
}

impl Packs {
    pub(super) fn part_review(
        &self,
        input: &PartExportInput,
        source: &PartSource,
        info: &Info,
        target: Option<&Book>,
    ) -> Result<Value, String> {
        let original = match source.original.as_deref() {
            Some(key) if source.original != source.target => self.book(key)?,
            _ => None,
        };
        let before = if source.original == source.target {
            target
        } else {
            original.as_ref()
        };
        let mut result = inspect(source, info, before, target);
        let bytes = serde_json::to_vec(&(input, &source.design.pack_id, &result))
            .map_err(|_| STALE_EXPORT)?;
        use std::fmt::Write;
        let mut hash = String::with_capacity(64);
        for byte in Sha256::digest(bytes) {
            write!(&mut hash, "{byte:02x}").expect("string");
        }
        result["fingerprint"] = json!(hash);
        Ok(result)
    }

    pub(super) fn preview_parts(
        &self,
        input: &PartExportInput,
        source: &PartSource,
    ) -> Result<Value, String> {
        let _pending = self.pending.try_lock().map_err(|_| BUSY)?;
        let mut info = self.installed(&source.design.pack_id)?;
        info.ensure_shareable()?;
        source.design.apply(&mut info)?;
        let target = source
            .target
            .as_deref()
            .map(|id| self.book(id))
            .transpose()?
            .flatten();
        self.part_review(input, source, &info, target.as_ref())
    }
}

#[tauri::command]
pub(crate) async fn review_part_export(
    window: WebviewWindow,
    input: PartExportInput,
) -> Result<Value, String> {
    main_only(window.label())?;
    if input.work_id.len() > 64 {
        return Err(STALE_EXPORT.into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let profiles = window.state::<Profiles>();
        let source = profiles.part_export_source(&input)?;
        let review = window.state::<Packs>().preview_parts(&input, &source)?;
        if profiles.part_export_source(&input)? != source {
            return Err(STALE_EXPORT.into());
        }
        Ok(review)
    })
    .await
    .map_err(|_| STALE_EXPORT)?
}

#[cfg(test)]
mod tests;
