use super::*;
use std::{fs, os::unix::fs::symlink};

#[path = "../../../solo/linux/sample.rs"]
mod fixture;

#[test]
fn isolated_settings_survive_stale_cache_and_reject_redirects() {
    let (mut bundle, _) = embedded().unwrap();
    fixture::add_pack(&mut bundle).unwrap();
    let scope = Scope::verified(&bundle.manifest, &bundle.payload).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path().join("xdg-data");
    let mut host = launch(&scope, &base);
    let cache = host.instance.cache_dir().unwrap();
    assert!(cache.starts_with(base.join(scope.identifier())));
    let stale = cache.join("play-stale");
    fs::create_dir(&stale).unwrap();
    fs::write(stale.join("manifest.json"), b"broken").unwrap();
    host.change(Change::Scale(1.5)).unwrap();
    drop(host);
    let reopened = launch(&scope, &base);
    assert_eq!(reopened.prefs().scale, 1.5);
    let media = Content::open(&bundle, &reopened.instance.cache_dir().unwrap()).unwrap();
    assert_eq!(
        serde_json::to_value(&media.summary).unwrap()["hasFlat"],
        true
    );
    drop(media);
    assert_eq!(fs::read_dir(&cache).unwrap().count(), 1);
    assert_eq!(fs::read(stale.join("manifest.json")).unwrap(), b"broken");
    fs::rename(&cache, dir.path().join("old-cache")).unwrap();
    symlink(dir.path(), &cache).unwrap();
    assert!(reopened.instance.cache_dir().is_err());
    assert!(!base.join("com.yui100901.ai-fairy").exists());
}

#[test]
fn all_linux_backends_keep_recovery_and_deny_full_window_passthrough() {
    let (bundle, scope) = embedded().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut host = launch(&scope, dir.path());
    for compatibility in [false, true] {
        host.compatible = compatibility;
        host.tray = false;
        host.shown = false;
        assert!(host.restore_on_panel_close());
        host.shown = true;
        assert!(!host.restore_on_panel_close());
        for tray in [false, true] {
            host.tray = tray;
            assert!(!host.info(&bundle.manifest).can_through);
            assert!(host.change(Change::Through(true)).is_err());
        }
    }
}
