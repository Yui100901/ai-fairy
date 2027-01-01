use super::{add_motion, encode, humanoid, triangle};
use crate::{
    core::{PetId, Position, Profiles},
    packs::{avatar::install::FILE, bound, Kind, Packs},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

#[test]
fn v3_part_volumes_only_resolve_against_the_selected_scene() {
    let home = tempdir().unwrap();
    let src = tempdir().unwrap();
    let root = src.path();
    let (_, mut look) = write_mixed(root);
    let (mut doc, mut bin) = triangle();
    doc["nodes"][0]["name"] = json!("邮袋");
    doc["nodes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"other"}));
    add_motion(&mut doc, &mut bin);
    fs::write(root.join("art/figure.glb"), encode(&doc.to_string(), &bin)).unwrap();
    fs::write(root.join("manifest.json"),json!({"format":"ai-fairy","schemaVersion":3,"name":"Mixed","appearance":"art/appearance.json"}).to_string()).unwrap();
    let path = root.join("art/appearance.json");
    let store = Packs::new(home.path().into());
    let zone = json!({"id":"pouch","partId":"bag","base":"body","priority":3,
        "accepts":["grip","touch"],"target":"node:邮袋"});
    let volume =
        json!({"shape":"capsule","size":[0.1,0.2,0.1],"rotation":[0,30,0],"offset":[0,0.4,0]});
    for key in ["node:邮袋", "index:0", "root"] {
        let mut z = zone.clone();
        z["target"] = json!(key);
        if key == "root" {
            z["volume"] = volume.clone();
        }
        look["interactions"] = json!({"spatial":[z]});
        fs::write(&path, look.to_string()).unwrap();
        let preview = store.stage(root, Kind::Folder).unwrap();
        assert_eq!(json!(preview)["interactions"]["spatial"][0]["target"], key);
        store.finish(&preview.info.pack_id, false).unwrap();
    }
    let mut modified = zone.clone();
    modified["volume"] = volume;
    modified["volume"]["size"][1] = json!(0);
    for key in [
        "root",
        "index:1",
        "index:00",
        "node:other",
        "bone:head",
        "node:邮袋",
    ] {
        let mut z = if key == "node:邮袋" {
            modified.clone()
        } else {
            zone.clone()
        };
        z["target"] = json!(key);
        look["interactions"] = json!({"spatial":[z]});
        fs::write(&path, look.to_string()).unwrap();
        assert!(store.stage(root, Kind::Folder).is_err(), "{key}");
    }
}

impl Packs {
    pub(in crate::packs) fn fixture_action_model(&self) -> String {
        let source = tempdir().unwrap();
        let file = source.path().join("actor.glb");
        let (mut doc, mut bin) = triangle();
        add_motion(&mut doc, &mut bin);
        fs::write(&file, encode(&doc.to_string(), &bin)).unwrap();
        let id = self.stage(&file, Kind::Model).unwrap().info.pack_id;
        self.finish(&id, true).unwrap();
        id
    }
}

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
    let profiles = Profiles::open(home.path().into());
    let inventory = json!(reopened.inventory(&profiles).unwrap());
    let revision = inventory[0]["modelRevision"].as_str().unwrap();
    assert_eq!(summary["modelRevision"], revision);
    assert_eq!(
        reopened.bound_model(id, 0, true, Some(revision)).unwrap(),
        data
    );
    assert!(reopened.bound_model(id, 0, true, Some("17")).is_err());
    fs::write(reopened.dir.join(id).join(FILE), b"changed").unwrap();
    assert!(reopened.model(id, 0, false).is_err());
    assert!(reopened.bound_model(id, 0, true, Some(revision)).is_err());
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
    assert_eq!(
        STANDARD.encode(reopened.still(id, None, false).unwrap()),
        preview.preview
    );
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

impl Packs {
    pub(crate) fn solo_model_fixture(
        &self,
        kind: &str,
        permission: Option<bool>,
    ) -> (String, Vec<u8>) {
        let source = tempdir().unwrap();
        let root = source.path();
        let (mut doc, mut bin) = if kind == "vrm" {
            let (doc, bin, _) = humanoid();
            (doc, bin)
        } else {
            triangle()
        };
        let file = match kind {
            "mixed" => {
                let (_, mut appearance) = write_mixed(root);
                appearance["poster"] = json!("still.png");
                fs::write(root.join("art/appearance.json"), appearance.to_string()).unwrap();
                add_motion(&mut doc, &mut bin);
                let animation = doc["animations"][0].clone();
                doc["animations"] = json!([animation, animation]);
                root.join("art/figure.glb")
            }
            "vrm" => root.join("subject.vrm"),
            _ => root.join("subject.glb"),
        };
        if let Some(allowed) = permission {
            if kind == "vrm" {
                doc["extensions"]["VRMC_vrm"]["meta"]["allowRedistribution"] = json!(allowed);
            } else {
                doc["asset"]["extras"] = json!({"author":"Creator","allowRedistribution":allowed});
            }
        }
        let data = encode(&doc.to_string(), &bin);
        fs::write(&file, &data).unwrap();
        let preview = if kind == "mixed" {
            self.stage(root, Kind::Folder)
        } else {
            self.stage(&file, Kind::Model)
        }
        .unwrap();
        let id = preview.info.pack_id;
        self.finish(&id, true).unwrap();
        assert!(self.export(&id, root).is_err());
        (id, data)
    }
}

#[test]
fn v3_binds_clip_zero_and_rejects_a_stale_model_handle_after_reinstallation() {
    let home = tempdir().unwrap();
    let source = tempdir().unwrap();
    let root = source.path();
    let (_, mut appearance) = write_mixed(root);
    let (mut doc, mut bin) = triangle();
    doc["nodes"][0]["name"] = json!("hand");
    add_motion(&mut doc, &mut bin);
    let data = encode(&doc.to_string(), &bin);
    fs::write(root.join("art/figure.glb"), &data).unwrap();
    appearance.as_object_mut().unwrap().remove("assets");
    appearance.as_object_mut().unwrap().remove("actions");
    fs::write(root.join("art/appearance.json"), appearance.to_string()).unwrap();
    fs::write(root.join("manifest.json"),json!({"format":"ai-fairy","schemaVersion":3,"name":"Solo","appearance":"art/appearance.json",
    "actionLibrary":"library.json","actionBindings":"bindings.json"}).to_string()).unwrap();
    fs::write(
        root.join("library.json"),
        include_bytes!("../../../../../../schemas/ai-fairy-actions-v1.sample.json"),
    )
    .unwrap();
    let binding = json!({"picnic:bite":[{"clip":0,"inMs":100,"outMs":1200,"markers":[
        {"id":"catch","atMs":450,"node":"hand"},{"id":"end","atMs":1100,"node":"missing"}
    ]}]});
    fs::write(root.join("bindings.json"), binding.to_string()).unwrap();
    let packs = Packs::new(home.path().into());
    let mut previous = None;
    for _ in 0..2 {
        let preview = packs.stage(root, Kind::Folder).unwrap();
        let summary = json!(preview);
        let id = preview.info.pack_id;
        packs.finish(&id, true).unwrap();
        let plan = serde_json::to_value(
            packs
                .atomic_plan(&id, "picnic:bite", false, None, None)
                .unwrap(),
        )
        .unwrap();
        assert_eq!(plan["candidates"], json!([]));
        let model = &plan["modelBinding"];
        assert_eq!(model["packId"], id);
        let first = &model["slots"][0];
        assert_eq!(first["action"], "picnic:bite");
        let clip = &first["clips"][0];
        assert_eq!(clip["index"], 0);
        assert_eq!(clip["cut"]["inMs"], 100);
        assert_eq!(clip["cut"]["markers"][0]["node"], "hand");
        assert!(clip["cut"]["markers"][1].get("node").is_none());
        let revision = model["revision"].as_str().unwrap();
        assert_eq!(summary["modelRevision"], revision);
        let idle = json!(packs.plan(&id, "idle", false).unwrap());
        assert_eq!(idle["modelRevision"], revision);
        assert_eq!(plan["modelRevision"], revision);
        assert_eq!(
            packs.bound_model(&id, 0, false, Some(revision)).unwrap(),
            data
        );
        if previous.is_some() {
            assert!(packs
                .bound_model(&id, 0, true, previous.as_deref())
                .is_err());
            assert!(packs
                .bound_model(&id, 0, false, previous.as_deref())
                .is_err())
        }
        previous = Some(revision.to_owned());
    }
    for (key, value) in [("clip", 1), ("inMs", 1199), ("outMs", 2600)] {
        let mut invalid = binding.clone();
        invalid["picnic:bite"][0][key] = json!(value);
        fs::write(root.join("bindings.json"), invalid.to_string()).unwrap();
        assert!(packs.stage(root, Kind::Folder).is_err());
    }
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

// Reuse the inspection test's single generator run. Only the installation
// directory survives between preview and reopening the wardrobe.
pub(super) fn round_trip_matrix(source: tempfile::TempDir, folder: &std::path::Path) {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    for n in 1..=7 {
        let name = format!("E{n:02}.glb");
        assert!(
            packs.stage(&folder.join(&name), Kind::Model).is_err(),
            "{name}"
        );
        assert!(packs.pending.lock().unwrap().is_none(), "{name}");
        assert!(packs.list().unwrap().is_empty(), "{name}");
        assert!(
            fs::read_dir(home.path()).unwrap().next().is_none(),
            "{name}"
        );
    }

    let mut saved = Vec::new();
    for n in 1..=9 {
        let (name, kind) = match n {
            1 | 2 => (format!("M{n:02}.glb"), Kind::Model),
            3 => ("M03.vrm".into(), Kind::Model),
            _ => (format!("M{n:02}"), Kind::Folder),
        };
        let path = folder.join(&name);
        let preview = packs
            .stage(&path, kind)
            .unwrap_or_else(|error| panic!("{name}: {error}"));
        let id = &preview.info.pack_id;
        assert!(!packs.contains(id), "{name}");
        let plans = |action| serde_json::to_value(packs.plan(id, action, true).unwrap()).unwrap();
        let idle = plans("idle");
        let touched = plans("touched");
        let flat = (5..=8).contains(&n);
        assert_eq!(
            touched["resolvedAction"],
            if flat { "idle" } else { "touched" },
            "{name}"
        );
        assert_eq!(
            touched["candidates"].as_array().unwrap().len(),
            usize::from(flat),
            "{name}"
        );
        assert_eq!(touched["posterAvailable"], n == 4, "{name}");
        assert_eq!(touched.get("model").is_some(), n != 8, "{name}");
        assert_eq!(
            touched["preferred"],
            match n {
                5 => json!("3d"),
                6 => json!("2d"),
                _ => Value::Null,
            },
            "{name}"
        );
        if (4..=7).contains(&n) {
            assert_eq!(
                touched["model"]["clips"],
                json!({"idle":0,"touched":1}),
                "{name}"
            );
        }
        if n == 9 {
            assert_eq!(touched["regions"][0]["id"], "head");
            assert_eq!(touched["regions"][1]["id"], "body");
        }

        let model = if n == 8 {
            assert!(packs.model(id, 0, true).is_err());
            None
        } else {
            let original = match n {
                4..=7 => path.join("shape.glb"),
                9 => path.join("pilot.vrm"),
                _ => path,
            };
            let bytes = fs::read(original).unwrap();
            assert!(packs.model(id, 0, true).unwrap() == bytes, "{name}");
            Some(bytes)
        };
        assert_eq!(preview.preview.is_empty(), !(4..=8).contains(&n), "{name}");
        let image_id = flat.then_some(0);
        if !preview.preview.is_empty() {
            assert!(
                STANDARD.encode(packs.still(id, image_id, true).unwrap()) == preview.preview,
                "{name}"
            );
        }
        packs.finish(id, true).unwrap();
        saved.push((
            name,
            id.clone(),
            idle,
            touched,
            model,
            image_id,
            preview.preview,
        ));
    }
    drop(packs);
    source.close().unwrap();
    assert!(!folder.exists());
    let reopened = Packs::new(home.path().into());
    assert_eq!(reopened.list().unwrap().len(), 9);
    for (name, id, idle, touched, model, image_id, image) in saved {
        for (action, expected) in [("idle", idle), ("touched", touched)] {
            let actual = reopened.plan(&id, action, false).unwrap();
            assert_eq!(
                serde_json::to_value(actual).unwrap(),
                expected,
                "{name} {action}"
            );
        }
        match model {
            Some(bytes) => assert!(reopened.model(&id, 0, false).unwrap() == bytes, "{name}"),
            None => assert!(reopened.model(&id, 0, false).is_err(), "{name}"),
        }
        if !image.is_empty() {
            assert!(
                STANDARD.encode(reopened.still(&id, image_id, false).unwrap()) == image,
                "{name}"
            );
        }
    }
}

impl Packs {
    pub(crate) fn solo_animated_fixture(&self, kind: &str) -> (String, Vec<u8>) {
        let source = tempdir().unwrap();
        let root = source.path();
        let (_, mut appearance) = write_mixed(root);
        let (mut doc, mut bin) = triangle();
        add_motion(&mut doc, &mut bin);
        let spec: &[u8] = if kind == "vrm" {
            include_bytes!("../../../../../../schemas/picnic/vrm/bindings.json")
        } else {
            include_bytes!("../../../../../../schemas/picnic/glb/bindings.json")
        };
        let mut binding: serde_json::Value = serde_json::from_slice(spec).unwrap();
        let pool = binding["picnic:bite"].as_array_mut().unwrap();
        if kind == "mixed" {
            pool.push(json!({"asset":"a"}));
        } else {
            appearance.as_object_mut().unwrap().remove("assets");
            appearance.as_object_mut().unwrap().remove("actions");
        }
        let path = if kind == "vrm" {
            let (vrm, _, _) = humanoid();
            for field in ["nodes", "scenes", "extensions"] {
                doc[field] = vrm[field].clone();
            }
            let meta = &mut doc["extensions"]["VRMC_vrm"]["meta"];
            meta.as_object_mut().unwrap().remove("thumbnailImage");
            meta["allowRedistribution"] = true.into();
            appearance["model"]["type"] = json!("vrm");
            appearance["model"]["src"] = json!("figure.vrm");
            root.join("art/figure.vrm")
        } else {
            doc["nodes"][0]["name"] = json!("hand");
            doc["asset"]["extras"] = json!({"author":"Fixture","allowRedistribution":true});
            root.join("art/figure.glb")
        };
        let bytes = encode(&doc.to_string(), &bin);
        fs::write(path, &bytes).unwrap();
        fs::write(root.join("manifest.json"),json!({"format":"ai-fairy","schemaVersion":3,"name":"Solo","appearance":"art/appearance.json",
        "actionLibrary":"library.json","actionBindings":"bindings.json"}).to_string()).unwrap();
        fs::write(root.join("art/appearance.json"), appearance.to_string()).unwrap();
        fs::write(
            root.join("library.json"),
            include_bytes!("../../../../../../schemas/picnic/actions.json"),
        )
        .unwrap();
        fs::write(root.join("bindings.json"), binding.to_string()).unwrap();
        let id = self.stage(root, Kind::Folder).unwrap().info.pack_id;
        self.finish(&id, true).unwrap();
        (id, bytes)
    }
}
