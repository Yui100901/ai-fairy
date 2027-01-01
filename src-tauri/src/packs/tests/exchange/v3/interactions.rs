use super::*;

#[test]
fn peek_touch_follows_one_marked_original_and_its_explicit_export() {
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let png = home.path().join("single.png");
    image(&png, 2, 10);
    let id = store.stage(&png, Kind::Image).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let raw = json!({"packId":id,"hotspots":[{
        "id":"red-ear","action":"core:idle","shape":"ellipse","priority":12,
        "base":"head","x":0.663,"y":0.234,"width":0.126,"height":0.173,
        "accepts":["touch","grip","prop"]}],
        "interactions":{"zones":{"red-ear":"ear-left"},"rules":[
            {"id":"ear","partId":"ear-left","gesture":"tap","line":"听见啦。"}]}});
    let local = serde_json::from_value(raw.clone()).unwrap();
    store.check_design(&local).unwrap();
    let plan = |pack, owner, request, design: Option<&crate::packs::interactions::Design>| {
        let mut result = store
            .atomic_plan(pack, request, false, Some(owner), Some("builtin"))
            .unwrap();
        assert!(json!(&result).get("peekTouch").is_none());
        result.bind_desktop(8, design);
        json!(result)
    };
    let left = "interaction:edge-peek-left";
    let right = "interaction:edge-peek-right";
    let check = |v: Value| {
        assert_eq!(v["resolvedAction"], "core:idle");
        assert!(v["reason"].is_string());
        assert!(v.get("hotspots").is_none());
        assert_eq!(v["peekTouch"]["assetId"], v["candidates"][0]["assetId"]);
        assert_eq!(v["peekTouch"]["petId"], "codex");
        assert_eq!(v["peekTouch"]["revision"], 8);
        assert_eq!(v["peekTouch"]["zones"], raw["interactions"]["zones"]);
        assert_eq!(v["peekTouch"]["hotspots"][0]["id"], "red-ear");
        assert!(!v["peekTouch"].to_string().contains("听见啦"));
    };
    check(plan(&id, "codex", left, Some(&local)));
    check(plan(&id, "codex", right, Some(&local)));
    let absent = |v: Value| assert!(v.get("peekTouch").is_none(), "{v}");
    absent(plan(&id, "other", left, None));
    for action in [
        "interaction:edge-hide-left",
        "interaction:edge-show-right",
        "core:touched",
    ] {
        absent(plan(&id, "codex", action, Some(&local)));
    }

    let out = tempdir().unwrap();
    let folder = store
        .export_with_design(&id, out.path(), None, None, Some(&local))
        .unwrap();
    let copy = store
        .stage(&out.path().join(folder), Kind::Folder)
        .unwrap()
        .info
        .pack_id;
    store.finish(&copy, true).unwrap();
    check(plan(&copy, "codex", left, None));
    // A rules-only disable must reach the normal selector, without losing
    // the zone identity and accidentally firing the author's parent rule.
    let mute = serde_json::from_value(json!({"packId":copy,"interactions":{"rules":[
        {"id":"mute","partId":"ear-left","gesture":"tap","disabled":true}]}}))
    .unwrap();
    check(plan(&copy, "codex", right, Some(&mute)));
    let merged = store.part_index(&copy, Some(&mute)).unwrap();
    assert_eq!(merged["rules"][0]["disabled"], true);
    assert_eq!(merged["rules"].as_array().unwrap().len(), 1);
    let clear =
        serde_json::from_value(json!({"packId":copy,"hotspots":[],"interactions":{}})).unwrap();
    store.check_design(&clear).unwrap();
    absent(plan(&copy, "codex", left, Some(&clear)));
    for (main, pet, source) in [
        (true, Some("codex"), Some("builtin")),
        (false, None, Some("builtin")),
        (false, Some("codex"), None),
    ] {
        let mut other = store.atomic_plan(&copy, left, main, pet, source).unwrap();
        other.bind_desktop(8, None);
        absent(json!(other));
    }
}

