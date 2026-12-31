//! Parser fixtures only. Use empty local files or sparse lengths here; the
//! normalizer separately tests real PNG/WebP headers, frames and WebM tracks.
use super::*;
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

fn base() -> Value {
    json!({
        "schemaVersion":2, "name":"小狐", "author":"Demo", "license":"MIT",
        "assets":{"rest":{"type":"image","src":"idle.png"}},
        "actions":{"idle":["rest"]}
    })
}

fn read(root: &Path, manifest: &Value) -> Result<PackSpec, String> {
    let path = root.join("manifest.json");
    let mut appearance = manifest.clone();
    let mut main = json!({"format":"ai-fairy","appearance":"appearance.json"});
    for field in ["name", "schemaVersion", "author", "license", "attribution"] {
        if let Some(v) = appearance.as_object_mut().unwrap().remove(field) {
            main[field] = v;
        }
    }
    fs::write(root.join("appearance.json"), appearance.to_string()).unwrap();
    fs::write(&path, main.to_string()).unwrap();
    load(Kind::Native, &path)
}

fn image_pack() -> tempfile::TempDir {
    let tmp = tempdir().unwrap();
    fs::write(tmp.path().join("idle.png"), []).unwrap();
    tmp
}

#[test]
fn mixed_pool_preserves_first_occurrence_and_only_keeps_used_assets() {
    let tmp = image_pack();
    let root = tmp.path();
    fs::create_dir(root.join("媒体")).unwrap();
    for file in ["audio.webm", "clip.webm", "sheet.webp", "poster.png"] {
        fs::write(root.join("媒体").join(file), []).unwrap();
    }
    let manifest = json!({
        "schemaVersion":2, "name":"星龙", "author":"A", "license":"MIT", "attribution":"B",
        "poster":"idle.png",
        "regions":[{"id":"head","x":0.2,"y":0.05,"width":0.6,"height":0.45}],
        "assets":{
            "rest":{"type":"image","src":"idle.png","audio":"媒体/audio.webm"},
            "wait":{"type":"spritesheet","src":"媒体/sheet.webp","frameWidth":256,
                "frameHeight":256,"columns":6,"rows":2,"frameCount":12,"fps":12.5,
                "audio":"媒体/audio.webm"},
            "play_1":{"type":"video","src":"媒体/clip.webm","poster":"媒体/poster.png"},
            "extra":{"type":"image","src":"idle.png"}
        },
        "actions":{"idle":["rest"],"playing":["play_1","wait","play_1","rest"],"happy":["play_1"]}
    });
    let spec = read(root, &manifest).unwrap();
    assert_eq!(spec.display_name, "星龙");
    assert_eq!(spec.attribution, "A · MIT · B");
    assert_eq!(spec.actions["playing"], ["play_1", "wait", "rest"]);
    assert_eq!(spec.assets.len(), 3);
    assert!(!spec.assets.contains_key("extra"));
    assert_eq!(spec.warnings.len(), 1);
    assert_eq!(spec.regions[0].id, "head");
    assert_eq!(spec.poster, Some(root.join("idle.png")));
    assert!(
        matches!(&spec.assets["rest"], Source::Image{audio:Some(s),..} if s == &root.join("媒体/audio.webm"))
    );
    assert!(
        matches!(&spec.assets["wait"], Source::Sheet{audio: Some(_),sheet,..} if sheet.frame_count == 12 && sheet.fps == 12.5)
    );
    assert!(
        matches!(&spec.assets["play_1"], Source::Video{poster:Some(s),..} if s == &root.join("媒体/poster.png"))
    );
}

#[test]
fn native_precedes_crosspet_and_never_falls_through_invalid_json() {
    let tmp = image_pack();
    let root = tmp.path();
    fs::write(
        root.join("character.json"),
        r#"{"apps":["ignored"],"scripts":["ignore"]}"#,
    )
    .unwrap();
    fs::write(root.join("idle.webp"), []).unwrap();
    let old = root.join("fairy.json");
    fs::write(&old, "ignored").unwrap();
    assert_eq!(load(Kind::Native, &old).err().unwrap(), RETIRED);
    assert_eq!(load(Kind::Folder, root).unwrap().actions["idle"], ["idle"]);
    read(root, &base()).unwrap();
    assert_eq!(load(Kind::Folder, root).unwrap().actions["idle"], ["rest"]);
    assert_eq!(
        load(Kind::Native, &root.join("character.json"))
            .unwrap()
            .actions["idle"],
        ["idle"]
    );
    let path = root.join("manifest.json");
    for invalid in [
        r#"{"schemaVersion":1,"schemaVersion":1}"#,
        r#"{"assets":{"a":0,"\u0061":1}}"#,
        r#"{"x":[{"nested":1,"nested":2}]}"#,
        r#"{"name":"test",}"#,
        r#"{/*comment*/"name":"test"}"#,
    ] {
        fs::write(&path, invalid).unwrap();
        assert!(metadata(root, "manifest.json").is_err());
        assert!(load(Kind::Folder, root).is_err());
    }
    fs::File::create(&path)
        .unwrap()
        .set_len(1024 * 1024 + 1)
        .unwrap();
    assert!(load(Kind::Folder, root).is_err());
}

