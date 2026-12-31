use super::*;
use crate::packs::{
    actions::validate_json,
    bindings::{ActionPack, Candidate as Binding},
    model::Asset,
    Kind, PER_STRIP,
};
use serde_json::json;

fn crop(first: u32) -> Binding {
    serde_json::from_value(json!({
        "asset":"cookie","firstFrame":first,"lastFrame":first+23,
        "mode":"hold","weight":2,
        "markers":[{"id":"give","atMs":first*50+400,"x":0.8,"y":0.5}]
    }))
    .unwrap()
}

fn fixture() -> Info {
    let home = tempfile::tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let picture = home.path().join("idle.png");
    crate::packs::tests::image(&picture, 2, 10);
    let mut info = packs.stage(&picture, Kind::Image).unwrap().info;
    info.actions.insert("playing".into(), vec![0]);
    info.assets.insert(
        1,
        Asset::Strip {
            still: "asset-1.png".into(),
            frame_count: 48,
            fps: 20.0,
            per_strip: PER_STRIP,
            audio: None,
        },
    );
    info.action_pack = Some(ActionPack {
        library: Some(
            validate_json(include_str!(
                "../../../../../schemas/ai-fairy-actions-v1.sample.json"
            ))
            .unwrap(),
        ),
        assets: [("cookie".into(), 1)].into(),
        bindings: [("picnic:bite".into(), vec![crop(0), crop(24)])].into(),
    });
    info
}

#[test]
fn emits_distinct_cuts_of_one_asset_without_exposing_author_paths() {
    let info = fixture();
    let plan = info
        .atomic("picnic:bite", None, |_| Ok([None, None]))
        .unwrap();
    assert_eq!(plan.resolved_action, "picnic:bite");
    let data = serde_json::to_value(plan).unwrap();
    assert_eq!(data["requestedAction"], "picnic:bite");
    assert!(data.get("reason").is_none());
    for i in [0, 1] {
        let c = &data["candidates"][i];
        assert_eq!(c["assetId"], 1);
        assert_eq!(c["variant"], i);
        assert_eq!(c["weight"], 2);
        assert_eq!(c["cut"]["firstFrame"], 24 * i);
        assert_eq!(c["cut"]["lastFrame"], 24 * i + 23);
        assert_eq!(c["cut"]["markers"][0]["atMs"], 1200 * i + 400);
        assert_eq!(c["cut"]["markers"][0]["x"], 0.8);
    }
    assert!(!data.to_string().contains("cookie"));
    assert!(!data.to_string().contains("png"));
}

#[test]
fn selected_actor_inherits_or_masks_an_entire_key_without_mutating_the_pack() {
    let info = fixture();
    let plan = |first: Option<Option<Vec<Binding>>>, second: Option<Option<Vec<Binding>>>| {
        info.atomic("picnic:bite", None, |id| {
            if id == "picnic:bite" {
                Ok([first.clone(), second.clone()])
            } else {
                Ok([None, None])
            }
        })
        .unwrap()
    };
    let left = plan(Some(Some(vec![crop(20)])), Some(Some(vec![crop(3)])));
    let right = plan(None, Some(Some(vec![crop(3)])));
    assert_eq!(
        left.candidates[0].cut.as_ref().unwrap().first_frame,
        Some(20)
    );
    assert_eq!(
        right.candidates[0].cut.as_ref().unwrap().first_frame,
        Some(3)
    );
    let cleared = plan(Some(None), Some(Some(vec![crop(3)])));
    assert_eq!(cleared.resolved_action, "core:playing");
    assert!(cleared.reason.unwrap().contains("已清空"));
    assert_eq!(plan(None, None).candidates.len(), 2);
}

#[test]
fn canonical_commands_reject_unknown_atoms_and_keep_legacy_fallback_non_recursive() {
    let mut info = fixture();
    for id in ["unknown:atom", "picnic:snack", "core:bad", "../a:b", "bad"] {
        assert!(info.atomic(id, None, |_| Ok([None, None])).is_err());
    }
    let result = info.atomic("picnic:bite", None, |_| {
        Ok([Some(Some(vec![crop(0); 17])), None])
    });
    assert!(result.is_err());
    info.action_pack.as_mut().unwrap().bindings.clear();
    let plan = info
        .atomic("picnic:bite", None, |_| Ok([None, None]))
        .unwrap();
    assert_eq!(plan.resolved_action, "core:playing");
    assert_eq!(plan.candidates[0].asset_id, 0);
    assert!(plan.reason.unwrap().contains("core:playing"));
    info.actions.remove("playing");
    info.actions.insert("happy".into(), vec![0]);
    assert_eq!(
        info.atomic("picnic:bite", None, |_| Ok([None, None]))
            .unwrap()
            .resolved_action,
        "core:happy"
    );
    let drag = info
        .atomic("core:dragging", None, |_| Ok([None, None]))
        .unwrap();
    assert_eq!(drag.resolved_action, "core:idle");
    let plan = info.plan("dragging").unwrap();
    assert_eq!(plan.resolved_action, "idle");
    let data = serde_json::to_value(plan).unwrap();
    assert!(data.get("requestedAction").is_none());
    assert!(data["candidates"][0].get("cut").is_none());
}

#[test]
fn interaction_directions_fall_back_without_mirroring_or_losing_overrides() {
    let mut info = fixture();
    let library = actions::builtin();
    let mut sample = crop(0);
    sample.markers = serde_json::from_value(json!([
        {"id":"left-hand","atMs":10,"x":0.25,"y":0.1},
        {"id":"right-hand","atMs":20,"x":0.75,"y":0.1}
    ]))
    .unwrap();
    for atom in library
        .atoms
        .iter()
        .filter(|a| a.id.starts_with("interaction:"))
    {
        let id = atom.id.as_str();
        let plan = info
            .atomic(id, Some(library), |_| Ok([None, None]))
            .unwrap();
        assert_ne!(plan.resolved_action, id);
        assert!(plan.reason.is_some());
        assert!(!plan.candidates.is_empty());
        let direct = info
            .atomic(id, Some(library), |key| {
                Ok([None, (key == id).then(|| Some(vec![sample.clone()]))])
            })
            .unwrap();
        assert_eq!(direct.resolved_action, id);
        let skipped = info
            .atomic(id, Some(library), |key| {
                Ok([
                    (key == id).then_some(None),
                    Some(Some(vec![sample.clone()])),
                ])
            })
            .unwrap();
        assert_eq!(Some(&skipped.resolved_action), atom.fallback.as_ref());
    }
    let pack = info.action_pack.as_mut().unwrap();
    pack.bindings
        .insert("interaction:edge-hide-left".into(), vec![crop(0)]);
    pack.bindings
        .insert("interaction:ledge-hang".into(), vec![crop(0)]);
    let resolve = |key| {
        info.atomic(key, Some(library), |_| Ok([None, None]))
            .unwrap()
    };
    assert_eq!(
        resolve("interaction:edge-hide-right").resolved_action,
        "core:idle"
    );
    let hanging = resolve("interaction:ledge-hang");
    assert_eq!(hanging.resolved_action, "core:idle");
    assert!(hanging.reason.unwrap().contains("双手接点"));
}