#[test]
fn peek_touch_requires_a_single_unchanged_idle_picture_and_an_explicit_mapping() {
    let src = tempdir().unwrap();
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let dir = src.path().join("媒体");
    let mut doc = minimal(src.path());
    doc["schemaVersion"] = json!(3);
    doc["actionBindings"] = json!("bindings.json");
    write(src.path(), "manifest.json", &doc);
    let mut look = read(&dir, "look.json");
    look["hotspots"] = json!([{
        "id":"ear-left","base":"head","accepts":["touch"],"action":"core:idle",
        "x":0.1,"y":0.1,"width":0.2,"height":0.2,"priority":1,"shape":"ellipse"
    }]);
    let idle = json!({"core:idle":[{"asset":"a","mode":"hold"}]});
    let enabled = |appearance: &Value, bindings: &Value| {
        write(&dir, "look.json", appearance);
        write(src.path(), "bindings.json", bindings);
        let id = packs.stage(src.path(), Kind::Folder).unwrap().info.pack_id;
        packs.finish(&id, true).unwrap();
        let mut plan = packs
            .atomic_plan(
                &id,
                "interaction:edge-peek-left",
                false,
                Some("codex"),
                Some("builtin"),
            )
            .unwrap();
        plan.bind_desktop(8, None);
        json!(plan).get("peekTouch").is_some()
    };
    assert!(!enabled(&look, &idle)); // a legacy ID alone is not a binding
    look["interactions"] = json!({"zones":{"ear-left":"ear-left"}});
    assert!(enabled(&look, &idle));
    assert!(!enabled(
        &look,
        &json!({"interaction:edge-peek":[{"asset":"a"}]})
    ));
    let mut prop = look.clone();
    prop["hotspots"][0]["accepts"] = json!(["prop"]);
    assert!(!enabled(&prop, &idle));
    let mut sheet = look.clone();
    sheet["assets"]["a"] = json!({"type":"spritesheet","src":"idle.png",
        "frameWidth":8,"frameHeight":2,"rows":1,"columns":1,"frameCount":1,"fps":10});
    assert!(!enabled(&sheet, &idle));
    image(&dir.join("other.png"), 8, 4);
    look["assets"]["b"] = json!({"type":"image","src":"other.png"});
    assert!(!enabled(&look, &json!({"core:idle":[{"asset":"b"}]})));
    assert!(!enabled(
        &look,
        &json!({"core:idle":[{"asset":"a"},{"asset":"b"}]})
    ));
}

fn marked(root: &Path) -> Value {
    let mut look = hinged(root);
    look["interactions"] = json!({
        "parts":[{"id":"pouch","name":"信袋","base":"body","parent":"bag"}],
        "zones":{"bag":"pouch","star":"pouch"},
        "rules":[
            {"id":"mail","partId":"pouch","gesture":"tap","stage":"body",
            "priority":12,"weight":3,"cooldownMs":1200,"action":"picnic:bite",
            "line":"有你的信。","emotion":"curiosity"},
            {"id":"block","partId":"bag","gesture":"hold","disabled":true},
            {"id":"pat","partId":"head","gesture":"stroke","action":"core:happy","whenEmotion":"joy"}
        ]
    });
    write(&root.join("媒体"), "look.json", &look);
    look
}

#[test]
fn missing_core_action_on_an_installed_png_uses_the_same_caption_live_and_in_trial() {
    use ai_fairy::psychology::scene::{SceneIndex, Scenes};
    let src = tempdir().unwrap();
    let file = src.path().join("single.png");
    image(&file, 2, 80);
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(&file, Kind::Image).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    drop(src);
    let design = serde_json::from_value(json!({"packId":id,"hotspots":[
        {"id":"ear","action":"core:idle","base":"head","shape":"ellipse","priority":12,
         "x":0.663,"y":0.234,"width":0.126,"height":0.173,"accepts":["touch","grip"]}
    ],"interactions":{"zones":{"ear":"ear-left"},"rules":[
        {"id":"tap","partId":"ear-left","gesture":"tap","action":"core:happy","line":"收到。","emotion":"joy"},
        {"id":"stay","partId":"ear-left","gesture":"hold","action":"core:idle","line":"稍等。"}
    ]}})).unwrap();
    let (revision, rules, targets) = store.scene_assets("codex", &id, &Value::Null).unwrap();
    let index = || SceneIndex {
        profile: json!({"pack":id,"look":id}),
        revision,
        rules: rules.clone(),
        targets: targets.clone(),
        ..Default::default()
    };
    let trial = store
        .preview_part(index(), Some(&design), "ear", "tap", &[], || 0.)
        .unwrap();
    assert_eq!(trial["source"], "owner");
    assert!(trial.get("action").is_none());
    assert_eq!(trial["line"], "收到。");
    assert_eq!(trial["reason"], "当前形象缺少对应动作，保留台词回应");
    let exact = store
        .preview_part(index(), Some(&design), "ear", "hold", &[], || 0.)
        .unwrap();
    assert_eq!(exact["action"], "core:idle");
    assert!(exact.get("reason").is_none());
    let mut live = index();
    live.profile["interactions"] = store.part_index(&id, Some(&design)).unwrap();
    let mut scenes = Scenes::default();
    scenes.install(live, &Value::Null, 0);
    let detail = json!({"member":0,"scene":"head","stage":"head","hotspot":"ear","partId":"ear-left","gesture":"tap"});
    let mut plan = json!({});
    scenes
        .prepare("pet.head", 1, &detail, &mut Value::Null)
        .unwrap();
    scenes.scene("pet.head", 1, &detail, &mut plan, || 0.);
    assert_eq!(plan["single"]["textOnly"], true);
    assert_eq!(plan["single"]["line"]["text"], trial["line"]);
    assert_eq!(plan["single"]["part"]["emotion"], trial["emotion"]);
    assert!(plan.get("chosen").is_none());
    assert!(plan["single"]["part"].get("action").is_none());
}

