//! Resolve only opaque account references from this authenticated release.
//! No OS credential values, account listings, dynamic roots or UI paths.
use super::*;
use crate::credentials;
use ai_fairy::solo::{
    scope::{Cleanup, Domain, Scope},
    Problem,
};
use std::path::Path;

const ACCOUNT: &str = "无法核对本只资料的凭据引用。请检查本机档案及版本。";
const LOCKED: &str = "系统凭据未全部清除。请解锁系统保管并重试。";
const LOGIN: &str = "无法撤销本只的登录启动项。请从完整程序重试。";
const FILES: &str = "本只资料未全部清除。请关闭占用文件的程序，检查目录和权限后重试。";

fn problem(code: &'static str) -> Problem {
    Problem {
        code,
        path: "$.scope".into(),
    }
}

// Decode the original service definitions, including a previous snapshot
// whose credential may already have been retired. Never touch session keys.
fn accounts(scope: &Scope, dir: &Path) -> Result<Vec<(Domain, String)>, Problem> {
    let invalid = || problem(ACCOUNT);
    let mut entries = Vec::new();
    for config in crate::core::storage::cleanup_configs(dir).map_err(|_| invalid())? {
        for service in &config.chat.services {
            if let Some(key) = service
                .credential
                .as_deref()
                .filter(|k| k.starts_with("system-"))
            {
                entries.push((Domain::Chat, chat::Keyring::cleanup_account(service, key)));
            }
        }
        for service in &config.tts.services {
            if let Some(key) = service
                .credential
                .as_deref()
                .filter(|k| k.starts_with("system-"))
            {
                entries.push((
                    Domain::Tts,
                    crate::tts::cleanup_account(service, key).ok_or_else(invalid)?,
                ));
            }
        }
    }
    if let Some(key) = Memory::cleanup_slot(dir).map_err(|_| invalid())? {
        entries.push((Domain::Memory, key));
    }
    // Empty markers also cover an interrupted save or an unsuccessful
    // retirement after the old service definition left the backup.
    for item in std::fs::read_dir(dir).map_err(|_| invalid())? {
        let item = item.map_err(|_| invalid())?;
        let name = item.file_name();
        let Some(name) = name.to_str().and_then(|s| s.strip_prefix("key-")) else {
            continue;
        };
        for domain in [Domain::Chat, Domain::Tts] {
            let prefix = format!("{}-", scope.credential(domain));
            if let Some(account) = name.strip_prefix(&prefix) {
                if account.len() != 43
                    || !account
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                {
                    return Err(invalid());
                }
                entries.push((domain, account.into()));
            }
        }
    }
    Ok(entries)
}

struct Recipient<'a, U, D> {
    scope: &'a Scope,
    private: Option<PathBuf>,
    entries: Vec<(Domain, String)>,
    unregister: U,
    delete: D,
}
impl<U, D> Cleanup for Recipient<'_, U, D>
where
    U: Fn(&Path, &str) -> bool,
    D: Fn(&str, &str) -> bool,
{
    fn prepare(&mut self, dir: &Path, present: bool) -> Result<(), Problem> {
        self.entries = if present {
            accounts(self.scope, dir)?
        } else {
            Vec::new()
        };
        self.private = Some(dir.to_owned());
        Ok(())
    }
    fn unregister(&mut self, identifier: &str) -> Result<(), Problem> {
        let dir = self.private.as_deref().ok_or_else(|| problem(LOGIN))?;
        if identifier != self.scope.identifier() || !(self.unregister)(dir, identifier) {
            return Err(problem(LOGIN));
        }
        Ok(())
    }

    fn forget(&mut self, domain: Domain, slot: &str) -> Result<(), Problem> {
        if slot != self.scope.credential(domain) {
            return Err(problem(ACCOUNT));
        }
        let mut seen = std::collections::BTreeSet::new();
        let partition = credentials::Partition::new(self.scope, domain);
        for (kind, key) in &self.entries {
            if *kind == domain
                && seen.insert(key)
                && !(self.delete)(domain.name(), &partition.account(key))
            {
                return Err(problem(LOCKED));
            }
        }
        Ok(())
    }
}

