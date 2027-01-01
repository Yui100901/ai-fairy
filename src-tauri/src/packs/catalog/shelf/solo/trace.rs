use super::*;

struct Trace<'a> {
    shelf: &'a Shelf,
    info: Option<&'a Info>,
    view: &'a Value,
    owner: &'a str,
    before: &'a str,
    after: String,
    pet: String,
    remove: bool,
    lines: bool,
    excluded: &'a mut Vec<String>,
    result: Program,
}
impl Trace<'_> {
    fn remap(&self, id: &str) -> String {
        if id == self.before {
            self.after.clone()
        } else {
            id.to_owned()
        }
    }
    fn binding(&self, source: &str, id: &str, lib: &Library) -> Result<Option<Layer>, String> {
        let Some(info) = self.info else {
            real_slot(None, id, lib, None, self.view)?;
            return Ok(None);
        };
        let layers = self
            .shelf
            .layers_for(Some(source), self.owner, self.before, id);
        let selected = layers.into_iter().flatten().next();
        let choices = match selected {
            Some(None) => return Err(format!("{id} 已在本只或作品中明确清空")),
            Some(Some(pool)) => Some(pool),
            None => info
                .action_pack
                .as_ref()
                .and_then(|pack| pack.bindings.get(id))
                .cloned(),
        };
        let Some(mut pool) = choices else {
            real_slot(self.info, id, lib, None, self.view)?;
            return Ok(None);
        };
        if info.model.is_none() {
            pool.retain(|c| c.clip.is_none())
        }
        let keys = info.asset_keys();
        for (n, c) in pool.iter().enumerate() {
            c.check(&keys, &info.assets, info.model.as_ref())
                .map_err(|e| format!("{source}/{id} 候选 {} · {e}", n + 1))?;
        }
        if pool.is_empty() {
            return Err(format!("{id} 的候选均已随模型移除"));
        }
        real_slot(self.info, id, lib, Some(pool.clone()), self.view)?;
        Ok(Some(Layer {
            pet_id: self.pet.clone(),
            appearance_id: self.after.clone(),
            source_id: self.remap(source),
            action_id: id.into(),
            work: false,
            candidates: Some(pool),
        }))
    }
    fn collect(
        &mut self,
        source: &str,
        id: &str,
        entry: &str,
        allow: bool,
    ) -> Result<String, String> {
        let item = self
            .shelf
            .compiled
            .items
            .get(&format!("{source}:{id}"))
            .ok_or("没有该版本的已发布动作")?;
        if let Some(reason) = &item.reason {
            return Err(reason.clone());
        }
        if item.entry.slots != 1 {
            return Err(format!(
                "{} 需要 {} 个永久角色",
                item.entry.name, item.entry.slots
            ));
        }
        if item.entry.entries.iter().all(|entry| entry == "demo") {
            return Err(format!("{} 仅供演示", item.entry.name));
        }
        let expected = if entry == "line" { "rule" } else { entry };
        if !item.entry.entries.iter().any(|e| e == expected)
            || (entry == "line" && item.atom.is_none())
        {
            return Err(format!("{} 不允许从本入口触发", item.entry.name));
        }
        if item.source_kind == "pack" && source != self.before {
            return Err("需要另一只精灵的角色包".into());
        }
        let linked = self.shelf.library(source)?;
        let mut subset = empty(linked);
        compiler::include(&mut subset, linked, id, &mut BTreeSet::new())?;
        // A valid primary must not be lost just because its *optional*
        // fallback is unavailable in the retained appearance. Remove only
        // those edges. Direct uses still fail below, including every branch.
        let mut omitted = vec![];
        let mut checked = BTreeMap::new();
        let mut invalid = BTreeSet::new();
        for atom in &subset.atoms {
            let mut one = empty(linked);
            one.atoms.push(atom.clone());
            let result = single(&one).and_then(|_| self.binding(source, &atom.id, linked));
            if result.is_err() {
                invalid.insert(atom.id.clone());
            }
            checked.insert(atom.id.clone(), result);
        }
        for composite in &mut subset.composites {
            for segment in &mut composite.segments {
                // Resolve missing children during preflight. The recorded
                // beat must use its final atom directly, even on receivers
                // that cannot open the publisher or query dependencies.
                for step in segment
                    .steps
                    .iter_mut()
                    .filter(|s| allow && s.kind == "body" && s.slot == Some(0))
                {
                    let Some(original) = step.action.as_deref() else {
                        continue;
                    };
                    let mut current = original;
                    let mut seen = BTreeSet::new();
                    while invalid.contains(current) && seen.insert(current) {
                        let Some(next) = subset
                            .atoms
                            .iter()
                            .find(|a| a.id == current)
                            .and_then(|a| a.fallback.as_deref())
                        else {
                            break;
                        };
                        current = next;
                    }
                    if composite.id == id && current != original && invalid.contains(current) {
                        let reasons = seen
                            .iter()
                            .filter_map(|key| checked.get(*key)?.as_ref().err().map(String::as_str))
                            .collect::<Vec<_>>()
                            .join("。");
                        return Err(format!(
                            "{} → {} → {} · {original} 回退失败。{reasons}",
                            composite.id, segment.id, step.id
                        ));
                    }
                    if current != original && !invalid.contains(current) {
                        omitted.push(format!(
                            "{} → {} → {} · {} 改用已声明的 {current}。",
                            composite.id, segment.id, step.id, original
                        ));
                        // The original item's coordinates never transfer to a substitute.
                        if let Some(q) = segment
                            .choice
                            .as_mut()
                            .filter(|q| q.receive.as_ref().is_some_and(|r| r.action == original))
                        {
                            q.receive = None;
                        }
                        step.action = Some(current.to_owned());
                    }
                }
                let mut props: Vec<_> = segment
                    .steps
                    .iter()
                    .filter(|s| s.kind == "prop" && !s.optional)
                    .cloned()
                    .collect();
                segment.steps.retain(|step| {
                    // Keep the segment duration and other tracks unchanged.
                    if !self.lines && step.kind == "dialogue" {
                        return false;
                    }
                    if step.optional && step.slot.is_none_or(|s| s == 0) && !supported(step) {
                        omitted.push(format!(
                            "已移除 {} 中可选的 {} 舞台步骤 {}",
                            composite.id, step.kind, step.id
                        ));
                        return false;
                    }
                    if step.optional && supported(step) && step.kind == "prop" {
                        if props.iter().any(|used| overlap(used, step)) {
                            omitted.push(format!(
                                "已移除 {} 中时段冲突的可选道具 {}",
                                composite.id, step.id
                            ));
                            return false;
                        }
                        props.push(step.clone());
                    }
                    true
                });
            }
            let mut one = empty(linked);
            one.atoms = subset
                .atoms
                .iter()
                .filter(|a| !invalid.contains(&a.id))
                .cloned()
                .collect();
            one.composites.push(composite.clone());
            if single(&one).is_err() {
                invalid.insert(composite.id.clone());
            }
        }
        for fallback in subset
            .atoms
            .iter_mut()
            .map(|a| &mut a.fallback)
            .chain(subset.composites.iter_mut().map(|c| &mut c.fallback))
        {
            if let Some(lost) = fallback.take_if(|id| invalid.contains(id)) {
                omitted.push(format!("已排除 {source}/{id} 不可用的回退 {lost}"))
            }
        }
        let mut playable = empty(linked);
        compiler::include(&mut playable, &subset, id, &mut BTreeSet::new())?;
        // A dependency may be present in the library yet unavailable for
        // the retained model. Surface the exact branch before freezing it.
        for group in &playable.composites {
            for part in &group.segments {
                for cue in &part.steps {
                    if let Some(Err(reason)) =
                        cue.action.as_ref().and_then(|action| checked.get(action))
                    {
                        return Err(format!(
                            "{} → {} → {} · {reason}",
                            group.id, part.id, cue.id
                        ));
                    }
                }
            }
        }
        single(&playable)?;
        let mut layers = vec![];
        for atom in &playable.atoms {
            if let Some(layer) = checked.remove(&atom.id).ok_or(BAD)?? {
                layers.push(layer)
            }
        }
        let target = self.remap(source);
        let key = format!("{target}/{id}");
        if self.result.roots.len() >= LIMIT_ROOTS && !self.result.roots.contains(&key) {
            return Err("单宠入口超过 256 个".into());
        }
        let mut origin = item.entry.source.clone();
        origin.source_id = target.clone();
        let part = self.result.sources.entry(target).or_insert_with(|| Frozen {
            kind: item.source_kind.into(),
            origin,
            dependencies: self
                .shelf
                .compiled
                .locks
                .get(source)
                .cloned()
                .unwrap_or_default(),
            library: empty(linked),
        });
        let mut included = part
            .library
            .atoms
            .iter()
            .map(|a| a.id.clone())
            .chain(part.library.composites.iter().map(|c| c.id.clone()))
            .collect();
        compiler::include(&mut part.library, &playable, id, &mut included)?;
        self.excluded.extend(omitted);
        for layer in layers {
            if !self.result.layers.contains(&layer) {
                self.result.layers.push(layer)
            }
        }
        self.result.roots.insert(key.clone());
        Ok(key)
    }
    fn select(
        &mut self,
        label: &str,
        key: &str,
        entry: &str,
        fallback: bool,
    ) -> Result<Option<String>, String> {
        let (source, mut id) = action_reference(key)?;
        let mut seen = BTreeSet::new();
        loop {
            if !seen.insert(id) {
                return Err(format!("{label} · {key} 动作回退循环"));
            }
            let error = match self.collect(source, id, entry, fallback) {
                Ok(value) => return Ok(Some(value)),
                Err(e) => e,
            };
            let item = self.shelf.compiled.items.get(&format!("{source}:{id}"));
            let alternative = item.and_then(|item| {
                item.atom
                    .as_ref()
                    .and_then(|a| a.fallback.as_deref())
                    .or_else(|| item.composite.as_ref().and_then(|c| c.fallback.as_deref()))
            });
            if let Some(next) = alternative.filter(|_| fallback) {
                self.excluded.push(format!(
                    "{label} · {source}/{id} · {error}。改用已声明的 {next}。"
                ));
                id = next;
                continue;
            }
            let message = format!("{label} · {source}/{id} · {error}");
            if !self.remove {
                return Err(format!(
                    "{message}。请修改来源或明确移除不可用项后重新预检。"
                ));
            }
            self.excluded.push(format!("已移除 {message}"));
            return Ok(None);
        }
    }
}

