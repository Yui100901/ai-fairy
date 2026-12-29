use super::*;
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

fn change(store: &mut Store, id: PetId, rev: u64, fields: Value) -> Result<Snapshot, String> {
    let patch = serde_json::from_value(fields).map_err(|e| e.to_string())?;
    store.edit(id, Some(rev), |pet| pet.apply(patch))
}

fn location() -> Position {
    Position {
        monitor: "secondary".into(),
        x: 52.25,
        y: -7.5,
    }
}

#[test]
fn a05_same_appearance_but_independent_identity_position_and_settings() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let id = PetId::Codex;
    let other = PetId::Antigravity;
    let initial = profiles.store().unwrap().snapshot.clone();
    assert_eq!(initial.status, Status::Ready);
    assert!(!dir.path().join("profiles.json").exists());

    profiles.save_position("codex", Some(location())).unwrap();
    profiles.save_position("codex", Some(location())).unwrap();
    assert!(!dir.path().join("profiles.backup.json").exists());
    let mut store = profiles.store().unwrap();
    let a = change(
        &mut store,
        id,
        0,
        json!({
            "name": " 雪球 ", "appearance":"antigravity", "voice":" 柔和 ",
            "alerts":false, "mode":"resident", "scale":1.25
        }),
    )
    .unwrap();
    assert_eq!(a.config.pet(id).name, "雪球");
    assert_eq!(a.config.pet(id).generation, 1);
    assert_eq!(a.config.pet(id).revision, 1);
    assert_eq!(a.config.pet(id).voice, "柔和");
    assert_eq!(a.config.pet(id).appearance, a.config.pet(other).appearance);
    assert_eq!(a.config.pet(other), initial.config.pet(other));
    assert!(change(&mut store, id, 0, json!({"name":"过期"})).is_err());
    let b = change(&mut store, other, 0, json!({"name":"豆豆","scale":0.75})).unwrap();
    assert_eq!(b.config.pet(id), a.config.pet(id));
    drop(store);
    let reopened = Profiles::open(dir.path().into());
    assert_eq!(reopened.store().unwrap().snapshot, b);
    assert_eq!(reopened.position("codex"), Some(location()));
    assert_eq!(reopened.position("antigravity"), None);
    assert_eq!(reopened.scale("codex"), 1.25);
    let data = serde_json::to_value(&b).unwrap();
    assert_eq!(data["schemaVersion"], 3);
    assert_eq!(data["hasBackup"], true);
    assert_eq!(data["pets"][0]["accountRef"], Value::Null);
    assert_eq!(data["pets"][1]["id"], "antigravity");
    assert_eq!(data["status"], "ready");
}

#[test]
fn account_switches_and_rebinds_invalidate_old_generations() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    let id = PetId::Codex;
    let original = store.snapshot.config.pet(PetId::Antigravity).clone();
    let alias = "acct-1234567890abcdef";
    let p = store
        .edit(id, None, |pet| {
            pet.bind(id, Some(alias.into()));
            pet.validate()
        })
        .unwrap();
    assert_eq!(p.config.pet(id).generation, 2);
    let renamed = change(
        &mut store,
        id,
        0,
        json!({"name":"小龙","app":"antigravity","mode":"follow"}),
    )
    .unwrap();
    assert_eq!(renamed.config.pet(id).generation, 2);
    assert_eq!(renamed.config.pet(id).account_ref.as_deref(), Some(alias));
    let changed = change(&mut store, id, 1, json!({"runtime":"antigravity"})).unwrap();
    assert_eq!(changed.config.pet(id).generation, 3);
    assert_eq!(changed.config.pet(id).account_ref, None);
    assert_eq!(changed.config.pet(PetId::Antigravity), &original);
}

#[test]
fn visual_projection_exposes_runtime_and_shortcuts_but_no_account_data() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    assert!(main_only("main").is_ok());
    for label in ["pet-codex", "pet-antigravity", "other"] {
        assert!(main_only(label).is_err());
    }
    for label in ["main", "codex", "pet-codex-other"] {
        assert!(profiles.visual(label).is_err());
    }
    let visual = profiles.visual("pet-antigravity").unwrap();
    assert_eq!(
        serde_json::to_value(visual).unwrap(),
        json!({
            "name":"星星", "id":"antigravity", "appearance":"antigravity",
            "scale":1.0,"app":"antigravity","revision":0,"packId":null,
            "runtime":"antigravity","shortcuts":["ball","snack","sleep"]
        })
    );
    assert!(profiles.save_position("unknown", None).is_err());
}

