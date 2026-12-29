//! Read-only action catalog and atomic publication primitives.
//! This layer owns metadata, validation, dependency fingerprints and rollback.
//! It never loads models, audio or desktop instances.

use super::actions::{self, Library};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

const CATALOG_FILE: &str = "catalog.json";
const SNAPSHOTS_DIR: &str = "snapshots";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceRef {
    pub source_id: String,
    pub version: u64,
    pub content_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Dependency {
    pub source_id: String,
    pub major: u32,
    pub version: u64,
    pub content_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CatalogEntry {
    pub key: String,
    pub source: SourceRef,
    pub action_id: String,
    pub kind: String,
    pub name: String,
    pub tags: Vec<String>,
    pub slots: u8,
    pub entries: Vec<String>,
    pub dependencies: Vec<Dependency>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct CatalogSnapshot {
    source: SourceRef,
    revision: u64,
    entries: Vec<CatalogEntry>,
    dependency_fingerprint: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct CatalogFilter {
    pub source_id: Option<String>,
    pub action_id: Option<String>,
    pub entry: Option<String>,
    pub tag: Option<String>,
    pub slots: Option<u8>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CatalogQuery {
    pub revision: u64,
    pub entries: Vec<CatalogEntry>,
}

#[derive(Debug, Default)]
pub(crate) struct ActionCatalog {
    published: BTreeMap<String, CatalogSnapshot>,
    history: BTreeMap<String, BTreeMap<u64, CatalogSnapshot>>,
    compiled: BTreeMap<String, Vec<CatalogEntry>>,
}

impl ActionCatalog {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn validate(&self, source_id: &str, bytes: &[u8]) -> Result<SourceRef, String> {
        valid_source_id(source_id)?;
        let library = actions::validate_json(
            std::str::from_utf8(bytes).map_err(|_| "动作库不是 UTF-8".to_owned())?,
        )
        .map_err(format_diagnostics)?;
        Ok(source_ref(source_id, &library, bytes))
    }

    pub(crate) fn publish(
        &mut self,
        source_id: &str,
        bytes: &[u8],
        dependencies: Vec<Dependency>,
        expected_revision: Option<u64>,
    ) -> Result<CatalogQuery, String> {
        valid_source_id(source_id)?;
        let library = actions::validate_json(
            std::str::from_utf8(bytes).map_err(|_| "动作库不是 UTF-8".to_owned())?,
        )
        .map_err(format_diagnostics)?;
        let source = source_ref(source_id, &library, bytes);
        if let Some(expected) = expected_revision {
            let current = self
                .published
                .get(source_id)
                .map_or(0, |item| item.revision);
            if current != expected {
                return Err(format!("目录修订已变化，期望 {expected}，当前 {current}"));
            }
        }
        let dependency_fingerprint = dependency_fingerprint(&dependencies)?;
        let entries = entries(&source, &library, dependencies.clone());
        let snapshot = CatalogSnapshot {
            source: source.clone(),
            revision: library.revision,
            entries: entries.clone(),
            dependency_fingerprint: dependency_fingerprint.clone(),
        };
        let cache_key = format!(
            "{}:{}:{}:{}",
            actions::VERSION,
            source.source_id,
            source.content_sha256,
            dependency_fingerprint
        );
        self.compiled.insert(cache_key, entries);
        self.history
            .entry(source_id.to_owned())
            .or_default()
            .insert(snapshot.revision, snapshot.clone());
        self.published.insert(source_id.to_owned(), snapshot);
        Ok(self.query(CatalogFilter::default()))
    }

    pub(crate) fn rollback(
        &mut self,
        source_id: &str,
        revision: u64,
    ) -> Result<CatalogQuery, String> {
        let snapshot = self
            .history
            .get(source_id)
            .and_then(|items| items.get(&revision))
            .cloned()
            .ok_or_else(|| format!("没有可回滚的已验证版本：{source_id}@{revision}"))?;
        self.published.insert(source_id.to_owned(), snapshot);
        Ok(self.query(CatalogFilter::default()))
    }

    pub(crate) fn query(&self, filter: CatalogFilter) -> CatalogQuery {
        let mut entries = self
            .published
            .values()
            .flat_map(|snapshot| snapshot.entries.iter().cloned())
            .filter(|entry| {
                filter
                    .source_id
                    .as_deref()
                    .is_none_or(|value| entry.source.source_id == value)
            })
            .filter(|entry| {
                filter
                    .action_id
                    .as_deref()
                    .is_none_or(|value| entry.action_id == value)
            })
            .filter(|entry| {
                filter
                    .entry
                    .as_deref()
                    .is_none_or(|value| entry.entries.iter().any(|item| item == value))
            })
            .filter(|entry| {
                filter
                    .tag
                    .as_deref()
                    .is_none_or(|value| entry.tags.iter().any(|item| item == value))
            })
            .filter(|entry| filter.slots.is_none_or(|value| entry.slots == value))
            .collect::<Vec<_>>();
        entries.sort_by(|left, right| left.key.cmp(&right.key));
        CatalogQuery {
            revision: self
                .published
                .values()
                .map(|snapshot| snapshot.revision)
                .max()
                .unwrap_or(0),
            entries,
        }
    }

    pub(crate) fn published_revision(&self, source_id: &str) -> Option<u64> {
        self.published.get(source_id).map(|item| item.revision)
    }
}

pub(crate) struct CatalogDisk {
    root: PathBuf,
}

impl CatalogDisk {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self { root }
    }

    pub(crate) fn read(&self, path: &Path) -> Result<Vec<u8>, String> {
        let metadata = fs::symlink_metadata(path).map_err(|_| "无法读取动作库".to_owned())?;
        if metadata.file_type().is_symlink() || !metadata.is_file() {
            return Err("动作库路径必须是普通文件".into());
        }
        fs::read(path).map_err(|_| "无法读取动作库".into())
    }

    pub(crate) fn publish(
        &self,
        source_id: &str,
        bytes: &[u8],
        revision: u64,
    ) -> Result<PathBuf, String> {
        valid_source_id(source_id)?;
        fs::create_dir_all(self.root.join(SNAPSHOTS_DIR).join(source_id))
            .map_err(|_| "无法创建快照目录".to_owned())?;
        let snapshot = self
            .root
            .join(SNAPSHOTS_DIR)
            .join(source_id)
            .join(format!("{revision}.json"));
        // The index is the only commit point. A failed index update may
        // leave an unreferenced file but never replace the published bytes.
        if snapshot.try_exists().map_err(|_| "无法检查已有快照")? {
            if self.read(&snapshot)? != bytes {
                return Err("已发布的修订不能被覆盖".into());
            }
        } else {
            atomic_write(&snapshot, bytes)?;
        }
        let index = self.root.join(CATALOG_FILE);
        let mut pointers = if index.exists() {
            serde_json::from_slice::<BTreeMap<String, u64>>(&self.read(&index)?)
                .map_err(|_| "目录索引损坏".to_owned())?
        } else {
            BTreeMap::new()
        };
        pointers.insert(source_id.to_owned(), revision);
        let encoded =
            serde_json::to_vec_pretty(&pointers).map_err(|_| "无法编码目录索引".to_owned())?;
        atomic_write(&index, &encoded)?;
        Ok(snapshot)
    }
}

fn entries(
    source: &SourceRef,
    library: &Library,
    dependencies: Vec<Dependency>,
) -> Vec<CatalogEntry> {
    let mut entries = Vec::new();
    for atom in &library.atoms {
        entries.push(CatalogEntry {
            key: format!("{}:{}", source.source_id, atom.id),
            source: source.clone(),
            action_id: atom.id.clone(),
            kind: "atom".into(),
            name: atom.name.clone(),
            tags: atom.tags.clone(),
            slots: atom.required_slots.unwrap_or(1),
            entries: atom.entries.clone(),
            dependencies: dependencies.clone(),
        });
    }
    for composite in &library.composites {
        entries.push(CatalogEntry {
            key: format!("{}:{}", source.source_id, composite.id),
            source: source.clone(),
            action_id: composite.id.clone(),
            kind: "composite".into(),
            name: composite.name.clone(),
            tags: composite.tags.clone(),
            slots: composite.slots,
            entries: composite.entries.clone(),
            dependencies: dependencies.clone(),
        });
    }
    for rule in &library.rules {
        entries.push(CatalogEntry {
            key: format!("{}:{}", source.source_id, rule.id),
            source: source.clone(),
            action_id: rule.id.clone(),
            kind: "rule".into(),
            name: rule.name.clone(),
            tags: vec!["rule".into()],
            slots: 1,
            entries: rule.entries.clone(),
            dependencies: dependencies.clone(),
        });
    }
    entries
}

fn source_ref(source_id: &str, library: &Library, bytes: &[u8]) -> SourceRef {
    SourceRef {
        source_id: source_id.to_owned(),
        version: library.revision,
        content_sha256: digest(bytes),
    }
}

fn dependency_fingerprint(dependencies: &[Dependency]) -> Result<String, String> {
    let mut seen = BTreeSet::new();
    for dependency in dependencies {
        valid_source_id(&dependency.source_id)?;
        if !seen.insert((
            dependency.source_id.clone(),
            dependency.major,
            dependency.version,
        )) {
            return Err("动作库依赖重复声明".into());
        }
    }
    let encoded = serde_json::to_vec(dependencies).map_err(|_| "无法编码依赖".to_owned())?;
    Ok(digest(&encoded))
}

fn digest(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut hash = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        write!(&mut hash, "{byte:02x}").expect("string");
    }
    hash
}

fn valid_source_id(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 64
        || value.starts_with('.')
        || value.ends_with('.')
        || !value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(byte, b'-' | b'_' | b'.')
        })
    {
        return Err("动作来源 ID 不合法".into());
    }
    Ok(())
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("目录无效")?;
    fs::create_dir_all(parent).map_err(|_| "无法创建目录".to_owned())?;
    let mut temp = NamedTempFile::new_in(parent).map_err(|_| "无法创建临时文件".to_owned())?;
    temp.write_all(bytes)
        .map_err(|_| "无法写入临时文件".to_owned())?;
    temp.as_file()
        .sync_all()
        .map_err(|_| "无法同步临时文件".to_owned())?;
    temp.persist(path)
        .map_err(|_| "无法切换目录指针".to_owned())?;
    Ok(())
}

fn format_diagnostics(diagnostics: Vec<actions::Diagnostic>) -> String {
    diagnostics
        .into_iter()
        .map(|item| format!("{} {} {}", item.code, item.path, item.message))
        .collect::<Vec<_>>()
        .join("; ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn indexes_filters_and_rolls_back_without_media_reads() {
        let bytes = include_bytes!("../../../schemas/ai-fairy-actions-v1.sample.json");
        let mut catalog = ActionCatalog::new();
        let first = catalog.publish("builtin", bytes, vec![], Some(0)).unwrap();
        assert_eq!(first.entries.len(), 7);
        assert_eq!(
            catalog
                .query(CatalogFilter {
                    tag: Some("双宠".into()),
                    ..Default::default()
                })
                .entries
                .len(),
            2
        );
        let second = catalog.publish("builtin", bytes, vec![], Some(1)).unwrap();
        assert_eq!(second.revision, 1);
        assert_eq!(catalog.published_revision("builtin"), Some(1));
        catalog.rollback("builtin", 1).unwrap();
        assert_eq!(catalog.published_revision("builtin"), Some(1));
    }

    #[test]
    fn keeps_same_action_from_different_sources() {
        let bytes = include_bytes!("../../../schemas/ai-fairy-actions-v1.sample.json");
        let mut catalog = ActionCatalog::new();
        catalog.publish("builtin", bytes, vec![], Some(0)).unwrap();
        catalog
            .publish("community", bytes, vec![], Some(0))
            .unwrap();
        let result = catalog.query(CatalogFilter {
            action_id: Some("picnic:bite".into()),
            ..Default::default()
        });
        assert_eq!(result.entries.len(), 2);
        assert_ne!(result.entries[0].key, result.entries[1].key);
    }

    #[test]
    fn writes_pointer_and_snapshot_atomically() {
        let dir = tempdir().unwrap();
        let disk = CatalogDisk::new(dir.path().to_owned());
        let bytes = include_bytes!("../../../schemas/ai-fairy-actions-v1.sample.json");
        let pointer = disk.publish("builtin", bytes, 1).unwrap();
        assert_eq!(disk.read(&pointer).unwrap(), bytes);
        assert!(dir.path().join("snapshots/builtin/1.json").is_file());
        assert_eq!(
            serde_json::from_slice::<BTreeMap<String, u64>>(
                &disk.read(&dir.path().join(CATALOG_FILE)).unwrap()
            )
            .unwrap()["builtin"],
            1
        );
    }

    #[test]
    fn immutable_snapshots_and_single_commit_point() {
        let dir = tempdir().unwrap();
        let disk = CatalogDisk::new(dir.path().to_owned());
        for key in ["..", ".", "a.", "../b"] {
            assert!(disk.publish(key, b"x", 1).is_err());
        }
        let first = disk.publish("test", b"first", 1).unwrap();
        assert!(disk.publish("test", b"second", 1).is_err());
        assert_eq!(disk.read(&first).unwrap(), b"first");
        let second = disk.publish("test", b"second", 2).unwrap();
        assert_ne!(first, second);
        assert_eq!(disk.read(&first).unwrap(), b"first");
        assert_eq!(disk.read(&second).unwrap(), b"second");
    }

    #[test]
    fn rejects_duplicate_dependencies_before_publish() {
        let bytes = include_bytes!("../../../schemas/ai-fairy-actions-v1.sample.json");
        let dependency = Dependency {
            source_id: "builtin".into(),
            major: 1,
            version: 1,
            content_sha256: "hash".into(),
        };
        let mut catalog = ActionCatalog::new();
        let error = catalog
            .publish(
                "community",
                bytes,
                vec![dependency.clone(), dependency],
                Some(0),
            )
            .unwrap_err();
        assert!(error.contains("依赖重复"));
    }
}
