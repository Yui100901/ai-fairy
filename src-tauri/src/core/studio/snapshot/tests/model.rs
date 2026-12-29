use super::*;
use crate::packs::ModelDecision;

fn check_receiving_model(bundle: &Bundle, data: &[u8], view: &serde_json::Value) {
    let cache = tempdir().unwrap();
    let content = crate::packs::recipient::Content::open(bundle, cache.path()).unwrap();
    let summary = serde_json::to_value(&content.summary).unwrap();
    let pack = summary["packId"].as_str().unwrap();
    let asset = summary["model"]["assetId"].as_u64().unwrap() as u16;
    assert_eq!(&summary["view"], view);
    assert_eq!(content.model(pack, asset, None).unwrap(), data);
    assert!(content.model(pack, asset, Some("other")).is_err());
}

fn bind(profiles: &Profiles, id: &str) {
    let mut store = profiles.store().unwrap();
    let pet = &mut store.snapshot.config.pets[0];
    pet.pack_id = Some(id.into());
    pet.model_settings = None;
}

fn include(bytes: &[u8]) -> ModelDecision {
    ModelDecision::Include {
        digest: digest(bytes),
        accepted: true,
        grant: None,
    }
}

#[test]
fn solo_mixed_model_rechecks_mapping_keeps_zero_and_null_and_can_drop_every_3d_reference() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let (id, bytes) = packs.solo_model_fixture("mixed", Some(true));
    bind(&p, &id);
    let mut input = options();
    assert!(p.prepare_solo(&packs, &input, release()).is_err());
    let terms = packs.model_terms(Some(&id)).unwrap().unwrap();
    assert_eq!(terms.clips, 2);
    assert_eq!(terms.authors, ["Creator"]);
    assert_eq!(terms.digest, digest(&bytes));
    assert!(terms.flat);
    let settings = json!({"packId":id,"mode":"2d","lightweight":false,
        "view":{"yaw":45,"zoom":1.2,"x":-0.25,"y":0.1},"clips":{"idle":0,"touched":null,"playing":1}});
    p.store().unwrap().snapshot.config.pets[0].model_settings =
        Some(serde_json::from_value(settings).unwrap());
    input.model = Some(include(&bytes));
    let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert_eq!(bundle.file("model.glb"), Some(bytes.as_slice()));
    check_receiving_model(&bundle, &bytes, &review.modules["view.json"]);
    let appearance = &review.modules["appearance.json"];
    assert_eq!(appearance["preferred"], "3d");
    assert_eq!(appearance["model"]["clips"]["touched"], 0);
    assert_eq!(appearance["model"]["view"]["yaw"], 90.);
    let settings = &review.modules["view.json"];
    assert_eq!(settings["mode"], "2d");
    assert_eq!(
        settings["clips"],
        json!({"idle":0,"touched":null,"playing":1})
    );
    assert_eq!(
        settings["view"],
        json!({"yaw":45.,"zoom":1.2,"x":-0.25,"y":0.1})
    );
    assert_eq!(settings["lightweight"], false);
    assert!(!String::from_utf8_lossy(&bundle.payload).contains(&id));
    let approved = Approval {
        manifest_digest: review.report.manifest_digest,
        source_revision: review.report.source_revision,
        accepted: vec![],
    };
    p.store().unwrap().snapshot.config.pets[0]
        .model_settings
        .as_mut()
        .unwrap()
        .clips
        .insert("idle".into(), Some(2));
    assert!(p.prepare_solo(&packs, &input, release()).is_err());
    input.model = Some(ModelDecision::Flat {
        digest: terms.digest,
    });
    let (flat, review) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert!(review.report.confirm(&approved).is_err());
    for key in ["model.glb", "view.json", "poster.png"] {
        assert!(flat.file(key).is_none());
    }
    for key in ["model", "preferred", "poster"] {
        assert!(review.modules["appearance.json"].get(key).is_none());
    }
    assert!(flat.manifest.pet.model.is_none() && flat.manifest.pet.model_settings.is_none());
    assert!(review.modules["appearance.json"]["actions"]["idle"].is_array());
    flat.manifest.verify(&flat.payload).unwrap();
}

