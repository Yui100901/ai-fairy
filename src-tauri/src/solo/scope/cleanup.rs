//! A pending request is only a prompt. It cannot authorize a deletion.
//! Resolve all targets from the freshly verified, exclusively locked release.
use super::*;

pub(super) const REQUEST: &str = "cleanup-request";
const PRIVATE: &str = "private";
// If a file was still locked when recursive deletion failed, resume without
// needing the now partially removed database or registration information.
const RETIRED: &str = ".retired-private";
const ROOTS: [&str; 5] = [PRIVATE, RETIRED, "cache", "logs", "webview"];

pub trait Cleanup {
    fn prepare(&mut self, _dir: &Path, _present: bool) -> Result<(), Problem> {
        Ok(())
    }
    fn unregister(&mut self, identifier: &str) -> Result<(), Problem>;
    fn forget(&mut self, domain: Domain, slot: &str) -> Result<(), Problem>;
}

// Reject redirects before touching even the first service. Do not recurse
// through aliases, Windows junctions or special files in a profile.
fn check_tree(path: &Path) -> Result<bool, Problem> {
    if !valid(path, true)? {
        return Ok(false);
    }
    let mut stack = vec![path.to_owned()];
    while let Some(dir) = stack.pop() {
        for item in fs::read_dir(dir).map_err(|_| storage())? {
            let entry = item.map_err(|_| storage())?;
            let directory = entry.file_type().map_err(|_| storage())?.is_dir();
            let path = entry.path();
            if !valid(&path, directory)? {
                return Err(storage());
            }
            if directory {
                stack.push(path);
            }
        }
    }
    Ok(true)
}

fn remove(path: &Path) -> Result<(), Problem> {
    if !valid(path, true)? {
        return Ok(());
    }
    // WebView2 children can release handles just after their owner exits.
    // Retry only local filesystem operations. Never rerun a service here.
    for attempt in 0..=5 {
        match fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(_) if attempt < 5 && cfg!(windows) => {
                std::thread::sleep(std::time::Duration::from_millis(200));
                if !check_tree(path)? {
                    return Ok(());
                }
            }
            Err(_) => return Err(storage()),
        }
    }
    Err(storage())
}

impl Instance {
    fn check_identity(&self, confirmed: &str) -> Result<(), Problem> {
        if self.scope.key() != confirmed || !valid(&self.root, true)? {
            return Err(problem("confirmation", "$.scope"));
        }
        Ok(())
    }

    pub fn cleanup_requested(&self) -> Result<bool, Problem> {
        self.check_identity(self.scope.key())?;
        match read(&self.root.join(REQUEST))? {
            None => Ok(false),
            Some(key) if key == self.scope.key().as_bytes() => Ok(true),
            Some(_) => Err(problem("confirmation", "$.scope")),
        }
    }

    pub fn request_cleanup(&self, confirmed: &str) -> Result<(), Problem> {
        self.check_identity(confirmed)?;
        if !self.cleanup_requested()? {
            staged(&self.root, confirmed.as_bytes())?
                .persist_noclobber(self.root.join(REQUEST))
                .map_err(|_| storage())?;
        }
        Ok(())
    }

    pub fn cancel_cleanup(&self) -> Result<(), Problem> {
        if self.cleanup_requested()? {
            fs::remove_file(self.root.join(REQUEST)).map_err(|_| storage())?;
        }
        Ok(())
    }

    /// Called after a native confirmation, before reopening services or views.
    pub fn purge(&self, confirmed: &str, services: &mut impl Cleanup) -> Result<(), Problem> {
        self.check_identity(confirmed)?;
        for name in ROOTS {
            check_tree(&self.root.join(name))?;
        }
        let private = self.root.join(PRIVATE);
        let retired = self.root.join(RETIRED);
        // Login registration belongs to the release, even if a user moved
        // its private directory before reopening the confirmation window.
        services.prepare(&private, valid(&private, true)?)?;
        services.unregister(&self.scope.identifier())?;
        for domain in [Domain::Chat, Domain::Tts, Domain::Memory] {
            services.forget(domain, &self.scope.credential(domain))?;
        }
        // Until every external operation succeeds, keep all local references
        // available for retry. A failed cleanup can never delete preferences.
        for name in ["webview", "cache", "logs", RETIRED] {
            remove(&self.root.join(name))?;
        }
        if valid(&private, true)? {
            fs::rename(private, &retired).map_err(|_| storage())?;
            remove(&retired)?;
        }
        self.cancel_cleanup()
    }
}
