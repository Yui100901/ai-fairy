//! Native publication owns one pointer file. Validated snapshots and drafts
//! cannot authorize a publication on their own.
use super::{
    compiler::{compile, Compiled, Source, Sources, Use},
    *,
};
use crate::packs::{importers, not_link, receipt::Inputs, Packs, MAX_JSON};
pub(crate) mod author;
pub(crate) mod patch;
pub(in crate::packs) mod solo;
use author::{Binding, Document, Header};
const BUILTIN: &str = include_str!("../../../../src/appearance/builtinActions.json");
const CONFLICT: &str = "目录、草稿或依赖已变化，请重新预检";
const CORRUPT: &str = "动作库索引或历史快照已损坏";
const WRITE: &str = "无法保存动作库";
const LIMIT: usize = 128;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Release {
    hash: String,
    studio: bool,
}
use crate::packs::bindings::Candidate;
pub(crate) type Layers = [Option<Option<Vec<Candidate>>>; 2];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Layer {
    pet_id: String,
    appearance_id: String,
    source_id: String,
    action_id: String,
    work: bool,
    candidates: Option<Vec<Candidate>>,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Index {
    #[serde(default)]
    layers: Vec<Layer>,
    #[serde(default)]
    rules: Vec<patch::RuleOverride>,
    revision: u64,
    published: BTreeMap<String, u64>,
    history: BTreeMap<String, BTreeMap<u64, Release>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Review {
    pub source_id: String,
    pub version: u64,
    pub revision: u64,
    pub token: String,
    pub affected: Vec<Use>,
    pub dependencies: Vec<Dependency>,
    pub warnings: Vec<String>,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AuthorData {
    pub revision: u64,
    pub versions: BTreeMap<String, Vec<u64>>,
    pub active: BTreeMap<String, u64>,
    pub drafts: Vec<Header>,
    pub sources: Vec<Header>,
}

struct Draft {
    library: Library,
    bindings: Vec<Binding>,
    studio: bool,
    bytes: Vec<u8>,
    inputs: Option<Inputs>,
}
pub(in crate::packs) struct Shelf {
    disk: CatalogDisk,
    index: Index,
    loaded: bool,
    pub(super) sources: Sources,
    pub(super) compiled: Compiled,
    checked: Option<(Review, Draft)>,
}

fn editable(id: &str) -> Result<(), String> {
    if id == "builtin"
        || id.starts_with("pack-")
        || id.len() > 32
        || !id.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
        || !id
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'-' | b'_'))
        || matches!(id, "con" | "prn" | "aux" | "nul")
        || (id.len() == 4
            && (id.starts_with("com") || id.starts_with("lpt"))
            && id.as_bytes()[3].is_ascii_digit())
    {
        return Err("来源标识无效或只读".into());
    }
    Ok(())
}

fn encoded(value: &impl Serialize) -> Result<Vec<u8>, String> {
    let bytes = serde_json::to_vec(value).map_err(|_| WRITE)?;
    if bytes.len() as u64 > MAX_JSON {
        return Err("动作库配置超过 1 MiB".into());
    }
    Ok(bytes)
}
fn parse(bytes: &[u8]) -> Result<Library, String> {
    let value = importers::unique_json(bytes).ok_or("动作库 JSON 无效或字段重复")?;
    if !importers::safe(&value, false) {
        return Err("动作库不能携带脚本和链接".into());
    }
    let lib: Library =
        serde_json::from_value(value).map_err(|_| "动作库格式无效或含有未声明字段")?;
    editable(&lib.id)?;
    Ok(lib)
}
fn directory(path: &Path) -> Result<(), String> {
    if !path.try_exists().map_err(|_| WRITE)? {
        fs::create_dir_all(path).map_err(|_| WRITE)?
    }
    if !not_link(path)?.is_dir() {
        return Err(WRITE.into());
    }
    Ok(())
}

impl CatalogDisk {
    fn index(&self) -> Result<Index, String> {
        if !self.root.try_exists().map_err(|_| CORRUPT)? {
            return Ok(Index::default());
        }
        not_link(&self.root)?;
        let path = self.root.join(CATALOG_FILE);
        if !path.try_exists().map_err(|_| CORRUPT)? {
            return Ok(Index::default());
        }
        let index: Index = serde_json::from_slice(&self.read(&path)?).map_err(|_| CORRUPT)?;
        if index.history.len() > LIMIT
            || index.published.len() > LIMIT
            || index.revision >= 9_007_199_254_740_991
        {
            return Err(CORRUPT.into());
        }
        for id in index.history.keys() {
            editable(id)?
        }
        Ok(index)
    }
    fn released(&self, index: &Index, id: &str, version: u64) -> Result<Source, String> {
        editable(id)?;
        let record = index
            .history
            .get(id)
            .and_then(|versions| versions.get(&version))
            .ok_or("无此已验证版本")?;
        let path =
            crate::packs::child(&self.root, &format!("{SNAPSHOTS_DIR}/{id}/{version}.json"))?;
        let bytes = self.read(&path)?;
        if digest(&bytes) != record.hash {
            return Err(CORRUPT.into());
        }
        let Document { library, bindings } = Document::decode(&bytes, record.studio)?;
        if library.id != id || library.revision != version {
            return Err(CORRUPT.into());
        }
        Ok(Source {
            kind: if record.studio { "studio" } else { "library" },
            library,
            bindings,
        })
    }
    fn draft_path(&self, id: &str) -> Result<PathBuf, String> {
        editable(id)?;
        directory(&self.root)?;
        let folder = self.root.join("drafts");
        directory(&folder)?;
        Ok(folder.join(format!("{id}.json")))
    }
}

impl Shelf {
    pub(in crate::packs) fn new(root: PathBuf) -> Self {
        Self {
            disk: CatalogDisk::new(root),
            index: Index::default(),
            loaded: false,
            sources: Sources::new(),
            compiled: Compiled::default(),
            checked: None,
        }
    }

    pub(in crate::packs) fn library(&self, source_id: &str) -> Result<&Library, String> {
        self.compiled
            .linked
            .get(source_id)
            .ok_or_else(|| "找不到此动作来源".into())
    }

    pub(in crate::packs) fn layers(
        &self,
        pet_id: &str,
        appearance_id: &str,
        action_id: &str,
    ) -> Layers {
        self.layers_for(None, pet_id, appearance_id, action_id)
    }
    pub(in crate::packs) fn layers_for(
        &self,
        source_id: Option<&str>,
        pet_id: &str,
        appearance_id: &str,
        action_id: &str,
    ) -> Layers {
        let work = source_id
            .and_then(|id| self.sources.get(id))
            .and_then(|source| author::layer(&source.bindings, appearance_id, action_id));
        let mut layers = [None, work];
        for layer in &self.index.layers {
            if source_id.is_none_or(|id| id == layer.source_id)
                && layer.pet_id == pet_id
                && layer.appearance_id == appearance_id
                && layer.action_id == action_id
                && self
                    .compiled
                    .items
                    .contains_key(&format!("{}:{action_id}", layer.source_id))
            {
                layers[usize::from(layer.work)] = Some(layer.candidates.clone());
            }
        }
        layers
    }

    pub(in crate::packs) fn revision(&self) -> u64 {
        self.index.revision
    }
    /// Listing an installed pack only parses its local manifest.
    pub(in crate::packs) fn load(&mut self, packs: &Packs) -> Result<(), String> {
        if self.loaded {
            return Ok(());
        }
        let index = self.disk.index()?;
        let mut sources = Sources::new();
        let builtin = actions::validate_json(BUILTIN).map_err(format_diagnostics)?;
        sources.insert(
            "builtin".into(),
            Source {
                kind: "builtin",
                library: builtin,
                bindings: vec![],
            },
        );
        for (id, version) in &index.published {
            sources.insert(id.clone(), self.disk.released(&index, id, *version)?);
        }
        for info in packs.list()? {
            if let Some(library) = info.action_pack.and_then(|a| a.library) {
                sources.insert(
                    info.pack_id,
                    Source {
                        kind: "pack",
                        library,
                        bindings: vec![],
                    },
                );
            }
        }
        let compiled = compile(&sources, &self.compiled.catalog)?;
        self.sources = sources;
        self.compiled = compiled;
        self.index = index;
        self.loaded = true;
        Ok(())
    }

    pub(super) fn pack_changed(&mut self, packs: &Packs) -> Result<(), String> {
        self.loaded = false;
        self.checked = None;
        self.load(packs)?;
        self.commit(self.index.clone(), self.sources.clone())
    }
    /// Recheck disk bytes immediately before switching any pointer, including
    /// those of a transitive dependency changed outside the current process.
    fn verify(&self) -> Result<(), String> {
        if self.disk.index()? != self.index {
            return Err(CONFLICT.into());
        }
        for (id, version) in &self.index.published {
            self.disk
                .released(&self.index, id, *version)
                .map_err(|_| CONFLICT)?;
        }
        Ok(())
    }

    fn commit(&mut self, index: Index, sources: Sources) -> Result<(), String> {
        if index.history.len() > LIMIT {
            return Err("本机动作库已达到上限".into());
        }
        let compiled = compile(&sources, &self.compiled.catalog)?;
        self.update(index)?;
        self.sources = sources;
        self.compiled = compiled;
        Ok(())
    }

    pub(super) fn authors(&self) -> Result<AuthorData, String> {
        let mut drafts = Vec::new();
        let folder = self.disk.root.join("drafts");
        if folder.try_exists().map_err(|_| CORRUPT)? {
            not_link(&folder)?;
            for item in fs::read_dir(folder).map_err(|_| CORRUPT)? {
                let path = item.map_err(|_| CORRUPT)?.path();
                if path.extension().is_some_and(|ext| ext == "json") {
                    if drafts.len() >= LIMIT {
                        return Err("动作草稿超出上限".into());
                    }
                    let library = Document::decode(&self.disk.read(&path)?, true)?.library;
                    if path.file_stem().and_then(|s| s.to_str()) != Some(library.id.as_str()) {
                        return Err(CORRUPT.into());
                    }
                    drafts.push(Header {
                        name: library.name.unwrap_or_else(|| library.id.clone()),
                        source_id: library.id,
                        kind: "draft",
                        version: library.revision,
                    });
                }
            }
        }
        drafts.sort_by(|a, b| a.source_id.cmp(&b.source_id));
        Ok(AuthorData {
            revision: self.revision(),
            drafts,
            sources: self
                .sources
                .iter()
                .map(|(id, source)| Header {
                    source_id: id.clone(),
                    kind: source.kind,
                    version: source.library.revision,
                    name: source
                        .library
                        .name
                        .clone()
                        .unwrap_or_else(|| source.library.id.clone()),
                })
                .collect(),
            active: self.index.published.clone(),
            versions: self
                .index
                .history
                .iter()
                .map(|(id, versions)| (id.clone(), versions.keys().copied().collect()))
                .collect(),
        })
    }

    pub(super) fn import(&mut self, path: &Path) -> Result<Review, String> {
        let (bytes, inputs) = Inputs::collect(path, || self.disk.read(path))?;
        let library = parse(&bytes)?;
        let bytes = encoded(&library)?;
        self.inspect(Draft {
            library,
            bytes,
            studio: false,
            bindings: vec![],
            inputs: Some(inputs),
        })
    }

    fn inspect(&mut self, draft: Draft) -> Result<Review, String> {
        self.checked = None;
        let lib = &draft.library;
        let id = &lib.id;
        self.compiled.catalog.validate(id, &encoded(lib)?)?;
        if self
            .index
            .history
            .get(id)
            .and_then(|v| v.last_key_value())
            .is_some_and(|(last, _)| lib.revision <= *last)
        {
            return Err("已发布的版本不能覆盖，请提高修订号".into());
        }
        let mut sources = self.sources.clone();
        sources.insert(
            id.clone(),
            Source {
                kind: if draft.studio { "studio" } else { "library" },
                library: lib.clone(),
                bindings: draft.bindings.clone(),
            },
        );
        let compiled = compile(&sources, &self.compiled.catalog)?;
        let dependencies = compiled.locks[id].clone();
        let token = digest(&encoded(&(
            self.revision(),
            digest(&draft.bytes),
            &dependencies,
            draft.studio,
        ))?);
        let review = Review {
            source_id: id.clone(),
            version: lib.revision,
            revision: self.revision(),
            token,
            affected: self.users(id),
            dependencies,
            warnings: compiled
                .items
                .values()
                .filter(|item| item.source_id == *id)
                .filter_map(|item| {
                    item.reason
                        .as_ref()
                        .map(|reason| format!("{} · {reason}", item.entry.action_id))
                })
                .collect(),
        };
        self.checked = Some((review.clone(), draft));
        Ok(review)
    }

    pub(super) fn publish(&mut self, token: &str) -> Result<(), String> {
        let (review, draft) = self.checked.take().ok_or(CONFLICT)?;
        if review.token != token || self.revision() != review.revision {
            return Err(CONFLICT.into());
        }
        let id = review.source_id;
        let version = review.version;
        if let Some(inputs) = draft.inputs {
            inputs.verify()?
        }
        if draft.studio && self.disk.read(&self.disk.draft_path(&id)?)? != draft.bytes {
            return Err(CONFLICT.into());
        }
        self.verify()?;
        directory(&self.disk.root)?;
        directory(&self.disk.root.join(SNAPSHOTS_DIR))?;
        directory(&self.disk.root.join(SNAPSHOTS_DIR).join(&id))?;
        let path = self.disk.write_snapshot(&id, &draft.bytes, version)?;
        if self.disk.read(&path)? != draft.bytes {
            return Err(WRITE.into());
        }
        let mut next = self.index.clone();
        next.history.entry(id.clone()).or_default().insert(
            version,
            Release {
                hash: digest(&draft.bytes),
                studio: draft.studio,
            },
        );
        next.published.insert(id.clone(), version);
        let mut sources = self.sources.clone();
        sources.insert(id.clone(), self.disk.released(&next, &id, version)?);
        self.commit(next, sources)
    }

    pub(super) fn switch(
        &mut self,
        id: &str,
        version: Option<u64>,
        expected: u64,
    ) -> Result<(), String> {
        editable(id)?;
        if self.revision() != expected {
            return Err(CONFLICT.into());
        }
        let mut next = self.index.clone();
        let mut sources = self.sources.clone();
        if let Some(version) = version {
            sources.insert(id.into(), self.disk.released(&next, id, version)?);
            next.published.insert(id.into(), version);
        } else {
            if next.published.remove(id).is_none() {
                return Err("此来源没有已发布版本".into());
            }
            sources.remove(id);
        }
        self.commit(next, sources)
    }
}

impl Packs {
    /// Only export the original, portable v1 definition. A linked library would
    /// silently embed its dependencies and include unavailable local sources.
    pub(super) fn write_public_actions(
        &self,
        path: &Path,
        id: &str,
        revision: u64,
    ) -> Result<String, String> {
        let bytes = {
            let shelf = self.shelf()?;
            if shelf.revision() != revision {
                return Err("目录已变化，请重新选择".into());
            }
            let source = shelf.sources.get(id).ok_or("找不到此动作库")?;
            editable(&source.library.id).map_err(|_| "请先复制为自定义库并发布")?;
            encoded(&source.library)?
        };
        self.publish(path, "Actions", |out| {
            fs::write(out.join("actions.json"), &bytes).map_err(|_| "无法写入动作库".to_string())
        })
    }
}

#[cfg(test)]
mod tests;