pub(super) fn purge(
    app: &AppHandle,
    manifest: &Manifest,
    instance: &Instance,
) -> Result<(), &'static str> {
    let scope = instance.scope();
    let mut recipient = Recipient {
        scope,
        private: None,
        entries: Vec::new(),
        unregister: |dir: &Path, id: &str| {
            crate::core::recipient_links::unregister(app, manifest, dir, id).is_ok()
        },
        delete: credentials::delete,
    };
    instance
        .purge(scope.key(), &mut recipient)
        .map_err(|e| match e.code {
            ACCOUNT | LOCKED | LOGIN => e.code,
            _ => FILES,
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_fairy::solo::scope::Launch;
    use std::{
        cell::{Cell, RefCell},
        fs,
    };

    #[test]
    fn login_must_be_revoked_even_if_private_files_were_moved() {
        let manifest =
            ai_fairy::solo::read(include_bytes!("../../../../docs/solo.sample.json")).unwrap();
        let scope = Scope::verified(&manifest, &[]).unwrap();
        let home = crate::test_paths::tempdir().unwrap();
        let Launch::Owner(owner) = Instance::acquire(scope.clone(), home.path()).unwrap() else {
            panic!()
        };
        let private = owner.private_dir().unwrap();
        owner.request_cleanup(scope.key()).unwrap();
        let moved = home.path().join("other");
        fs::rename(&private, &moved).unwrap();
        let attempts = Cell::new(0);
        let mut recipient = Recipient {
            scope: &scope,
            private: None,
            entries: Vec::new(),
            unregister: |path: &Path, id: &str| {
                assert_eq!(path, private);
                assert_eq!(id, scope.identifier());
                attempts.set(attempts.get() + 1);
                attempts.get() > 1
            },
            delete: |_: &str, _: &str| panic!("no credential references"),
        };
        assert_eq!(
            owner.purge(scope.key(), &mut recipient).unwrap_err().code,
            LOGIN
        );
        assert!(owner.cleanup_requested().unwrap());
        owner.purge(scope.key(), &mut recipient).unwrap();
        assert_eq!(attempts.get(), 2);
        assert!(moved.is_dir() && !private.exists());
        assert!(!owner.cleanup_requested().unwrap());
    }

    #[test]
    fn cleanup_resolves_only_own_accounts_and_retries_locked_store() {
        let manifest =
            ai_fairy::solo::read(include_bytes!("../../../../docs/solo.sample.json")).unwrap();
        let scope = Scope::verified(&manifest, &[]).unwrap();
        let home = crate::test_paths::tempdir().unwrap();
        let Launch::Owner(owner) = Instance::acquire(scope.clone(), home.path()).unwrap() else {
            panic!()
        };
        let dir = owner.private_dir().unwrap();
        let chat = format!("{}-{}", scope.credential(Domain::Chat), "A".repeat(43));
        let tts = format!("{}-{}", scope.credential(Domain::Tts), "B".repeat(43));
        for slot in [&chat, &tts] {
            fs::write(dir.join(format!("key-{slot}")), []).unwrap();
        }
        fs::write(dir.join("key-solo-other-chat-foreign"), []).unwrap();
        let slot = "c".repeat(32);
        let db = rusqlite::Connection::open(dir.join("chat.sqlite3")).unwrap();
        db.execute_batch(
            "PRAGMA user_version=2;
            CREATE TABLE vault (slot INTEGER, key_id TEXT, ready INTEGER);
            CREATE TABLE owners (pet_id TEXT);",
        )
        .unwrap();
        db.execute("INSERT INTO vault VALUES(1,?1,0)", [&slot])
            .unwrap();
        drop(db);
        let locked = Cell::new(true);
        let removed = RefCell::new(Vec::new());
        let mut recipient = Recipient {
            scope: &scope,
            private: None,
            entries: Vec::new(),
            unregister: |path: &Path, id: &str| path == dir && id == scope.identifier(),
            delete: |domain: &str, id: &str| {
                removed
                    .borrow_mut()
                    .push((domain.to_owned(), id.to_owned()));
                domain != "tts" || !locked.get()
            },
        };
        owner.request_cleanup(scope.key()).unwrap();
        assert_eq!(
            owner.purge(scope.key(), &mut recipient).unwrap_err().code,
            LOCKED
        );
        assert!(owner.cleanup_requested().unwrap() && dir.exists());
        locked.set(false);
        removed.borrow_mut().clear();
        owner.purge(scope.key(), &mut recipient).unwrap();
        assert!(!owner.cleanup_requested().unwrap() && !dir.exists());
        assert_eq!(
            *removed.borrow(),
            vec![
                ("chat".to_owned(), chat),
                ("tts".to_owned(), tts),
                (
                    "memory".to_owned(),
                    format!("{}-{slot}", scope.credential(Domain::Memory))
                ),
            ]
        );
    }
}
