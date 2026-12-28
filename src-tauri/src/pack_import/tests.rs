use super::*;
use image::{GenericImageView, Rgba, RgbaImage};
use serde_json::{json, Value};
use tempfile::tempdir;

fn image(path: &Path, width: u32, color: u8) {
    RgbaImage::from_pixel(width, 2, Rgba([color, 24, 48, 255]))
        .save(path)
        .unwrap();
}

fn sheet(id: &str, file: &str) -> Value {
    json!({"id":id,"sources":{"webp":file},"spritesheet":{
        "frameWidth":2,"frameHeight":2,"rows":1,"columns":2,"frameCount":2,"fps":12
    }})
}

fn manifest(root: &Path, animations: Value) {
    fs::write(
        root.join("manifest.json"),
        json!({"name":"small", "idleAnimationId":"rest","animations":animations,
            "regions":[{"id":"head","x":0.12,"y":0.02,"width":0.4,"height":0.4,"priority":1}]
        })
        .to_string(),
    )
    .unwrap();
}

#[test]
fn preview_is_private_and_commit_uses_approved_bytes() {
    let source = tempdir().unwrap();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let original = source.path().join("portrait.png");
    image(&original, 600, 30);
    let result = store.stage(&original, Kind::Image).unwrap();
    let id = &result.info.pack_id;
    assert!(valid_id(id));
    assert_eq!(store.frame(id, "idle", true).unwrap(), result.preview);
    assert!(store.frame(id, "idle", false).is_err());
    assert!(!store.dir.exists());
    let png = STANDARD.decode(&result.preview).unwrap();
    assert_eq!(image::load_from_memory(&png).unwrap().width(), 384);
    image(&original, 12, 120);
    let changed = fs::read(&original).unwrap();
    store.finish(id, true).unwrap();
    assert!(store.finish(id, true).is_err());
    assert!(store.contains(id));
    let reopened = Packs::new(home.path().into());
    assert_eq!(reopened.frame(id, "tired", false).unwrap(), result.preview);
    assert_eq!(reopened.list().unwrap().len(), 1);
    reopened.remove(id).unwrap();
    assert!(reopened.list().unwrap().is_empty());
    assert_eq!(fs::read(&original).unwrap(), changed);
}

#[test]
fn cancellation_stale_ids_and_duplicate_names_do_not_replace_a_saved_pack() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("foo.webp");
    image(&file, 2, 12);
    let store = Packs::new(dir.path().into());
    let id = store.stage(&file, Kind::Image).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let again = store.stage(&file, Kind::Image).unwrap().info;
    assert_ne!(again.pack_id, id);
    assert!(!again.warnings.is_empty());
    assert!(store.finish(&id, false).is_err());
    store.finish(&again.pack_id, false).unwrap();
    assert!(store.finish(&again.pack_id, true).is_err());
    assert_eq!(store.list().unwrap().len(), 1);
    assert!(store.contains(&id));
}

#[test]
fn crosspet_requires_idle_and_imports_only_picture_poses() {
    let dir = tempdir().unwrap();
    let path = dir.path();
    let store = Packs::new(path.into());
    fs::write(path.join("character.json"),r#"{"name":"Sprite","author":"A","license":"Test","apps":["ignored"],"scripts":["ignore"]}"#).unwrap();
    image(&path.join("happy.webp"), 3, 44);
    assert!(store.stage(path, Kind::Folder).is_err());
    image(&path.join("idle.webp"), 4, 60);
    let p = store.stage(path, Kind::Folder).unwrap();
    assert_eq!(p.info.display_name, "Sprite");
    assert_eq!(p.info.attribution, "A · Test");
    assert_eq!(p.info.actions, ["happy", "idle"]);
    let id = &p.info.pack_id;
    assert_ne!(store.frame(id, "happy", true).unwrap(), p.preview);
    store.finish(id, true).unwrap();
    let folder = store.dir.join(id);
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 3);
    fs::write(folder.join("unexpected"), "user data").unwrap();
    assert!(store.remove(id).is_err());
    assert!(store.contains(id));
}

#[test]
fn aboutme_follows_actual_path_merges_actions_and_crops_one_frame() {
    let root = tempdir().unwrap();
    let folder = root.path().join("different-local-id");
    fs::create_dir(&folder).unwrap();
    fs::write(
        root.path().join("pets.json"),
        r#"{"pets":[{"id":"not-the-real-folder","manifest":"different-local-id/manifest.json"}]}"#,
    )
    .unwrap();
    image(&folder.join("idle.webp"), 4, 34);
    image(&folder.join("happy.webp"), 4, 98);
    manifest(&folder, json!([sheet("rest", "idle.webp")]));
    fs::write(
        folder.join("actions.json"),
        json!({"animations":[sheet("rest","happy.webp"),sheet("雀跃庆祝","happy.webp")]})
            .to_string(),
    )
    .unwrap();
    let store = Packs::new(root.path().into());
    let p = store.stage(root.path(), Kind::Folder).unwrap();
    assert_eq!(p.info.regions.len(), 1);
    assert_eq!(p.info.actions, ["happy", "idle"]);
    assert!(p.info.warnings.iter().any(|m| m.contains("重复")));
    let image = image::load_from_memory(&STANDARD.decode(&p.preview).unwrap()).unwrap();
    assert_eq!(image.dimensions(), (2, 2));
    assert_eq!(image.get_pixel(0, 0)[0], 34);
}

