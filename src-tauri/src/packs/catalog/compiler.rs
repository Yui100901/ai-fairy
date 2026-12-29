//! Resolve declared sources in topological order. A missing dependency disables
//! only the transitive users of its IDs, never unrelated actions.
use super::*;
use crate::packs::actions::{Atom, Composite, Rule};

#[derive(Clone)]
pub(super) struct Source {
    pub kind: &'static str,
    pub library: Library,
    pub bindings: Vec<shelf::author::Binding>,
}
pub(super) type Sources = BTreeMap<String, Source>;
#[derive(Debug, Clone, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Use {
    pub kind: String,
    pub owner: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Item {
    #[serde(flatten)]
    pub entry: CatalogEntry,
    pub version: u64,
    pub source_id: String,
    pub source_kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub broadcast: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub atom: Option<Atom>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub composite: Option<Composite>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule: Option<Rule>,
}
#[derive(Serialize)]
pub(crate) struct View {
    pub revision: u64,
    pub items: Vec<Item>,
}

#[derive(Default)]
pub(super) struct Compiled {
    pub linked: BTreeMap<String, Library>,
    pub items: BTreeMap<String, Item>,
    pub reverse: BTreeMap<String, BTreeSet<Use>>,
    pub locks: BTreeMap<String, Vec<Dependency>>,
    pub catalog: ActionCatalog,
}

impl Compiled {
    pub fn query(&self, revision: u64, filter: CatalogFilter) -> View {
        let items = self
            .catalog
            .query(filter)
            .entries
            .iter()
            .filter_map(|entry| self.items.get(&entry.key).cloned())
            .collect();
        View { revision, items }
    }
    pub fn users(&self, source: &str) -> Vec<Use> {
        let prefix = format!("{source}:");
        self.reverse
            .iter()
            .filter(|(k, _)| k.starts_with(&prefix))
            .flat_map(|(_, v)| v.iter().cloned())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect()
    }
}

fn references(l: &Library) -> BTreeMap<String, (&'static str, Vec<String>)> {
    let mut out = BTreeMap::new();
    for a in &l.atoms {
        out.insert(a.id.clone(), ("atom", a.fallback.iter().cloned().collect()));
    }
    for c in &l.composites {
        out.insert(
            c.id.clone(),
            (
                "composite",
                c.fallback
                    .iter()
                    .cloned()
                    .chain(
                        c.segments
                            .iter()
                            .flat_map(|s| s.steps.iter().filter_map(|step| step.action.clone())),
                    )
                    .collect(),
            ),
        );
    }
    for r in &l.rules {
        out.insert(r.id.clone(), ("rule", vec![r.action.clone()]));
    }
    out
}

// Copy only reachable public definitions. Never silently choose an arbitrary
// source when two dependency chains contribute the same ID.
pub(super) fn include(
    dst: &mut Library,
    dep: &Library,
    id: &str,
    imported: &mut BTreeSet<String>,
) -> Result<(), String> {
    let refs = references(dep);
    let mut todo = vec![id.to_owned()];
    while let Some(key) = todo.pop() {
        if !imported.insert(key.clone()) {
            continue;
        }
        if dst.atoms.iter().any(|a| a.id == key)
            || dst.composites.iter().any(|c| c.id == key)
            || dst.rules.iter().any(|r| r.id == key)
        {
            return Err(format!("依赖动作 {key} 与其他来源冲突"));
        }
        if let Some(a) = dep.atoms.iter().find(|a| a.id == key) {
            dst.atoms.push(a.clone())
        } else if let Some(c) = dep.composites.iter().find(|c| c.id == key) {
            dst.composites.push(c.clone())
        } else {
            return Err(format!("依赖动作 {key} 不可用"));
        }
        if dst.atoms.len() > actions::MAX_ATOMS || dst.composites.len() > actions::MAX_COMPOSITES {
            return Err("展开的动作库超出容量".into());
        }
        if let Some((_, children)) = refs.get(&key) {
            todo.extend(children.iter().cloned())
        }
    }
    Ok(())
}

