//! The only durable identity for a single-pet process. Resolve this before
//! initializing a webview, opening preferences or contacting a credential store.
use super::{problem, Manifest, Problem};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;

const PREFS: &str = "preferences.json";
const BACKUP: &str = "preferences.previous.json";
const LIMIT: u64 = 64 * 1024;
const VERSION: u32 = 1;

pub fn new_release() -> Result<String, Problem> {
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|_| problem("entropy", "$.release"))?;
    Ok(format!("{:032x}", u128::from_le_bytes(random)))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Scope {
    key: String,
    builtin: String,
    name: String,
    scale_bits: u64,
}

impl Scope {
    /// The digest covers the edition, release, public fields and file table.
    /// A reused release ID alone can never grant access to an existing profile.
    pub fn verified(manifest: &Manifest, bytes: &[u8]) -> Result<Self, Problem> {
        let receipt = manifest.verify(bytes)?;
        Ok(Self {
            key: receipt.manifest_digest,
            builtin: manifest.pet.builtin.clone(),
            name: manifest.pet.name.clone(),
            scale_bits: manifest.pet.scale.to_bits(),
        })
    }
    pub fn key(&self) -> &str {
        &self.key
    }
    pub fn identifier(&self) -> String {
        format!("com.yui100901.ai-fairy.solo.s{}", self.key)
    }
    pub fn credential(&self, domain: Domain) -> String {
        format!("solo-{}-{}", self.key, domain.name())
    }
    pub fn pet(&self) -> (&str, &str) {
        (&self.builtin, &self.name)
    }
    pub fn defaults(&self) -> Preferences {
        Preferences {
            version: VERSION,
            scale: f64::from_bits(self.scale_bits),
            position: None,
            muted: false,
            topmost: true,
            through: false,
        }
    }
}

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum Domain {
    Chat,
    Tts,
    Memory,
}
impl Domain {
    pub fn name(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Tts => "tts",
            Self::Memory => "memory",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Preferences {
    pub version: u32,
    pub scale: f64,
    pub position: Option<[i32; 2]>,
    pub muted: bool,
    pub topmost: bool,
    pub through: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Fresh,
    Ready,
    Damaged { backup: bool },
    Future,
    ReadOnly,
}

#[derive(Debug, Copy, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Restore {
    Defaults,
    Backup,
}

fn storage() -> Problem {
    problem("storage", "$.preferences")
}

fn valid(path: &Path, dir: bool) -> Result<bool, Problem> {
    let m = match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(storage()),
        Ok(m) => m,
    };
    if m.is_symlink() || (dir && !m.is_dir()) || (!dir && !m.is_file()) {
        return Err(storage());
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if m.file_attributes() & 0x400 != 0 {
            return Err(storage());
        }
    }
    Ok(true)
}

