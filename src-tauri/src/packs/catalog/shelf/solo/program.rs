use super::*;

fn digest_shape(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}
impl Program {
    // Pack v3 indexes physical assets by name. The separate per-source
    // layers preserve selection and order when sources share an action ID.
    fn bindings(&self, info: &Info) -> Result<Option<ActionPack>, String> {
        let mut custom = ActionPack::default();
        for layer in &self.layers {
            let pool = layer
                .candidates
                .as_ref()
                .filter(|v| (1..=16).contains(&v.len()))
                .ok_or(BAD)?;
            let merged = custom.bindings.entry(layer.action_id.clone()).or_default();
            for candidate in pool {
                if !merged.contains(candidate) {
                    merged.push(candidate.clone())
                }
            }
        }
        let assets = info.asset_keys();
        for key in custom.keys() {
            custom
                .assets
                .insert(key.clone(), *assets.get(&key).ok_or(BAD)?);
        }
        custom.validate(&info.assets, info.model.as_ref())?;
        Ok((!custom.bindings.is_empty()).then_some(custom))
    }

    pub(in crate::packs) fn retain_bindings(
        &self,
        info: &mut Info,
    ) -> Result<BTreeSet<u16>, String> {
        info.action_pack = self.bindings(info)?;
        Ok(info
            .action_pack
            .as_ref()
            .into_iter()
            .flat_map(|p| p.assets.values().copied())
            .collect())
    }

    fn sources(&self, pack: Option<&str>) -> Result<Sources, String> {
        if self.sources.len() > LIMIT + 2
            || self.roots.len() > LIMIT_ROOTS
            || self.rules.len() > 2048
            || self.layers.len() > 2048
        {
            return Err(BAD.into());
        }
        let mut sources = Sources::new();
        for (id, part) in &self.sources {
            valid_source_id(id)?;
            let kind = match part.kind.as_str() {
                "pack" if pack == Some(id.as_str()) => "pack",
                "builtin" if id == "builtin" => "builtin",
                "library" => {
                    editable(id)?;
                    "library"
                }
                "studio" => {
                    editable(id)?;
                    "studio"
                }
                _ => return Err(BAD.into()),
            };
            if part.origin.source_id != *id
                || part.origin.version != part.library.revision
                || !digest_shape(&part.origin.content_sha256)
                || part.dependencies.len() > LIMIT + 2
            {
                return Err(BAD.into());
            }
            let mut locks = BTreeSet::new();
            for dep in &part.dependencies {
                valid_source_id(&dep.source_id)?;
                if dep.source_id == *id
                    || !locks.insert(&dep.source_id)
                    || dep.version == 0
                    || dep.major == 0
                    || !digest_shape(&dep.content_sha256)
                {
                    return Err(BAD.into());
                }
            }
            single(&part.library)?;
            sources.insert(
                id.clone(),
                Source {
                    kind,
                    library: part.library.clone(),
                    bindings: vec![],
                },
            );
        }
        Ok(sources)
    }

    /// Revalidate normalized IDs, binding ranges, and all entry permissions.
    /// No mutable publisher or editor state is ever installed on the target.
    pub(in crate::packs) fn install(
        &self,
        m: &Manifest,
        info: Option<&Info>,
        runtime: Option<&Packs>,
        view: &Value,
        book: Option<&mut Book>,
    ) -> Result<Option<Value>, String> {
        let owner = format!("pet-{}", m.release);
        let appearance = appearance(m, info.is_some());
        let sources = self.sources(info.map(|_| appearance.as_str()))?;
        let mut compiled = compile(&sources, &ActionCatalog::default())?;
        let mut bound = BTreeMap::new();
        for layer in &self.layers {
            if layer.pet_id != owner
                || layer.appearance_id != appearance
                || layer.work
                || !compiled
                    .items
                    .get(&format!("{}:{}", layer.source_id, layer.action_id))
                    .is_some_and(|i| i.atom.is_some())
                || bound
                    .insert(
                        (&layer.source_id, &layer.action_id),
                        layer.candidates.as_ref().ok_or(BAD)?,
                    )
                    .is_some()
            {
                return Err(BAD.into());
            }
        }
        if let Some(i) = info {
            let custom = self.bindings(i)?;
            if custom.as_ref().map(|p| &p.bindings) != i.action_pack.as_ref().map(|p| &p.bindings)
                || i.action_pack.as_ref().is_some_and(|p| p.library.is_some())
            {
                return Err(BAD.into());
            }
        } else if !bound.is_empty() {
            return Err(BAD.into());
        }
        let mut roots = BTreeSet::new();
        let mut check = |key: &str, entry: &str| -> Result<(), String> {
            let (source, id) = action_reference(key)?;
            let item = compiled.items.get(&format!("{source}:{id}")).ok_or(BAD)?;
            let expected = if entry == "line" { "rule" } else { entry };
            if item.reason.is_some()
                || !item.entry.entries.iter().any(|e| e == expected)
                || (entry == "line" && item.atom.is_none())
            {
                return Err(BAD.into());
            }
            roots.insert(key.to_string());
            Ok(())
        };
        for key in m.pet.shortcuts.iter().filter(|s| s.contains('/')) {
            check(key, "shortcut")?;
        }
        for r in &self.rules {
            if !independent(r) || r.pet_id != owner || r.appearance_id != appearance {
                return Err(BAD.into());
            }
            check(&format!("{}/{}", r.source_id, r.action_id), "rule")?;
        }
        if let Some(book) = book {
            book.map_single_actions(|_, key| {
                check(key, "line")?;
                Ok(Some(key.to_owned()))
            })?;
        }
        if self.roots != roots {
            return Err(BAD.into());
        }
        if roots.is_empty() && sources.is_empty() {
            return Ok(None);
        }
        let mut items = vec![];
        for (id, source) in &sources {
            let mut reachable = BTreeSet::new();
            let mut subset = empty(&source.library);
            for key in &roots {
                let (source_id, action) = action_reference(key)?;
                if source_id != id {
                    continue;
                }
                compiler::include(&mut subset, &source.library, action, &mut reachable)?;
                let item = compiled
                    .items
                    .get_mut(&format!("{id}:{action}"))
                    .ok_or(BAD)?;
                item.entry.source = self.sources[id].origin.clone();
                items.push(item.clone())
            }
            if reachable.is_empty()
                || reachable.len() != source.library.atoms.len() + source.library.composites.len()
            {
                return Err(BAD.into());
            }
            for atom in &source.library.atoms {
                let candidates = bound.get(&(id, &atom.id)).map(|p| (*p).clone());
                real_slot(info, &atom.id, &source.library, candidates, view)?;
            }
        }
        if let Some(packs) = runtime {
            let mut shelf = packs.actions.lock().map_err(|_| BAD)?;
            shelf.index = Index {
                layers: self.layers.clone(),
                rules: self.rules.clone(),
                revision: 1,
                ..Default::default()
            };
            shelf.sources = sources;
            shelf.compiled = compiled;
            shelf.loaded = true;
        }
        Ok(Some(
            serde_json::json!({"revision":1,"items":items,"candidates":self.rules}),
        ))
    }
}
