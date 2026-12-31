use super::*;
use std::collections::BTreeSet;
use std::sync::{Arc, Barrier};

fn manifest() -> Manifest {
    super::super::read(include_bytes!("../../../../docs/solo.sample.json")).unwrap()
}
fn scope() -> Scope {
    Scope::verified(&manifest(), &[]).unwrap()
}
fn owner(dir: &Path, s: Scope) -> Box<Instance> {
    let Launch::Owner(owner) = Instance::acquire(s, dir).unwrap() else {
        panic!("already active")
    };
    owner
}

#[test]
fn two_concurrent_launches_have_one_owner_and_one_activation() {
    let dir = tempfile::tempdir().unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let results = std::thread::scope(|pool| {
        let threads: Vec<_> = (0..2)
            .map(|_| {
                pool.spawn(|| {
                    barrier.wait();
                    Instance::acquire(scope(), dir.path()).unwrap()
                })
            })
            .collect();
        threads
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect::<Vec<_>>()
    });
    let mut owners = results.into_iter().filter_map(|r| match r {
        Launch::Owner(instance) => Some(instance),
        Launch::Activate => None,
    });
    let first = owners.next().unwrap();
    assert!(owners.next().is_none());
    assert!(first.take_activation());
    assert!(!first.take_activation());
    assert_eq!(first.scope().pet(), ("codex", "小白"));
    drop(first);
    // The stale file is harmless after the OS lock is released.
    assert_eq!(owner(dir.path(), scope()).status(), &Status::Fresh);
}

#[test]
fn same_name_and_even_reused_release_do_not_impersonate_an_owner() {
    let dir = tempfile::tempdir().unwrap();
    let mut first = owner(dir.path(), scope());
    let mut prefs = first.preferences().clone();
    prefs.position = Some([35, 80]);
    prefs.scale = 1.25;
    prefs.muted = true;
    first.save(prefs.clone()).unwrap();
    let mut another = manifest();
    another.release = new_release().unwrap();
    let second = owner(dir.path(), Scope::verified(&another, &[]).unwrap());
    assert_eq!(first.scope().pet(), second.scope().pet());
    assert_ne!(first.scope().identifier(), second.scope().identifier());
    assert_ne!(first.preferences(), second.preferences());
    assert_ne!(first.webview_dir().unwrap(), second.webview_dir().unwrap());
    let mut changed = manifest();
    changed.edition = "1.0.1".into();
    let other = owner(dir.path(), Scope::verified(&changed, &[]).unwrap());
    assert_eq!(other.status(), &Status::Fresh);
    assert_ne!(
        first.scope().credential(Domain::Chat),
        other.scope().credential(Domain::Chat)
    );
    assert!(matches!(
        Instance::acquire(scope(), dir.path()),
        Ok(Launch::Activate)
    ));
    assert!(first.take_activation());
    assert!(!second.take_activation());
    drop(first);
    let mut reopened = owner(dir.path(), scope());
    assert_eq!(reopened.preferences(), &prefs);
    reopened.restore(Restore::Defaults).unwrap();
    assert_eq!(reopened.preferences(), &scope().defaults());
}

#[test]
fn explicit_recovery_preserves_damage_and_future_versions_block_all_writes() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = owner(dir.path(), scope());
    let mut first = a.preferences().clone();
    first.muted = true;
    a.save(first.clone()).unwrap();
    a.save(scope().defaults()).unwrap();
    let root = a.root.clone();
    let primary = root.join(PREFS);
    drop(a);
    fs::write(&primary, b"broken").unwrap();
    let mut broken = owner(dir.path(), scope());
    assert_eq!(broken.status(), &Status::Damaged { backup: true });
    assert!(broken.save(first.clone()).is_err());
    broken.restore(Restore::Backup).unwrap();
    assert_eq!(broken.preferences(), &first);
    let damaged = fs::read_dir(&root)
        .unwrap()
        .flatten()
        .find(|entry| entry.file_name().to_string_lossy().starts_with("damaged-"))
        .unwrap();
    assert_eq!(fs::read(damaged.path()).unwrap(), b"broken");
    drop(broken);
    let future = br#"{"version":500,"unknown":"preserve"}"#;
    fs::write(&primary, future).unwrap();
    let mut newer = owner(dir.path(), scope());
    assert_eq!(newer.status(), &Status::Future);
    assert!(newer.restore(Restore::Defaults).is_err());
    assert!(newer.save(first).is_err());
    assert_eq!(fs::read(&primary).unwrap(), future);
    drop(newer);
    fs::write(&primary, vec![0; LIMIT as usize + 1]).unwrap();
    let mut oversized = owner(dir.path(), scope());
    assert_eq!(oversized.status(), &Status::ReadOnly);
    assert!(oversized.restore(Restore::Defaults).is_err());
}

