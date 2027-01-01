//! Reuse the normal public v3 writer with an explicit set of referenced
//! assets. Only writer receipts, never an installed directory, become payload.
use super::*;
use crate::core::studio::snapshot::{PublicLook, Selection};
use crate::packs::{catalog::shelf::solo::Program, lines, Behavior};
use ai_fairy::solo::content::Bundle;
use std::collections::BTreeSet;

fn merge_rules(preset: Option<Behavior>, local: Option<Behavior>) -> Option<Behavior> {
    let (mut result, local) = match (preset, local) {
        (None, other) | (other, None) => return other,
        (Some(base), Some(local)) => (base, local),
    };
    result.idle_seconds = local.idle_seconds.or(result.idle_seconds);
    for (key, rule) in local.events {
        if let Some(base) = result.events.get_mut(&key) {
            base.enabled = rule.enabled.or(base.enabled);
            base.action = rule.action.or_else(|| base.action.take());
            base.line_ids = rule.line_ids.or_else(|| base.line_ids.take());
            base.cooldown = rule.cooldown.or(base.cooldown);
        } else {
            result.events.insert(key, rule);
        }
    }
    Some(result)
}

impl Packs {
    pub(crate) fn model_terms(
        &self,
        pack_id: Option<&str>,
    ) -> Result<Option<crate::packs::SoloTerms>, String> {
        let _pending = self.pending.try_lock().map_err(|_| BUSY)?;
        let Some(id) = pack_id else {
            return Ok(None);
        };
        let info = self.installed(id)?;
        let Some(model) = info.model.as_ref() else {
            return Ok(None);
        };
        let verified = model.review(&child(&self.dir, id)?, info.actions.contains_key("idle"))?;
        Ok(Some(verified.terms))
    }

