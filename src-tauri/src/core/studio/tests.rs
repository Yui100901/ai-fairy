use super::*;
use crate::core::{GroupEdit, VERSION};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

fn change(
    profiles: &Profiles,
    packs: &Packs,
    revision: u64,
    value: Value,
) -> Result<Snapshot, String> {
    let edit = serde_json::from_value(value).map_err(|e| e.to_string())?;
    profiles.edit_studio(packs, revision, edit)
}

fn work(id: &str) -> Value {
    json!({"id":id,"name":"泡泡","appearance":"antigravity","packId":null,"scale":1.2,
        "shortcuts":["bubble","spin"],"dialogue":{"voice":"line","idleSeconds":30}})
}

#[test]
fn part_work_preserves_local_design_until_explicit_apply_and_isolates_new_owners() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let pack = packs.fixture_id();
    let other = packs.fixture_id();
    assert_ne!(pack, other);
    let design = |key: &str, part: &str| -> PartDesign {
        serde_json::from_value(json!({"packId":key,"interactions":{"rules":[
            {"id":"disabled","partId":part,"gesture":"tap","disabled":true}
        ]}}))
        .unwrap()
    };
    let old = design(&pack, "head");
    let unrelated = design(&other, "head");
    let saved = design(&pack, "body");
    let target = PetId::Codex;
    let second = PetId::Antigravity;
    let prior = profiles
        .store()
        .unwrap()
        .edit(target, Some(0), |pet| {
            pet.pack_id = Some(other.clone());
            pet.part_designs.insert(pack.clone(), old.clone());
            pet.part_designs.insert(other.clone(), unrelated.clone());
            pet.tts.speed = Some(1.25);
            Ok(())
        })
        .unwrap();
    let mut item = work("parts");
    item["packId"] = json!(pack);
    item["partDesign"] = json!(saved);
    let edit = |rev, value| change(&profiles, &packs, rev, value);
    let stored = edit(0, json!({"type":"save","work":item})).unwrap();
    assert_eq!(stored.config.pets, prior.config.pets);
    assert_eq!(
        Profiles::open(dir.path().into()).store().unwrap().snapshot,
        stored
    );

    let mut fresh = Profile::new(target);
    stored
        .config
        .apply_new_work(&mut fresh, "parts", Some(1), &packs)
        .unwrap();
    assert_eq!(fresh.part_designs.len(), 1);
    assert_eq!(fresh.part_designs[&pack], saved);
    assert!(fresh.grant.is_none() && fresh.account_ref.is_none());
    let worn = edit(
        1,
        json!({"type":"apply","id":"parts","petId":"codex","revision":1,
        "details":true,"dialogue":true,"behavior":true}),
    )
    .unwrap();
    assert_eq!(worn.config.pet(target).pack_id.as_ref(), Some(&pack));
    assert_eq!(worn.config.pet(target).part_designs[&pack], old);
    let apply = |pet, revision| {
        json!({"type":"apply","id":"parts","petId":pet,
        "revision":revision,"parts":true})
    };
    assert!(edit(2, apply("codex", 1)).is_err());
    assert_eq!(profiles.store().unwrap().snapshot, worn);
    let applied = edit(2, apply("codex", 2)).unwrap();
    let owner = applied.config.pet(target);
    assert_eq!(owner.part_designs[&pack], saved);
    assert_eq!(owner.part_designs[&other], unrelated);
    assert_eq!(owner.tts, prior.config.pet(target).tts);
    assert_eq!(applied.config.pet(second), prior.config.pet(second));
    let both = edit(3, apply("antigravity", 0)).unwrap();
    assert_eq!(both.config.pet(second).part_designs[&pack], saved);
    assert_eq!(both.config.pet(second).part_designs.len(), 1);

    item.as_object_mut().unwrap().remove("partDesign");
    let legacy = edit(4, json!({"type":"save","work":item})).unwrap();
    assert!(json!(legacy.config.studio.works[0])
        .get("partDesign")
        .is_none());
    assert!(edit(5, apply("codex", 3)).is_err());
    assert_eq!(profiles.store().unwrap().snapshot, legacy);
    assert_eq!(legacy.config.pets, both.config.pets);
}