fn link(id: &str, sources: &Sources, out: &mut Compiled) -> Result<(), String> {
    let source = &sources[id];
    let lib = &source.library;
    for binding in &source.bindings {
        out.reverse
            .entry(format!("{}:{}", binding.appearance_id, binding.action_id))
            .or_default()
            .insert(Use {
                kind: "work".into(),
                owner: id.into(),
                id: binding.action_id.clone(),
            });
    }
    let refs = references(lib);
    let mut disabled = BTreeMap::new();
    let mut origins = BTreeMap::new();
    let mut locks = BTreeMap::new();
    let mut linked = lib.clone();
    linked.dependencies.clear();
    linked.hidden.clear();
    for dep in &lib.dependencies {
        let mut imported = BTreeSet::new();
        let owner = &dep.source_id;
        let target = out.linked.get(owner);
        if let Some(def) = sources.get(owner) {
            let bytes = serde_json::to_vec(&def.library).map_err(|_| "无法读取依赖")?;
            locks.insert(
                owner.clone(),
                Dependency {
                    source_id: owner.clone(),
                    major: def.library.major,
                    version: def.library.revision,
                    content_sha256: digest(&bytes),
                },
            );
            for inherited in out.locks.get(owner).into_iter().flatten() {
                locks.insert(inherited.source_id.clone(), inherited.clone());
            }
        }
        for key in &dep.actions {
            origins.insert(key.clone(), owner.clone());
            if let Some(target) = target.filter(|d| {
                d.major == dep.major
                    && (d.atoms.iter().any(|a| a.id == *key)
                        || d.composites.iter().any(|c| c.id == *key))
            }) {
                include(&mut linked, target, key, &mut imported)?;
            } else {
                disabled.insert(
                    key.clone(),
                    format!("需要 {owner} 主版本 {} 中的 {key}", dep.major),
                );
            }
        }
    }
    for (key, (kind, targets)) in &refs {
        for target in targets {
            let owner = origins.get(target).map(String::as_str).unwrap_or(id);
            out.reverse
                .entry(format!("{owner}:{target}"))
                .or_default()
                .insert(Use {
                    kind: (*kind).into(),
                    owner: id.into(),
                    id: key.clone(),
                });
        }
    }
    loop {
        let count = disabled.len();
        for (key, (_, targets)) in &refs {
            if let Some(reason) = targets.iter().find_map(|t| disabled.get(t).cloned()) {
                disabled.entry(key.clone()).or_insert(reason);
            }
        }
        if count == disabled.len() {
            break;
        }
    }
    linked.atoms.retain(|a| !disabled.contains_key(&a.id));
    linked.composites.retain(|c| !disabled.contains_key(&c.id));
    linked.rules.retain(|r| !disabled.contains_key(&r.id));
    out.linked.insert(
        id.into(),
        actions::validate(linked).map_err(format_diagnostics)?,
    );
    let bytes = serde_json::to_vec(lib).map_err(|_| "无法编码动作库")?;
    let locks: Vec<_> = locks.into_values().collect();
    out.locks.insert(id.into(), locks.clone());
    out.catalog.index_source(id, &bytes, locks, None)?;
    for entry in &out.catalog.published[id].entries {
        let key = &entry.action_id;
        let atom = lib.atoms.iter().find(|a| a.id == *key).cloned();
        out.items.insert(
            entry.key.clone(),
            Item {
                entry: entry.clone(),
                version: lib.revision,
                source_id: id.into(),
                source_kind: source.kind,
                pack_id: (source.kind == "pack").then(|| id.into()),
                reason: disabled.get(key).cloned(),
                broadcast: atom.as_ref().is_some_and(|a| a.broadcast),
                atom,
                composite: lib.composites.iter().find(|c| c.id == *key).cloned(),
                rule: lib.rules.iter().find(|r| r.id == *key).cloned(),
            },
        );
    }
    Ok(())
}

pub(super) fn compile(sources: &Sources, cache: &ActionCatalog) -> Result<Compiled, String> {
    let mut out = Compiled::default();
    out.catalog.compiled.clone_from(&cache.compiled);
    let mut pending: BTreeSet<_> = sources.keys().cloned().collect();
    while !pending.is_empty() {
        let Some(id) = pending
            .iter()
            .find(|id| {
                sources[*id]
                    .library
                    .dependencies
                    .iter()
                    .all(|d| !pending.contains(&d.source_id))
            })
            .cloned()
        else {
            return Err("动作库依赖形成循环".into());
        };
        link(&id, sources, &mut out)?;
        pending.remove(&id);
    }
    // Evict obsolete entries. Running sessions own their original plan.
    let active: BTreeSet<_> = out
        .catalog
        .published
        .values()
        .map(|s| {
            format!(
                "{}:{}:{}:{}",
                actions::VERSION,
                s.source.source_id,
                s.source.content_sha256,
                s.dependency_fingerprint
            )
        })
        .collect();
    out.catalog.compiled.retain(|key, _| active.contains(key));
    Ok(out)
}
