use super::*;
use crate::packs::recipient::Content;

fn select(p: &Profiles, id: &str) {
    let mut s = p.store().unwrap();
    let pet = &mut s.snapshot.config.pets[0];
    pet.pack_id = Some(id.into());
    pet.shortcuts.clear();
}

#[test]
fn solo_frozen_catalog_keeps_a_custom_only_sheet_lines_and_rules_after_uninstall() {
    let bundle = {
        let home = tempdir().unwrap();
        let packs = Packs::new(home.path().into());
        let p = Profiles::open(home.path().into());
        let id = packs.solo_custom_fixture();
        packs.solo_publish_menu(&id, 1);
        select(&p, &id);
        let mut input = options();
        input.extras = vec![format!("{id}/picnic:snack"), format!("{id}/picnic:bite")];
        let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
        assert!(review
            .manifest
            .files
            .iter()
            .any(|f| f.key.starts_with("sheet-")));
        assert_eq!(review.modules["manifest.json"]["schemaVersion"], 3);
        assert_eq!(
            review.modules["bindings.json"]["picnic:bite"][0]["lastFrame"],
            23
        );
        assert_eq!(
            review.modules["lines.json"]["lines"][0]["action"],
            "oven/picnic:bite"
        );
        let program = &review.modules["actions.json"];
        assert_eq!(program["sources"]["cafe"]["dependencies"][0]["version"], 1);
        assert_eq!(program["rules"].as_array().unwrap().len(), 1);
        assert_eq!(program["rules"][0]["petId"], format!("pet-{}", release()));
        assert!(!program.to_string().contains(&id));
        assert!(!program.to_string().contains("duet:"));
        assert!(review.excluded.iter().any(|s| s.contains("2 个永久角色")));
        assert!(review.excluded.iter().any(|s| s.contains("3 个永久角色")));
        assert!(review.excluded.iter().any(|s| s.contains("local:friend")));
        assert!(program.to_string().contains("cookie"));
        assert!(!program.to_string().contains("picnic:missing"));
        assert!(review
            .excluded
            .iter()
            .any(|s| s.contains("picnic:missing 改用已声明的 picnic:bite")));
        assert!(review.excluded.iter().any(|s| s.contains("可选道具 star")));
        assert!(review.excluded.iter().any(|s| s.contains("sound")));
        let approval = Approval {
            source_revision: review.report.source_revision,
            manifest_digest: review.report.manifest_digest,
            accepted: vec![],
        };
        packs.solo_publish_menu(&id, 2);
        let (_, next) = p.prepare_solo(&packs, &input, release()).unwrap();
        assert_eq!(
            next.modules["actions.json"]["sources"]["cafe"]["dependencies"][0]["version"],
            2
        );
        assert!(next.report.confirm(&approval).is_err());
        packs.solo_disable_binding(&id);
        let reason = p.prepare_solo(&packs, &input, release()).err().unwrap();
        assert!(reason.contains("明确清空"), "{reason}");
        packs.solo_revoke_menu();
        input.extras.clear();
        input.lines = false;
        let reason = p.prepare_solo(&packs, &input, release()).err().unwrap();
        assert!(
            reason.contains("oven") && reason.contains("picnic:bite"),
            "{reason}"
        );
        input.remove_unavailable = true;
        let (_, removed) = p.prepare_solo(&packs, &input, release()).unwrap();
        assert!(!removed.modules.contains_key("actions.json"));
        assert!(!removed
            .manifest
            .files
            .iter()
            .any(|f| f.key.starts_with("sheet-")));
        assert!(removed.excluded.iter().any(|s| s.contains("local:idle")));
        bundle
    };
    let cache = tempdir().unwrap();
    let content = Content::open(&bundle, cache.path()).unwrap();
    let info = serde_json::to_value(&content.summary).unwrap();
    let id = info["packId"].as_str().unwrap();
    let items = info["catalog"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    assert!(items.iter().any(|i| i["name"] == "午后小点心"));
    assert_eq!(info["catalog"]["candidates"].as_array().unwrap().len(), 1);
    let view = serde_json::to_value(content.summary.clone().into_renderer()).unwrap();
    assert!(view.get("behavior").is_none());
    assert!(view.get("lines").is_none());
    assert!(view["catalog"].get("candidates").is_none());
    assert_eq!(view["catalog"]["revision"], info["catalog"]["revision"]);
    assert_eq!(view["catalog"]["items"], info["catalog"]["items"]);
    assert_eq!(view["libraryId"], info["libraryId"]);
    assert!(content.book(view["libraryId"].as_str().unwrap()).is_ok());
    let owner = format!("pet-{}", bundle.manifest.release);
    let pose = Some("touch:ear");
    assert!(content
        .window_plan(id, "idle", Some("other"), None, pose)
        .is_err());
    assert!(content
        .window_plan("other", "idle", Some(&owner), None, pose)
        .is_err());
    assert_eq!(
        content.window_plan(id, "idle", None, None, pose).unwrap(),
        content.plan(id, "idle", None).unwrap()
    );
    for source in [id, "cafe", "oven"] {
        let plan = content.plan(id, "picnic:bite", Some(source)).unwrap();
        assert_eq!(
            content
                .window_plan(id, "picnic:bite", Some(&owner), Some(source), pose)
                .unwrap(),
            plan
        );
        assert_eq!(plan["resolvedAction"], "picnic:bite");
        assert_eq!(plan["candidates"][0]["cut"]["lastFrame"], 23);
    }
    assert!(content
        .plan(id, "picnic:bite", Some("someone-else"))
        .is_err());
}

#[test]
fn solo_shortcuts_require_explicit_removal_and_never_add_a_filler_pet() {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let p = Profiles::open(home.path().into());
    let id = packs.solo_custom_fixture();
    select(&p, &id);
    let mut input = options();
    input.lines = false;
    input.extras = vec![
        format!("{id}/duet:pass-paper"),
        format!("{id}/core:playing"),
        "missing/test:absent".into(),
    ];
    let reason = p.prepare_solo(&packs, &input, release()).err().unwrap();
    assert!(reason.contains("duet:pass-paper"), "{reason}");
    input.remove_unavailable = true;
    let (_, review) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert!(review.manifest.pet.shortcuts.is_empty());
    for action in input.extras {
        assert!(review.excluded.iter().any(|s| s.contains(&action)));
    }
    assert!(!review.modules.contains_key("actions.json"));
}

#[test]
fn solo_replaces_a_declared_fallback_once_without_implicit_idle() {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let p = Profiles::open(home.path().into());
    let id = packs.solo_custom_fixture();
    select(&p, &id);
    let mut input = options();
    input.lines = false;
    input.extras = vec![format!("{id}/picnic:missing"), format!("{id}/picnic:bite")];
    let (_, review) = p.prepare_solo(&packs, &input, release()).unwrap();
    let key = format!("pack-{}/picnic:bite", &release()[..24]);
    assert_eq!(
        review.manifest.pet.shortcuts.as_slice(),
        std::slice::from_ref(&key)
    );
    assert_eq!(review.modules["actions.json"]["roots"], json!([key]));
    assert_eq!(
        review
            .excluded
            .iter()
            .filter(|m| m.contains("改用已声明"))
            .count(),
        1
    );
}