fn directory(path: &Path) -> Result<(), Problem> {
    if !valid(path, true)? {
        match fs::create_dir(path) {
            Ok(()) => (),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
            Err(_) => return Err(storage()),
        }
    }
    if !valid(path, true)? {
        return Err(storage());
    }
    Ok(())
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, Problem> {
    if !valid(path, false)? {
        return Ok(None);
    }
    let mut data = vec![];
    File::open(path)
        .and_then(|f| f.take(LIMIT + 1).read_to_end(&mut data))
        .map_err(|_| storage())?;
    if data.len() as u64 > LIMIT {
        return Err(storage());
    }
    Ok(Some(data))
}

fn decode(data: &[u8]) -> Result<Preferences, Status> {
    #[derive(Deserialize)]
    struct Header {
        version: u64,
    }
    let Ok(header) = serde_json::from_slice::<Header>(data) else {
        return Err(Status::Damaged { backup: false });
    };
    if header.version > u64::from(VERSION) {
        return Err(Status::Future);
    }
    let Ok(p) = serde_json::from_slice::<Preferences>(data) else {
        return Err(Status::Damaged { backup: false });
    };
    if p.version != VERSION
        || (!(0.75..=1.5).contains(&p.scale)
            && (!(0.5..=5.0).contains(&p.scale) || (p.scale * 20.).round() / 20. != p.scale))
        || p.position
            .is_some_and(|xy| xy.iter().any(|n| n.unsigned_abs() > 1_000_000))
    {
        return Err(Status::Damaged { backup: false });
    }
    Ok(p)
}

fn staged(root: &Path, bytes: &[u8]) -> Result<NamedTempFile, Problem> {
    let mut f = NamedTempFile::new_in(root).map_err(|_| storage())?;
    f.write_all(bytes)
        .and_then(|_| f.as_file().sync_all())
        .map_err(|_| storage())?;
    Ok(f)
}

/// Advisory locks are per OS user and content scope. A stale lock file does
/// not imply a live owner. Only an empty activation marker crosses processes.
pub enum Launch {
    Owner(Box<Instance>),
    Activate,
}
pub struct Instance {
    lock: File,
    scope: Scope,
    root: PathBuf,
    prefs: Preferences,
    status: Status,
    original: Option<Vec<u8>>,
}

impl Drop for Instance {
    fn drop(&mut self) {
        let _ = self.lock.unlock();
    }
}

impl Instance {
    /// base is a host-owned per-user data directory, never the executable's parent.
    pub fn acquire(scope: Scope, base: &Path) -> Result<Launch, Problem> {
        let root = base.join(scope.identifier());
        fs::create_dir_all(base).map_err(|_| storage())?;
        directory(&root)?;
        let path = root.join("owner.lock");
        valid(&path, false)?;
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)
            .map_err(|_| storage())?;
        match file.try_lock() {
            Ok(()) => (),
            Err(fs::TryLockError::WouldBlock) => {
                match File::create_new(root.join("activate")) {
                    Ok(_) => (),
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
                    Err(_) => return Err(storage()),
                }
                return Ok(Launch::Activate);
            }
            Err(_) => return Err(storage()),
        }
        let mut instance = Self {
            lock: file,
            root,
            prefs: scope.defaults(),
            scope,
            status: Status::Fresh,
            original: None,
        };
        instance.load();
        Ok(Launch::Owner(Box::new(instance)))
    }

    pub fn take_activation(&self) -> bool {
        let file = self.root.join("activate");
        valid(&file, false) == Ok(true) && fs::remove_file(file).is_ok()
    }
    pub fn scope(&self) -> &Scope {
        &self.scope
    }
    pub fn preferences(&self) -> &Preferences {
        &self.prefs
    }
    pub fn status(&self) -> &Status {
        &self.status
    }
    pub fn private_dir(&self) -> Result<PathBuf, Problem> {
        self.subdir("private")
    }
    pub fn cache_dir(&self) -> Result<PathBuf, Problem> {
        self.subdir("cache")
    }
    pub fn webview_dir(&self) -> Result<PathBuf, Problem> {
        self.subdir("webview")
    }
    pub fn log_dir(&self) -> Result<PathBuf, Problem> {
        self.subdir("logs")
    }

    fn subdir(&self, name: &str) -> Result<PathBuf, Problem> {
        let dir = self.root.join(name);
        directory(&dir)?;
        Ok(dir)
    }
    fn load(&mut self) {
        let primary = read(&self.root.join(PREFS));
        let backup = read(&self.root.join(BACKUP));
        let (Ok(original), Ok(previous)) = (primary, backup) else {
            self.status = Status::ReadOnly;
            return;
        };
        let backup = previous.as_deref().map(decode);
        if matches!(backup, Some(Err(Status::Future))) {
            self.status = Status::Future;
            return;
        }
        self.original = original;
        self.status = match self.original.as_deref().map(decode) {
            Some(Ok(p)) => {
                self.prefs = p;
                Status::Ready
            }
            Some(Err(Status::Future)) => Status::Future,
            None if backup.is_none() => Status::Fresh,
            _ => Status::Damaged {
                backup: matches!(backup, Some(Ok(_))),
            },
        };
        if self.status != Status::Future && self.read_only() {
            self.status = Status::ReadOnly;
        }
    }

    fn read_only(&self) -> bool {
        [PREFS, BACKUP].iter().any(|name| {
            self.root
                .join(name)
                .symlink_metadata()
                .is_ok_and(|m| m.permissions().readonly())
        })
    }

    fn replace(&mut self, next: Preferences, recovery: bool) -> Result<(), Problem> {
        if self.read_only()
            || (!matches!(self.status, Status::Fresh | Status::Ready)
                && !(recovery && matches!(self.status, Status::Damaged { .. })))
        {
            return Err(problem("read-only", "$.preferences"));
        }
        let data = serde_json::to_vec(&next).map_err(|_| storage())?;
        decode(&data).map_err(|_| problem("invalid", "$.preferences"))?;
        let primary = self.root.join(PREFS);
        if read(&primary)? != self.original {
            return Err(problem("stale", "$.preferences"));
        }
        let out = staged(&self.root, &data)?;
        if let Some(old) = &self.original {
            let backup = self.root.join(BACKUP);
            if decode(old).is_ok() {
                valid(&backup, false)?;
                staged(&self.root, old)?
                    .persist(backup)
                    .map_err(|_| storage())?;
            } else {
                let damaged = self.root.join(format!("damaged-{}.json", new_release()?));
                staged(&self.root, old)?
                    .persist_noclobber(damaged)
                    .map_err(|_| storage())?;
            }
        }
        out.persist(primary).map_err(|_| storage())?;
        self.status = Status::Ready;
        self.original = Some(data);
        self.prefs = next;
        Ok(())
    }

    pub fn save(&mut self, next: Preferences) -> Result<(), Problem> {
        self.replace(next, false)
    }
    pub fn restore(&mut self, source: Restore) -> Result<(), Problem> {
        let next = match source {
            Restore::Defaults => self.scope.defaults(),
            Restore::Backup => {
                let data = read(&self.root.join(BACKUP))?.ok_or_else(storage)?;
                decode(&data).map_err(|_| storage())?
            }
        };
        self.replace(next, true)
    }

    /// Called after services have been stopped. Clear exactly the named
    /// release, never an arbitrary id, account slot or path from the webview.
    pub fn purge(&self, confirmed: &str, services: &mut impl Cleanup) -> Result<(), Problem> {
        if self.scope.key() != confirmed {
            return Err(problem("confirmation", "$.scope"));
        }
        services.unregister(&self.scope.identifier())?;
        for domain in [Domain::Chat, Domain::Tts, Domain::Memory] {
            services.forget(domain, &self.scope.credential(domain))?;
        }
        for name in ["private", "cache", "logs", "webview"] {
            let path = self.root.join(name);
            if valid(&path, true)? {
                fs::remove_dir_all(path).map_err(|_| storage())?;
            }
        }
        Ok(())
    }
}
pub trait Cleanup {
    fn unregister(&mut self, identifier: &str) -> Result<(), Problem>;
    fn forget(&mut self, domain: Domain, slot: &str) -> Result<(), Problem>;
}

#[cfg(test)]
mod tests;
