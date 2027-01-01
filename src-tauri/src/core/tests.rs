use super::*;
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

fn change(store: &mut Store, id: PetId, rev: u64, fields: Value) -> Result<Snapshot, String> {
    let patch = serde_json::from_value(fields).map_err(|e| e.to_string())?;
    store
        .edit_profile(id, rev, patch, |_, _| Ok(()))
        .map(|(snapshot, _)| snapshot)
}

fn location() -> Position {
    Position {
        monitor: "secondary".into(),
        x: 52.25,
        y: -7.5,
    }
}

#[test]
fn part_design_is_private_to_one_owner_and_one_immutable_installation() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let owner = PetId::Codex;
    let other = PetId::Antigravity;
    let a = "pack-123456789012345678901234";
    let b = "pack-123456789012345678901235";
    let raw = json!({"packId":a,"interactions":{"rules":[
        {"id":"blocked","partId":"body","gesture":"tap","disabled":true}]}});
    {
        let mut store = profiles.store().unwrap();
        change(&mut store, owner, 0, json!({"packId":a})).unwrap();
        change(&mut store, other, 0, json!({"packId":a})).unwrap();
        assert!(change(&mut store, owner, 1, json!({"packId":b,"partDesign":raw})).is_err());
        assert!(change(
            &mut store,
            owner,
            1,
            json!({"partDesign":{"packId":b,"interactions":{}}})
        )
        .is_err());
        change(&mut store, owner, 1, json!({"partDesign":raw})).unwrap();
        assert!(change(&mut store, owner, 1, json!({"partDesign":null})).is_err());
    }
    drop(profiles);
    let profiles = Profiles::open(dir.path().into());
    assert!(profiles.current_design(other, a, None).unwrap().is_none());
    assert!(profiles.current_design(owner, a, Some(1)).is_err());
    assert!(profiles.current_design(owner, b, None).is_err());
    assert_eq!(
        json!(profiles.current_design(owner, a, Some(2)).unwrap())["interactions"],
        raw["interactions"]
    );
    {
        let mut store = profiles.store().unwrap();
        change(&mut store, owner, 2, json!({"packId":b})).unwrap();
        assert!(store
            .snapshot
            .config
            .pet(owner)
            .part_designs
            .contains_key(a));
    }
    assert!(profiles.current_design(owner, b, None).unwrap().is_none());
    {
        let mut store = profiles.store().unwrap();
        change(&mut store, owner, 3, json!({"packId":a})).unwrap();
        change(&mut store, owner, 4, json!({"partDesign":null})).unwrap();
    }
    assert!(profiles.current_design(owner, a, None).unwrap().is_none());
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
            "networkStrip":"hover", "alerts":false, "mode":"resident", "scale":1.25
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
    assert_eq!(
        reopened.visual(id).unwrap().network_strip,
        NetworkStrip::Hover
    );
    assert_eq!(
        reopened.visual(other).unwrap().network_strip,
        NetworkStrip::Off
    );
    assert!(change(
        &mut reopened.store().unwrap(),
        id,
        1,
        json!({"networkStrip":"grant"})
    )
    .is_err());
    assert_eq!(reopened.position("codex"), Some(location()));
    assert_eq!(reopened.position("antigravity"), None);
    assert_eq!(reopened.group_scales("codex"), [1.25]);
    let data = serde_json::to_value(&b).unwrap();
    assert_eq!(data["schemaVersion"], VERSION);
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
            pet.bind(Provider::Codex, Some(alias.into()));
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
    for label in ["main", "pet-codex", "pet-codex-other"] {
        assert!(PetId::parse(label).is_err());
    }
    let visual = profiles.visual(PetId::Antigravity).unwrap();
    assert_eq!(
        serde_json::to_value(visual).unwrap(),
        json!({
            "name":"星星", "id":"antigravity", "appearance":"antigravity",
            "networkStrip":"off",
            "scale":1.0,"app":"antigravity","revision":0,"packId":null,
            "group":{"mode":"sync","copies":[]},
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
        json!({"scale":0.45}),
        json!({"scale":5.05}),
        json!({"scale":0.74}),
        json!({"scale":0.76}),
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
fn earlier_versions_stay_isolated_and_unchanged() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    for version in 0..VERSION {
        let bytes = serde_json::to_vec(&json!({"schemaVersion":version,"pets":[]})).unwrap();
        fs::write(&path, &bytes).unwrap();
        let mut store = Store::open(dir.path().into());
        assert_eq!(store.snapshot.status, Status::Future);
        assert!(store.recover(Recovery::Defaults).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}

#[test]
fn current_format_preserves_modes_and_allows_empty_or_ordered_shortcuts_per_pet() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let path = root.join("profiles.json");
    let mut old = serde_json::to_value(Config::default()).unwrap();
    old["pets"][0]["mode"] = json!("resident");
    old["pets"][1]["mode"] = json!("follow");
    old["pets"][1]["app"] = json!("codex");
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
    let first = profiles.visual(PetId::Codex).unwrap();
    assert!(first.shortcuts.is_empty());
    let second = profiles.visual(PetId::Antigravity).unwrap();
    assert_eq!(second.runtime, Provider::Antigravity);
    assert_eq!(
        serde_json::to_value(&second.shortcuts).unwrap(),
        json!(["heart", "spin", "head", "jump"])
    );
    assert_eq!(
        profiles.bindings(),
        [
            (PetId::Codex, Mode::Resident, Provider::Codex),
            (PetId::Antigravity, Mode::Follow, Provider::Codex),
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
    profiles
        .store()
        .unwrap()
        .snapshot
        .config
        .require_mut(Dsh)
        .unwrap()
        .enabled = true;
    let edit = |id, rev, patch| change(&mut profiles.store().unwrap(), id, rev, patch).unwrap();
    edit(Codex, 0, json!({"app":"dsh","mode":"follow"}));
    assert_eq!(profiles.bindings()[0], (Codex, Mode::Follow, Provider::Dsh));
    assert_eq!(
        profiles.visual(PetId::Codex).unwrap().runtime,
        Provider::Codex
    );
    assert!(!profiles.dsh_enabled());
    edit(
        Dsh,
        0,
        json!({"dshEnabled":true,"app":"codex","mode":"follow"}),
    );
    assert_eq!(profiles.bindings()[2], (Dsh, Mode::Follow, Provider::Codex));
    assert_eq!(profiles.visual(PetId::Dsh).unwrap().runtime, Provider::Dsh);
    assert!(!profiles.dsh_balance_enabled());
    edit(Dsh, 1, json!({"dshEnabled":false}));
    assert_eq!(profiles.bindings().len(), 3);
    edit(Dsh, 2, json!({"dshEnabled":true}));
    assert_eq!(profiles.bindings()[2], (Dsh, Mode::Follow, Provider::Codex));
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
    let mut expected = Config {
        roster_revision: 1,
        ..Config::default()
    };
    expected.refresh_chat(&Config::default(), true);
    assert_eq!(store.recover(Recovery::Defaults).unwrap().config, expected);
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
fn failed_position_write_keeps_both_the_loaded_and_on_disk_position() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    profiles.save_position("codex", Some(location())).unwrap();
    let file = dir.path().join("profiles.json");
    let original = fs::read(&file).unwrap();
    fs::create_dir(dir.path().join("profiles.backup.json")).unwrap();
    let new = Position {
        x: 815.0 / 1.5,
        y: 160.0 / 1.5,
        ..location()
    };
    let error = profiles.save_position("codex", Some(new)).unwrap_err();
    assert_ne!(error, READBACK_ERROR);
    assert_eq!(profiles.position("codex"), Some(location()));
    assert_eq!(fs::read(file).unwrap(), original);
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
    assert!(profiles.window_uses_pack(PetId::Codex, pack));
    assert!(!profiles.window_uses_pack(PetId::Antigravity, pack));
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
fn a21_official_opt_in_and_balance_are_independent() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    profiles
        .store()
        .unwrap()
        .snapshot
        .config
        .require_mut(PetId::Dsh)
        .unwrap()
        .enabled = true;
    let initial = profiles.store().unwrap().snapshot.config.clone();
    let key = PetId::Dsh;
    let change_dsh = |rev, patch| change(&mut profiles.store().unwrap(), key, rev, patch);
    assert!(change_dsh(0, json!({"dshBalance":true})).is_err());
    let current = change_dsh(0, json!({"dshEnabled":true})).unwrap();
    assert_eq!(profiles.bindings().len(), 3);
    let target = ai_fairy::session::Target {
        direct: None,
        session_id: None,
        pet_id: "dsh".into(),
        runtime: Some(ai_fairy::session::Runtime::Dsh),
        generation: current.config.pet(key).generation,
        account_ref: None,
    };
    assert!(profiles.matches_target(&target));
    change_dsh(1, json!({"dshBalance":true})).unwrap();
    assert!(profiles.dsh_balance_enabled());
    change_dsh(2, json!({"dshBalance":false})).unwrap();
    assert!(!profiles.dsh_balance_enabled());
    assert!(profiles.matches_target(&target));
    let disabled = change_dsh(3, json!({"dshEnabled":false})).unwrap();
    assert!(!profiles.matches_target(&target));
    let mut latest = target;
    latest.generation = disabled.config.pet(key).generation;
    assert!(!profiles.matches_target(&latest));
    latest.session_id = Some("voice-draft".into());
    assert!(profiles.matches_target(&latest));
    assert_eq!(profiles.bindings().len(), 3);
    let reopened = Profiles::open(dir.path().into());
    assert_eq!(reopened.bindings().len(), 3);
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
        x: 815.0 / 1.5,
        y: 160.0 / 1.5,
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
    let mut pair = pair;
    pair.roster_revision += 1;
    pair.refresh_chat(&Config::default(), true);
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

fn group_edit(store: &mut Store, id: PetId, rev: u64, edit: Value) -> Result<Vec<PetId>, String> {
    let edit = serde_json::from_value(edit).map_err(|e| e.to_string())?;
    store.edit_group(id, rev, edit).map(|(_, changed)| changed)
}

#[test]
fn copies_survive_look_changes_and_preserve_original_identity_until_cancelled() {
    use PetId::Codex;
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let mut store = profiles.store().unwrap();
    let pair = json!({"type":"compose","count":2,"mode":"free"});
    assert_eq!(
        group_edit(&mut store, Codex, 0, pair.clone()).unwrap(),
        [Codex]
    );
    assert!(group_edit(&mut store, Codex, 1, pair).unwrap().is_empty());
    let resize = json!({"type":"scale","target":1,"percent":75});
    assert!(group_edit(&mut store, Codex, 0, resize.clone()).is_err());
    group_edit(&mut store, Codex, 1, resize).unwrap();
    assert!(!dir.path().join("profiles.json").exists());
    change(
        &mut store,
        Codex,
        2,
        json!({"appearance":"antigravity","scale":1.25}),
    )
    .unwrap();
    group_edit(
        &mut store,
        Codex,
        3,
        json!({"type":"compose","count":3,"mode":"sync"}),
    )
    .unwrap();
    let snapshot = serde_json::to_value(&store.snapshot).unwrap();
    assert_eq!(
        snapshot["groups"]["codex"],
        json!({"mode":"sync","copies":[0.75,1.25]})
    );
    assert_eq!(snapshot["groups"]["antigravity"]["copies"], json!([]));
    drop(store);
    assert_eq!(profiles.group_scales("codex"), [1.25, 0.75, 1.25]);
    let visual = serde_json::to_value(profiles.visual(PetId::Codex).unwrap()).unwrap();
    assert_eq!(visual["group"], snapshot["groups"]["codex"]);
    assert!(visual.get("groups").is_none());
    assert_eq!(profiles.bindings().len(), 2);
    let mut store = profiles.store().unwrap();
    let mut original = store.snapshot.config.pet(Codex).clone();
    assert_eq!(original.appearance, Provider::Antigravity);
    original.revision += 1;
    group_edit(
        &mut store,
        Codex,
        4,
        json!({"type":"compose","count":1,"mode":"free"}),
    )
    .unwrap();
    assert_eq!(store.snapshot.config.pet(Codex), &original);
    assert_eq!(
        store.snapshot.groups,
        groups::defaults(&store.snapshot.config)
    );
    let saved: Value =
        serde_json::from_slice(&fs::read(dir.path().join("profiles.json")).unwrap()).unwrap();
    assert!(saved.get("groups").is_none());
    let reopened = Profiles::open(dir.path().into());
    assert_eq!(reopened.group_scales("codex"), [1.25]);
}

#[test]
fn extended_sizes_round_trip_without_persisting_copies_or_rounding_old_profiles() {
    use PetId::Codex;
    let dir = tempdir().unwrap();
    let root = dir.path();
    let mut doc = serde_json::to_value(Config::default()).unwrap();
    doc["pets"][1]["scale"] = json!(1.23);
    fs::write(
        root.join("profiles.json"),
        serde_json::to_vec(&doc).unwrap(),
    )
    .unwrap();

    let mut store = Store::open(root.into());
    change(&mut store, Codex, 0, json!({"scale":0.5})).unwrap();
    assert_eq!(Profiles::open(root.into()).group_scales("codex"), [0.5]);
    group_edit(
        &mut store,
        Codex,
        1,
        json!({"type":"compose","count":2,"mode":"sync"}),
    )
    .unwrap();
    let resize =
        |target: usize, percent: u16| json!({"type":"scale","target":target,"percent":percent});
    group_edit(&mut store, Codex, 2, resize(1, 500)).unwrap();
    assert_eq!(store.snapshot.groups[&Codex].copies, [5.0]);
    assert_eq!(store.snapshot.config.pet(Codex).scale, 0.5);
    group_edit(&mut store, Codex, 3, resize(1, 100)).unwrap();
    group_edit(&mut store, Codex, 4, resize(0, 500)).unwrap();
    assert_eq!(store.snapshot.groups[&Codex].copies, [1.0]);
    let reopened = Profiles::open(root.into());
    assert_eq!(reopened.group_scales("codex"), [5.0]);
    assert_eq!(reopened.group_scales("antigravity"), [1.23]);
}

#[test]
fn size_scopes_update_only_targeted_members_and_persist_originals_together() {
    use PetId::{Antigravity, Codex, Dsh};
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let mut store = profiles.store().unwrap();
    let disabled = store.snapshot.config.pet(Dsh).clone();
    let pair = json!({"type":"compose","count":2,"mode":"free"});
    assert!(group_edit(&mut store, Dsh, 0, pair.clone()).is_err());
    group_edit(&mut store, Codex, 0, pair).unwrap();
    group_edit(
        &mut store,
        Codex,
        1,
        json!({"type":"scale","target":0,"percent":150}),
    )
    .unwrap();
    assert_eq!(store.snapshot.groups[&Codex].copies, [1.0]);
    assert_eq!(store.snapshot.config.pet(Codex).scale, 1.5);
    let group = json!({"type":"scale","target":"group","percent":50});
    assert_eq!(group_edit(&mut store, Codex, 2, group).unwrap(), [Codex]);
    assert_eq!(store.snapshot.groups[&Codex].copies, [0.5]);
    assert_eq!(store.snapshot.config.pet(Codex).scale, 0.5);
    assert_eq!(store.snapshot.config.pet(Antigravity).scale, 1.0);
    let pair_on_disk = fs::read(dir.path().join("profiles.json")).unwrap();
    let all = json!({"type":"scale","target":"all","percent":500});
    assert_eq!(
        group_edit(&mut store, Antigravity, 0, all).unwrap(),
        [Codex, Antigravity]
    );
    assert_eq!(store.snapshot.config.pet(Dsh), &disabled);
    assert_eq!(
        fs::read(dir.path().join("profiles.backup.json")).unwrap(),
        pair_on_disk
    );
    assert_eq!(store.snapshot.config.pet(Codex).generation, 1);
    assert_eq!(store.snapshot.config.pet(Antigravity).revision, 1);
    drop(store);
    assert_eq!(profiles.group_scales("codex"), [5.0, 5.0]);
    let reopened = Profiles::open(dir.path().into());
    assert_eq!(reopened.group_scales("codex"), [5.0]);
    assert_eq!(reopened.group_scales("antigravity"), [5.0]);
}

#[test]
fn profile_save_applies_settings_and_scoped_size_once_and_reports_each_changed_owner() {
    use PetId::{Antigravity, Codex, Dsh};
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    let path = dir.path().join("profiles.json");
    let pair = json!({"type":"compose","count":2,"mode":"sync"});
    group_edit(&mut store, Codex, 0, pair).unwrap();
    let copy = json!({"groupScale":{"target":1,"percent":500}});
    let resized = change(&mut store, Codex, 1, copy).unwrap();
    assert_eq!(resized.groups[&Codex].copies, [5.0]);
    assert_eq!(resized.config.pet(Codex).revision, 2);
    assert!(!path.exists());

    let patch = serde_json::from_value(json!({
        "name":"云朵", "voice":"本地", "appearance":"antigravity",
        "groupScale":{"target":"all","percent":50}
    }))
    .unwrap();
    let (saved, owners) = store.edit_profile(Codex, 2, patch, |_, _| Ok(())).unwrap();
    assert_eq!(owners, [Codex, Antigravity]);
    assert_eq!(saved.config.pet(Codex).revision, 3);
    assert_eq!(saved.config.pet(Antigravity).revision, 1);
    assert_eq!(saved.config.pet(Dsh), resized.config.pet(Dsh));
    assert_eq!(saved.groups[&Codex].copies, [0.5]);
    assert!(!dir.path().join("profiles.backup.json").exists());
    let reopened = Store::open(dir.path().into());
    assert_eq!(reopened.snapshot.config, saved.config);
    assert_eq!(saved.config.pet(Codex).name, "云朵");
    assert_eq!(saved.config.pet(Codex).voice, "本地");
    assert_eq!(saved.config.pet(Codex).appearance, Provider::Antigravity);
    assert_eq!(saved.config.pet(Antigravity).scale, 0.5);
    assert!(reopened.snapshot.groups[&Codex].copies.is_empty());
}

#[test]
fn profile_save_rejects_conflicts_or_missing_copies_and_rolls_back_the_entire_edit() {
    use PetId::Codex;
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    change(&mut store, Codex, 0, json!({"name":"原名"})).unwrap();
    let before = store.snapshot.clone();
    let path = dir.path().join("profiles.json");
    let bytes = fs::read(&path).unwrap();
    for patch in [
        json!({"name":"新名","groupScale":{"target":1,"percent":100}}),
        json!({"name":"新名","groupScale":{"target":0,"percent":100}}),
        json!({"name":"新名","groupScale":{"target":"group","percent":51}}),
        json!({"scale":1.5,"groupScale":{"target":"group","percent":50}}),
        json!({"name":"新名","groupScale":{"type":"scale","target":"all","percent":500}}),
        json!({"groupScale":{"type":"compose","mode":"free","count":2}}),
        json!({"name":" ","groupScale":{"target":"all","percent":500}}),
    ] {
        assert!(change(&mut store, Codex, 1, patch).is_err());
    }
    let patch = json!({"name":"新名","groupScale":{"target":"all","percent":500}});
    assert!(change(&mut store, Codex, 0, patch.clone()).is_err());
    fs::create_dir(dir.path().join("profiles.backup.json")).unwrap();
    assert!(change(&mut store, Codex, 1, patch).is_err());
    assert_eq!(store.snapshot, before);
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn invalid_edits_and_failed_batch_save_leave_every_group_intact() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    let mut store = Store::open(dir.path().into());
    let id = PetId::Codex;
    change(&mut store, id, 0, json!({"name":"小雪"})).unwrap();
    group_edit(
        &mut store,
        id,
        1,
        json!({"type":"compose","count":2,"mode":"sync"}),
    )
    .unwrap();
    let before = store.snapshot.clone();
    let bytes = fs::read(&path).unwrap();
    for edit in [
        json!({"type":"compose","mode":"sync","count":0}),
        json!({"type":"compose","mode":"sync","count":65}),
        json!({"type":"compose","mode":"sync","count":1.5}),
        json!({"type":"compose","mode":"invalid","count":2}),
        json!({"type":"compose","mode":"free","count":2,"runtime":"codex"}),
        json!({"type":"scale","target":2,"percent":100}),
        json!({"type":"scale","target":-1,"percent":100}),
        json!({"type":"scale","target":"group","percent":45}),
        json!({"type":"scale","target":"all","percent":505}),
        json!({"type":"scale","target":"group","percent":499}),
        json!({"type":"scale","target":"group","percent":151}),
        json!({"type":"scale","target":"all","percent":74}),
        json!({"type":"scale","target":1,"percent":82}),
    ] {
        assert!(group_edit(&mut store, id, 2, edit).is_err());
    }
    fs::create_dir(dir.path().join("profiles.backup.json")).unwrap();
    let all = json!({"type":"scale","target":"all","percent":150});
    assert!(group_edit(&mut store, id, 2, all).is_err());
    assert_eq!(store.snapshot, before);
    assert_eq!(fs::read(path).unwrap(), bytes);
}

#[test]
fn toggling_the_dsh_provider_keeps_an_independent_instance_and_its_copies() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    let id = PetId::Dsh;
    store.snapshot.config.require_mut(id).unwrap().enabled = true;
    change(&mut store, id, 0, json!({"dshEnabled":true})).unwrap();
    let all = json!({"type":"scale","target":"all","percent":110});
    assert_eq!(
        group_edit(&mut store, id, 1, all).unwrap(),
        PetId::TEMPLATES
    );
    assert_eq!(store.snapshot.config.pet(id).scale, 1.1);
    group_edit(
        &mut store,
        id,
        2,
        json!({"type":"compose","count":2,"mode":"free"}),
    )
    .unwrap();
    change(&mut store, id, 3, json!({"dshEnabled":false})).unwrap();
    assert_eq!(store.snapshot.groups[&id].copies.len(), 1);
}

mod model_view;

#[test]
fn part_design_cleanup_is_an_exclusive_main_window_request() {
    let key = "pack-123456789012345678901234";
    let parse = serde_json::from_value::<ProfileUpdate>;
    assert!(main_only("pet-codex").is_err());
    assert!(matches!(parse(json!({"forgetPartDesign":key})),
        Ok(ProfileUpdate::ForgetDesign { pack_id }) if pack_id == key));
    assert!(parse(json!({"forgetPartDesign":key,"partDesign":null})).is_err());
    assert!(parse(json!({"forgetPartDesign":key,"packId":null})).is_err());
    assert!(parse(json!({"forgetPartDesign":null})).is_err());
    assert!(matches!(parse(json!({"partDesign":null})),
        Ok(ProfileUpdate::Edit(patch)) if patch.part_design == Some(None)));
}

#[test]
fn part_design_cleanup_releases_exactly_one_missing_installation_and_survives_reopen() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let packs = crate::packs::Packs::new(dir.path().into());
    let old = packs.fixture_id();
    let kept = packs.fixture_id();
    let owner = PetId::Codex;
    let twin = PetId::Antigravity;
    let design = |key: &str| -> PartDesign {
        serde_json::from_value(json!({"packId":key,"hotspots":[{
            "id":"ear","action":"core:idle","shape":"ellipse","priority":1,
            "base":"head","x":0.2,"y":0.2,"width":0.2,"height":0.2,"accepts":["touch"]
        }],"interactions":{}}))
        .unwrap()
    };
    packs.check_design(&design(&old)).unwrap();
    for id in [owner, twin] {
        profiles
            .store()
            .unwrap()
            .edit(id, Some(0), |pet| {
                pet.name = "同名".into();
                pet.pack_id = Some(kept.clone());
                for key in [&old, &kept] {
                    pet.part_designs.insert(key.clone(), design(key));
                }
                if id == owner {
                    for i in 0..14 {
                        let key = format!("pack-{i:024}");
                        pet.part_designs.insert(key.clone(), design(&key));
                    }
                }
                Ok(())
            })
            .unwrap();
    }
    let work = json!({"id":"saved","name":"同名","appearance":"codex","packId":kept,
        "scale":1.0,"shortcuts":[],"dialogue":{"voice":"line","idleSeconds":30},
        "partDesign":design(&kept)});
    let edit = serde_json::from_value(json!({"type":"save","work":work})).unwrap();
    profiles.edit_studio(&packs, 0, edit).unwrap();
    let forget = |rev, key: &str| profiles.forget_part_design(&packs, owner, rev, key);
    assert!(forget(1, &old).is_err());
    packs.remove_fixture(&profiles, &old);
    let new = packs.fixture_id(); // Same image and name, distinct installation.
    assert_ne!(old, new);
    let full = change(
        &mut profiles.store().unwrap(),
        owner,
        1,
        json!({"packId":new}),
    )
    .unwrap();
    assert_eq!(full.config.pet(owner).part_designs.len(), 16);
    assert_eq!(full.config.pet(owner).part_designs[&old], design(&old));
    let save = |rev| {
        change(
            &mut profiles.store().unwrap(),
            owner,
            rev,
            json!({"partDesign":design(&new)}),
        )
    };
    packs.check_design(&design(&new)).unwrap();
    assert!(save(2).unwrap_err().contains("管理部位设计"));
    assert!(forget(1, &old).is_err());
    assert!(forget(2, &kept).is_err());
    assert!(forget(2, "同名").is_err());
    assert_eq!(profiles.store().unwrap().snapshot, full);

    let stale = Profiles::open(dir.path().into());
    let released = forget(2, &old).unwrap();
    let mut expected = full.config.pet(owner).clone();
    expected.part_designs.remove(&old);
    expected.revision += 1;
    assert_eq!(expected.part_designs.len(), 15);
    assert_eq!(released.config.pet(owner), &expected);
    assert!(forget(3, &old).is_err());
    assert!(stale.forget_part_design(&packs, owner, 2, &old).is_err());
    assert_eq!(Store::open(dir.path().into()).snapshot, released);
    let saved = save(3).unwrap();
    let reopened = Store::open(dir.path().into()).snapshot;
    assert_eq!(saved, reopened);
    assert_eq!(reopened.config.pet(owner).part_designs.len(), 16);
    assert_eq!(reopened.config.pet(owner).part_designs[&new], design(&new));
    assert!(!reopened.config.pet(owner).part_designs.contains_key(&old));
    assert_eq!(reopened.config.pet(twin), full.config.pet(twin));
    assert_eq!(reopened.config.studio, full.config.studio);
}

#[test]
fn part_design_cleanup_rejects_unreadable_current_disabled_and_failed_writes() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let packs = crate::packs::Packs::new(dir.path().into());
    let id = PetId::Codex;
    let current = "pack-123456789012345678901234";
    let old = "pack-123456789012345678901235";
    let initial = profiles
        .store()
        .unwrap()
        .edit(id, Some(0), |pet| {
            pet.pack_id = Some(current.into());
            for key in [current, old] {
                let design =
                    serde_json::from_value(json!({"packId":key,"interactions":{}})).unwrap();
                pet.part_designs.insert(key.into(), design);
            }
            Ok(())
        })
        .unwrap();
    let forget = |rev, key: &str| profiles.forget_part_design(&packs, id, rev, key);
    assert!(forget(1, current).is_err());
    let broken = dir.path().join("packs-v2").join(old);
    fs::create_dir_all(&broken).unwrap();
    assert!(!packs.contains(old));
    assert!(forget(1, old).is_err());
    fs::remove_dir(&broken).unwrap();
    let backup = dir.path().join("profiles.backup.json");
    fs::create_dir(&backup).unwrap();
    assert!(forget(1, old).is_err());
    fs::remove_dir(&backup).unwrap();
    assert_eq!(profiles.store().unwrap().snapshot, initial);
    assert_eq!(Store::open(dir.path().into()).snapshot, initial);
    let mut store = profiles.store().unwrap();
    store.snapshot.status = Status::Future;
    drop(store);
    assert!(forget(1, old).is_err());
    let mut store = profiles.store().unwrap();
    store.snapshot.status = Status::Ready;
    store
        .edit(id, Some(1), |pet| {
            pet.enabled = false;
            Ok(())
        })
        .unwrap();
    drop(store);
    assert!(forget(2, old).is_err());
}
