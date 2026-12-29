use super::*;

const FIRST: &str = "pack-123456789012345678901234";
const OTHER: &str = "pack-000000000000000000000000";

#[test]
fn projection_patch_switch_and_undo_do_not_cross_instances() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    let id = PetId::Codex;
    let settings = json!({"packId":FIRST,"view":{"yaw":180.0,"zoom":0.25,"x":1.0,"y":-1.0}});
    let first = change(
        &mut store,
        id,
        0,
        json!({"packId":FIRST,"modelSettings":settings}),
    )
    .unwrap();
    let renamed = change(&mut store, id, 1, json!({"name":"云朵","packId":FIRST})).unwrap();
    assert_eq!(
        renamed.config.pet(id).model_settings,
        first.config.pet(id).model_settings
    );
    assert_eq!(
        renamed.config.pet(id).previous_look,
        first.config.pet(id).previous_look
    );
    let other = change(&mut store, PetId::Antigravity, 0, json!({"packId":FIRST})).unwrap();
    let snapshot = serde_json::to_value(&other).unwrap();
    assert_eq!(snapshot["pets"][0]["modelSettings"], settings);
    assert!(snapshot["pets"][1].get("modelSettings").is_none());

    let reopened = Profiles::open(dir.path().into());
    let visual = |target| serde_json::to_value(reopened.visual(target).unwrap()).unwrap();
    assert_eq!(visual(id)["modelSettings"], settings);
    assert!(visual(id).get("previousLook").is_none());
    assert!(visual(PetId::Antigravity).get("modelSettings").is_none());

    let mut store = reopened.store().unwrap();
    let switched = change(&mut store, id, 2, json!({"packId":OTHER})).unwrap();
    let current = switched.config.pet(id);
    assert!(current.model_settings.is_none());
    let prior = serde_json::to_value(current.previous_look.as_ref().unwrap()).unwrap();
    assert_eq!(prior["modelSettings"], settings);
    let restored = change(&mut store, id, 3, prior).unwrap();
    assert_eq!(
        restored.config.pet(id).model_settings,
        first.config.pet(id).model_settings
    );
    let reset = change(&mut store, id, 4, json!({"modelSettings":null})).unwrap();
    let current = reset.config.pet(id);
    assert_eq!(current.pack_id.as_deref(), Some(FIRST));
    assert!(current.model_settings.is_none());
    let prior = serde_json::to_value(&current.previous_look).unwrap();
    assert_eq!(prior["modelSettings"], settings);
    let undo = change(&mut store, id, 5, prior).unwrap();
    assert_eq!(
        undo.config.pet(id).model_settings,
        first.config.pet(id).model_settings
    );
    let builtin = change(&mut store, id, 6, json!({"packId":null})).unwrap();
    assert!(builtin.config.pet(id).model_settings.is_none());
    assert_eq!(
        builtin.config.pet(id).generation,
        first.config.pet(id).generation
    );
}

#[test]
fn invalid_overrides_are_rejected_without_touching_files_or_previous_looks() {
    let dir = tempdir().unwrap();
    let id = PetId::Codex;
    let mut store = Store::open(dir.path().into());
    let path = dir.path().join("profiles.json");
    assert!(change(&mut store, id, 0, json!({"modelSettings":{"packId":FIRST}})).is_err());
    assert!(!path.exists());
    let first = change(
        &mut store,
        id,
        0,
        json!({
            "packId":FIRST,"modelSettings":{"packId":FIRST,"view":{"x":0.5}}
        }),
    )
    .unwrap();
    let data = fs::read(&path).unwrap();
    let mut doc: Value = serde_json::from_slice(&data).unwrap();
    assert_eq!(
        doc["pets"][0]["modelSettings"]["view"],
        json!({"yaw":0.0,"zoom":1.0,"x":0.5,"y":0.0})
    );
    for setting in [
        json!({}),
        json!({"packId":OTHER}),
        json!({"packId":FIRST,"view":{"yaw":-181}}),
        json!({"packId":FIRST,"view":{"zoom":0.24}}),
        json!({"packId":FIRST,"view":{"zoom":3.01}}),
        json!({"packId":FIRST,"view":{"x":1.01}}),
        json!({"packId":FIRST,"view":{"y":-1.01}}),
        json!({"packId":FIRST,"view":{"path":"untrusted"}}),
        json!({"packId":FIRST,"extra":"unknown"}),
    ] {
        assert!(
            change(&mut store, id, 1, json!({"modelSettings":setting})).is_err(),
            "{setting}"
        );
    }
    assert_eq!(store.snapshot, first);
    assert_eq!(fs::read(&path).unwrap(), data);
    doc["pets"][0]["previousLook"] =
        json!({"appearance":"codex","packId":OTHER,"modelSettings":{"packId":FIRST}});
    fs::write(&path, doc.to_string()).unwrap();
    assert_eq!(
        Store::open(dir.path().into()).snapshot.status,
        Status::Damaged
    );
}

#[test]
fn clip_overrides_survive_restart_and_skip_the_other_pet_and_previous_pack() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    let id = PetId::Codex;
    let settings = json!({"packId":FIRST, "clips":{"idle":1,"touched":2,"happy":null}});
    let first = change(
        &mut store,
        id,
        0,
        json!({"packId":FIRST,"modelSettings":settings}),
    )
    .unwrap();
    assert!(first
        .config
        .pet(PetId::Antigravity)
        .model_settings
        .is_none());
    let reopened = Profiles::open(dir.path().into());
    let saved = serde_json::to_value(reopened.visual(id).unwrap()).unwrap();
    assert_eq!(saved["modelSettings"], settings);
    for map in [json!({"weird":0}), json!({"touched":128})] {
        assert!(change(
            &mut store,
            id,
            1,
            json!({"modelSettings":{"packId":FIRST,"clips":map}})
        )
        .is_err());
    }
    let switched = change(&mut store, id, 1, json!({"packId":OTHER})).unwrap();
    assert!(switched.config.pet(id).model_settings.is_none());
    let before = serde_json::to_value(&switched.config.pet(id).previous_look).unwrap();
    assert_eq!(before["modelSettings"], settings);
}
