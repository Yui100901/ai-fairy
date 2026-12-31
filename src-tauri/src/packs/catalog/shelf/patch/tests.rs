use super::*;
use serde_json::{from_value, json};
mod picnic;

#[test]
fn rule_patches_check_both_revisions_and_do_not_grant_fallback() {
    let home = tempfile::tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let profiles = Profiles::open(home.path().into());
    let identity = profiles.social_identity(PetId::Codex).unwrap();
    let patch = || -> RulePatch {
        from_value(json!({
            "rule":{"petId":"codex","appearanceId":identity.1,"ruleId":"local:idle",
            "sourceId":"builtin","actionId":"core:playing","enabled":true,
            "event":"pet.idle","priority":10,"weight":1,"order":0,"cooldownMs":0,"afterMs":0},
            "catalogRevision":0,"profileRevision":identity.0
        }))
        .unwrap()
    };
    let mut bad = patch();
    bad.profile_revision += 1;
    assert!(packs.rule_update(&profiles, bad).is_err());
    let mut bad = patch();
    bad.rule.appearance_id.push_str("-stale");
    assert!(packs.rule_update(&profiles, bad).is_err());
    let mut bad = patch();
    bad.rule.action_id = "duet:give".into();
    assert!(packs.rule_update(&profiles, bad).is_err());
    let mut bad = patch();
    bad.rule.event = "unregistered".into();
    assert!(packs.rule_update(&profiles, bad).is_err());
    let mut bad = patch();
    bad.rule.weight = 0;
    assert!(packs.rule_update(&profiles, bad).is_err());
    let mut bad = patch();
    bad.rule.condition = Some("private".into());
    assert!(packs.rule_update(&profiles, bad).is_err());
    assert_eq!(packs.rule_update(&profiles, patch()).unwrap(), 1);
    assert!(packs.rule_update(&profiles, patch()).is_err());
    assert_eq!(profiles.social_identity(PetId::Codex).unwrap(), identity);
    assert!(profiles
        .action_users("builtin")
        .unwrap()
        .iter()
        .any(|entry| entry.kind == "shortcut"));
    drop(packs);
    let packs = Packs::new(home.path().into());
    {
        let s = packs.shelf().unwrap();
        assert!(!s.index.rules[0].allow_fallback);
        assert_eq!(s.index.rules, [patch().rule]);
        assert!(s
            .users("builtin")
            .iter()
            .any(|entry| entry.kind == "rule" && entry.owner == "codex"));
    }
    let mut change = patch();
    change.catalog_revision = 1;
    change.rule.enabled = false;
    change.rule.allow_fallback = true;
    change.rule.condition = Some("alone".into());
    assert_eq!(packs.rule_update(&profiles, change).unwrap(), 2);
    drop(packs);
    let packs = Packs::new(home.path().into());
    {
        let s = packs.shelf().unwrap();
        assert_eq!(s.index.rules.len(), 1);
        assert!(!s.index.rules[0].enabled);
        assert!(s.index.rules[0].allow_fallback);
        assert_eq!(s.index.rules[0].condition.as_deref(), Some("alone"));
    }
    let mut remove = patch();
    remove.catalog_revision = 2;
    remove.remove = true;
    assert_eq!(packs.rule_update(&profiles, remove).unwrap(), 3);
    assert!(packs.shelf().unwrap().index.rules.is_empty());
}

#[test]
fn bindings_are_separate_per_owner_source_appearance_and_layer() {
    let home = tempfile::tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let profiles = Profiles::open(home.path().into());
    let (revision, appearance, _) = profiles.social_identity(PetId::Codex).unwrap();
    let change = |version, work, change| BindingPatch {
        pet_id: "codex".into(),
        appearance_id: appearance.clone(),
        source_id: "builtin".into(),
        action_id: "core:playing".into(),
        profile_revision: revision,
        catalog_revision: version,
        work,
        change,
    };
    let mut stale = change(0, false, BindingChange::Skip);
    stale.profile_revision += 1;
    assert!(packs.binding_update(&profiles, stale).is_err());
    let mut stale = change(0, false, BindingChange::Skip);
    stale.appearance_id.push_str("-stale");
    assert!(packs.binding_update(&profiles, stale).is_err());
    assert_eq!(
        packs
            .binding_update(&profiles, change(0, true, BindingChange::Skip))
            .unwrap(),
        1
    );
    assert!(packs
        .binding_update(&profiles, change(0, false, BindingChange::Skip))
        .is_err());
    assert_eq!(
        packs
            .binding_update(&profiles, change(1, false, BindingChange::Skip))
            .unwrap(),
        2
    );
    {
        let shelf = packs.shelf().unwrap();
        let layers = |src, owner, look| shelf.layers_for(Some(src), owner, look, "core:playing");
        assert_eq!(
            layers("builtin", "codex", &appearance),
            [Some(None), Some(None)]
        );
        assert_eq!(layers("other", "codex", &appearance), [None, None]);
        assert_eq!(layers("builtin", "second", &appearance), [None, None]);
        assert_eq!(layers("builtin", "codex", "other"), [None, None]);
        assert!(shelf.users("builtin").iter().any(|r| r.kind == "instance"));
        assert!(shelf.users("builtin").iter().any(|r| r.kind == "work"));
    }
    assert_eq!(
        packs
            .binding_update(&profiles, change(2, false, BindingChange::Inherit))
            .unwrap(),
        3
    );
    assert_eq!(
        packs
            .binding_layers("codex", &appearance, "core:playing")
            .unwrap(),
        [None, Some(None)]
    );
    drop(packs);
    let packs = Packs::new(home.path().into());
    packs
        .retain_action_owners(&BTreeSet::from(["second".into()]))
        .unwrap();
    assert!(packs.shelf().unwrap().index.layers.is_empty());
    assert_eq!(packs.shelf().unwrap().revision(), 4);
}

