use super::{add_motion, encode, humanoid, triangle};
use crate::{
    core::{PetId, Position, Profiles},
    packs::{avatar::install::FILE, bound, Kind, Packs},
};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

#[test]
fn standalone_app_owned_model_has_no_2d_assets_and_never_grants_sibling_access() {
    let home = tempdir().unwrap();
    let source = tempdir().unwrap();
    let file = source.path().join("private.glb");
    let (doc, bin) = triangle();
    let data = encode(&doc.to_string(), &bin);
    fs::write(&file, &data).unwrap();
    fs::write(source.path().join("ignored.js"), []).unwrap();
    let packs = Packs::new(home.path().into());
    let preview = packs.stage(&file, Kind::Model).unwrap();
    let id = &preview.info.pack_id;
    let summary = serde_json::to_value(&preview).unwrap();
    assert_eq!(summary["displayName"], "Triangle");
    assert_eq!(summary["model"]["type"], "glb");
    assert_eq!(summary["actions"], json!([]));
    assert_eq!(summary["bytes"], data.len());
    assert!(preview.preview.is_empty());
    assert!(!summary.to_string().contains("private.glb"));
    assert!(!summary.to_string().contains("sha256"));
    assert!(packs.model(id, 0, false).is_err());
    assert!(packs.model(id, 1, true).is_err());
    assert_eq!(packs.model(id, 0, true).unwrap(), data);
    packs.finish(id, true).unwrap();
    drop(source);
    let reopened = Packs::new(home.path().into());
    assert!(!home.path().join("profiles.json").exists());
    let plan = reopened.plan(id, "touched", false).unwrap();
    assert!(plan.candidates.is_empty() && plan.idle_still_id.is_none());
    assert_eq!(plan.resolved_action, "touched");
    assert_eq!(
        serde_json::to_value(plan).unwrap()["model"],
        summary["model"]
    );
    assert_eq!(reopened.model(id, 0, false).unwrap(), data);
    fs::write(reopened.dir.join(id).join(FILE), b"changed").unwrap();
    assert!(reopened.model(id, 0, false).is_err());
}

#[test]
fn vrm_thumbnail_is_a_cover_and_terms_survive_restart() {
    let home = tempdir().unwrap();
    let file = home.path().join("character.vrm");
    let (doc, bin, _) = humanoid();
    let data = encode(&doc.to_string(), &bin);
    fs::write(&file, &data).unwrap();
    let packs = Packs::new(home.path().into());
    let preview = packs.stage(&file, Kind::Model).unwrap();
    let id = &preview.info.pack_id;
    assert!(!preview.preview.is_empty());
    packs.finish(id, true).unwrap();
    fs::remove_file(&file).unwrap();
    let reopened = Packs::new(home.path().into());
    let plan = serde_json::to_value(reopened.plan(id, "idle", false).unwrap()).unwrap();
    assert_eq!(plan["posterAvailable"], true);
    assert_eq!(plan["candidates"], json!([]));
    assert_eq!(plan["model"]["authors"], json!(["Fixture"]));
    assert_eq!(plan["model"]["type"], "vrm");
    assert!(plan["model"]["license"]
        .as_str()
        .unwrap()
        .contains("allowRedistribution = false"));
    assert_eq!(reopened.still(id, None, false).unwrap(), preview.preview);
    assert_eq!(reopened.model(id, 0, false).unwrap(), data);
    reopened.remove(id).unwrap();
    assert!(!reopened.contains(id));
}

fn write_mixed(root: &std::path::Path) -> (Vec<u8>, Value) {
    let (mut doc, mut bin) = triangle();
    add_motion(&mut doc, &mut bin);
    let data = encode(&doc.to_string(), &bin);
    let module = root.join("art");
    fs::create_dir(&module).unwrap();
    fs::write(module.join("figure.glb"), &data).unwrap();
    image::RgbaImage::new(2, 2)
        .save(module.join("still.png"))
        .unwrap();
    fs::write(root.join("manifest.json"),json!({"format":"ai-fairy","schemaVersion":2,"name":"Mixed","appearance":"art/appearance.json"}).to_string()).unwrap();
    let appearance = json!({
        "preferred":"3d", "assets":{"a":{"type":"image","src":"still.png"}},"actions":{"idle":["a"]},
        "model":{"type":"glb","src":"figure.glb","clips":{"touched":0},"view":{"yaw":90}}
    });
    fs::write(module.join("appearance.json"), appearance.to_string()).unwrap();
    (data, appearance)
}

#[test]
fn mixed_v2_keeps_independent_image_animation_and_composition_but_cannot_be_reshared() {
    let home = tempdir().unwrap();
    let source = tempdir().unwrap();
    let root = source.path();
    let (data, mut appearance) = write_mixed(root);
    let file = root.join("art/appearance.json");
    let packs = Packs::new(home.path().into());
    let preview = packs.stage(root, Kind::Folder).unwrap();
    let id = &preview.info.pack_id;
    packs.finish(id, true).unwrap();
    assert_eq!(preview.info.display_name, "Mixed");
    appearance.as_object_mut().unwrap().remove("assets");
    appearance.as_object_mut().unwrap().remove("actions");
    appearance["poster"] = json!("still.png");
    fs::write(file, appearance.to_string()).unwrap();
    let cover = packs
        .stage(&root.join("manifest.json"), Kind::Native)
        .unwrap();
    let plan = packs.plan(&cover.info.pack_id, "idle", true).unwrap();
    assert!(plan.poster_available && plan.candidates.is_empty());
    packs.finish(&cover.info.pack_id, false).unwrap();
    drop(source);
    let reopened = Packs::new(home.path().into());
    let plan = serde_json::to_value(reopened.plan(id, "touched", false).unwrap()).unwrap();
    assert_eq!(plan["preferred"], "3d");
    assert_eq!(plan["model"]["animations"][0]["duration"], 2.5);
    assert_eq!(plan["model"]["clips"]["touched"], 0);
    assert_eq!(plan["model"]["view"]["yaw"], 90.0);
    assert_eq!(plan["candidates"][0]["kind"], "still");
    assert_eq!(reopened.model(id, 0, false).unwrap(), data);
    let dest = tempdir().unwrap();
    assert!(reopened
        .export(id, dest.path())
        .unwrap_err()
        .contains("再分发"));
    assert_eq!(fs::read_dir(dest.path()).unwrap().count(), 0);
}

