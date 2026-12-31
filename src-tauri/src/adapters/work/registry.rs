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
    opening: usize,
    shutdown: bool,
}

impl Registry {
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

#[derive(Default)]
pub(crate) struct Work(Mutex<Registry>, Condvar);

// Covers directory creation through disposal of any unused candidate.
// Shutdown waits without holding the registry while a worker is joining.
struct Opening<'a>(&'a Mutex<Registry>, &'a Condvar);
impl Drop for Opening<'_> {
    fn drop(&mut self) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).opening -= 1;
        self.1.notify_all();
    }
}

impl Work {
    pub(super) fn open(&self, target: Target, current: Current) -> Result<Opened> {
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
            if state.owners.len() + state.opening >= 8 || state.owners.contains_key(&lease) {
                return Err("busy");
            }
            if let Some(shared) = state.shared(&target) {
                return Ok(state.insert(lease, shared));
            }
            state.opening += 1;
        }
        let _opening = Opening(&self.0, &self.1);
        let candidate = Source::new(target.clone(), current.clone()).map(Arc::new);
        let valid = current();
        // The candidate drops only after the registry guard. Concurrent opens
        // of one target converge on the same directory, worker and board.
        let mut state = self.0.lock().map_err(|_| "closed")?;
        if state.shutdown || !valid {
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
            (owner, last)
        };
        owner.source.unwatch(lease, None);
        if last {
            owner.source.close();
        }
        Ok(())
    }

    pub(crate) fn shutdown(&self) {
        let owners = {
            let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
            state.shutdown = true;
            for owner in state.owners.values() {
                owner.source.invalidate();
            }
            std::mem::take(&mut state.owners)
        };
        for owner in owners.values() {
            owner.valid.store(false, Ordering::Release);
            owner.source.revoke();
        }
        for owner in owners.values() {
            owner.source.close();
        }
        let mut state = self.0.lock().unwrap_or_else(|e| e.into_inner());
        while state.opening != 0 {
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
