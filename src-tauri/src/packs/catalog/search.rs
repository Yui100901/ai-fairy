//! An index belongs to exactly one compiled catalog. A reader receives a
//! detached result, so replacement never changes an ongoing rehearsal.
use super::*;

#[derive(Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Term {
    Source(String),
    Action(String),
    Entry(String),
    Tag(String),
    Event(String),
    Slots(u8),
}

impl CatalogEntry {
    fn terms(&self) -> impl Iterator<Item = Term> + '_ {
        [
            Term::Source(self.source.source_id.clone()),
            Term::Action(self.action_id.clone()),
            Term::Slots(self.slots),
        ]
        .into_iter()
        .chain(self.entries.iter().cloned().map(Term::Entry))
        .chain(self.tags.iter().cloned().map(Term::Tag))
        .chain(self.event.iter().cloned().map(Term::Event))
    }
}

type Posting = (String, usize);
#[derive(Default, Debug)]
pub(super) struct SearchIndex(BTreeMap<Term, BTreeSet<Posting>>);

impl ActionCatalog {
    pub(super) fn install(&mut self, snapshot: CatalogSnapshot) {
        let id = &snapshot.source.source_id;
        if let Some(previous) = self.published.get(id) {
            for (i, entry) in previous.entries.iter().enumerate() {
                let key = (id.clone(), i);
                for term in entry.terms() {
                    if let Some(set) = self.index.0.get_mut(&term) {
                        set.remove(&key);
                        if set.is_empty() {
                            self.index.0.remove(&term);
                        }
                    }
                }
            }
        }
        for (i, entry) in snapshot.entries.iter().enumerate() {
            for term in entry.terms() {
                self.index
                    .0
                    .entry(term)
                    .or_default()
                    .insert((id.clone(), i));
            }
        }
        self.published.insert(id.clone(), snapshot);
    }

    fn matching(&self, filter: CatalogFilter) -> Vec<CatalogEntry> {
        let terms = [
            filter.source_id.map(Term::Source),
            filter.action_id.map(Term::Action),
            filter.entry.map(Term::Entry),
            filter.tag.map(Term::Tag),
            filter.event.map(Term::Event),
            filter.slots.map(Term::Slots),
        ];
        let mut lists = Vec::new();
        for term in terms.into_iter().flatten() {
            let Some(list) = self.index.0.get(&term) else {
                return Vec::new();
            };
            lists.push(list);
        }
        lists.sort_unstable_by_key(|list| list.len());
        let Some((first, rest)) = lists.split_first() else {
            return self
                .published
                .values()
                .flat_map(|s| s.entries.iter().cloned())
                .collect();
        };
        first
            .iter()
            .filter(|hit| rest.iter().all(|list| list.contains(*hit)))
            .map(|(source, position)| self.published[source].entries[*position].clone())
            .collect()
    }

    pub(crate) fn query(&self, filter: CatalogFilter) -> CatalogQuery {
        let mut entries = self.matching(filter);
        entries.sort_unstable_by(|l, r| l.key.cmp(&r.key));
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
}

/// Never trust cached metadata as a source. A damaged or misplaced value
/// simply forces the same metadata to be rebuilt from the validated library.
#[derive(Debug, Clone)]
pub(super) struct Cached {
    pub entries: Vec<CatalogEntry>,
    pub checksum: String,
}
impl Cached {
    fn checksum(key: &str, entries: &[CatalogEntry]) -> Result<String, String> {
        let bytes = serde_json::to_vec(&(key, entries)).map_err(|_| "无法编码动作索引")?;
        Ok(digest(&bytes))
    }
}

impl ActionCatalog {
    pub(super) fn cached_entries(
        &mut self,
        key: String,
        source: &SourceRef,
        library: &Library,
    ) -> Result<Vec<CatalogEntry>, String> {
        if let Some(cache) = self.compiled.get(&key) {
            if cache.checksum == Cached::checksum(&key, &cache.entries)? {
                return Ok(cache.entries.clone());
            }
        }
        let result = entries(source, library);
        let checksum = Cached::checksum(&key, &result)?;
        self.compiled.insert(
            key,
            std::sync::Arc::new(Cached {
                entries: result.clone(),
                checksum,
            }),
        );
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn damaged_cache_is_rebuilt_and_old_postings_are_removed() {
        let raw = include_bytes!("../../../../schemas/ai-fairy-actions-v1.sample.json");
        let mut catalog = ActionCatalog::new();
        let initial = catalog.publish("tea", raw, vec![], Some(0)).unwrap();
        let cached = std::sync::Arc::make_mut(catalog.compiled.values_mut().next().unwrap());
        cached.entries.clear();
        let rebuilt = catalog.publish("tea", raw, vec![], Some(1)).unwrap();
        assert_eq!(rebuilt, initial);
        let mut draft = actions::validate_json(std::str::from_utf8(raw).unwrap()).unwrap();
        let bite = draft
            .atoms
            .iter_mut()
            .find(|a| a.id == "picnic:bite")
            .unwrap();
        bite.tags = vec!["新口味".into()];
        draft.revision = 2;
        catalog
            .publish("tea", &serde_json::to_vec(&draft).unwrap(), vec![], Some(1))
            .unwrap();
        let by_tag = |source: &str, slots| CatalogFilter {
            source_id: Some(source.into()),
            action_id: Some("picnic:bite".into()),
            entry: Some("demo".into()),
            tag: Some("新口味".into()),
            slots: Some(slots),
            event: None,
        };
        assert_eq!(catalog.query(by_tag("tea", 1)).entries.len(), 1);
        assert!(catalog.query(by_tag("tea", 2)).entries.is_empty());
        assert!(catalog.query(by_tag("other", 1)).entries.is_empty());
        catalog.rollback("tea", 1).unwrap();
        assert!(catalog.query(by_tag("tea", 1)).entries.is_empty());
        assert_eq!(catalog.query(CatalogFilter::default()), initial);
    }
}