#[test]
fn part_work_rejects_unrelated_invalid_or_private_data_before_publishing() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let pack = packs.fixture_id();
    let other = packs.fixture_id();
    let initial = profiles.store().unwrap().snapshot.clone();
    for invalid in [
        json!({"packId":other,"interactions":{}}),
        json!({"packId":pack,"interactions":{},"grant":{"revision":1}}),
        json!({"packId":pack,"interactions":{},"unconfirmed":[1]}),
        json!({"packId":pack,"interactions":{},"notes":{"missing":{"source":"manual","locked":true}}}),
        json!({"packId":pack,"interactions":{"rules":[
            {"id":"unknown","partId":"head","gesture":"tap","action":"external:gone"}
        ]}}),
    ] {
        let mut item = work("parts");
        item["packId"] = json!(pack);
        item["partDesign"] = invalid;
        assert!(change(&profiles, &packs, 0, json!({"type":"save","work":item})).is_err());
    }
    assert_eq!(profiles.store().unwrap().snapshot, initial);
}

#[test]
fn reopening_retains_per_pet_tts_and_only_writes_on_explicit_edits() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    let mut doc = serde_json::to_value(Config::default()).unwrap();
    doc["pets"][0]["tts"] = json!({"speed":1.3,"volume":32});
    doc["pets"][1]["tts"] = json!({"disabled":true});
    doc["tts"]["revision"] = json!(11);
    let bytes = serde_json::to_vec(&doc).unwrap();
    fs::write(&path, &bytes).unwrap();
    let profiles = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let initial = profiles.store().unwrap().snapshot.clone();
    assert_eq!(initial.status, Status::Ready);
    assert_eq!(initial.config.tts.revision, 11);
    assert_eq!(initial.config.pets[0].dialogue, Dialogue::default());
    assert_eq!(initial.config.pets[0].tts.speed, Some(1.3));
    assert_eq!(initial.config.pets[1].tts.disabled, Some(true));
    assert_eq!(initial.config.studio, Studio::default());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    let updated = change(
        &profiles,
        &packs,
        0,
        json!({"type":"save","work":work("a")}),
    )
    .unwrap();
    assert_eq!(updated.config.pets, initial.config.pets);
    assert_eq!(updated.config.schema_version, VERSION);
    assert_eq!(
        fs::read(dir.path().join("profiles.backup.json")).unwrap(),
        bytes
    );
    assert_eq!(
        Profiles::open(dir.path().into()).store().unwrap().snapshot,
        updated
    );
}

