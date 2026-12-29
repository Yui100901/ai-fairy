//! Use the public author example unchanged. A "legacy" profile is a current
//! profile already wearing an imported v1/v2 source, never a private cache.
use super::*;
use crate::{core::Position, packs::Kind};
use ai_fairy::timeline::preview::{project, Material};
use serde_json::Value;
use std::{fs, path::Path};
use tempfile::tempdir;

const BITE: &str = "picnic:bite";
const SNACK: &str = "picnic:snack";
const KIT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../schemas/picnic");

fn install(packs: &Packs, version: u8) -> (String, String) {
    let kit = Path::new(KIT);
    let source = tempdir().unwrap();
    let root = source.path();
    for (file, w, h) in [("portrait.png", 256, 256), ("sheet.png", 1024, 768)] {
        image::RgbaImage::from_pixel(w, h, image::Rgba([80, 150, 230, 255]))
            .save(root.join(file))
            .unwrap();
    }
    let document = if version == 3 {
        for name in ["manifest.json", "actions.json"] {
            fs::copy(kit.join(name), root.join(name)).unwrap();
        }
        for name in ["appearance.json", "bindings.json"] {
            fs::copy(kit.join("2d").join(name), root.join(name)).unwrap();
        }
        root.join("manifest.json")
    } else {
        let mut look: Value =
            serde_json::from_slice(&fs::read(kit.join("2d/appearance.json")).unwrap()).unwrap();
        look["actions"]["playing"] = json!(["cookie"]);
        if version == 1 {
            look["schemaVersion"] = json!(1);
            look["name"] = json!("旧形象");
            fs::write(root.join("fairy.json"), look.to_string()).unwrap();
            root.join("fairy.json")
        } else {
            fs::write(root.join("appearance.json"), look.to_string()).unwrap();
            fs::write(root.join("manifest.json"), json!({
                "schemaVersion":2, "format":"ai-fairy", "name":"旧形象", "appearance":"appearance.json"
            }).to_string()).unwrap();
            root.join("manifest.json")
        }
    };
    let original = fs::read(&document).unwrap();
    let id = packs.stage(root, Kind::Folder).unwrap().info.pack_id;
    packs.finish(&id, true).unwrap();
    assert_eq!(fs::read(&document).unwrap(), original);
    let info = packs.installed(&id).unwrap();
    let key = if version == 3 {
        "cookie".into()
    } else {
        let strip = info.actions["playing"][0];
        info.asset_keys()
            .into_iter()
            .find(|(_, value)| *value == strip)
            .unwrap()
            .0
    };
    (id, key)
}

fn profile(home: &Path, id: &str) -> Vec<u8> {
    Profiles::open(home.into())
        .save_position(
            "codex",
            Some(Position {
                monitor: "picnic".into(),
                x: 0.25,
                y: 0.75,
            }),
        )
        .unwrap();
    let file = home.join("profiles.json");
    let mut data: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    let pet = data["pets"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|p| p["id"] == "codex")
        .unwrap();
    pet["packId"] = json!(id);
    let bytes = serde_json::to_vec(&data).unwrap();
    fs::write(&file, &bytes).unwrap();
    bytes
}

fn publish(shelf: &mut Shelf, packs: &Packs, library: Library) {
    let id = library.id.clone();
    let hash = shelf
        .save_document(
            Document {
                library,
                bindings: vec![],
            },
            None,
        )
        .unwrap();
    let review = shelf.validate_document(&id, packs, Some(&hash)).unwrap();
    shelf.publish(&review.token).unwrap();
}

