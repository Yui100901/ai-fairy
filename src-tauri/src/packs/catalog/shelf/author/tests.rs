use super::*;
use serde_json::{json, Value};
use tempfile::tempdir;

fn studio_document(strip: &str, model: &str) -> Document {
    let mut library: Library = serde_json::from_str(include_str!(
        "../../../../../../schemas/ai-fairy-actions-v1.sample.json"
    ))
    .unwrap();
    library.id = "snacks".into();
    library.atoms[0].markers.push(actions::Marker {
        id: "release".into(),
        at_ms: 400,
    });
    let binding = |id: &str, value: Value| Binding {
        appearance_id: id.into(),
        action_id: "picnic:bite".into(),
        candidates: Some(vec![serde_json::from_value(value).unwrap()]),
    };
    Document {
        library,
        bindings: vec![
            binding(
                strip,
                json!({"asset":"cookie","firstFrame":2,"lastFrame":12,
            "weight":3,"markers":[{"id":"release","atMs":400,"x":0.6,"y":0.3}]}),
            ),
            binding(
                model,
                json!({"clip":0,"inMs":0,"outMs":1600,
            "markers":[{"id":"release","atMs":700}]}),
            ),
        ],
    }
}

#[test]
fn a_draft_can_rehearse_without_altering_live_media_and_versions_keep_their_bindings() {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let strip = packs.fixture_action_strip();
    let model = packs.fixture_action_model();
    let doc = studio_document(&strip, &model);
    let id = "snacks";
    let action = "picnic:bite";
    let mut shelf = packs.shelf().unwrap();
    let hash = shelf.save_document(doc.clone(), None).unwrap();
    let rehearsal = shelf
        .rehearsal(
            &packs,
            doc.clone(),
            vec![
                PreviewRequest {
                    appearance_id: strip.clone(),
                    action_id: action.into(),
                },
                PreviewRequest {
                    appearance_id: model.clone(),
                    action_id: action.into(),
                },
            ],
        )
        .unwrap();
    assert!(rehearsal.warnings.iter().any(|w| w.contains("分段结束")));
    assert_eq!(rehearsal.library.id, id);
    assert_eq!(rehearsal.plans[0].resolved_action, action);
    let clip = json!(rehearsal.plans[1]);
    let selected = &clip["modelBinding"]["slots"][0]["clips"][0];
    assert_eq!(selected["index"], 0);
    assert_eq!(selected["cut"]["outMs"], 1600);
    assert_eq!(selected["cut"]["markers"][0]["atMs"], 700);
    assert_eq!(
        json!(rehearsal.plans[0])["candidates"][0]["cut"]["firstFrame"],
        2
    );
    assert!(!shelf.sources.contains_key(id));
    assert_eq!(shelf.revision(), 0);
    drop(shelf);
    drop(packs);
    let packs = Packs::new(home.path().into());
    let mut shelf = packs.shelf().unwrap();
    let opened = shelf.open_document(id, true).unwrap();
    assert_eq!(opened.hash.as_deref(), Some(hash.as_str()));
    assert_eq!(
        opened.document.bindings[1].candidates.as_ref().unwrap()[0].clip,
        Some(0)
    );
    let review = shelf.validate_document(id, &packs, Some(&hash)).unwrap();
    shelf.publish(&review.token).unwrap();
    assert_eq!(shelf.revision(), 1);
    assert!(shelf.compiled.items.contains_key("snacks:picnic:bite"));
    assert!(shelf
        .users(&strip)
        .iter()
        .any(|entry| entry.kind == "work" && entry.owner == id));
    let layer = |s: &Shelf| s.layers_for(Some(id), "codex", &strip, action)[1].clone();
    assert_eq!(layer(&shelf), Some(doc.bindings[0].candidates.clone()));
    assert!(shelf.layers_for(Some("builtin"), "codex", &strip, action)[1].is_none());
    let mut second = doc.clone();
    second.library.revision = 2;
    second.bindings[0].candidates = None;
    let next = shelf.save_document(second, Some(&hash)).unwrap();
    assert!(layer(&shelf).unwrap().is_some());
    let review = shelf.validate_document(id, &packs, Some(&next)).unwrap();
    shelf.publish(&review.token).unwrap();
    assert_eq!(layer(&shelf), Some(None));
    assert_eq!(
        json!(rehearsal.plans[0])["candidates"][0]["cut"]["firstFrame"],
        2
    );
    shelf.switch(id, Some(1), 2).unwrap();
    assert_eq!(layer(&shelf), Some(doc.bindings[0].candidates.clone()));
    assert_eq!(
        shelf
            .open_document(id, false)
            .unwrap()
            .document
            .library
            .revision,
        1
    );
    shelf.discard_document(id, &next).unwrap();
    assert!(shelf.authors().unwrap().drafts.is_empty());
    drop(shelf);
    let plan = packs
        .atomic_plan(&strip, action, true, None, Some(id))
        .unwrap();
    assert_eq!(json!(plan)["candidates"][0]["cut"]["firstFrame"], 2);
    let transfer = tempdir().unwrap();
    let name = packs.write_public_actions(transfer.path(), id, 3).unwrap();
    let exported = fs::read(transfer.path().join(name).join("actions.json")).unwrap();
    assert_eq!(exported, encoded(&doc.library).unwrap());
}