#[test]
fn peek_touch_rejects_clears_and_rebindings_on_either_layer_of_the_chain() {
    let home = tempfile::tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let file = home.path().join("ear.png");
    crate::packs::tests::image(&file, 2, 10);
    let id = packs
        .stage(&file, crate::packs::Kind::Image)
        .unwrap()
        .info
        .pack_id;
    packs.finish(&id, true).unwrap();
    let mark = from_value(json!({"packId":id, "hotspots":[{
        "id":"ear","action":"core:idle","shape":"ellipse","priority":1,"base":"head",
        "x":0.1,"y":0.1,"width":0.2,"height":0.2,"accepts":["touch"]}],
        "interactions":{"zones":{"ear":"ear-left"}}}))
    .unwrap();
    packs.check_design(&mark).unwrap();
    let left = "interaction:edge-peek-left";
    let enabled = |owner| {
        let mut plan = packs
            .atomic_plan(&id, left, false, Some(owner), Some("builtin"))
            .unwrap();
        plan.bind_desktop(8, Some(&mark));
        json!(plan).get("peekTouch").is_some()
    };
    for key in [left, "interaction:edge-peek", "core:idle"] {
        for work in [false, true] {
            let apply = |change| {
                let mut shelf = packs.shelf().unwrap();
                let patch = BindingPatch {
                    pet_id: "codex".into(),
                    appearance_id: id.clone(),
                    source_id: "builtin".into(),
                    action_id: key.into(),
                    work,
                    profile_revision: 0,
                    catalog_revision: shelf.revision(),
                    change,
                };
                shelf.patch_binding(&packs, patch).unwrap();
            };
            apply(BindingChange::Skip);
            assert!(!enabled("codex"));
            assert!(enabled("other"));
            apply(BindingChange::Replace {
                candidates: vec![from_value(json!({"asset":"a0","mode":"hold"})).unwrap()],
            });
            assert!(!enabled("codex"));
            apply(BindingChange::Inherit);
            assert!(enabled("codex"));
        }
    }
}

#[test]
fn binding_replacement_checks_installed_media_and_keeps_stable_keys() {
    let home = tempfile::tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let file = home.path().join("cookie.png");
    image::RgbaImage::from_pixel(16, 16, image::Rgba([1, 2, 3, 255]))
        .save(&file)
        .unwrap();
    let id = packs
        .stage(&file, crate::packs::Kind::Image)
        .unwrap()
        .info
        .pack_id;
    packs.finish(&id, true).unwrap();
    let mut shelf = packs.shelf().unwrap();
    let patch = |candidate| BindingPatch {
        pet_id: "codex".into(),
        appearance_id: id.clone(),
        source_id: "builtin".into(),
        action_id: "core:playing".into(),
        work: false,
        profile_revision: 0,
        catalog_revision: shelf.revision(),
        change: BindingChange::Replace {
            candidates: vec![from_value(candidate).unwrap()],
        },
    };
    let invalid = patch(json!({"clip":0}));
    let missing = patch(json!({"asset":"absent"}));
    let valid = patch(json!({"asset":"a0","mode":"hold"}));
    assert!(shelf.patch_binding(&packs, invalid).is_err());
    assert!(shelf.patch_binding(&packs, missing).is_err());
    shelf.patch_binding(&packs, valid).unwrap();
    let [instance, work] = shelf.layers_for(Some("builtin"), "codex", &id, "core:playing");
    assert_eq!(instance.unwrap().unwrap()[0].asset.as_deref(), Some("a0"));
    assert!(work.is_none());
}

#[test]
fn invalid_model_contacts_cannot_replace_a_saved_instance_binding() {
    let home = tempfile::tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let model = packs.fixture_action_model();
    let mut shelf = packs.shelf().unwrap();
    let patch = |revision, candidate| BindingPatch {
        pet_id: "codex".into(),
        appearance_id: model.clone(),
        source_id: "builtin".into(),
        action_id: "core:playing".into(),
        profile_revision: 0,
        catalog_revision: revision,
        work: false,
        change: BindingChange::Replace {
            candidates: vec![from_value(candidate).unwrap()],
        },
    };
    let good = patch(0, json!({"clip":0, "inMs":0, "outMs":900}));
    assert_eq!(shelf.patch_binding(&packs, good).unwrap(), 1);
    let missing = patch(
        1,
        json!({"clip":0, "markers":[
            {"id":"give","atMs":300,"node":"absent-from-this-model"}
        ]}),
    );
    let error = shelf.patch_binding(&packs, missing).unwrap_err();
    assert!(
        error.contains("$.change.candidates[0].markers[0]"),
        "{error}"
    );
    assert_eq!(shelf.revision(), 1);
    let [layer, _] = shelf.layers_for(Some("builtin"), "codex", &model, "core:playing");
    let saved = layer.unwrap().unwrap();
    assert_eq!(saved[0].clip, Some(0));
    assert_eq!(saved[0].out_ms, Some(900));
}