#[test]
fn invalid_frames_paths_and_headers_do_not_mutate_saved_bindings() {
    let dir = tempdir().unwrap();
    let path = dir.path();
    let store = Packs::new(path.into());
    image(&path.join("valid.webp"), 4, 48);
    let id = store
        .stage(&path.join("valid.webp"), Kind::Image)
        .unwrap()
        .info
        .pack_id;
    store.finish(&id, true).unwrap();
    for (key, value) in [
        ("frameCount", 3),
        ("rows", 0),
        ("columns", 0),
        ("fps", 61),
        ("frameWidth", 99),
    ] {
        let mut entry = sheet("rest", "valid.webp");
        entry["spritesheet"][key] = json!(value);
        manifest(path, json!([entry]));
        assert!(store.stage(path, Kind::Folder).is_err());
    }
    for file in [
        "../valid.webp",
        "/valid.webp",
        "https://example.invalid/valid.webp",
        r"C:\valid.webp",
        "missing.webp",
    ] {
        manifest(path, json!([sheet("rest", file)]));
        assert!(store.stage(path, Kind::Folder).is_err());
    }
    fs::write(path.join("bad.webp"), "not an image").unwrap();
    assert!(store.stage(&path.join("bad.webp"), Kind::Image).is_err());
    assert!(store.contains(&id));
    assert_eq!(store.list().unwrap().len(), 1);
    assert!(store.remove("../").is_err());
    assert!(store.frame(&id, "../idle", false).is_err());
    assert!(main_only("pet-codex").is_err());
}

#[cfg(unix)]
#[test]
fn symlinked_files_and_nested_directories_are_rejected() {
    use std::os::unix::fs::symlink;
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let file = outside.path().join("idle.webp");
    image(&file, 4, 56);
    symlink(&file, root.path().join("link.webp")).unwrap();
    symlink(outside.path(), root.path().join("hidden")).unwrap();
    let store = Packs::new(root.path().into());
    assert!(store
        .stage(&root.path().join("link.webp"), Kind::Image)
        .is_err());
    manifest(root.path(), json!([sheet("rest", "hidden/idle.webp")]));
    assert!(store.stage(root.path(), Kind::Folder).is_err());
}

#[test]
fn unknown_actions_still_require_safe_paths_and_sane_frame_geometry() {
    let root = tempdir().unwrap();
    let p = root.path();
    let store = Packs::new(p.into());
    image(&p.join("frame.webp"), 4, 34);
    let idle = sheet("rest", "frame.webp");
    manifest(p, json!([idle, sheet("unused", "../outside.webp")]));
    assert!(store.stage(p, Kind::Folder).is_err());
    let mut other = sheet("unused", "frame.webp");
    other["spritesheet"]["columns"] = json!(u32::MAX);
    manifest(p, json!([idle, other]));
    assert!(store.stage(p, Kind::Folder).is_err());
}

#[test]
fn tampered_oversized_thumbnails_do_not_reach_webviews() {
    let root = tempdir().unwrap();
    let p = root.path();
    let store = Packs::new(p.into());
    let file = p.join("smooth.png");
    image(&file, 4, 32);
    let id = store.stage(&file, Kind::Image).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    image(&store.dir.join(&id).join("idle.png"), 385, 66);
    assert!(store.frame(&id, "idle", false).is_err());
}

#[test]
fn animation_strips_keep_row_order_partial_tail_and_original_fps() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let store = Packs::new(root.into());
    // Thirteen distinct frames in a five-by-three sheet. The last two slots
    // are padding and must not appear on the last strip.
    let sheet = RgbaImage::from_fn(10, 6, |x, y| {
        Rgba([((y / 2) * 5 + x / 2) as u8, 16, 32, 255])
    });
    sheet.save(root.join("dance.webp")).unwrap();
    manifest(
        root,
        json!([{
            "id":"rest","sources":{"webp":"dance.webp"},"spritesheet":{
                "frameWidth":2,"frameHeight":2,"columns":5,"rows":3,"frameCount":13,"fps":12.5
            }
        }]),
    );
    let staged = store.stage(root, Kind::Folder).unwrap();
    let id = &staged.info.pack_id;
    assert!(store.chunk(id, "idle", 0, false, false).is_err());
    let preview = store.chunk(id, "idle", 0, true, false).unwrap().png;
    assert!(preview.is_some());
    assert!(store
        .chunk(id, "idle", 0, true, true)
        .unwrap()
        .png
        .is_none());
    let temp = store
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .strips
        .path()
        .to_owned();
    store.finish(id, true).unwrap();
    assert!(!temp.exists());
    assert_eq!(
        store.chunk(id, "idle", 0, false, false).unwrap().png,
        preview
    );
    let restored = Packs::new(root.into());
    let mut values = Vec::new();
    for index in 0..3 {
        let strip = restored.chunk(id, "idle", index, false, false).unwrap();
        let data = serde_json::to_value(&strip).unwrap();
        assert_eq!(data["fps"], 12.5);
        assert_eq!(data["frameCount"], 13);
        assert_eq!(data["regions"][0]["id"], "head");
        let image = image::load_from_memory(&STANDARD.decode(strip.png.unwrap()).unwrap()).unwrap();
        assert_eq!(image.width(), 2 * strip.frames);
        for local in 0..strip.frames {
            values.push(image.get_pixel(local * 2, 0)[0]);
        }
    }
    assert_eq!(values, (0..13).collect::<Vec<_>>());
    assert!(restored.chunk(id, "idle", 3, false, false).is_err());
    assert!(restored.chunk(id, "idle", u32::MAX, false, false).is_err());
    fs::remove_file(restored.dir.join(id).join("idle-1.png")).unwrap();
    assert!(restored.chunk(id, "idle", 1, false, false).is_err());
    assert_eq!(restored.frame(id, "idle", false).unwrap(), staged.preview);
    restored.remove(id).unwrap();
    assert!(root.join("dance.webp").exists());
}

