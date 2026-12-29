use super::*;

// Re-import on a fresh installation. Compare the public behavior and the
// normalized data, including the order of assets referenced by multiple actions.
pub(super) fn roundtrip(packs: &Packs, id: &str) -> Value {
    let home = tempdir().unwrap();
    let parent = tempdir().unwrap();
    let receiver = Packs::new(home.path().into());
    let dest = parent.path().join(packs.export(id, parent.path()).unwrap());
    let file = dest.join("manifest.json");
    let raw = fs::read_to_string(&file).unwrap();
    for private in [
        id,
        "accountRef",
        "personaRevision",
        "memoryRevision",
        "credential",
        "defaultServiceId",
        "chat.sqlite3",
        "packId",
        "pictureSha256",
        "runtime",
        "warnings",
        "shortcuts",
    ] {
        assert!(!raw.contains(private));
    }
    assert!(!dest.join(MANIFEST).exists() && !dest.join("fairy.json").exists());
    let appearance: Value =
        serde_json::from_slice(&fs::read(dest.join("appearance.json")).unwrap()).unwrap();
    let old = packs.installed(id).unwrap();
    let new = receiver.stage(&file, Kind::Native).unwrap().info;
    assert_ne!(old.pack_id, new.pack_id);
    assert_eq!(old.description, new.description);
    assert_eq!(old.persona, new.persona);
    assert_eq!(old.behavior, new.behavior);
    assert_eq!(new.display_name, old.display_name);
    assert_eq!(new.attribution, old.attribution);
    assert_eq!(json!(new.regions), json!(old.regions));
    let key = &new.pack_id;
    receiver.finish(key, true).unwrap();
    // Playback must no longer depend on the exported files.
    drop(parent);
    assert_eq!(
        new.actions.keys().collect::<Vec<_>>(),
        old.actions.keys().collect::<Vec<_>>()
    );
    if old.poster.is_some() {
        assert_eq!(
            packs.still(id, None, false).unwrap(),
            receiver.still(key, None, false).unwrap()
        );
    }
    for (name, pool) in &old.actions {
        assert_eq!(pool.len(), new.actions[name].len());
        for (&before, &after) in pool.iter().zip(&new.actions[name]) {
            let original = &old.assets[&before];
            let copied = &new.assets[&after];
            assert_eq!(original.kind(), copied.kind());
            if original.still().is_some() {
                assert_eq!(
                    packs.still(id, Some(before), false).unwrap(),
                    receiver.still(key, Some(after), false).unwrap()
                );
            }
            if original.audio().is_some() {
                assert_eq!(
                    packs.media(id, before, true, true).unwrap(),
                    receiver.media(key, after, true, true).unwrap()
                );
            }
            match original {
                Asset::Video { .. } => assert_eq!(
                    packs.media(id, before, false, false).unwrap(),
                    receiver.media(key, after, false, false).unwrap()
                ),
                Asset::Strip {
                    frame_count, fps, ..
                } => {
                    assert!(
                        matches!(copied, Asset::Strip {frame_count: n, fps: f, ..} if n == frame_count && f == fps)
                    );
                    for i in 0..frame_count.div_ceil(PER_STRIP) {
                        assert_eq!(
                            packs.strip(id, before, i, false).unwrap().png,
                            receiver.strip(key, after, i, false).unwrap().png
                        );
                    }
                }
                Asset::Still { .. } => {}
            }
        }
    }
    let mut root: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(root["schemaVersion"], 2);
    assert_eq!(root["format"], "ai-fairy");
    for key in ["assets", "actions", "regions", "poster"] {
        assert!(root.get(key).is_none());
        if let Some(value) = appearance.get(key) {
            root[key] = value.clone();
        }
    }
    root
}

#[test]
fn rename_then_export_an_installed_image_twice_without_overwriting_or_copying_extra_files() {
    let home = tempdir().unwrap();
    let out = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let src = home.path().join("source.png");
    image(&src, 512, 75);
    let staged = store.stage(&src, Kind::Image).unwrap();
    let id = &staged.info.pack_id;
    assert!(store.export(id, out.path()).is_err());
    store.finish(id, true).unwrap();
    fs::remove_file(src).unwrap();
    store.rename(id, "小白 / 睡衣").unwrap();
    fs::write(store.dir.join(id).join("extra.txt"), "unrelated").unwrap();
    assert_eq!(roundtrip(&store, id)["name"], "小白 / 睡衣");
    let first = out.path().join(store.export(id, out.path()).unwrap());
    let file = first.join("manifest.json");
    let raw = fs::read(&file).unwrap();
    let second = out.path().join(store.export(id, out.path()).unwrap());
    assert_ne!(first, second);
    assert_eq!(first.parent(), Some(out.path()));
    assert_eq!(fs::read(file).unwrap(), raw);
    assert_eq!(fs::read(second.join("manifest.json")).unwrap(), raw);
    assert_eq!(first.read_dir().unwrap().count(), 3);
    assert_eq!(
        image::image_dimensions(first.join("image-0.png"))
            .unwrap()
            .0,
        384
    );
    assert_eq!(store.list().unwrap().len(), 1);
    let restored = store.stage(&second, Kind::Folder).unwrap();
    assert!(restored.duplicate);
    assert_eq!(restored.preview, staged.preview);
}

#[test]
fn invalid_destination_busy_or_missing_media_leave_no_partial_export() {
    let home = tempdir().unwrap();
    let out = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    image(&home.path().join("idle.webp"), 4, 11);
    image(&home.path().join("happy.webp"), 4, 15);
    fs::write(home.path().join("character.json"), r#"{"name":"晴"}"#).unwrap();
    let id = store.stage(home.path(), Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let dir = store.dir.join(&id);
    assert!(store.export(&id, &dir).is_err());
    assert!(store.export(&id, &home.path().join("idle.webp")).is_err());
    let guard = store.pending.lock().unwrap();
    assert_eq!(store.export(&id, out.path()).unwrap_err(), BUSY);
    drop(guard);
    let original = fs::read(dir.join(MANIFEST)).unwrap();
    fs::remove_file(dir.join("asset-1.png")).unwrap();
    assert!(store.export(&id, out.path()).is_err());
    assert_eq!(out.path().read_dir().unwrap().count(), 0);
    assert_eq!(original, fs::read(dir.join(MANIFEST)).unwrap());
    assert!(store.still(&id, Some(0), false).is_ok());
}

#[test]
fn structured_attribution_is_shared_without_guessing_the_license() {
    let root = tempdir().unwrap();
    let store = Packs::new(root.path().into());
    let src = root.path().join("one.png");
    image(&src, 4, 75);
    let id = store.stage(&src, Kind::Image).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let path = store.dir.join(&id).join(MANIFEST);
    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    data["credits"] = json!(["", "", "云 · 本机使用"]);
    data["attribution"] = json!("云 · 本机使用");
    fs::write(path, data.to_string()).unwrap();
    let result = roundtrip(&store, &id);
    assert_eq!(result["attribution"], "云 · 本机使用");
    assert!(result.get("license").is_none());
}