#[test]
fn copy_share_apply_and_edit_preserve_identity_copies_and_active_snapshot() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let first = packs.test_book();
    let second = packs.test_book();
    let id = PetId::Codex;
    let mut store = p.store().unwrap();
    store
        .edit(id, Some(0), |pet| {
            pet.bind(Provider::Antigravity, Some("acct-0123456789abcdef".into()));
            pet.tts.speed = Some(1.25);
            pet.mode = super::super::Mode::Resident;
            Ok(())
        })
        .unwrap();
    let copies: GroupEdit =
        serde_json::from_value(json!({"type":"compose","count":2,"mode":"free"})).unwrap();
    let (old, _) = store.edit_group(id, 1, copies).unwrap();
    drop(store);
    let edit = |rev, v| change(&p, &packs, rev, v);
    edit(
        0,
        json!({"type":"default","key":"antigravity","libraryId":first}),
    )
    .unwrap();
    assert_eq!(p.default_book("antigravity").unwrap(), first);
    let mut w = work("a");
    w["scale"] = json!(0.5);
    edit(1, json!({"type":"save","work":w})).unwrap();
    w["id"] = json!("b");
    w["scale"] = json!(5.0);
    w["dialogue"]["libraryId"] = json!(second);
    let saved = edit(2, json!({"type":"save","work":w})).unwrap();
    assert_eq!(saved.config.pets, old.config.pets);
    assert_eq!(saved.config.studio.works.len(), 2);
    assert!(p.book_referenced(&first) && p.book_referenced(&second));
    let apply = json!({"type":"apply","details":true,"dialogue":true,"id":"b","petId":"codex","revision":2});
    assert!(edit(1, apply.clone()).is_err());
    let applied = edit(3, apply.clone()).unwrap();
    assert!(edit(4, apply).is_err());
    assert_eq!(applied.groups, old.groups);
    let mut expected = old.config.pet(id).clone();
    let mut details = saved.config.studio.works[1].patch();
    assert_eq!(details.scale, Some(5.0));
    details.scale = None;
    expected.apply(details).unwrap();
    expected.dialogue = saved.config.studio.works[1].dialogue.clone();
    expected.revision += 1;
    assert_eq!(applied.config.pet(id), &expected);
    assert_eq!(
        expected.previous_look.as_ref().unwrap().appearance,
        Provider::Codex
    );
    assert_eq!(p.group_scales("codex"), [1.0, 1.]);
    w["name"] = json!("已改名");
    w["appearance"] = json!("codex");
    w["dialogue"]["libraryId"] = json!(first);
    let shared = edit(4, json!({"type":"save","work":w})).unwrap();
    assert_eq!(shared.config.pet(id), &expected);
    edit(5, json!({"type":"delete","id":"b"})).unwrap();
    assert!(p.book_referenced(&second));
    let visual = serde_json::to_value(p.visual(PetId::Codex).unwrap()).unwrap();
    for key in [
        "studio",
        "dialogue",
        "grant",
        "tts",
        "accountRef",
        "chat",
        "memory",
        "persona",
    ] {
        assert!(visual.get(key).is_none());
    }
    edit(
        6,
        json!({"type":"apply","details":true,"dialogue":true,"id":"a","petId":"codex","revision":3}),
    )
    .unwrap();
    assert!(!p.book_referenced(&second));
    assert_eq!(p.group_scales("codex"), [1.0, 1.]);
    edit(7, json!({"type":"default","key":"antigravity"})).unwrap();
    assert!(!p.book_referenced(&first));
    assert_eq!(p.default_book("antigravity"), None);
}

#[test]
fn malformed_dangling_or_readonly_changes_never_publish() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let missing = "pack-123456789012345678901234";
    let edit = |v| change(&p, &packs, 0, v);
    for (key, value) in [
        ("name", json!(" ")),
        ("id", json!("../no")),
        ("scale", json!(1.21)),
        ("scale", json!(0.45)),
        ("scale", json!(5.05)),
        ("shortcuts", json!(["head", "head"])),
        ("packId", json!(missing)),
        ("grant", json!({})),
        ("chat", json!({"mode":"direct","authorized":true})),
        ("persona", json!({"address":"公开","facts":[]})),
        ("persona", json!({})),
        (
            "behavior",
            json!({"events":{"idle":{"lineIds":["missing"]}}}),
        ),
        ("memory", json!({"enabled":true})),
        ("credential", json!("synthetic")),
        ("dialogue", json!({"voice":"line","idleSeconds":3})),
        (
            "dialogue",
            json!({"voice":"tts","idleSeconds":10,"libraryId":missing}),
        ),
    ] {
        let mut w = work("a");
        w[key] = value;
        assert!(edit(json!({"type":"save","work":w})).is_err(), "{key}");
    }
    assert!(edit(json!({"type":"default","key":"codex","libraryId":missing})).is_err());
    assert!(edit(
        json!({"type":"apply","details":true,"dialogue":true,"petId":"dsh","revision":0,"id":"a"})
    )
    .is_err());
    assert!(!dir.path().join("profiles.json").exists());
    let mut config = Config::default();
    let w: Work = serde_json::from_value(work("a")).unwrap();
    config.studio.works = vec![w.clone(), w];
    assert!(config.validate_studio().is_err());
    config.studio.works.pop();
    config.studio.works[0].pack_id = Some(missing.into());
    fs::write(
        dir.path().join("profiles.json"),
        serde_json::to_vec(&config).unwrap(),
    )
    .unwrap();
    let unavailable = Profiles::open(dir.path().into());
    assert_eq!(unavailable.pack_protection(missing), Some("studio"));
    assert!(change(
        &unavailable,
        &packs,
        0,
        json!({"type":"apply","details":true,"dialogue":true,"petId":"codex","revision":0,"id":"a"})
    )
    .is_err());
    assert_eq!(unavailable.store().unwrap().snapshot.config, config);
    // External write conflicts are detected even when local revision still matches.
    assert!(edit(json!({"type":"save","work":work("personal")})).is_err());
    assert_eq!(p.store().unwrap().snapshot.config, Config::default());
}