#[test]
fn solo_vrm_refuses_explicit_ban_even_with_a_grant_and_revalidates_the_model_digest() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let mut input = options();
    let (restricted, bytes) = packs.solo_model_fixture("vrm", Some(false));
    bind(&p, &restricted);
    input.model = Some(ModelDecision::Include {
        digest: digest(&bytes),
        accepted: true,
        grant: Some("不得借此绕过明确禁止".into()),
    });
    let err = p.prepare_solo(&packs, &input, release()).err().unwrap();
    assert!(err.contains("禁止再分发"), "{err}");
    input.model = Some(ModelDecision::Flat {
        digest: digest(&bytes),
    });
    assert!(p.prepare_solo(&packs, &input, release()).is_err());
    let (allowed, next) = packs.solo_model_fixture("vrm", Some(true));
    bind(&p, &allowed);
    input.model = Some(include(&bytes));
    assert!(p.prepare_solo(&packs, &input, release()).is_err());
    let terms = packs.model_terms(Some(&allowed)).unwrap().unwrap();
    assert!(!terms.flat);
    assert_eq!(terms.images, 1);
    input.model = Some(include(&next));
    let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert_eq!(bundle.file("model.vrm"), Some(next.as_slice()));
    check_receiving_model(&bundle, &next, &review.modules["view.json"]);
    assert!(bundle.file("poster.png").is_some());
    assert!(review.modules["appearance.json"].get("assets").is_none());
    let credits = review.manifest.credits.join(" ");
    assert!(credits.contains("Fixture") && credits.contains("allowRedistribution = true"));
}

#[test]
fn solo_static_glb_requires_verifiable_written_grant_and_confirmation() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let (id, data) = packs.solo_model_fixture("static", None);
    bind(&p, &id);
    let mut input = options();
    let grant = "作者书面授权编号 ABC-123，准予随桌宠分发";
    for (accepted, note) in [(true, None), (false, Some(grant)), (true, Some("同意"))] {
        input.model = Some(ModelDecision::Include {
            digest: digest(&data),
            accepted,
            grant: note.map(String::from),
        });
        assert!(p.prepare_solo(&packs, &input, release()).is_err());
    }
    input.model = Some(ModelDecision::Include {
        digest: digest(&data),
        accepted: true,
        grant: Some(grant.into()),
    });
    let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert_eq!(bundle.file("model.glb"), Some(data.as_slice()));
    check_receiving_model(&bundle, &data, &review.modules["view.json"]);
    assert!(review.modules["appearance.json"].get("actions").is_none());
    assert_eq!(review.modules["view.json"], json!({}));
    assert!(review.manifest.credits.join(" ").contains(grant));
}

#[test]
fn solo_custom_model_bite_uses_clip_zero_in_glb_vrm_and_flat_when_author_omits_model() {
    for kind in ["glb", "vrm", "mixed"] {
        let home = tempdir().unwrap();
        let p = Profiles::open(home.path().into());
        let packs = Packs::new(home.path().into());
        let (id, data) = packs.solo_animated_fixture(kind);
        bind(&p, &id);
        p.store().unwrap().snapshot.config.pets[0].shortcuts.clear();
        let mut input = options();
        input.extras = vec![format!("{id}/picnic:bite"), format!("{id}/picnic:snack")];
        input.model = Some(include(&data));
        let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
        let key = format!("pack-{}", &release()[..24]);
        assert_eq!(
            review.modules["actions.json"]["sources"][&key]["dependencies"][0]["sourceId"],
            "builtin"
        );
        let cache = tempdir().unwrap();
        let plan = |bundle: &Bundle| {
            let content = crate::packs::recipient::Content::open(bundle, cache.path()).unwrap();
            let summary = serde_json::to_value(&content.summary).unwrap();
            let pack = summary["packId"].as_str().unwrap();
            assert!(summary["catalog"]["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["name"] == "单宠点心"));
            content.plan(pack, "picnic:bite", Some(pack)).unwrap()
        };
        let full = plan(&bundle);
        assert_eq!(full["modelBinding"]["slots"][0]["clips"][0]["index"], 0);
        assert_eq!(
            full["modelBinding"]["slots"][0]["clips"][0]["cut"]["markers"][0]["atMs"],
            500
        );
        assert_eq!(
            full["candidates"].as_array().unwrap().is_empty(),
            kind != "mixed"
        );
        if kind == "mixed" {
            input.model = Some(ModelDecision::Flat {
                digest: digest(&data),
            });
            let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
            let flat = plan(&bundle);
            assert!(flat["modelBinding"].is_null());
            assert_eq!(flat["resolvedAction"], "picnic:bite");
            assert!(!review.modules["bindings.json"].to_string().contains("clip"));
        }
    }
}
