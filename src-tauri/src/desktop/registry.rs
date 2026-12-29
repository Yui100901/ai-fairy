//! The native registry is the sole authority for a floating window. Labels
//! identify one opening, not one pet, and are never recycled in this process.
use crate::core::PetId;
use std::{collections::BTreeMap, sync::Mutex};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Pet {
    pub id: PetId,
    pub label: String,
}

#[derive(Default)]
struct Windows {
    serial: u64,
    active: BTreeMap<PetId, String>,
    // Cursor watchers look up an opening by label on every pointer tick.
    owners: BTreeMap<String, PetId>,
}

#[derive(Default)]
pub(super) struct Registry(Mutex<Windows>);

impl Registry {
    fn lock(&self) -> std::sync::MutexGuard<'_, Windows> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub fn all(&self) -> Vec<Pet> {
        self.lock()
            .active
            .iter()
            .map(|(&id, label)| Pet {
                id,
                label: label.clone(),
            })
            .collect()
    }

    pub fn reserve(&self, id: PetId) -> Result<Pet, String> {
        let mut windows = self.lock();
        if windows.active.contains_key(&id) {
            return Err("精灵窗口已登记".into());
        }
        windows.serial = windows
            .serial
            .checked_add(1)
            .ok_or("窗口编号已用尽，请重启")?;
        let label = format!("fairy-view-{}", windows.serial);
        windows.active.insert(id, label.clone());
        windows.owners.insert(label.clone(), id);
        Ok(Pet { id, label })
    }

    pub fn lookup(&self, id: PetId) -> Option<Pet> {
        self.lock().active.get(&id).map(|label| Pet {
            id,
            label: label.clone(),
        })
    }

    pub fn owner(&self, label: &str) -> Option<PetId> {
        self.lock().owners.get(label).copied()
    }

    pub fn remove(&self, label: &str) -> Option<PetId> {
        let mut windows = self.lock();
        let id = windows.owners.remove(label)?;
        windows.active.remove(&id);
        Some(id)
    }

    // The URL can disqualify a window, but can never supply its identity.
    pub fn verify(
        &self,
        label: &str,
        url: &tauri::Url,
        active: impl FnOnce(PetId) -> bool,
    ) -> Result<PetId, String> {
        let id = self.owner(label).ok_or("精灵窗口未登记")?;
        let mut query = url
            .query_pairs()
            .filter(|(k, _)| k == "pet")
            .map(|(_, value)| value);
        if query.next().as_deref() != Some(id.as_str()) || query.next().is_some() || !active(id) {
            return Err("精灵窗口已失效，请重新召唤".into());
        }
        Ok(id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn member(n: u32) -> PetId {
        PetId::parse(&format!("pet-{n:032x}")).unwrap()
    }

    #[test]
    fn a_window_can_only_represent_its_live_registered_owner() {
        let registry = Registry::default();
        let a = member(4);
        let b = member(5);
        let window = registry.reserve(a).unwrap();
        let peer = registry.reserve(b).unwrap();
        let url = |id: PetId| {
            tauri::Url::parse(&format!("tauri://localhost/?pet={}&compat=1", id.as_str())).unwrap()
        };
        assert_eq!(registry.verify(&window.label, &url(a), |_| true), Ok(a));
        assert!(registry.verify(&window.label, &url(a), |_| false).is_err());
        assert!(registry.verify(&window.label, &url(b), |_| true).is_err());
        let mut duplicate = url(a);
        duplicate.query_pairs_mut().append_pair("pet", b.as_str());
        assert!(registry
            .verify(&window.label, &duplicate, |_| true)
            .is_err());
        for forged in ["main", "pet-codex", a.as_str(), "fairy-view-0"] {
            assert!(registry.verify(forged, &url(a), |_| true).is_err());
        }
        assert!(registry.reserve(a).is_err());
        assert_eq!(registry.remove(&window.label), Some(a));
        let reopened = registry.reserve(a).unwrap();
        assert_ne!(window.label, reopened.label);
        assert!(registry.verify(&window.label, &url(a), |_| true).is_err());
        assert_eq!(registry.remove(&window.label), None);
        assert_eq!(registry.lookup(a), Some(reopened));
        assert_eq!(registry.lookup(b), Some(peer));
    }

    #[test]
    fn empty_registry_and_failed_creation_do_not_block_retry_or_reorder() {
        let registry = Registry::default();
        assert!(registry.all().is_empty());
        let mut ids: Vec<_> = (1..=5).map(member).collect();
        let first = registry.reserve(ids[3]).unwrap();
        let failed = registry.reserve(ids[4]).unwrap();
        registry.remove(&failed.label);
        let next = registry.reserve(ids[4]).unwrap();
        ids.reverse();
        assert_eq!(registry.owner(&first.label), Some(ids[1]));
        assert_eq!(registry.owner(&next.label), Some(ids[0]));
        assert!(registry.owner(&failed.label).is_none());
        for pet in registry.all() {
            registry.remove(&pet.label);
        }
        assert!(registry.all().is_empty());
    }
}