#[test]
fn unsupported_fields_or_invalid_values_never_change_a_valid_config() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    for fields in [
        json!({"name":"   "}),
        json!({"name":"1234567890123"}),
        json!({"name":"a\nb"}),
        json!({"voice":"a".repeat(49)}),
        json!({"scale":0.74}),
        json!({"scale":1.51}),
        json!({"appearance":"unknown"}),
        json!({"id":"antigravity"}),
        json!({"revision":4}),
        json!({"mode":"unknown"}),
        json!({"shortcuts":["ball","ball"]}),
        json!({"shortcuts":["unknown"]}),
        json!({"shortcuts":["ball","snack","sleep","spin","head"]}),
        json!({"accountRef":"forbidden"}),
        json!({"position":null}),
        json!({"runtime":"untrusted"}),
        json!({"token":"forbidden"}),
    ] {
        assert!(change(&mut store, PetId::Codex, 0, fields).is_err());
    }
    assert_eq!(store.snapshot.config, Config::default());
    assert!(!dir.path().join("profiles.json").exists());
}

#[test]
fn migrates_v0_without_overwriting_until_explicit_edit() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let path = root.join("profiles.json");
    let bytes =
        br#"{"schemaVersion":0,"pets":[{"id":"antigravity","name":"Mint","appearance":"codex"}]}"#;
    fs::write(&path, bytes).unwrap();
    let mut store = Store::open(root.into());
    assert_eq!(store.snapshot.config.pet(PetId::Antigravity).name, "Mint");
    assert_eq!(
        store.snapshot.config.pet(PetId::Antigravity).appearance,
        PetId::Codex
    );
    assert_eq!(fs::read(&path).unwrap(), bytes);
    change(&mut store, PetId::Codex, 0, json!({"name":"Coco"})).unwrap();
    assert_eq!(fs::read(root.join("profiles.backup.json")).unwrap(), bytes);
    assert_eq!(Store::open(root.into()).snapshot, store.snapshot);
}

#[test]
fn v2_migration_preserves_modes_and_allows_empty_or_ordered_shortcuts_per_pet() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let path = root.join("profiles.json");
    let mut old = serde_json::to_value(Config::default()).unwrap();
    old["schemaVersion"] = json!(2);
    old["pets"][0]["mode"] = json!("resident");
    old["pets"][1]["mode"] = json!("follow");
    old["pets"][1]["app"] = json!("codex");
    for pet in old["pets"].as_array_mut().unwrap() {
        pet.as_object_mut().unwrap().remove("shortcuts");
    }
    let bytes = serde_json::to_vec(&old).unwrap();
    fs::write(&path, &bytes).unwrap();
    let mut store = Store::open(root.into());
    assert_eq!(store.snapshot.status, Status::Ready);
    assert_eq!(
        store.snapshot.config.pet(PetId::Codex).shortcuts,
        default_shortcuts()
    );
    assert_eq!(fs::read(&path).unwrap(), bytes);
    change(&mut store, PetId::Codex, 0, json!({"shortcuts":[]})).unwrap();
    assert_eq!(fs::read(root.join("profiles.backup.json")).unwrap(), bytes);
    change(
        &mut store,
        PetId::Antigravity,
        0,
        json!({"shortcuts":["heart","spin","head","jump"]}),
    )
    .unwrap();
    let profiles = Profiles::open(root.into());
    let first = profiles.visual("pet-codex").unwrap();
    assert!(first.shortcuts.is_empty());
    let second = profiles.visual("pet-antigravity").unwrap();
    assert_eq!(second.runtime, PetId::Antigravity);
    assert_eq!(
        second.shortcuts,
        [
            Shortcut::Heart,
            Shortcut::Spin,
            Shortcut::Head,
            Shortcut::Jump
        ]
    );
    assert_eq!(
        profiles.bindings(),
        [
            (PetId::Codex, Mode::Resident, PetId::Codex),
            (PetId::Antigravity, Mode::Follow, PetId::Codex),
        ]
    );
    assert_eq!(
        profiles
            .store()
            .unwrap()
            .snapshot
            .config
            .pet(PetId::Antigravity)
            .generation,
        1
    );
}