#[test]
fn closed_native_schema_rejects_unknown_fields_unsafe_text_and_invalid_regions() {
    let tmp = image_pack();
    for patch in [
        json!({"schemaVersion":1}),
        json!({"schemaVersion":1.0}),
        json!({"name":" "}),
        json!({"author":"x".repeat(97)}),
        json!({"license":null}),
        json!({"extra":true}),
        json!({"script":"ignored"}),
        json!({"attribution":"JavAScript:run"}),
        json!({"name":"远程 https://invalid.test"}),
        json!({"poster":null}),
        json!({"regions":null}),
        json!({"regions":[{"id":"head","x":0,"y":0,"width":1,"height":1,"extra":1}]}),
        json!({"regions":[{"id":"other","x":0,"y":0,"width":1,"height":1}]}),
        json!({"regions":[{"id":"head","x":0,"y":0,"width":1,"height":1.1}]}),
        json!({"regions":[{"id":"body","x":0,"y":0,"width":1,"height":1},{"id":"body","x":0,"y":0,"width":1,"height":1}]}),
        json!({"assets":{"rest":{"type":"image","src":"idle.png","poster":"idle.png"}}}),
        json!({"assets":{"rest":{"type":"image","src":"idle.png","audio":null}}}),
        json!({"assets":{"rest":{"type":"spritesheet","src":"idle.png","frameWidth":1,
            "frameHeight":1,"columns":1,"rows":1,"frameCount":2,"fps":60}}}),
    ] {
        let mut value = base();
        value
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert!(read(tmp.path(), &value).is_err(), "{patch}");
    }
}

#[test]
fn asset_ids_and_action_references_are_bounded_even_before_deduplication() {
    let tmp = image_pack();
    for pool in [
        json!({}),
        json!({"idle":[]}),
        json!({"idle":"rest"}),
        json!({"idle":["missing"]}),
        json!({"idle":["rest"],"bad":["rest"]}),
        json!({"idle":vec!["rest";257]}),
    ] {
        let mut value = base();
        value["actions"] = pool;
        assert!(read(tmp.path(), &value).is_err());
    }
    for id in ["", "../path", "ab cd", "动画", &"a".repeat(65)] {
        let mut value = base();
        value["assets"][id] = value["assets"]["rest"].clone();
        assert!(read(tmp.path(), &value).is_err());
    }
    let mut value = base();
    for i in 1..=255 {
        value["assets"][format!("img-{i}")] = value["assets"]["rest"].clone();
    }
    value["actions"]["idle"] = json!(vec!["rest"; 256]);
    assert_eq!(read(tmp.path(), &value).unwrap().actions["idle"], ["rest"]);
    value["assets"]["overflow"] = value["assets"]["rest"].clone();
    assert!(read(tmp.path(), &value).is_err());
}

#[test]
fn unsafe_orphan_paths_and_nested_active_files_cannot_bypass_checks() {
    let tmp = image_pack();
    let root = tmp.path();
    for src in [
        "..",
        "../idle.png",
        "a\\b.png",
        "C:/a.png",
        "/a.png",
        "data:foo",
        "file:///a.png",
        "a\nb.png",
        "javascript:run",
        "idle.png:stream",
    ] {
        let mut value = base();
        value["assets"]["other"] = json!({"type":"image","src":src});
        assert!(read(root, &value).is_err());
    }
    fs::create_dir(root.join("extra")).unwrap();
    fs::write(root.join("extra/plugin.MjS"), []).unwrap();
    assert!(read(root, &base()).is_err());
    // The picker grants access only to the selected file in single-image mode.
    assert!(load(Kind::Image, &root.join("idle.png")).is_ok());
}

#[test]
fn source_budget_counts_distinct_media_once_including_posters_and_sound() {
    let tmp = image_pack();
    let root = tmp.path();
    let mut value = base();
    for i in 0..8 {
        let path = format!("p{i}.png");
        fs::File::create(root.join(&path))
            .unwrap()
            .set_len(32 * 1024 * 1024)
            .unwrap();
        value["assets"][format!("image{i}")] = json!({"type":"image","src":path});
    }
    value["poster"] = json!("p0.png");
    assert!(read(root, &value).is_ok());
    fs::write(root.join("one.webm"), [1]).unwrap();
    value["assets"]["rest"]["audio"] = json!("one.webm");
    assert!(read(root, &value).is_err());
}

#[test]
fn retired_entry_never_installs_or_modifies_old_sources() {
    let tmp = tempdir().unwrap();
    let root = tmp.path();
    let old = root.join("fairy.json");
    fs::write(&old, "unchanged").unwrap();
    assert_eq!(load(Kind::Native, &old).err().unwrap(), RETIRED);
    assert_eq!(load(Kind::Folder, root).err().unwrap(), RETIRED);
    assert_eq!(fs::read_to_string(old).unwrap(), "unchanged");
}

#[cfg(unix)]
#[test]
fn retired_name_does_not_override_link_checks() {
    use std::os::unix::fs::symlink;

    let tmp = tempdir().unwrap();
    let old = tmp.path().join("fairy.json");
    let target = tmp.path().join("other.json");
    fs::write(&target, []).unwrap();
    symlink(&target, &old).unwrap();
    assert!(load(Kind::Native, &old).err().unwrap().contains("符号链接"));
}