#[test]
fn trial_uses_an_installed_pack_and_an_isolated_complete_unsaved_overlay() {
    use ai_fairy::psychology::scene::SceneIndex;
    let src = tempdir().unwrap();
    let author = marked(src.path());
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(src.path(), Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    drop(src);
    let (revision, rules, targets) = store.scene_assets("codex", &id, &Value::Null).unwrap();
    let preview = |design: Option<&crate::packs::interactions::Design>, zone, gesture| {
        let index = SceneIndex {
            profile: json!({"pack":id}),
            revision,
            rules: rules.clone(),
            targets: targets.clone(),
            ..Default::default()
        };
        store.preview_part(index, design, zone, gesture, &[], || 0.)
    };
    let original = preview(None, "bag", "tap").unwrap();
    assert_eq!(
        original,
        json!({"partId":"pouch","matchedPart":"pouch","ruleId":"mail",
        "source":"author","action":"picnic:bite","line":"有你的信。","emotion":"curiosity"})
    );
    assert_eq!(
        preview(None, "star", "tap").unwrap()["reason"],
        "此区域未接受该手势"
    );
    assert_eq!(
        preview(None, "star", "prop").unwrap()["reason"],
        "此部位和上级均未设置该手势的回应"
    );
    let mut zones = author["hotspots"].clone();
    // The author's articulated layers still depend on the original bag grip.
    zones[1] = zones[0].clone();
    zones[1]["id"] = json!("new-zone");
    zones[1]["x"] = json!(0.6);
    let mut raw = json!({"packId":id,"hotspots":zones,
    "interactions":{"zones":{"new-zone":"pouch"},"rules":[
        {"id":"mail","partId":"pouch","gesture":"tap","line":"草稿"},
        {"id":"mute","partId":"pouch","gesture":"grip","disabled":true}
    ]}});
    let draft = serde_json::from_value(raw.clone()).unwrap();
    let result = preview(Some(&draft), "new-zone", "tap").unwrap();
    assert_eq!(
        result,
        json!({"source":"owner","partId":"pouch","matchedPart":"pouch",
        "ruleId":"mail","line":"草稿"})
    );
    let parent = preview(Some(&draft), "new-zone", "hold").unwrap();
    assert_eq!(
        parent,
        json!({"source":"author","partId":"pouch","matchedPart":"bag",
        "ruleId":"block","reason":"此手势已禁用"})
    );
    let blocked = preview(Some(&draft), "new-zone", "grip").unwrap();
    assert_eq!(blocked["source"], "owner");
    assert_eq!(blocked["reason"], "此手势已禁用");
    assert!(preview(Some(&draft), "star", "tap").is_err());
    let mut broken = raw.clone();
    broken["hotspots"][0]["id"] = json!("removed-grip");
    let broken = serde_json::from_value(broken).unwrap();
    assert!(preview(Some(&broken), "new-zone", "tap").is_err());
    assert!(preview(None, "new-zone", "tap").is_err());
    assert!(preview(None, "../other", "tap").is_err());
    for stale in [json!("other"), json!("../../private")] {
        raw["packId"] = stale;
        let invalid = serde_json::from_value(raw.clone()).unwrap();
        assert!(preview(Some(&invalid), "new-zone", "tap").is_err());
    }
    assert_eq!(preview(None, "bag", "tap").unwrap(), original);
    assert_eq!(
        json!(store.installed(&id).unwrap().interactions),
        author["interactions"]
    );
}

#[test]
fn trial_resolves_a_new_spatial_zone_against_an_installed_glb() {
    use ai_fairy::psychology::scene::SceneIndex;
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.fixture_action_model();
    let mut raw = json!({"packId":id,"replaceSpatial":true,"interactions":{
        "spatial":[{"id":"glove","partId":"hand-left","target":"index:0","base":"body",
            "accepts":["grip"],"priority":2}],
        "rules":[{"id":"caught","partId":"arm-left","gesture":"release","line":"松开啦"}]
    }});
    let preview = |raw| {
        let index = SceneIndex {
            profile: json!({"pack":id}),
            ..Default::default()
        };
        let design = serde_json::from_value(raw).unwrap();
        store.preview_part(index, Some(&design), "glove", "release", &[], || 0.)
    };
    assert_eq!(
        preview(raw.clone()).unwrap(),
        json!({"partId":"hand-left",
        "source":"owner","matchedPart":"arm-left","ruleId":"caught","line":"松开啦"})
    );
    raw["interactions"]["spatial"][0]["target"] = json!("index:2047");
    assert!(preview(raw).is_err());
}

#[test]
fn one_part_can_span_two_poses_and_roundtrip_without_draft_state() {
    let src = tempdir().unwrap();
    let look = marked(src.path());
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(src.path(), Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    drop(src);
    let store = Packs::new(home.path().into());
    let info = store.installed(&id).unwrap();
    assert_eq!(json!(info.interactions), look["interactions"]);
    assert_eq!(json!(info.hotspots), look["hotspots"]);
    let dir = tempdir().unwrap();
    let path = dir.path().join(store.export(&id, dir.path()).unwrap());
    let copy = read(&path, "appearance.json");
    assert_eq!(copy["interactions"], look["interactions"]);
    let next = tempdir().unwrap();
    let reloaded = Packs::new(next.path().into())
        .stage(&path, Kind::Folder)
        .unwrap();
    assert_eq!(json!(reloaded.info.interactions), look["interactions"]);
}

#[test]
fn desktop_hit_map_revision_tracks_flat_geometry_and_permissions_only() {
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let png = home.path().join("single.png");
    image(&png, 2, 10);
    let id = store.stage(&png, Kind::Image).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let input = |raw: &Value| {
        let design = serde_json::from_value(raw.clone()).unwrap();
        json!(store.input_map(&id, Some(&design)).unwrap())
    };
    let mut data = json!({"packId":id,"interactions":{}});
    assert!(input(&data).get("hotspotRevision").is_none());
    data["hotspots"] = json!([]);
    let empty = input(&data);
    assert!(empty["hotspotRevision"].is_string());
    data["hotspots"] = json!([{
        "id":"belly","action":"core:idle","shape":"rect","priority":50,
        "base":"body","x":0.3,"y":0.57,"width":0.4,"height":0.23,"accepts":["grip"]}]);
    data["interactions"]["zones"] = json!({"belly":"body"});
    let grip = input(&data);
    assert_ne!(grip["hotspotRevision"], empty["hotspotRevision"]);
    data["hotspots"][0]["accepts"] = json!(["touch", "grip"]);
    let touch = input(&data);
    assert_ne!(touch["hotspotRevision"], grip["hotspotRevision"]);
    data["hotspots"][0]["x"] = json!(0.1);
    assert_ne!(input(&data)["hotspotRevision"], touch["hotspotRevision"]);
    data["hotspots"][0]["x"] = json!(0.3);
    data["notes"] = json!({"belly":{"source":"manual","locked":true}});
    data["interactions"]["rules"] = json!([
        {"id":"drop","partId":"body","gesture":"release","line":"收到。"}]);
    let revised = input(&data);
    assert_eq!(revised["hotspotRevision"], touch["hotspotRevision"]);
    assert!(revised.get("hotspots").is_none());
    assert!(!revised.to_string().contains("收到。"));
}

#[test]
fn local_overrides_are_scoped_reversible_and_only_shared_by_explicit_export() {
    let src = tempdir().unwrap();
    let look = marked(src.path());
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(src.path(), Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let mut custom = look["hotspots"].clone();
    custom[0]["x"] = json!(0.12);
    let mut public = look["interactions"].clone();
    let disable = json!({"id":"silence","partId":"pouch","gesture":"tap","disabled":true});
    let raw = json!({"packId":id,"hotspots":custom,
        "interactions":{"zones":public["zones"],"rules":[disable]},
        "notes":{"bag":{"locked":true,"source":"manual"}}});
    let design = serde_json::from_value(raw.clone()).unwrap();
    store.check_design(&design).unwrap();
    let client = json!(store.input_map(&id, Some(&design)));
    assert_eq!(client["zones"]["bag"], "pouch");
    assert_eq!(client["gestures"]["pouch"], json!(["hold", "tap"]));
    assert!(client.get("rules").is_none());
    assert!(!client.to_string().contains("有你的信"));
    let index = store.part_index(&id, Some(&design)).unwrap();
    assert_eq!(index["parents"]["pouch"], "bag");
    assert_eq!(index["parents"]["bag"], "body");
    let pool = public["rules"].as_array_mut().unwrap();
    pool.remove(0);
    pool.push(disable);
    assert_eq!(index["rules"], public["rules"]);
    let mut exact = store
        .atomic_plan(&id, "picnic:bite", false, None, None)
        .unwrap();
    exact.use_design(&design);
    assert_eq!(json!(exact)["hotspots"], custom);
    let mut fallback = store.plan(&id, "touched", false).unwrap();
    fallback.use_design(&design);
    assert!(json!(fallback).get("hotspots").is_none());
    let out = tempdir().unwrap();
    let folder = store
        .export_with_design(&id, out.path(), None, None, Some(&design))
        .unwrap();
    let copy = read(&out.path().join(folder), "appearance.json");
    assert_eq!(copy["interactions"], public);
    assert_eq!(copy["hotspots"], custom);
    for word in ["manual", "locked", "notes", id.as_str()] {
        assert!(!copy.to_string().contains(word));
    }
    let folder = store.export(&id, out.path()).unwrap();
    let original = read(&out.path().join(folder), "appearance.json");
    assert_eq!(original["interactions"], look["interactions"]);
    assert_eq!(original["hotspots"], look["hotspots"]);
    for (key, bad) in [
        ("packId", json!("different")),
        ("hotspots", json!([])),
        ("notes", json!({"missing":{"source":"ai","locked":true}})),
    ] {
        let mut invalid = raw.clone();
        invalid[key] = bad;
        let bad = serde_json::from_value(invalid).unwrap();
        assert!(store.check_design(&bad).is_err());
        assert!(store
            .export_with_design(&id, out.path(), None, None, Some(&bad))
            .is_err());
    }
}

#[test]
fn invalid_part_declarations_do_not_replace_an_installed_pack() {
    let src = tempdir().unwrap();
    let look = marked(src.path());
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(src.path(), Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    for (field, bad) in [
        ("", Value::Null),
        ("/zones", json!({"missing":"body"})),
        ("/zones/bag", json!("a/b")),
        (
            "/spatial",
            json!([{"id":"hand","partId":"hand-left","target":"index:1","priority":1,"accepts":["touch"],"base":"body"}]),
        ),
        ("/parts/0/id", json!("hand-left")),
        ("/parts/0/parent", json!("pouch")),
        ("/parts/0/parent", json!("crown")),
        ("/parts/0/opposite", json!("pouch")),
        ("/rules/0/line", json!("a\nb")),
        ("/rules/0/id", json!("block")),
        ("/rules/0/weight", json!(0)),
        ("/rules/0/cooldownMs", json!(3_600_001)),
        ("/rules/0/stage", json!("land")),
        ("/rules/0/gesture", json!("exec")),
        ("/rules/0/action", json!("user:unknown")),
        ("/rules/0/action", json!("core:unknown")),
        ("/rules/0/emotion", json!("custom")),
        ("/rules/0/emotion", Value::Null),
        ("/rules/0/disabled", json!(true)),
        ("/rules/0/secret", json!("rejected")),
        ("/rules/0/lineId", json!("conflict")),
        (
            "/rules",
            json!(vec![look["interactions"]["rules"][0].clone(); 129]),
        ),
    ] {
        let mut edited = look.clone();
        if field.is_empty() {
            edited["interactions"] = bad;
        } else if let Some(v) = edited["interactions"].pointer_mut(field) {
            *v = bad;
        } else {
            let (container, key) = field.rsplit_once('/').unwrap();
            edited["interactions"].pointer_mut(container).unwrap()[key] = bad;
        }
        write(&src.path().join("媒体"), "look.json", &edited);
        match store.stage(src.path(), Kind::Folder) {
            Ok(_) => panic!("unexpectedly accepted {field}"),
            Err(e) => assert!(e.contains("interactions"), "{field}: {e}"),
        }
    }
    assert_eq!(
        json!(store.installed(&id).unwrap().interactions),
        look["interactions"]
    );
}

#[test]
fn historical_v2_does_not_accept_the_new_v3_field() {
    let src = tempdir().unwrap();
    minimal(src.path());
    let dir = src.path().join("媒体");
    let mut look = read(&dir, "look.json");
    look["interactions"] = json!({});
    write(&dir, "look.json", &look);
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    assert!(store.stage(src.path(), Kind::Folder).is_err());
}