#[test]
fn same_group_fallback_applies_to_both_static_and_animated_assets() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    image(&root.join("idle.webp"), 4, 44);
    image(&root.join("other.webp"), 4, 99);
    manifest(
        root,
        json!([sheet("rest", "idle.webp"), sheet("happy", "other.webp")]),
    );
    let store = Packs::new(root.into());
    let p = store.stage(root, Kind::Folder).unwrap();
    let id = &p.info.pack_id;
    for action in ["touched", "done", "playing", "restored"] {
        assert_ne!(store.frame(id, action, true).unwrap(), p.preview);
        assert_eq!(
            store.chunk(id, action, 0, true, false).unwrap().png,
            store.chunk(id, "happy", 0, true, false).unwrap().png
        );
    }
    assert_eq!(store.frame(id, "sleep", true).unwrap(), p.preview);
    let temp = store
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .strips
        .path()
        .to_owned();
    store.finish(id, false).unwrap();
    assert!(!temp.exists());
}

#[test]
fn legacy_info_without_clip_metadata_stays_static() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let path = root.join("single.png");
    image(&path, 20, 66);
    let store = Packs::new(root.into());
    let preview = store.stage(&path, Kind::Image).unwrap();
    let id = &preview.info.pack_id;
    store.finish(id, true).unwrap();
    let stored = fs::read_to_string(store.dir.join(id).join(MANIFEST)).unwrap();
    assert!(!stored.contains("clips"));
    assert_eq!(store.frame(id, "idle", false).unwrap(), preview.preview);
    assert!(store
        .chunk(id, "idle", 0, false, false)
        .unwrap()
        .png
        .is_none());
    assert!(store.chunk(id, "idle", 1, false, false).is_err());
}

#[test]
fn exiting_during_preview_removes_only_staged_strips_and_blocks_late_pickers() {
    let source = tempdir().unwrap();
    let home = tempdir().unwrap();
    let root = source.path();
    image(&root.join("idle.webp"), 4, 67);
    manifest(root, json!([sheet("rest", "idle.webp")]));
    let store = Packs::new(home.path().into());
    let installed = store.stage(root, Kind::Folder).unwrap().info.pack_id;
    store.finish(&installed, true).unwrap();
    let preview = store.stage(root, Kind::Folder).unwrap().info.pack_id;
    let dir = store
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .strips
        .path()
        .to_owned();
    assert!(dir.join("idle-0.png").exists());

    store.shutdown();
    store.shutdown();
    assert!(!dir.exists());
    assert!(store.finish(&preview, true).is_err());
    assert!(store.stage(root, Kind::Folder).is_err());
    assert!(root.join("idle.webp").exists());
    assert!(store
        .chunk(&installed, "idle", 0, false, false)
        .unwrap()
        .png
        .is_some());
}

#[test]
fn a20_smoke_import_generated_256px_animation() {
    let root = tempdir().unwrap();
    let user = tempdir().unwrap();
    let sample = std::process::Command::new("node")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/generate-test-pack.mjs"
        ))
        .arg(root.path())
        .output()
        .unwrap();
    assert!(sample.status.success(), "{:?}", sample.stderr);
    let source = root
        .path()
        .read_dir()
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let store = Packs::new(user.path().into());
    let test = store.stage(&source, Kind::Folder).unwrap();
    let id = test.info.pack_id;
    for i in 0..2 {
        let chunk = store.chunk(&id, "idle", i, true, false).unwrap();
        let data = serde_json::to_value(&chunk).unwrap();
        assert_eq!(data["frameCount"], 12);
        assert_eq!(data["fps"].as_f64(), Some(12.));
        let frame = image::load_from_memory(&STANDARD.decode(chunk.png.unwrap()).unwrap()).unwrap();
        assert_eq!(frame.dimensions(), (6 * 256, 256));
    }
    store.finish(&id, true).unwrap();
    store.remove(&id).unwrap();
    assert!(source.join("sheet.png").is_file());
}