#[test]
fn desktop_triggers_are_independent_of_dsh_chat_and_balance_opt_in() {
    use PetId::{Codex, Dsh};
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let edit = |id, rev, patch| change(&mut profiles.store().unwrap(), id, rev, patch).unwrap();
    edit(Codex, 0, json!({"app":"dsh","mode":"follow"}));
    assert_eq!(profiles.bindings()[0], (Codex, Mode::Follow, Dsh));
    assert_eq!(profiles.visual("pet-codex").unwrap().runtime, Codex);
    assert!(!profiles.dsh_enabled());
    edit(
        Dsh,
        0,
        json!({"dshEnabled":true,"app":"codex","mode":"follow"}),
    );
    assert_eq!(profiles.bindings()[2], (Dsh, Mode::Follow, Codex));
    assert_eq!(profiles.visual("pet-dsh").unwrap().runtime, Dsh);
    assert!(!profiles.dsh_balance_enabled());
    edit(Dsh, 1, json!({"dshEnabled":false}));
    assert_eq!(profiles.bindings().len(), 2);
    edit(Dsh, 2, json!({"dshEnabled":true}));
    assert_eq!(profiles.bindings()[2], (Dsh, Mode::Follow, Codex));
    assert!(!profiles.dsh_balance_enabled());
}

#[test]
fn recovery_archives_corrupt_original_and_does_not_poison_good_backup() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut store = Store::open(root.into());
    let id = PetId::Codex;
    change(&mut store, id, 0, json!({"name":"第一版"})).unwrap();
    change(&mut store, id, 1, json!({"name":"第二版"})).unwrap();
    let path = root.join("profiles.json");
    let backup = root.join("profiles.backup.json");
    let previous_bytes = fs::read(&backup).unwrap();
    fs::write(&path, b"damaged").unwrap();
    let mut store = Store::open(root.into());
    assert_eq!(store.snapshot.status, Status::Damaged);
    assert!(store.snapshot.has_backup);
    assert!(change(&mut store, id, 0, json!({"name":"第三版"})).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"damaged");
    let restored = store.recover(Recovery::Backup).unwrap();
    assert_eq!(restored.config.pet(id).name, "第一版");
    assert_eq!(Store::open(root.into()).snapshot, restored);
    assert_eq!(fs::read(backup).unwrap(), previous_bytes);
    assert!(fs::read_dir(root).unwrap().flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .starts_with("profiles.corrupt-")
            && fs::read(entry.path()).unwrap() == b"damaged"
    }));
    assert!(store.recover(Recovery::Defaults).is_err());
}

#[test]
fn duplicate_ids_or_unknown_fields_require_explicit_recovery() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut json = serde_json::to_value(Config::default()).unwrap();
    json["pets"][1]["id"] = json!("codex");
    fs::write(root.join("profiles.json"), json.to_string()).unwrap();
    let mut store = Store::open(root.into());
    assert_eq!(store.snapshot.status, Status::Damaged);
    assert!(store.recover(Recovery::Backup).is_err());
    assert_eq!(
        store.recover(Recovery::Defaults).unwrap().config,
        Config::default()
    );
    json["pets"][1]["id"] = json!("antigravity");
    json["pets"][1]["token"] = json!("unexpected");
    fs::write(root.join("profiles.json"), json.to_string()).unwrap();
    assert_eq!(Store::open(root.into()).snapshot.status, Status::Damaged);
}

#[test]
fn future_schema_or_unreadable_path_is_never_overwritten() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("profiles.json");
    let future = br#"{"schemaVersion":9,"extra":true}"#;
    fs::write(&file, future).unwrap();
    let mut store = Store::open(dir.path().into());
    assert_eq!(store.snapshot.status, Status::Future);
    assert!(store.recover(Recovery::Defaults).is_err());
    assert!(change(&mut store, PetId::Codex, 0, json!({"name":"Test"})).is_err());
    assert_eq!(fs::read(&file).unwrap(), future);
    assert_eq!(Store::open(file).snapshot.status, Status::Unavailable);
}

#[test]
fn interrupted_writes_and_concurrent_writers_keep_last_good_data() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut stale = Store::open(root.into());
    let mut store = Store::open(root.into());
    let id = PetId::Codex;
    let initial = change(&mut store, id, 0, json!({"name":"first"})).unwrap();
    assert!(change(&mut stale, id, 0, json!({"name":"concurrent"})).is_err());
    fs::write(root.join(".profiles-pending-orphan"), b"partial").unwrap();
    fs::create_dir(root.join("profiles.backup.json")).unwrap();
    assert!(change(&mut store, id, 1, json!({"name":"second"})).is_err());
    assert_eq!(store.snapshot, initial);
    assert_eq!(Store::open(root.into()).snapshot, initial);
}