#[test]
fn changed_source_staging_and_cancelled_drafts_never_publish() {
    let home = tempdir().unwrap();
    let file = home.path().join("figure.glb");
    let (doc, bin) = triangle();
    let data = encode(&doc.to_string(), &bin);
    let packs = Packs::new(home.path().into());
    for replace_staging in [false, true] {
        fs::write(&file, &data).unwrap();
        let id = packs.stage(&file, Kind::Model).unwrap().info.pack_id;
        let path = if replace_staging {
            packs
                .pending
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .dir
                .path()
                .join(FILE)
        } else {
            file.clone()
        };
        fs::write(path, vec![0; data.len()]).unwrap();
        assert!(packs.finish(&id, true).is_err());
        packs.finish(&id, false).unwrap();
        assert!(packs.model(&id, 0, true).is_err());
        assert!(!packs.contains(&id));
    }
    let bad = home.path().join("mismatch.vrm");
    fs::write(&bad, data).unwrap();
    assert!(packs.stage(&bad, Kind::Model).is_err());
    assert!(packs.list().unwrap().is_empty());
}

#[test]
fn bindings_protect_a_shared_copy_and_revoke_detached_windows() {
    let home = tempdir().unwrap();
    let file = home.path().join("model.glb");
    let (doc, bin) = triangle();
    let data = encode(&doc.to_string(), &bin);
    fs::write(&file, &data).unwrap();
    let packs = Packs::new(home.path().into());
    let id = packs.stage(&file, Kind::Model).unwrap().info.pack_id;
    packs.finish(&id, true).unwrap();
    Profiles::open(home.path().into())
        .save_position(
            "codex",
            Some(Position {
                monitor: "test".into(),
                x: 0.5,
                y: 0.5,
            }),
        )
        .unwrap();
    let config = home.path().join("profiles.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&config).unwrap()).unwrap();
    for pet in ["codex", "antigravity"] {
        state["pets"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|p| p["id"] == pet)
            .unwrap()["packId"] = json!(id);
    }
    fs::write(&config, state.to_string()).unwrap();
    let both = Profiles::open(home.path().into());
    assert!(bound(&both, PetId::Codex, &id).is_ok());
    assert!(bound(&both, PetId::Antigravity, &id).is_ok());
    state["pets"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|p| p["id"] == "codex")
        .unwrap()["packId"] = Value::Null;
    fs::write(config, state.to_string()).unwrap();
    let one = Profiles::open(home.path().into());
    let read = |owner| bound(&one, owner, &id).and_then(|()| packs.model(&id, 0, false));
    assert!(read(PetId::Codex).is_err());
    assert!(packs.remove_if_unused(&one, &id).is_err());
    assert_eq!(read(PetId::Antigravity).unwrap(), data);
}

#[test]
fn local_action_overrides_validate_installed_indices_without_changing_the_author() {
    let home = tempdir().unwrap();
    let source = tempdir().unwrap();
    let (mut doc, mut bin) = triangle();
    add_motion(&mut doc, &mut bin);
    let file = source.path().join("one.glb");
    fs::write(&file, encode(&doc.to_string(), &bin)).unwrap();
    let packs = Packs::new(home.path().into());
    let id = packs.stage(&file, Kind::Model).unwrap().info.pack_id;
    let overrides = serde_json::from_value(json!({"touched":0, "idle":null})).unwrap();
    assert!(packs.check_model_settings(&id, None, &overrides).is_err());
    packs.finish(&id, true).unwrap();
    packs.check_model_settings(&id, None, &overrides).unwrap();
    for invalid in [
        json!({"idle":1}),
        json!({"playing":128}),
        json!({"unknown":0}),
    ] {
        assert!(packs
            .check_model_settings(&id, None, &serde_json::from_value(invalid).unwrap())
            .is_err());
    }
    let plan = serde_json::to_value(packs.plan(&id, "touched", false).unwrap()).unwrap();
    assert_eq!(plan["model"]["clips"], json!({}));
}

impl Packs {
    pub(crate) fn mixed_glb_fixture(&self) -> String {
        let source = tempdir().unwrap();
        write_mixed(source.path());
        let id = self
            .stage(source.path(), Kind::Folder)
            .unwrap()
            .info
            .pack_id;
        self.finish(&id, true).unwrap();
        id
    }

    pub(crate) fn animated_glb_fixture(&self) -> String {
        let source = tempdir().unwrap();
        let (mut doc, mut bin) = triangle();
        add_motion(&mut doc, &mut bin);
        let file = source.path().join("motion.glb");
        fs::write(&file, encode(&doc.to_string(), &bin)).unwrap();
        let id = self.stage(&file, Kind::Model).unwrap().info.pack_id;
        self.finish(&id, true).unwrap();
        id
    }
}
