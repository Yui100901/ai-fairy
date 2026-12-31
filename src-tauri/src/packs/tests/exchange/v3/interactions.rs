use super::*;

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
