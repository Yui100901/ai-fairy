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
