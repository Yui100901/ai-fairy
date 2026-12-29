//! Reuse the normal public v2 writer with an explicit set of referenced
//! assets. Only writer receipts, never an installed directory, become payload.
use super::*;
use crate::core::studio::snapshot::{PublicLook, Selection};
use crate::packs::{lines, Behavior};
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
        if info.as_ref().is_some_and(|i| i.model.is_some()) {
            return Err("此形象含模型，需先核对独立分发许可。".into());
        }
        if info.as_ref().is_some_and(|i| i.action_pack.is_some()) {
            return Err("此形象含自定义动作，需先通过单宠动作依赖检查。".into());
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
        if !options.audio {
            if let Some((_, book)) = &mut selected {
                book.remove_audio()
            }
            excluded.push("已排除原音，保留文本和语音策略".into());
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
        let behavior = if options.behavior {
            merge_rules(
                info.as_ref().and_then(|i| i.behavior.clone()),
                look.behavior.clone(),
            )
        } else {
            None
        };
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
            if !i.actions.contains_key("idle") {
                return Err("appearance.actions.idle 缺少待机动作".into());
            }
            let keep: BTreeSet<_> = i.actions.values().flatten().copied().collect();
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
                PublicModules { persona, behavior },
            )?;
        } else {
            if let Some(persona) = persona {
                writer.json("persona.json", persona)?;
            }
            if let Some(behavior) = behavior {
                writer.json("behavior.json", behavior)?;
            }
        }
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