#[test]
fn model_view_belongs_to_the_saved_work_even_when_only_appearance_is_applied() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let pack = packs.mixed_glb_fixture();
    let edit = |rev, v| change(&profiles, &packs, rev, v);
    let mut saved = work("model");
    saved["packId"] = json!(pack);
    saved["modelSettings"] =
        json!({"packId":pack,"view":{"yaw":-180.0,"zoom":3.0,"x":-1.0,"y":1.0}});
    let mut bad = saved.clone();
    bad["modelSettings"]["view"]["yaw"] = json!(181.0);
    assert!(edit(0, json!({"type":"save","work":bad})).is_err());
    bad["modelSettings"] = json!({"packId":"pack-000000000000000000000000"});
    assert!(edit(0, json!({"type":"save","work":bad})).is_err());
    let original = edit(0, json!({"type":"save","work":saved})).unwrap();
    let settings = &original.config.studio.works[0].model_settings;
    assert!(settings.is_some());
    assert_eq!(
        serde_json::to_value(&original).unwrap()["studio"]["works"][0]["modelSettings"],
        saved["modelSettings"]
    );
    let id = PetId::Codex;
    let apply = |revision, details| json!({"type":"apply","id":"model","petId":"codex","revision":revision,"details":details});
    let applied = edit(1, apply(0, false)).unwrap();
    assert_eq!(&applied.config.pet(id).model_settings, settings);
    assert_eq!(applied.config.pet(id).name, original.config.pet(id).name);
    let full = edit(2, apply(1, true)).unwrap();
    assert_eq!(&full.config.pet(id).model_settings, settings);
    assert_eq!(full.config.pet(id).name, "泡泡");
    saved.as_object_mut().unwrap().remove("modelSettings");
    let updated = edit(3, json!({"type":"save","work":saved})).unwrap();
    assert!(
        serde_json::to_value(&updated).unwrap()["studio"]["works"][0]
            .get("modelSettings")
            .is_none()
    );
    assert_eq!(&updated.config.pet(id).model_settings, settings);
    let reset = edit(4, apply(2, false)).unwrap();
    assert!(reset.config.pet(id).model_settings.is_none());
    assert_eq!(
        &reset
            .config
            .pet(id)
            .previous_look
            .as_ref()
            .unwrap()
            .model_settings,
        settings
    );
    assert_eq!(
        Profiles::open(dir.path().into()).store().unwrap().snapshot,
        reset
    );
}

#[test]
fn saved_animation_bindings_are_checked_against_the_installed_model_and_isolated_on_apply() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let id = packs.animated_glb_fixture();
    let edit = |rev, v| change(&profiles, &packs, rev, v);
    let mut saved = work("one");
    saved["packId"] = json!(id);
    let save = |clips: Value| {
        let mut item = saved.clone();
        item["modelSettings"] = json!({"packId":id, "clips":clips});
        json!({"type":"save","work":item})
    };
    let apply = |pet| json!({"type":"apply","id":"one","petId":pet,"revision":0,"details":false});
    let mapping = json!({"idle":null, "touched":0});
    let first = edit(0, save(mapping.clone())).unwrap();
    assert!(edit(1, save(json!({"idle":1}))).is_err());
    assert_eq!(profiles.store().unwrap().snapshot, first);
    edit(1, apply("codex")).unwrap();
    edit(2, save(json!({"idle":0}))).unwrap();
    edit(3, apply("antigravity")).unwrap();
    let reopened = Profiles::open(dir.path().into());
    let visual = |pet| serde_json::to_value(reopened.visual(pet).unwrap()).unwrap();
    for (pet, clips) in [
        (PetId::Codex, mapping),
        (PetId::Antigravity, json!({"idle":0})),
    ] {
        let view = visual(pet);
        assert_eq!(view["packId"], id);
        assert_eq!(view["modelSettings"], json!({"packId":id, "clips":clips}));
    }
}