impl Shelf {
    pub(in crate::packs) fn freeze(
        &self,
        manifest: &mut Manifest,
        selected: &Selection,
        info: Option<&Info>,
        view: &Value,
        book: Option<&mut Book>,
        excluded: &mut Vec<String>,
    ) -> Result<Option<Program>, String> {
        self.verify()?;
        let owner = match &selected.source {
            SelectionSource::Pet { id } => id.as_str(),
            SelectionSource::Work { .. } => "",
        };
        let before = info.map_or(manifest.pet.builtin.as_str(), |i| i.pack_id.as_str());
        let mut t = Trace {
            shelf: self,
            info,
            view,
            owner,
            before,
            after: appearance(manifest, info.is_some()),
            pet: format!("pet-{}", manifest.release),
            remove: selected.remove_unavailable,
            lines: selected.lines,
            excluded,
            result: Program::default(),
        };
        let mut shortcuts = vec![];
        if selected.extras.len() > 4 {
            return Err("最多追加 4 个快捷动作".into());
        }
        for key in &selected.extras {
            action_reference(key)?;
        }
        for key in manifest.pet.shortcuts.iter().chain(&selected.extras) {
            let resolved = if key.contains('/') {
                t.select("快捷入口", key, "shortcut", true)?
            } else {
                Some(key.clone())
            };
            if let Some(name) = resolved.filter(|k| !shortcuts.contains(k)) {
                shortcuts.push(name)
            }
        }
        if shortcuts.len() > 4 {
            return Err("快捷入口最多 4 项，请取消一项追加动作或修改原件。".into());
        }
        manifest.pet.shortcuts = shortcuts;
        if let Some(book) = book {
            book.map_single_actions(|line, key| {
                t.select(&format!("台词 {line}"), key, "line", true)
            })?;
        }
        if selected.behavior && !owner.is_empty() {
            for rule in self
                .index
                .rules
                .iter()
                .filter(|r| r.pet_id == owner && r.appearance_id == before && r.enabled)
            {
                if !independent(rule) {
                    t.excluded.push(format!(
                        "已排除规则 {} · 需要伙伴、关系或跨程序事件。",
                        rule.rule_id
                    ));
                    continue;
                }
                let key = format!("{}/{}", rule.source_id, rule.action_id);
                let Some(chosen) = t.select(
                    &format!("规则 {}", rule.rule_id),
                    &key,
                    "rule",
                    rule.allow_fallback,
                )?
                else {
                    continue;
                };
                let (source, action) = action_reference(&chosen)?;
                t.result.rules.push(RuleOverride {
                    source_id: source.into(),
                    action_id: action.into(),
                    pet_id: t.pet.clone(),
                    appearance_id: t.after.clone(),
                    ..rule.clone()
                });
            }
        }
        t.result
            .rules
            .sort_by(|a, b| a.order.cmp(&b.order).then(a.rule_id.cmp(&b.rule_id)));
        if let Some(lib) = info.and_then(|i| i.action_pack.as_ref()?.library.as_ref()) {
            for c in lib.composites.iter().filter(|c| c.slots != 1) {
                t.excluded
                    .push(format!("已排除 {} · 需要 {} 个永久角色。", c.id, c.slots));
            }
        }
        self.verify()?;
        Ok((!t.result.roots.is_empty()).then_some(t.result))
    }
}