fn lifecycle(version: u8) {
    let kit = Path::new(KIT);
    let dir = tempdir().unwrap();
    let home = dir.path();
    let (id, key) = install(&Packs::new(home.into()), version);
    let original = profile(home, &id);
    let profiles = Profiles::open(home.into());
    let (revision, appearance, _) = profiles.social_identity(PetId::Codex).unwrap();
    assert_eq!(appearance, id);
    let packs = Packs::new(home.into());
    let shortcut = "picnic/picnic:snack";
    assert!(packs.shortcut_item(shortcut).is_err());
    if version == 3 {
        let direct = packs
            .atomic_plan(&id, BITE, false, None, Some(&id))
            .unwrap();
        assert_eq!(direct.resolved_action, BITE);
        assert_eq!(json!(direct)["candidates"][0]["cut"]["lastFrame"], 11);
    }
    {
        let mut shelf = packs.shelf().unwrap();
        let review = shelf.import(&kit.join("actions.json")).unwrap();
        shelf.publish(&review.token).unwrap();
        assert!(shelf.index.rules.is_empty());
        assert_eq!(shelf.sources["picnic"].kind, "library");
    }
    let card = packs.shortcut_item(shortcut).unwrap();
    assert_eq!(card.entry.action_id, SNACK);
    assert_eq!(card.entry.slots, 1);
    let plan = |store: &Packs| {
        store
            .atomic_plan(&id, BITE, false, Some("codex"), Some("picnic"))
            .unwrap()
    };
    if version < 3 {
        assert_eq!(plan(&packs).resolved_action, "core:playing");
    }
    let mut bindings: Value =
        serde_json::from_slice(&fs::read(kit.join("2d/bindings.json")).unwrap()).unwrap();
    bindings[BITE][0]["asset"] = json!(key);
    let change = |version| BindingPatch {
        pet_id: "codex".into(),
        appearance_id: id.clone(),
        source_id: "picnic".into(),
        action_id: BITE.into(),
        profile_revision: revision,
        catalog_revision: version,
        work: false,
        change: BindingChange::Replace {
            candidates: from_value(bindings[BITE].clone()).unwrap(),
        },
    };
    let next = packs.binding_update(&profiles, change(1)).unwrap();
    let library = packs.action_library("picnic").unwrap();
    let rule = &library.rules[0];
    let toggle = |enabled, catalog_revision| -> RulePatch {
        from_value(json!({
            "profileRevision": revision, "catalogRevision": catalog_revision, "rule": {
                "petId":"codex", "appearanceId":id, "ruleId":rule.id, "sourceId":"picnic",
                "actionId":rule.action, "event":rule.event, "enabled":enabled,
                "priority":rule.priority, "weight":rule.weight, "condition":rule.condition,
                "order":0, "cooldownMs":rule.cooldown_ms, "afterMs":0
            }
        }))
        .unwrap()
    };
    let next = packs.rule_update(&profiles, toggle(true, next)).unwrap();
    let saved = plan(&packs);
    assert_eq!(saved.resolved_action, BITE);
    let markers = json!(saved)["candidates"][0]["cut"]["markers"].clone();
    let material = Material {
        variants: [(saved.resolved_action.clone(), 1)].into(),
        contacts: markers
            .as_array()
            .unwrap()
            .iter()
            .map(|m| (BITE.into(), m["id"].as_str().unwrap().into()))
            .collect(),
    };
    let preview = project(&library, &rule.action, vec![material]).unwrap();
    assert_eq!(preview.order, [0]);
    assert!(!preview.substitute);
    assert_eq!(preview.segments[0].steps[0].action.as_deref(), Some(BITE));
    assert!(packs.shelf().unwrap().index.rules[0].enabled);
    packs.rule_update(&profiles, toggle(false, next)).unwrap();
    drop(profiles);
    drop(packs);

    let packs = Packs::new(home.into());
    let mut shelf = packs.shelf().unwrap();
    assert!(!shelf.index.rules[0].enabled);
    let mut second = shelf.sources["picnic"].library.clone();
    let mut dependent = second.clone();
    dependent.id = "snack-bar".into();
    dependent.atoms.clear();
    dependent.rules.clear();
    dependent.dependencies = vec![actions::Requirement {
        source_id: "picnic".into(),
        major: 1,
        actions: vec![BITE.into()],
    }];
    publish(&mut shelf, &packs, dependent);
    second.revision = 2;
    second.atoms[0].name = "咬两口".into();
    publish(&mut shelf, &packs, second);
    let disabled = |s: &Shelf| s.compiled.items["snack-bar:picnic:snack"].reason.is_some();
    assert!(!disabled(&shelf));
    let head = shelf.revision();
    shelf.switch("picnic", None, head).unwrap();
    assert!(disabled(&shelf));
    shelf.switch("picnic", Some(1), head + 1).unwrap();
    assert!(!disabled(&shelf));
    assert_eq!(shelf.sources["picnic"].library.atoms[0].name, "咬一口");
    assert_eq!(shelf.index.rules.len(), 1);
    assert!(!shelf.index.rules[0].enabled);
    drop(shelf);
    assert_eq!(
        json!(plan(&packs))["candidates"][0]["cut"]["markers"],
        markers
    );
    let config = home.join("profiles.json");
    assert_eq!(fs::read(&config).unwrap(), original);

    // Change only the test profile's appearance. An outstanding edit must
    // not apply to another look, even at the same profile revision.
    let mut data: Value = serde_json::from_slice(&original).unwrap();
    let pet = data["pets"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|p| p["id"] == "codex")
        .unwrap();
    pet["packId"] = Value::Null;
    fs::write(&config, data.to_string()).unwrap();
    let changed = Profiles::open(home.into());
    assert!(packs.binding_update(&changed, change(head + 2)).is_err());
    assert!(packs.rule_update(&changed, toggle(true, head + 2)).is_err());
    assert_eq!(packs.shelf().unwrap().revision(), head + 2);
}

#[test]
fn picnic_on_a_fresh_profile() {
    lifecycle(3)
}

#[test]
fn picnic_on_a_reopened_v1_import() {
    lifecycle(1)
}

#[test]
fn picnic_on_a_reopened_v2_import() {
    lifecycle(2)
}