#[test]
fn pack_switch_and_undo_are_per_pet_and_distinguish_missing_from_null() {
    let dir = tempdir().unwrap();
    let pack = "pack-123456789012345678901234";
    let id = PetId::Codex;
    let profiles = Profiles::open(dir.path().into());
    {
        let mut store = profiles.store().unwrap();
        assert!(change(&mut store, id, 0, json!({"packId":"../other"})).is_err());
        let first = change(&mut store, id, 0, json!({"packId":pack})).unwrap();
        assert_eq!(first.config.pet(id).pack_id.as_deref(), Some(pack));
        assert_eq!(first.config.pet(id).generation, 1);
        let renamed = change(&mut store, id, 1, json!({"name":"大白"})).unwrap();
        assert_eq!(renamed.config.pet(id).pack_id.as_deref(), Some(pack));
        assert_eq!(
            renamed
                .config
                .pet(id)
                .previous_look
                .as_ref()
                .unwrap()
                .pack_id,
            None
        );
    }
    let profiles = Profiles::open(dir.path().into());
    assert!(profiles.pack_referenced(pack));
    assert!(profiles.window_uses_pack("pet-codex", pack));
    assert!(!profiles.window_uses_pack("pet-antigravity", pack));
    {
        let mut store = profiles.store().unwrap();
        let reset = change(&mut store, id, 2, json!({"packId":null})).unwrap();
        assert!(reset.config.pet(id).pack_id.is_none());
        let prior = reset.config.pet(id).previous_look.as_ref().unwrap();
        assert_eq!(prior.pack_id.as_deref(), Some(pack));
        let undo = change(&mut store, id, 3, serde_json::to_value(prior).unwrap()).unwrap();
        assert_eq!(undo.config.pet(id).pack_id.as_deref(), Some(pack));
        assert_eq!(undo.config.pet(id).name, "大白");
        assert_eq!(undo.config.pet(id).generation, 1);
        assert_eq!(undo.config.pet(PetId::Antigravity).previous_look, None);
    }
}

#[test]
fn reads_profiles_written_before_external_packs_were_supported() {
    let dir = tempdir().unwrap();
    let mut data = serde_json::to_value(Config::default()).unwrap();
    for pet in data["pets"].as_array_mut().unwrap() {
        pet.as_object_mut().unwrap().remove("packId");
        pet.as_object_mut().unwrap().remove("previousLook");
    }
    fs::write(dir.path().join("profiles.json"), data.to_string()).unwrap();
    let profiles = Profiles::open(dir.path().into());
    assert_eq!(profiles.store().unwrap().snapshot.status, Status::Ready);
    assert_eq!(
        profiles.bindings()[0],
        (PetId::Codex, Mode::Manual, PetId::Codex)
    );
}