    pub(crate) fn solo_modules(
        &self,
        bundle: &mut Bundle,
        look: &PublicLook,
        options: &Selection,
    ) -> Result<Vec<String>, String> {
        let _pending = self.pending.try_lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let mut info = look
            .pack_id
            .as_deref()
            .map(|id| self.installed(id))
            .transpose()?;
        if options.model.is_some() && info.as_ref().is_none_or(|i| i.model.is_none()) {
            return Err("模型已移除，请重新预检。".into());
        }
        let mut excluded = vec!["账号、服务、授权、私人资料、录音草稿和分身不会导出".into()];
        let mut selected = if let Some(id) = look.library.as_deref() {
            self.book(id)?.map(|book| (id, book))
        } else {
            None
        };
        if look.library.is_some() && look.library != look.pack_id && selected.is_none() {
            return Err("所选台词库不存在".into());
        }
        if !options.lines {
            excluded.push("已排除台词库、关联语音、部位短句、台词引用和组合动作对白。".into());
        }
        if !options.audio {
            if let Some((_, book)) = &mut selected {
                book.remove_audio()
            }
            excluded.push("已排除台词原音和独立动作音效。".into());
        }
        let from_pack = info.as_ref().and_then(|i| i.persona.clone());
        let persona = if options.persona {
            look.persona.clone().or(from_pack)
        } else {
            None
        };
        if let Some(persona) = &persona {
            persona.validate()?
        }
        let mut behavior = if options.behavior {
            merge_rules(
                info.as_ref().and_then(|i| i.behavior.clone()),
                look.behavior.clone(),
            )
        } else {
            None
        };
        if !options.lines {
            // Filter after merging so a removed override cannot re-expose an
            // inherited line. Keep explicit disables, actions and timing.
            if let Some(b) = &mut behavior {
                b.events.retain(|_, rule| {
                    rule.line_ids = None;
                    *rule != Default::default()
                });
                if *b == Behavior::default() {
                    behavior = None;
                }
            }
        }
        if let Some(b) = &behavior {
            b.check_lines(selected.as_ref().map(|(_, book)| book))?
        }
        let stage = tempfile::tempdir().map_err(|_| WRITE)?;
        let root = stage.path();
        let mut writer = Writer {
            root,
            used: 0,
            keys: BTreeSet::new(),
        };
        let mut model = None;
        if let Some(i) = &mut info {
            let dir = child(&self.dir, &i.pack_id)?;
            if let Some(installed) = i.model.as_ref() {
                let verified = installed.review(&dir, i.actions.contains_key("idle"))?;
                match verified.terms.authorize(options.model.as_ref())? {
                    None => {
                        i.model = None;
                        i.preferred = None;
                        // The cover may be derived from a VRM thumbnail.
                        i.poster = None;
                        excluded
                            .push("仅导出二维形象，已移除模型、模型取景、动画映射与封面。".into());
                    }
                    Some(credits) => {
                        bundle.manifest.credits.extend(credits);
                        let spec = verified.model;
                        let key = writer.put(spec.src, &verified.bytes)?;
                        model = Some(
                            json!({"type":spec.kind,"src":key,"view":spec.view,"clips":spec.clips}),
                        );
                        writer.json("view.json", &look.model_overrides)?;
                    }
                }
            }
        }
        let view = serde_json::to_value(&look.model_overrides).map_err(|_| WRITE)?;
        let program = self.shelf()?.freeze(
            &mut bundle.manifest,
            options,
            info.as_ref(),
            &view,
            selected.as_mut().map(|(_, b)| b),
            &mut excluded,
        )?;
        if let Some(snapshot) = &program {
            writer.json("actions.json", snapshot)?;
        }
        let program: Program = program.unwrap_or_default();
        if let Some(i) = &mut info {
            let dir = child(&self.dir, &i.pack_id)?;
            i.description = None;
            i.display_name = look.pet.name.clone();
            if let Some(credits) = &i.credits {
                bundle
                    .manifest
                    .credits
                    .extend(credits.iter().filter(|s| !s.is_empty()).cloned());
            } else if !i.attribution.is_empty() {
                bundle.manifest.credits.push(i.attribution.clone())
            }
            let count = i.actions.len();
            i.actions
                .retain(|action, _| crate::packs::valid_action(action));
            if count != i.actions.len() {
                excluded.push("已排除仅限多宠的动作".into())
            }
            if model.is_none() && !i.actions.contains_key("idle") {
                return Err("appearance.actions.idle 缺少待机动作".into());
            }
            let mut keep: BTreeSet<_> = i.actions.values().flatten().copied().collect();
            keep.extend(program.retain_bindings(i)?);
            // A solo bundle can discard multiplayer actions and their grips.
            let mut spots = std::mem::take(&mut i.hotspots);
            spots.retain(|spot| spot.check(i).is_ok());
            i.hotspots = spots;
            if let Some(mut map) = i.interactions.take() {
                map.zones
                    .retain(|id, _| i.hotspots.iter().any(|h| h.id == *id));
                if model.is_none() {
                    map.spatial.clear();
                }
                // Resolve each response independently against the frozen
                // appearance and the actual outgoing library.
                map.rules.retain_mut(|rule| {
                    if !rule.available(i) {
                        excluded.push(format!("部位规则 {} 已移除单宠不可用的动作。", rule.id));
                        rule.action = None;
                    }
                    if !options.lines {
                        rule.line = None;
                        rule.line_id = None;
                    } else if let Some(id) = rule.line_id.as_deref() {
                        if selected
                            .as_ref()
                            .and_then(|(_, book)| book.line_text(id))
                            .is_none()
                        {
                            excluded.push(format!(
                                "部位规则 {} 已移除台词库中不存在的引用 {id}。",
                                rule.id
                            ));
                            rule.line_id = None;
                        }
                    }
                    rule.disabled == Some(true) || rule.has_response()
                });
                i.interactions = Some(map);
            }
            if let Some(rig) = &mut i.layers {
                rig.retain_grips(&i.hotspots.iter().map(|s| s.id.clone()).collect());
                keep.extend(rig.keys().copied());
            }
            i.assets.retain(|id, _| keep.contains(id));
            if !options.audio {
                for asset in i.assets.values_mut() {
                    let (Asset::Still { audio, .. }
                    | Asset::Strip { audio, .. }
                    | Asset::Video { audio, .. }) = asset;
                    *audio = None;
                }
            }
            writer.write(
                &dir,
                i,
                selected.is_some(),
                PublicModules {
                    persona,
                    behavior,
                    psychology: None,
                },
                model,
            )?;
        } else {
            if let Some(persona) = persona {
                writer.json("persona.json", persona)?;
            }
            if let Some(behavior) = behavior {
                writer.json("behavior.json", behavior)?;
            }
        }
        program.install(
            &bundle.manifest,
            info.as_ref(),
            None,
            &view,
            selected.as_mut().map(|(_, b)| b),
        )?;
        if let Some((id, book)) = selected {
            self.write_library(id, book, root, &mut writer.used)?;
            let exported = lines::Source::open(root, 0)?;
            writer.keys.extend(exported.book.clips());
            writer.keys.insert(lines::SIDECAR.into());
        }
        if let Some(i) = &info {
            let spec = importers::load(Kind::Native, root)?;
            let scratch = tempfile::tempdir().map_err(|_| WRITE)?;
            crate::packs::normalize::normalize(spec, i.pack_id.clone(), scratch.path())?
                .validate(&i.pack_id)?;
        }
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        bundle
            .collect(root, writer.keys)
            .map_err(|p| format!("{} · {}", p.path, p.code))?;
        Ok(excluded)
    }
}
