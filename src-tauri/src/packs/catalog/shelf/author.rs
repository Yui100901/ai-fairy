//! Author mappings are part of a local, versioned document. Only the inner
//! library is portable. A draft cannot alter the live mapping or grant a pet
//! any permission.
mod diagnostics;
#[cfg(test)]
mod tests;
use super::*;
use crate::packs::{main_only, model::Asset, valid_id, Plan};
use tauri::{State, WebviewWindow};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Binding {
    pub appearance_id: String,
    pub action_id: String,
    // Missing row = inherit, explicit null = skip.
    pub candidates: Option<Vec<Candidate>>,
}

pub(in crate::packs::catalog) fn layer(
    bindings: &[Binding],
    appearance: &str,
    action: &str,
) -> Option<Option<Vec<Candidate>>> {
    bindings
        .iter()
        .find(|b| b.appearance_id == appearance && b.action_id == action)
        .map(|b| b.candidates.clone())
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Document {
    pub library: Library,
    pub bindings: Vec<Binding>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Opened {
    pub document: Document,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Header {
    pub source_id: String,
    pub kind: &'static str,
    pub version: u64,
    pub name: String,
}

impl Document {
    pub(super) fn bytes(&self) -> Result<Vec<u8>, String> {
        if self.bindings.is_empty() {
            encoded(&self.library)
        } else {
            encoded(self)
        }
    }
    /// Pre-existing v1 snapshots contain only the library and still load
    /// byte-for-byte. Only a local studio document can supply bindings.
    pub(super) fn decode(bytes: &[u8], studio: bool) -> Result<Self, String> {
        if studio {
            let value = importers::unique_json(bytes).ok_or("草稿字段重复或格式无效")?;
            if value.get("library").is_some() {
                if !importers::safe(&value, false) {
                    return Err("动作草稿不能携带脚本和链接".into());
                }
                let doc: Self = serde_json::from_value(value)
                    .map_err(|_| "动作草稿含有未知字段或映射格式有误")?;
                editable(&doc.library.id)?;
                if doc.bindings.len() > 1024 {
                    return Err("工作台最多保存 1024 个形象映射".into());
                }
                return Ok(doc);
            }
        }
        Ok(Self {
            library: parse(bytes)?,
            bindings: vec![],
        })
    }

    fn validate_bindings(&self, packs: &Packs) -> Result<Option<Inputs>, String> {
        if self.bindings.is_empty() {
            return Ok(None);
        }
        if self.bindings.len() > 1024 {
            return Err("工作台最多保存 1024 个形象映射".into());
        }
        let mut seen = BTreeSet::new();
        let mut installed = BTreeMap::new();
        let (_, receipt) = Inputs::collect(&packs.dir, || {
            for (n, binding) in self.bindings.iter().enumerate() {
                let path = format!("$.bindings[{n}]");
                let id = &binding.appearance_id;
                if !valid_id(id) || !seen.insert((id, &binding.action_id)) {
                    return Err(format!("{path}.appearanceId · 形象无效或存在重复映射"));
                }
                let atom = self
                    .library
                    .atoms
                    .iter()
                    .find(|a| a.id == binding.action_id)
                    .ok_or_else(|| format!("{path}.actionId · 请选择本库中的原子"))?;
                if !installed.contains_key(id) {
                    let info = packs
                        .installed(id)
                        .map_err(|_| format!("{path}.appearanceId · 形象不可用，请重新选择"))?;
                    installed.insert(id.clone(), (info.asset_keys(), info));
                }
                let (keys, info) = &installed[id];
                let Some(pool) = &binding.candidates else {
                    continue;
                };
                if !(1..=16).contains(&pool.len()) {
                    return Err(format!("{path}.candidates · 请保留 1–16 个候选"));
                }
                for (i, candidate) in pool.iter().enumerate() {
                    let path = format!("{path}.candidates[{i}]");
                    candidate
                        .check(keys, &info.assets, info.model.as_ref())
                        .map_err(|reason| format!("{path} · {reason}"))?;
                    if let Some(model) = &info.model {
                        for (m, marker) in candidate.markers.iter().enumerate() {
                            if marker
                                .node
                                .as_ref()
                                .is_some_and(|node| !model.joints.nodes.contains(node))
                                || marker
                                    .bone
                                    .as_ref()
                                    .is_some_and(|bone| !model.joints.bones.contains(bone))
                            {
                                return Err(format!(
                                    "{path}.markers[{m}] · 此形象没有可定位的节点或人形骨骼"
                                ));
                            }
                        }
                    }
                    let mut previous = None;
                    for marker in &atom.markers {
                        let source = candidate
                            .markers
                            .iter()
                            .find(|m| m.id == marker.id)
                            .ok_or_else(|| {
                                format!("{path}.markers · 缺少原子标记 {}", marker.id)
                            })?;
                        if previous.is_some_and(|time| time >= source.at_ms) {
                            return Err(format!("{path}.markers · 素材标记需与原子标记同序"));
                        }
                        previous = Some(source.at_ms);
                    }
                }
            }
            Ok(())
        })?;
        Ok(Some(receipt))
    }
}

impl Shelf {
    fn read_draft(&self, id: &str) -> Result<(Document, Vec<u8>), String> {
        let raw = self.disk.read(&self.disk.draft_path(id)?)?;
        let doc = Document::decode(&raw, true)?;
        if doc.library.id != id {
            return Err(CONFLICT.into());
        }
        Ok((doc, raw))
    }
    pub(in crate::packs::catalog) fn save_document(
        &mut self,
        doc: Document,
        expected: Option<&str>,
    ) -> Result<String, String> {
        let bytes = doc.bytes()?;
        Document::decode(&bytes, true)?;
        let dest = self.disk.draft_path(&doc.library.id)?;
        let exists = dest.try_exists().map_err(|_| WRITE)?;
        if exists {
            if Some(digest(&self.disk.read(&dest)?).as_str()) != expected {
                return Err(CONFLICT.into());
            }
        } else if expected.is_some() {
            return Err(CONFLICT.into());
        } else if self.authors()?.drafts.len() >= LIMIT {
            return Err("动作草稿已达到上限，请先移除不需要的草稿".into());
        }
        atomic_write(&dest, &bytes)?;
        self.checked = None;
        Ok(digest(&bytes))
    }

    pub(in crate::packs::catalog) fn validate_document(
        &mut self,
        id: &str,
        packs: &Packs,
        expected: Option<&str>,
    ) -> Result<Review, String> {
        let (doc, bytes) = self.read_draft(id)?;
        if expected.is_some_and(|want| want != digest(&bytes)) {
            return Err(CONFLICT.into());
        }
        let warnings = diagnostics::review(&doc)?;
        let inputs = doc.validate_bindings(packs)?;
        let mut review = self.inspect(Draft {
            library: doc.library,
            bindings: doc.bindings,
            studio: true,
            bytes,
            inputs,
        })?;
        review.warnings.extend(warnings);
        Ok(review)
    }

    fn open_document(&self, id: &str, draft: bool) -> Result<Opened, String> {
        if draft {
            let (document, bytes) = self.read_draft(id)?;
            return Ok(Opened {
                document,
                hash: Some(digest(&bytes)),
            });
        }
        let source = self.sources.get(id).ok_or("找不到此动作来源")?;
        Ok(Opened {
            document: Document {
                library: source.library.clone(),
                bindings: source.bindings.clone(),
            },
            hash: None,
        })
    }

    fn discard_document(&mut self, id: &str, expected: &str) -> Result<(), String> {
        let (_, bytes) = self.read_draft(id)?;
        if expected != digest(&bytes) {
            return Err(CONFLICT.into());
        }
        fs::remove_file(self.disk.draft_path(id)?).map_err(|_| WRITE)?;
        self.checked = None;
        Ok(())
    }

    fn rehearsal(
        &self,
        packs: &Packs,
        document: Document,
        requests: Vec<PreviewRequest>,
    ) -> Result<Rehearsal, String> {
        if requests.len() > actions::MAX_ATOMS * usize::from(actions::MAX_SLOTS) {
            return Err("试演请求超过角色和原子数量上限".into());
        }
        Document::decode(&document.bytes()?, true)?;
        self.compiled
            .catalog
            .validate(&document.library.id, &encoded(&document.library)?)?;
        let id = document.library.id.clone();
        editable(&id)?;
        let mut warnings = diagnostics::review(&document)?;
        document.validate_bindings(packs)?;
        let mut sources = self.sources.clone();
        sources.insert(
            id.clone(),
            Source {
                library: document.library,
                kind: "studio",
                bindings: document.bindings,
            },
        );
        let mut compiled = compile(&sources, &self.compiled.catalog)?;
        let library = compiled.linked.remove(&id).ok_or("动作无法展开")?;
        let mut actors = BTreeMap::new();
        let mut plans = Vec::new();
        for request in requests {
            let pack = request.appearance_id;
            if !actors.contains_key(&pack) {
                if actors.len() >= 3 {
                    return Err("一次试演最多选择三种形象".into());
                }
                actors.insert(pack.clone(), packs.installed(&pack)?);
            }
            if !library.atoms.iter().any(|a| a.id == request.action_id) {
                return Err("所选原子不可用，请检查依赖".into());
            }
            let bindings = &sources[&id].bindings;
            plans.push(
                actors[&pack].atomic(&request.action_id, Some(&library), |key| {
                    Ok([None, layer(bindings, &pack, key)])
                })?,
            );
        }
        warnings.extend(
            compiled
                .items
                .values()
                .filter(|item| item.source_id == id)
                .filter_map(|item| {
                    item.reason
                        .as_ref()
                        .map(|reason| format!("{} · {reason}", item.entry.action_id))
                }),
        );
        Ok(Rehearsal {
            library,
            plans,
            warnings,
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PreviewRequest {
    appearance_id: String,
    action_id: String,
}
#[derive(Serialize)]
pub(crate) struct Rehearsal {
    library: Library,
    plans: Vec<Plan>,
    warnings: Vec<String>,
}

#[tauri::command]
pub(crate) fn rehearse_action_document(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    document: Document,
    requests: Vec<PreviewRequest>,
) -> Result<Rehearsal, String> {
    main_only(window.label())?;
    packs.shelf()?.rehearsal(&packs, document, requests)
}

#[tauri::command]
pub(crate) fn open_action_document(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    id: String,
    draft: bool,
) -> Result<Opened, String> {
    main_only(window.label())?;
    packs.shelf()?.open_document(&id, draft)
}

#[tauri::command]
pub(crate) fn discard_action_draft(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    id: String,
    expected: String,
) -> Result<(), String> {
    main_only(window.label())?;
    packs.shelf()?.discard_document(&id, &expected)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Media {
    pub key: String,
    pub kind: &'static str,
    pub frame_count: u32,
    pub fps: f64,
    pub aliases: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct MediaList {
    assets: Vec<Media>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<crate::packs::avatar::glb::Details>,
    nodes: BTreeSet<String>,
    bones: BTreeSet<String>,
}

#[tauri::command]
pub(crate) fn action_media(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    pack_id: String,
) -> Result<MediaList, String> {
    main_only(window.label())?;
    let info = packs.installed(&pack_id)?;
    let assets = info
        .asset_keys()
        .into_iter()
        .map(|(key, id)| {
            let item = &info.assets[&id];
            let (frame_count, fps) = match item {
                Asset::Strip {
                    frame_count, fps, ..
                } => (*frame_count, *fps),
                _ => (1, 0.0),
            };
            let aliases = info
                .actions
                .iter()
                .filter(|(_, pool)| pool.contains(&id))
                .map(|(name, _)| name.clone())
                .collect();
            Media {
                key,
                kind: item.kind(),
                frame_count,
                fps,
                aliases,
            }
        })
        .collect();
    let (model, joints) = info.model.map_or_else(
        || (None, Default::default()),
        |m| (Some(m.details), m.joints),
    );
    Ok(MediaList {
        assets,
        model,
        nodes: joints.nodes,
        bones: joints.bones,
    })
}