#[derive(Default)]
struct MockServices(BTreeSet<String>);
impl Cleanup for MockServices {
    fn unregister(&mut self, id: &str) -> Result<(), Problem> {
        self.0.remove(id);
        Ok(())
    }
    fn forget(&mut self, _: Domain, id: &str) -> Result<(), Problem> {
        self.0.remove(id);
        Ok(())
    }
}
#[test]
fn clearing_requires_scope_and_never_touches_siblings_or_the_house() {
    let dir = tempfile::tempdir().unwrap();
    let mut services = MockServices::default();
    let house = dir.path().join("v7");
    fs::create_dir(&house).unwrap();
    fs::write(house.join("keep"), "house").unwrap();
    services.0.insert("house".into());
    let mut alternate = manifest();
    alternate.release = new_release().unwrap();
    let a = owner(dir.path(), scope());
    let b = owner(dir.path(), Scope::verified(&alternate, &[]).unwrap());
    for pet in [&a, &b] {
        for path in [
            pet.cache_dir(),
            pet.private_dir(),
            pet.log_dir(),
            pet.webview_dir(),
        ] {
            fs::write(path.unwrap().join("owned"), "local").unwrap();
        }
        services.0.insert(pet.scope().identifier());
        for d in [Domain::Tts, Domain::Chat, Domain::Memory] {
            services.0.insert(pet.scope().credential(d));
        }
    }
    assert!(a.purge(b.scope().key(), &mut services).is_err());
    assert_eq!(services.0.len(), 9);
    a.purge(a.scope().key(), &mut services).unwrap();
    assert_eq!(services.0.len(), 5);
    assert!(services.0.contains("house"));
    assert!(services.0.contains(&b.scope().credential(Domain::Tts)));
    assert!(house.join("keep").exists());
    for name in ["private", "cache", "webview", "logs"] {
        assert!(!a.root.join(name).exists());
        assert!(b.root.join(name).join("owned").exists());
    }
}

#[test]
fn out_of_band_edits_and_invalid_preference_updates_leave_the_original_intact() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = owner(dir.path(), scope());
    let mut invalid = a.preferences().clone();
    invalid.scale = f64::NAN;
    assert!(a.save(invalid).is_err());
    assert_eq!(a.status(), &Status::Fresh);
    let path = a.root.join(PREFS);
    fs::write(&path, b"other writer").unwrap();
    assert_eq!(a.save(scope().defaults()).unwrap_err().code, "stale");
    assert_eq!(fs::read(path).unwrap(), b"other writer");
}

#[test]
fn read_only_settings_keep_their_saved_values_and_are_not_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = owner(dir.path(), scope());
    let mut prefs = a.preferences().clone();
    prefs.muted = true;
    a.save(prefs.clone()).unwrap();
    let path = a.root.join(PREFS);
    drop(a);
    let original = fs::metadata(&path).unwrap().permissions();
    let mut locked = original.clone();
    locked.set_readonly(true);
    fs::set_permissions(&path, locked).unwrap();
    let mut b = owner(dir.path(), scope());
    assert_eq!(b.status(), &Status::ReadOnly);
    assert_eq!(b.preferences(), &prefs);
    assert!(b.restore(Restore::Defaults).is_err());
    fs::set_permissions(path, original).unwrap();
}