#[test]
fn a21_v1_pair_migration_opt_in_and_balance_are_independent() {
    let dir = tempdir().unwrap();
    let old_path = dir.path().join("profiles.json");
    let mut data = serde_json::to_value(Config::default()).unwrap();
    data["schemaVersion"] = json!(1);
    let pets = data["pets"].as_array_mut().unwrap();
    pets.pop();
    pets[0]["name"] = json!("故人");
    pets[1]["scale"] = json!(1.25);
    for profile in &mut *pets {
        profile.as_object_mut().unwrap().remove("dshEnabled");
        profile.as_object_mut().unwrap().remove("dshBalance");
    }
    let bytes = serde_json::to_vec(&data).unwrap();
    fs::write(&old_path, &bytes).unwrap();
    let profiles = Profiles::open(dir.path().into());
    assert_eq!(profiles.bindings().len(), 2);
    assert!(!profiles.dsh_enabled());
    assert_eq!(fs::read(&old_path).unwrap(), bytes);
    let initial = profiles.store().unwrap().snapshot.config.clone();
    assert_eq!(initial.pet(PetId::Codex).name, "故人");
    assert_eq!(initial.pet(PetId::Antigravity).scale, 1.25);
    let key = PetId::Dsh;
    let change_dsh = |rev, patch| change(&mut profiles.store().unwrap(), key, rev, patch);
    assert!(change_dsh(0, json!({"dshBalance":true})).is_err());
    assert!(change_dsh(0, json!({"mode":"follow"})).is_err());
    assert!(change(
        &mut profiles.store().unwrap(),
        PetId::Codex,
        0,
        json!({"runtime":"dsh"})
    )
    .is_err());
    let current = change_dsh(0, json!({"dshEnabled":true})).unwrap();
    assert_eq!(profiles.bindings().len(), 3);
    let target = ai_fairy::session::Target {
        pet_id: "dsh".into(),
        runtime: ai_fairy::session::Runtime::Dsh,
        generation: current.config.pet(key).generation,
        account_ref: None,
    };
    assert!(profiles.matches_target(&target));
    change_dsh(1, json!({"dshBalance":true})).unwrap();
    assert!(profiles.dsh_balance_enabled());
    change_dsh(2, json!({"dshBalance":false})).unwrap();
    assert!(!profiles.dsh_balance_enabled());
    assert!(profiles.matches_target(&target));
    change_dsh(3, json!({"dshEnabled":false})).unwrap();
    assert!(!profiles.matches_target(&target));
    assert_eq!(profiles.bindings().len(), 2);
    let reopened = Profiles::open(dir.path().into());
    assert_eq!(reopened.bindings().len(), 2);
    assert_eq!(
        &reopened.store().unwrap().snapshot.config.pets[..2],
        &initial.pets[..2]
    );
}

#[test]
fn deletion_protects_undo_across_restart_until_a_new_look_is_saved() {
    let dir = tempdir().unwrap();
    let pack = "pack-123456789012345678901234";
    let id = PetId::Antigravity;
    {
        let mut store = Store::open(dir.path().into());
        change(&mut store, id, 0, json!({"packId":pack})).unwrap();
        change(&mut store, id, 1, json!({"packId":null})).unwrap();
    }
    let profiles = Profiles::open(dir.path().into());
    assert_eq!(profiles.pack_protection(pack), Some("previous"));
    assert!(profiles.pack_referenced(pack));
    change(
        &mut profiles.store().unwrap(),
        id,
        2,
        json!({"appearance":"codex"}),
    )
    .unwrap();
    assert!(!profiles.pack_referenced(pack));
    change(
        &mut profiles.store().unwrap(),
        PetId::Dsh,
        0,
        json!({"packId":pack}),
    )
    .unwrap();
    assert_eq!(profiles.pack_protection(pack), Some("active"));
}

#[test]
fn a05_two_positions_survive_reopen_and_explicit_backup_recovery() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    let profiles = Profiles::open(dir.path().into());
    {
        let mut store = profiles.store().unwrap();
        for (id, name, scale) in [
            (PetId::Codex, "雪球", 0.75),
            (PetId::Antigravity, "豆豆", 1.5),
        ] {
            change(
                &mut store,
                id,
                0,
                json!({"name":name,"appearance":"codex","scale":scale}),
            )
            .unwrap();
        }
    }
    let right = Position {
        monitor: "primary".into(),
        x: 852.5,
        y: 330.0,
    };
    profiles.save_position("codex", Some(location())).unwrap();
    profiles
        .save_position("antigravity", Some(right.clone()))
        .unwrap();
    let pair = profiles.store().unwrap().snapshot.config.clone();
    drop(profiles);

    let reopened = Profiles::open(dir.path().into());
    assert_eq!(reopened.position("codex"), Some(location()));
    assert_eq!(reopened.position("antigravity"), Some(right));
    assert_eq!(reopened.store().unwrap().snapshot.config, pair);
    // Rotate the pair into the validated backup, then simulate a broken primary.
    change(
        &mut reopened.store().unwrap(),
        PetId::Codex,
        1,
        json!({"alerts":false}),
    )
    .unwrap();
    drop(reopened);
    fs::write(&path, b"partial").unwrap();
    let damaged = Profiles::open(dir.path().into());
    assert!(damaged.save_position("codex", None).is_err());
    assert_eq!(fs::read(path).unwrap(), b"partial");
    let restored = damaged.store().unwrap().recover(Recovery::Backup).unwrap();
    assert_eq!(restored.config, pair);
    assert_eq!(
        Profiles::open(dir.path().into())
            .store()
            .unwrap()
            .snapshot
            .config,
        pair
    );
}