#[test]
fn mixed_model_preferences_are_local_reversible_and_checked_before_any_write() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    let packs = Packs::new(dir.path().into());
    let mixed = packs.mixed_glb_fixture();
    let glb = packs.animated_glb_fixture();
    let flat = packs.fixture_id();
    let profiles = Profiles::open(dir.path().into());
    let save = |revision, pack: &str, settings: Value| {
        let mut item = work("mixed");
        item["packId"] = json!(pack);
        item["modelSettings"] = settings;
        change(
            &profiles,
            &packs,
            revision,
            json!({"type":"save","work":item}),
        )
    };
    let apply = |revision, pet| {
        change(
            &profiles,
            &packs,
            revision,
            json!({
                "type":"apply","id":"mixed","petId":pet,"revision":0
            }),
        )
        .unwrap()
    };
    let first = json!({"packId":mixed,"mode":"2d","lightweight":true,"clips":{"touched":null},
                       "view":{"yaw":20.0,"zoom":1.0,"x":0.5,"y":0.0}});
    let mut second = first.clone();
    second["mode"] = json!("3d");
    second["lightweight"] = json!(false);
    save(0, &mixed, first.clone()).unwrap();
    apply(1, PetId::Codex);
    save(2, &mixed, second.clone()).unwrap();
    let applied = apply(3, PetId::Antigravity);
    let bytes = fs::read(&path).unwrap();
    for (pack, settings) in [
        (&flat, json!({"packId":flat,"mode":"2d"})),
        (&flat, json!({"packId":flat,"lightweight":false})),
        (&glb, json!({"packId":glb,"mode":"3d"})),
        (&glb, json!({"packId":glb,"mode":"2d"})),
        (&mixed, json!({"packId":mixed,"mode":"auto"})),
        (&mixed, json!({"packId":mixed,"lightweight":1})),
        (&mixed, json!({"packId":glb,"lightweight":true})),
    ] {
        assert!(save(4, pack, settings).is_err());
    }
    assert_eq!(profiles.store().unwrap().snapshot, applied);
    assert_eq!(fs::read(&path).unwrap(), bytes);
    save(4, &glb, json!({"packId":glb,"lightweight":true})).unwrap();

    let reopened = Profiles::open(dir.path().into());
    let view =
        |pet| serde_json::to_value(reopened.visual(pet).unwrap()).unwrap()["modelSettings"].clone();
    assert_eq!(view(PetId::Codex), first);
    assert_eq!(view(PetId::Antigravity), second);
    let patch = |rev, value| {
        let mut store = reopened.store().unwrap();
        let config = store.snapshot.config.clone();
        store.edit(PetId::Codex, Some(rev), |pet| {
            pet.apply(serde_json::from_value(value).unwrap())?;
            config.validate_rules(pet, &packs)
        })
    };
    assert!(patch(
        1,
        json!({"packId":glb,"modelSettings":{"packId":glb,"mode":"2d"}})
    )
    .is_err());
    let switched = patch(1, json!({"packId":glb})).unwrap();
    assert!(view(PetId::Codex).is_null());
    let prior = &switched.config.pet(PetId::Codex).previous_look;
    patch(2, serde_json::to_value(prior).unwrap()).unwrap();
    assert_eq!(view(PetId::Codex), first);
    assert_eq!(view(PetId::Antigravity), second);
}
