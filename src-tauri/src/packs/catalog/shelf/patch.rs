//! Per-instance overrides never grant desktop permissions or edit an asset.
//! Only an explicit patch for the current owner and appearance is accepted.
use super::*;
use crate::{
    core::{PetId, Profiles, PACK_WRITES},
    packs::{bindings::action_id, main_only, BUSY},
};
use tauri::{State, WebviewWindow};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RuleOverride {
    pub pet_id: String,
    pub appearance_id: String,
    pub source_id: String,
    pub action_id: String,
    pub rule_id: String,
    pub event: String,
    pub enabled: bool,
    pub priority: i16,
    pub weight: u16,
    pub cooldown_ms: u32,
    pub after_ms: u32,
    #[serde(default)]
    pub allow_fallback: bool,
    pub order: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub condition: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RulePatch {
    pub rule: RuleOverride,
    pub profile_revision: u64,
    pub catalog_revision: u64,
    #[serde(default)]
    pub remove: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BindingPatch {
    pub pet_id: String,
    pub appearance_id: String,
    pub source_id: String,
    pub action_id: String,
    pub profile_revision: u64,
    pub catalog_revision: u64,
    #[serde(default)]
    pub work: bool,
    pub change: BindingChange,
}
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum BindingChange {
    Inherit,
    Skip,
    Replace { candidates: Vec<Candidate> },
}

fn target(profiles: &Profiles, pet: &str, appearance: &str, expected: u64) -> Result<(), String> {
    if profiles
        .social_identity(PetId::parse(pet)?)
        .is_none_or(|(rev, key, _)| rev != expected || key != appearance)
    {
        return Err("精灵、形象或档案修订已经变化，请重新选择".into());
    }
    Ok(())
}
impl RuleOverride {
    pub(super) fn valid(&self) -> bool {
        matches!(
            self.event.as_str(),
            "pet.summon" | "pet.head" | "pet.idle" | "pet.play" | "pet.land" | "pet.arrive"
        ) && (-1000..=1000).contains(&self.priority)
            && (1..=1000).contains(&self.weight)
            && self.cooldown_ms <= 86_400_000
            && self.after_ms <= 86_400_000
            && matches!(
                self.condition.as_deref(),
                None | Some("always" | "alone" | "near" | "familiar")
            )
            && action_id(&self.rule_id)
    }
}

impl Shelf {
    pub(super) fn update(&mut self, mut next: Index) -> Result<u64, String> {
        if next.rules.len() > 2048 || next.layers.len() > 2048 {
            return Err("本机映射或规则超出上限".into());
        }
        next.revision = self.index.revision.checked_add(1).ok_or(WRITE)?;
        self.verify()?;
        directory(&self.disk.root)?;
        atomic_write(&self.disk.root.join(CATALOG_FILE), &encoded(&next)?)?;
        self.index = next;
        self.checked = None;
        Ok(self.revision())
    }
    pub(in crate::packs::catalog) fn users(&self, source_id: &str) -> Vec<Use> {
        let mut users: BTreeSet<_> = self.compiled.users(source_id).into_iter().collect();
        for rule in self.index.rules.iter().filter(|r| r.source_id == source_id) {
            users.insert(Use {
                kind: "rule".into(),
                owner: rule.pet_id.clone(),
                id: rule.rule_id.clone(),
            });
        }
        for layer in self
            .index
            .layers
            .iter()
            .filter(|l| l.source_id == source_id)
        {
            users.insert(Use {
                kind: if layer.work { "work" } else { "instance" }.into(),
                owner: layer.pet_id.clone(),
                id: layer.action_id.clone(),
            });
        }
        users.into_iter().collect()
    }
    fn patch_rule(&mut self, patch: RulePatch) -> Result<u64, String> {
        if self.revision() != patch.catalog_revision {
            return Err(CONFLICT.into());
        }
        let rule = patch.rule;
        let mut next = self.index.clone();
        next.rules.retain(|r| {
            r.pet_id != rule.pet_id
                || r.appearance_id != rule.appearance_id
                || r.rule_id != rule.rule_id
        });
        if !patch.remove {
            let disabling_missing = !rule.enabled
                && self.index.rules.iter().any(|old| {
                    old.pet_id == rule.pet_id
                        && old.appearance_id == rule.appearance_id
                        && old.rule_id == rule.rule_id
                        && old.action_id == rule.action_id
                        && old.source_id == rule.source_id
                });
            let item = self
                .compiled
                .items
                .get(&format!("{}:{}", rule.source_id, rule.action_id));
            if !rule.valid()
                || !disabling_missing
                    && item.is_none_or(|item| {
                        item.entry.kind == "rule"
                            || item.entry.slots != 1
                            || !item.entry.entries.iter().any(|e| e == "rule")
                            || item.reason.is_some()
                    })
            {
                return Err("请选择支持规则的单宠动作，并检查事件、权重和冷却".into());
            }
            if next
                .rules
                .iter()
                .filter(|r| r.pet_id == rule.pet_id)
                .count()
                >= 256
            {
                return Err("每只精灵最多保存 256 条规则".into());
            }
            next.rules.push(rule);
        }
        self.update(next)
    }
    fn patch_binding(&mut self, packs: &Packs, patch: BindingPatch) -> Result<u64, String> {
        if self.revision() != patch.catalog_revision {
            return Err(CONFLICT.into());
        }
        let mut next = self.index.clone();
        next.layers.retain(|layer| {
            layer.pet_id != patch.pet_id
                || layer.appearance_id != patch.appearance_id
                || layer.action_id != patch.action_id
                || layer.source_id != patch.source_id
                || layer.work != patch.work
        });
        if !matches!(patch.change, BindingChange::Inherit) {
            let key = format!("{}:{}", patch.source_id, patch.action_id);
            let atom = self
                .compiled
                .items
                .get(&key)
                .filter(|item| item.reason.is_none())
                .and_then(|item| item.atom.as_ref())
                .ok_or("目标原子不存在或依赖不可用")?;
            let candidates = if let BindingChange::Replace { candidates } = patch.change {
                let info = packs.installed(&patch.appearance_id)?;
                author::check_pool("$.change", &candidates, atom, &info.asset_keys(), &info)?;
                Some(candidates)
            } else {
                None
            };
            next.layers.push(Layer {
                pet_id: patch.pet_id,
                appearance_id: patch.appearance_id,
                source_id: patch.source_id,
                action_id: patch.action_id,
                work: patch.work,
                candidates,
            });
        }
        self.update(next)
    }
}

impl Packs {
    pub(crate) fn retain_action_owners(&self, ids: &BTreeSet<String>) -> Result<(), String> {
        // Owner cleanup must not compile every installed library at startup.
        let mut shelf = self.actions.lock().map_err(|_| BUSY)?;
        if !shelf.loaded {
            shelf.index = shelf.disk.index()?;
        }
        let mut next = shelf.index.clone();
        next.layers.retain(|l| ids.contains(&l.pet_id));
        next.rules.retain(|r| ids.contains(&r.pet_id));
        if next != shelf.index {
            shelf.update(next)?;
        }
        Ok(())
    }

    fn rule_update(&self, profiles: &Profiles, patch: RulePatch) -> Result<u64, String> {
        let _guard = PACK_WRITES.lock().map_err(|_| BUSY)?;
        target(
            profiles,
            &patch.rule.pet_id,
            &patch.rule.appearance_id,
            patch.profile_revision,
        )?;
        self.shelf()?.patch_rule(patch)
    }
    fn binding_update(&self, profiles: &Profiles, patch: BindingPatch) -> Result<u64, String> {
        let _guard = PACK_WRITES.lock().map_err(|_| BUSY)?;
        target(
            profiles,
            &patch.pet_id,
            &patch.appearance_id,
            patch.profile_revision,
        )?;
        self.shelf()?.patch_binding(self, patch)
    }
}

impl Packs {
    // Pin catalog and layer resolution once per visual revision, sharing the
    // installed metadata across all atoms and composite tracks.
    pub(crate) fn scene_assets(
        &self,
        owner: &str,
        look: &str,
        view: &serde_json::Value,
    ) -> Result<(u64, serde_json::Value, serde_json::Value), String> {
        use serde_json::json;
        let info = crate::packs::valid_id(look)
            .then(|| self.installed(look))
            .transpose()?;
        let shelf = self.shelf()?;
        let mut rules: Vec<_> = shelf
            .index
            .rules
            .iter()
            .filter(|r| r.pet_id == owner && r.appearance_id == look && r.enabled)
            .collect();
        rules.sort_by_key(|r| (r.order, &r.rule_id, &r.source_id));
        let mut targets = Vec::new();
        let mut cache = BTreeMap::new();
        for item in shelf.compiled.items.values().filter(|i| {
            i.reason.is_none()
                && i.entry.slots == 1
                && i.entry.entries.iter().any(|s| s == "rule")
                && (i.atom.is_some() || i.composite.is_some())
        }) {
            let source = &item.source_id;
            let action = &item.entry.action_id;
            let library = shelf.library(source)?;
            let mut resolve = |request: &str| {
                cache
                    .entry((source.clone(), request.to_owned()))
                    .or_insert_with(|| {
                        if let Some(info) = &info {
                            let plan = info
                                .atomic(request, Some(library), |id| {
                                    Ok(shelf.layers_for(Some(source), owner, look, id))
                                })
                                .ok()?;
                            plan.scene_target(view, request).map(str::to_owned)
                        } else {
                            request
                                .strip_prefix("core:")
                                .filter(|name| crate::packs::valid_action(name))
                                .map(|_| request.to_owned())
                        }
                    })
                    .clone()
            };
            let mut target = json!({"sourceId":source,"actionId":action,"major":library.major});
            if let Some(atom) = &item.atom {
                if atom.capabilities.iter().any(|k| k != "body")
                    || atom.required_slots.unwrap_or(1) != 1
                {
                    continue;
                }
                let actual = resolve(action).or_else(|| {
                    // A built-in appearance has no pack resolver. Advertise only
                    // the atom's declared, published single-body fallback.
                    // Rule and intent permissions are checked before the draw.
                    if info.is_some() {
                        return None;
                    }
                    let fallback = atom.fallback.as_deref()?;
                    let base = shelf.compiled.items.get(&format!("builtin:{fallback}"))?;
                    if base.reason.is_some()
                        || base.entry.slots != 1
                        || !base.entry.entries.iter().any(|e| e == "rule")
                        || base
                            .atom
                            .as_ref()
                            .is_none_or(|a| a.capabilities.iter().any(|c| c != "body"))
                        || shelf
                            .sources
                            .get(source)?
                            .library
                            .hidden
                            .iter()
                            .any(|key| key == fallback)
                    {
                        return None;
                    }
                    resolve(fallback)
                });
                let Some(actual) = actual else { continue };
                if actual != *action {
                    if (actual == "core:idle" || !action.starts_with("core:"))
                        && atom.fallback.as_ref() != Some(&actual)
                    {
                        continue;
                    }
                    target["actual"] = json!({"sourceId":source,"actionId":actual});
                }
            } else if let Some(composite) = &item.composite {
                let mut body = false;
                let mut scripted = false;
                let ready = composite
                    .segments
                    .iter()
                    .flat_map(|s| &s.steps)
                    .all(|step| {
                        if step.slot != Some(0) {
                            return step.optional;
                        }
                        match step.kind.as_str() {
                            "dialogue" => {
                                scripted = true;
                                true
                            }
                            "body" => {
                                body = true;
                                step.action
                                    .as_ref()
                                    .is_some_and(|key| resolve(key).as_ref() == Some(key))
                            }
                            "prop" => {
                                matches!(
                                    step.prop.as_deref().unwrap_or(&step.id),
                                    "cookie" | "star" | "plane"
                                ) || step.optional
                            }
                            _ => step.optional,
                        }
                    });
                if !ready || !body {
                    continue;
                }
                if scripted {
                    target["scripted"] = json!(true);
                }
            }
            targets.push(target);
        }
        Ok((shelf.revision(), json!(rules), json!(targets)))
    }
}

#[tauri::command]
pub(crate) fn patch_action_rule(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
    patch: RulePatch,
) -> Result<u64, String> {
    main_only(window.label())?;
    let revision = packs.rule_update(&profiles, patch)?;
    super::super::api::notify(&window, revision, None);
    Ok(revision)
}
#[tauri::command]
pub(crate) fn patch_action_binding(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
    patch: BindingPatch,
) -> Result<u64, String> {
    main_only(window.label())?;
    let revision = packs.binding_update(&profiles, patch)?;
    super::super::api::notify(&window, revision, None);
    Ok(revision)
}

#[tauri::command]
pub(crate) fn list_action_rules(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    profiles: State<'_, Profiles>,
    pet_id: String,
) -> Result<Vec<RuleOverride>, String> {
    let id = PetId::parse(&pet_id)?;
    if window.label() != "main" && crate::desktop::pet_id(&window)? != id {
        return Err("只能访问本只精灵的规则".into());
    }
    let (_, appearance, _) = profiles.social_identity(id).ok_or("请先启用此精灵")?;
    let mut rules: Vec<_> = packs
        .shelf()?
        .index
        .rules
        .iter()
        .filter(|rule| rule.pet_id == pet_id && rule.appearance_id == appearance)
        .cloned()
        .collect();
    rules.sort_by(|a, b| a.order.cmp(&b.order).then(a.rule_id.cmp(&b.rule_id)));
    Ok(rules)
}

#[cfg(test)]
mod tests;
