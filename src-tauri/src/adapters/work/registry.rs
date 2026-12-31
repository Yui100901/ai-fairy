use super::{source::Current, Result, Source, Target};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
};

#[derive(serde::Serialize)]
pub(crate) struct Opened {
    pub code: String,
    pub lease: String,
}

pub(super) struct Owner {
    pub source: Arc<Source>,
    valid: AtomicBool,
}

impl Owner {
    pub fn valid(&self) -> bool {
        self.valid.load(Ordering::Acquire) && self.source.live()
    }
}

#[derive(Default)]
struct Registry {
    owners: HashMap<String, Arc<Owner>>,
    page: u64,
    pending: usize,
    shutdown: bool,
}

impl Registry {
    fn retire(&mut self) -> HashMap<String, Arc<Owner>> {
        self.page = self.page.wrapping_add(1);
        for owner in self.owners.values() {
            owner.valid.store(false, Ordering::Release);
            owner.source.invalidate();
        }
        std::mem::take(&mut self.owners)
    }

    fn shared(&self, target: &Target) -> Option<Arc<Source>> {
        self.owners
            .values()
            .find(|o| o.valid() && &o.source.target == target)
            .map(|o| o.source.clone())
    }

    fn insert(&mut self, lease: String, source: Arc<Source>) -> Opened {
        let code = source.code.clone();
        self.owners.insert(
            lease.clone(),
            Arc::new(Owner {
                source,
                valid: AtomicBool::new(true),
            }),
        );
        Opened { code, lease }
    }
}

#[derive(Clone, Default)]
pub(crate) struct Work(Arc<Mutex<Registry>>, Arc<Condvar>);

// Opening candidates and background cleanup occupy the same bounded slots as
// live leases. Exit must also wait for a page retirement already in progress.
struct Pending {
    work: Work,
    count: usize,
}
impl Drop for Pending {
    fn drop(&mut self) {
        self.work
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending -= self.count;
        self.work.1.notify_all();
    }
}

fn dispose(owners: HashMap<String, Arc<Owner>>) {
    for owner in owners.values() {
        owner.source.revoke();
    }
    for owner in owners.values() {
        owner.source.close();
    }
}

impl Work {
    pub(super) fn page(&self) -> Result<u64> {
        let state = self.0.lock().map_err(|_| "closed")?;
        if state.shutdown {
            return Err("closed");
        }
        Ok(state.page)
    }

    #[cfg(test)]
    pub(super) fn open(&self, target: Target, current: Current) -> Result<Opened> {
        self.open_at(self.page()?, target, current)
    }

    pub(super) fn open_at(&self, page: u64, target: Target, current: Current) -> Result<Opened> {
        if !current() {
            return Err("stale");
        }
        let mut token = [0_u8; 16];
        getrandom::fill(&mut token).map_err(|_| "unavailable")?;
        let lease = u128::from_be_bytes(token).to_string();
        {
            let mut state = self.0.lock().map_err(|_| "closed")?;
            if state.shutdown {
                return Err("closed");
            }
            if page != state.page {
                return Err("stale");
            }
            if state.owners.len() + state.pending >= 8 || state.owners.contains_key(&lease) {
                return Err("busy");
            }
            if let Some(shared) = state.shared(&target) {
                return Ok(state.insert(lease, shared));
            }
            state.pending += 1;
        }
        let _opening = Pending {
            work: self.clone(),
            count: 1,
        };
        let candidate = Source::new(target.clone(), current.clone()).map(Arc::new);
        let valid = current();
        // The candidate drops only after the registry guard. Concurrent opens
        // of one target converge on the same directory, worker and board.
        let mut state = self.0.lock().map_err(|_| "closed")?;
        if state.shutdown || state.page != page || !valid {
            return Err("stale");
        }
        let source = match state.shared(&target) {
            Some(shared) => shared,
            None => candidate?,
        };
        Ok(state.insert(lease, source))
    }

    pub(super) fn get(&self, lease: &str) -> Result<Arc<Owner>> {
        self.0
            .lock()
            .map_err(|_| "closed")?
            .owners
            .get(lease)
            .filter(|o| o.valid())
            .cloned()
            .ok_or("closed")
    }

    pub(super) fn sources(&self, pet: &str) -> Vec<Arc<Owner>> {
        self.0
            .lock()
            .map(|state| {
                state
                    .owners
                    .values()
                    .filter(|o| o.source.target.pet_id == pet)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(super) fn close(&self, lease: &str) -> Result<()> {
        let (owner, last) = {
            let mut state = self.0.lock().map_err(|_| "closed")?;
            let Some(owner) = state.owners.remove(lease) else {
                return Ok(());
            };
            owner.valid.store(false, Ordering::Release);
            let last = !state
                .owners
                .values()
                .any(|o| Arc::ptr_eq(&o.source, &owner.source));
            if last {
                owner.source.invalidate();
            }
            state.pending += 1;
            (owner, last)
        };
        let _closing = Pending {
            work: self.clone(),
            count: 1,
        };
        owner.source.unwatch(lease, None);
        if last {
            owner.source.close();
        }
        Ok(())
    }

    // Navigation can discard the page before any promise or IPC callback
    // runs. Fence pending opens synchronously, but do not join on the UI thread.
    pub(crate) fn retire_page(&self) {
        let owners = {
            let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
            let owners = state.retire();
            if owners.is_empty() {
                return;
            }
            state.pending += owners.len();
            owners
        };
        let guard = Pending {
            work: self.clone(),
            count: owners.len(),
        };
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            dispose(owners);
        });
    }

    pub(crate) fn shutdown(&self) {
        let owners = {
            let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
            state.shutdown = true;
            state.retire()
        };
        dispose(owners);
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        while state.pending != 0 {
            state = self.1.wait(state).unwrap_or_else(|e| e.into_inner());
        }
    }
}

#[cfg(test)]
impl Work {
    // Same read-side critical section as get(), with independent timing of
    // acquisition and lookup. No sample counters in the shipping registry.
    pub(super) fn measure_lookup(&self, lease: &str) -> (u128, u128) {
        let start = std::time::Instant::now();
        let state = self.0.lock().unwrap();
        let held = std::time::Instant::now();
        let owner = state.owners.get(lease).filter(|o| o.valid()).cloned();
        drop(state);
        let spent = held.elapsed();
        assert!(owner.is_some());
        (held.duration_since(start).as_nanos(), spent.as_nanos())
    }
}