#[test]
fn cleanup_requires_the_right_release_and_closes_before_retrying_a_partial_failure() {
    struct Locked(bool);
    impl Cleanup for Locked {
        fn unregister(&mut self, _: &str) -> Result<(), Problem> {
            Ok(())
        }
        fn forget(&mut self, domain: Domain, _: &str) -> Result<(), Problem> {
            if self.0 && domain == Domain::Tts {
                return Err(problem("locked", "$.tts"));
            }
            Ok(())
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let mut first = owner(dir.path(), scope());
    let key = first.scope().key().to_string();
    let mut prefs = first.preferences().clone();
    prefs.muted = true;
    first.save(prefs.clone()).unwrap();
    let private = first.private_dir().unwrap();
    let webview = first.webview_dir().unwrap();
    fs::write(private.join("profiles.json"), "fixture").unwrap();
    assert!(first.request_cleanup("other").is_err());
    assert!(!first.cleanup_requested().unwrap());
    first.request_cleanup(&key).unwrap();
    first.cancel_cleanup().unwrap();
    assert!(!first.cleanup_requested().unwrap());
    assert!(private.exists() && webview.exists());
    first.request_cleanup(&key).unwrap();
    first.request_cleanup(&key).unwrap();
    assert!(matches!(
        Instance::acquire(scope(), dir.path()).unwrap(),
        Launch::Activate
    ));
    drop(first);
    let second = owner(dir.path(), scope());
    assert!(second.cleanup_requested().unwrap());
    assert!(second.purge(&key, &mut Locked(true)).is_err());
    assert!(second.cleanup_requested().unwrap());
    assert!(private.join("profiles.json").is_file() && webview.exists());
    drop(second);
    let third = owner(dir.path(), scope());
    assert!(third.cleanup_requested().unwrap());
    third.purge(&key, &mut Locked(false)).unwrap();
    third.purge(&key, &mut Locked(false)).unwrap();
    assert!(!third.cleanup_requested().unwrap());
    assert!(!private.exists() && !webview.exists());
    drop(third);
    let reopened = owner(dir.path(), scope());
    assert_eq!(reopened.preferences(), &prefs);
    assert!(!reopened.cleanup_requested().unwrap());
}

#[test]
fn cleanup_retries_partially_removed_files_without_following_a_stale_request() {
    let dir = tempfile::tempdir().unwrap();
    let host = owner(dir.path(), scope());
    let key = host.scope().key();
    let pending = host.root.join("cleanup-request");
    fs::write(&pending, b"another release").unwrap();
    assert!(host.cleanup_requested().is_err());
    assert!(host.request_cleanup(key).is_err());
    assert!(host.cancel_cleanup().is_err());
    fs::remove_file(&pending).unwrap();
    host.request_cleanup(key).unwrap();
    let stale = host.root.join(".retired-private");
    fs::create_dir(&stale).unwrap();
    fs::write(stale.join("partial"), b"leftover").unwrap();
    let other = host.root.join("unrelated");
    fs::write(&other, b"preserve").unwrap();
    host.purge(key, &mut MockServices::default()).unwrap();
    assert!(!stale.exists() && !pending.exists());
    assert!(other.exists());
}

#[cfg(unix)]
#[test]
fn cleanup_refuses_redirected_subtrees_before_revoking_or_removing_anything() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let recipient = owner(dir.path(), scope());
    let external = tempfile::tempdir().unwrap();
    fs::write(external.path().join("keep"), "house").unwrap();
    let private = recipient.private_dir().unwrap();
    let cache = recipient.cache_dir().unwrap();
    let link = cache.join("nested");
    symlink(external.path(), &link).unwrap();
    let mut services = MockServices::default();
    services.0.insert(recipient.scope().identifier());
    assert!(recipient
        .purge(recipient.scope().key(), &mut services)
        .is_err());
    assert!(services.0.contains(&recipient.scope().identifier()));
    assert!(external.path().join("keep").exists() && private.exists());
    fs::remove_file(link).unwrap();
    fs::remove_dir(&private).unwrap();
    symlink(external.path(), private).unwrap();
    assert!(recipient
        .purge(recipient.scope().key(), &mut services)
        .is_err());
    assert!(external.path().join("keep").exists() && cache.exists());
}