#[test]
fn publication_diagnostics_locate_tracks_and_registered_inputs() {
    let doc = studio_document("strip", "model");
    let mut bad = doc.clone();
    let part = &mut bad.library.composites[0].segments[0];
    let mut duplicate = part.steps[1].clone();
    duplicate.id = "next-prop".into();
    duplicate.slot = None;
    part.steps.push(duplicate);
    assert!(diagnostics::review(&bad)
        .unwrap_err()
        .contains("$.composites[0].segments[0].steps[4]"));
    let mut bad = doc.clone();
    bad.library.composites[0].segments[0]
        .next
        .push(actions::Transition {
            id: "snack".into(),
            when: Some("script".into()),
        });
    assert!(diagnostics::review(&bad)
        .unwrap_err()
        .contains(".next[0].when"));
    let mut bad = doc.clone();
    bad.library.atoms[0].markers[0].at_ms = 1200;
    assert!(diagnostics::review(&bad)
        .unwrap_err()
        .contains("$.atoms[0].markers[0]"));
    let mut bad = doc;
    bad.library.rules[0].event = "unapproved".into();
    assert!(diagnostics::review(&bad)
        .unwrap_err()
        .contains("$.rules[0].event"));
}

#[test]
fn incomplete_drafts_survive_errors_and_stale_previews_never_authorize_a_release() {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let strip = packs.fixture_action_strip();
    let model = packs.fixture_action_model();
    let doc = studio_document(&strip, &model);
    let id = "snacks";
    let mut shelf = packs.shelf().unwrap();
    let mut invalid = doc.clone();
    invalid.bindings[0].candidates.as_mut().unwrap()[0].markers[0].at_ms = 660;
    let first = shelf.save_document(invalid, None).unwrap();
    let err = shelf
        .validate_document(id, &packs, Some(&first))
        .unwrap_err();
    assert!(err.contains("$.bindings[0].candidates[0]"), "{err}");
    assert!(shelf.save_document(doc.clone(), None).is_err());
    let mut bad = doc.clone();
    bad.bindings[1].candidates.as_mut().unwrap()[0].clip = Some(1);
    let second = shelf.save_document(bad, Some(&first)).unwrap();
    assert!(shelf
        .validate_document(id, &packs, Some(&second))
        .unwrap_err()
        .contains("$.bindings[1]"));
    assert!(shelf.save_document(doc.clone(), Some(&first)).is_err());
    assert!(shelf.discard_document(id, &first).is_err());
    let hash = shelf.save_document(doc.clone(), Some(&second)).unwrap();
    let review = shelf.validate_document(id, &packs, Some(&hash)).unwrap();
    let mut newer = doc.clone();
    newer.library.atoms[0].name = "咬两口".into();
    let latest = shelf.save_document(newer, Some(&hash)).unwrap();
    assert!(shelf.publish(&review.token).is_err());
    assert!(shelf.validate_document(id, &packs, Some(&hash)).is_err());
    let review = shelf.validate_document(id, &packs, Some(&latest)).unwrap();
    let path = packs.dir.join(&model).join(crate::packs::MANIFEST);
    let mut raw = fs::read(&path).unwrap();
    raw.push(b' ');
    fs::write(path, raw).unwrap();
    assert!(shelf.publish(&review.token).is_err());
    assert_eq!(shelf.revision(), 0);
    assert_eq!(
        shelf
            .open_document(id, true)
            .unwrap()
            .document
            .library
            .atoms[0]
            .name,
        "咬两口"
    );
}
