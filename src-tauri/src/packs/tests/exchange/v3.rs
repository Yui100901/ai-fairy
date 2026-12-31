use super::*;

mod interactions;

fn custom(root: &Path) -> Value {
    let mut doc = minimal(root);
    let dir = root.join("媒体");
    image(&dir.join("bite.png"), 48, 26);
    let mut appearance = read(&dir, "look.json");
    appearance["assets"]["cookie"] = json!({"type":"spritesheet","src":"bite.png",
        "frameWidth":2,"frameHeight":2,"rows":1,"columns":24,"frameCount":24,"fps":20});
    write(&dir, "look.json", &appearance);
    doc["schemaVersion"] = json!(3);
    doc["actionLibrary"] = json!("actions.json");
    doc["actionBindings"] = json!("settings/bindings.json");
    fs::create_dir(root.join("settings")).unwrap();
    fs::write(
        root.join("actions.json"),
        include_bytes!("../../../../../schemas/ai-fairy-actions-v1.sample.json"),
    )
    .unwrap();
    write(
        root,
        "settings/bindings.json",
        &json!({"picnic:bite":[{"asset":"cookie","firstFrame":0,"lastFrame":23,"weight":2,"mode":"hold",
        "markers":[{"id":"release","atMs":400,"x":0.8,"y":0.5}]}]}),
    );
    write(root, "manifest.json", &doc);
    doc
}

#[test]
fn standalone_2d_plan_pins_an_installed_custom_sheet_without_reopening_author_media() {
    let src = tempdir().unwrap();
    custom(src.path());
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let preview = store.stage(src.path(), Kind::Folder).unwrap();
    let id = &preview.info.pack_id;
    let summary = serde_json::to_value(&preview).unwrap();
    assert_eq!(summary["interactionActions"], json!(["picnic:bite"]));
    assert!(summary.get("actionPack").is_none());
    assert!(summary.get("assets").is_none());
    let plan = store
        .atomic_plan(id, "picnic:bite", true, None, None)
        .unwrap();
    assert_eq!(plan.candidates[0].asset_id, 1);
    assert!(store
        .atomic_plan(id, "picnic:bite", false, None, None)
        .is_err());
    store.finish(id, true).unwrap();
    drop(src);
    let data = serde_json::to_value(
        store
            .atomic_plan(id, "picnic:bite", false, None, None)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(data["requestedAction"], "picnic:bite");
    assert_eq!(data["resolvedAction"], "picnic:bite");
    let sheet = &data["candidates"][0];
    assert_eq!(sheet["assetId"], 1);
    assert_eq!(sheet["cut"]["lastFrame"], 23);
    assert_eq!(sheet["cut"]["markers"][0]["atMs"], 400);
    let per_strip = sheet["perStrip"].as_u64().unwrap() as u32;
    assert!(store.strip(id, 1, 23 / per_strip, false).is_ok());
    assert!(store
        .atomic_plan(id, "unpublished:item", false, None, None)
        .is_err());
}

impl Packs {
    pub(in crate::packs) fn fixture_action_strip(&self) -> String {
        let source = tempdir().unwrap();
        custom(source.path());
        let id = self
            .stage(source.path(), Kind::Folder)
            .unwrap()
            .info
            .pack_id;
        self.finish(&id, true).unwrap();
        id
    }
}

#[test]
fn roundtrip_keeps_custom_only_sheet_and_public_key() {
    let src = tempdir().unwrap();
    custom(src.path());
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let preview = store.stage(src.path(), Kind::Folder).unwrap();
    assert!(preview.info.warnings.is_empty());
    let id = &preview.info.pack_id;
    store.finish(id, true).unwrap();
    drop(src);
    let info = store.installed(id).unwrap();
    assert_eq!(info.assets.len(), 2);
    assert!(info.ensure_version(Some(2)).unwrap_err().contains("将丢失"));
    assert!(info.ensure_version(None).is_ok());
    assert_eq!(info.actions.len(), 1);
    assert_eq!(info.actions["idle"], [0]);
    let pack = info.action_pack.unwrap();
    assert_eq!(pack.assets["cookie"], 1);
    let dest = tempdir().unwrap();
    let exported = dest.path().join(store.export(id, dest.path()).unwrap());
    let manifest = read(&exported, "manifest.json");
    assert_eq!(manifest["schemaVersion"], 3);
    let bindings = read(&exported, "bindings.json");
    assert_eq!(bindings["picnic:bite"][0]["asset"], "cookie");
    let library = read(&exported, "actions.json");
    assert_eq!(library["atoms"][0]["id"], "picnic:bite");
    assert!(!library.to_string().contains(id));
    let other = tempdir().unwrap();
    let receiver = Packs::new(other.path().into());
    let imported = receiver
        .stage(&exported.join("manifest.json"), Kind::Native)
        .unwrap()
        .info;
    receiver.finish(&imported.pack_id, true).unwrap();
    drop(dest);
    let restored = receiver.installed(&imported.pack_id).unwrap();
    let custom = restored.action_pack.unwrap();
    assert_eq!(custom.bindings, pack.bindings);
    assert_eq!(custom.assets["cookie"], 1);
    assert!(matches!(
        restored.assets[&1],
        Asset::Strip {
            frame_count: 24,
            ..
        }
    ));
    assert_eq!(
        store.still(id, Some(1), false).unwrap(),
        receiver.still(&imported.pack_id, Some(1), false).unwrap()
    );
}

#[test]
fn v3_guardrails_preserve_v2_and_recheck_picker_inputs() {
    let src = tempdir().unwrap();
    let root = src.path();
    let good = custom(root);
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    for (field, bad) in [
        ("schemaVersion", json!(2)),
        ("schemaVersion", json!(3.0)),
        ("actionLibrary", json!("媒体/look.json")),
        ("actionBindings", json!("../outside.json")),
        ("actionBindings", json!("actions.json")),
        ("credential", json!("secret")),
    ] {
        let mut doc = good.clone();
        doc[field] = bad;
        write(root, "manifest.json", &doc);
        assert!(store.stage(root, Kind::Folder).is_err(), "{field}");
    }
    write(root, "manifest.json", &good);
    let preview = store.stage(root, Kind::Folder).unwrap();
    let id = &preview.info.pack_id;
    let file = "settings/bindings.json";
    fs::write(
        root.join(file),
        r#"{"picnic:bite":[],"picnic:bite":[{"asset":"cookie"}]}"#,
    )
    .unwrap();
    assert!(store.finish(id, true).is_err());
    store.finish(id, false).unwrap();
    assert!(store.stage(root, Kind::Folder).is_err());
    for bad in [
        json!({"picnic:bite":[{"asset":"missing"}]}),
        json!({"picnic:bite":[{"asset":"cookie","lastFrame":24}]}),
        json!({"picnic:bite":[{"asset":"cookie","weight":0}]}),
        json!({"picnic:bite":[{"asset":"cookie","markers":[{"id":"bad","atMs":1200}]}]}),
        json!({"picnic:bite":[{"asset":"cookie","markers":[{"id":"bad","atMs":100,"x":1.5,"y":0.5}]}]}),
        json!({"picnic:bite":[{"asset":"cookie","clip":0}]}),
        json!({"picnic:bite":[{"clip":0}]}),
        json!({"picnic:bite":[{"asset":"a","inMs":0}]}),
        json!({"picnic:bite":[{"asset":"cookie","url":"https://example.invalid/"}]}),
        json!({"picnic:bite":vec![json!({"asset":"cookie"});17]}),
    ] {
        write(root, file, &bad);
        assert!(store.stage(root, Kind::Folder).is_err(), "{bad}");
    }
    write(root, file, &json!({"picnic:bite":[{"asset":"cookie"}]}));
    let mut doc = good.clone();
    doc.as_object_mut().unwrap().remove("actionLibrary");
    write(root, "manifest.json", &doc);
    let pending = store.stage(root, Kind::Folder).unwrap();
    assert_eq!(pending.info.assets.len(), 2);
    store.finish(&pending.info.pack_id, false).unwrap();
    doc = good;
    doc.as_object_mut().unwrap().remove("actionBindings");
    write(root, "manifest.json", &doc);
    let pending = store.stage(root, Kind::Folder).unwrap();
    assert_eq!(pending.info.assets.len(), 1);
    assert!(pending.info.action_pack.unwrap().library.is_some());
}

impl Packs {
    pub(crate) fn solo_custom_fixture(&self) -> String {
        let src = tempdir().unwrap();
        let root = src.path();
        let mut doc = custom(root);
        doc["lines"] = json!("lines.json");
        write(root, "manifest.json", &doc);
        write(
            root,
            "lines.json",
            &json!({"name":"闲聊","lines":[
                {"id":"bite","text":"来块点心","scene":"idle","action":"oven/picnic:bite",
                "priority":0,"weight":1,"cooldown":0,"voice":"tts"}
            ]}),
        );
        let mut library = read(root, "actions.json");
        library["atoms"].as_array_mut().unwrap().push(json!({
          "id":"picnic:missing","name":"没有素材","tags":[],"entries":["shortcut","rule"],
          "durationMs":500,"markers":[],"fallback":"picnic:bite"
        }));
        library["composites"][0]["entries"] = json!(["shortcut", "rule"]);
        library["composites"][0]["segments"][0]["steps"] = json!([
            {"id":"bite","atMs":0,"durationMs":1200,"kind":"body","action":"picnic:missing","slot":0},
            {"id":"star","atMs":400,"durationMs":300,"kind":"prop","slot":0,"optional":true},
            {"id":"cookie","atMs":200,"durationMs":800,"kind":"prop","slot":0},
            {"id":"optional","atMs":200,"durationMs":800,"kind":"sound","slot":0,"optional":true},
            {"id":"line","atMs":1400,"durationMs":1100,"kind":"dialogue","text":"真甜","slot":0}
        ]);
        write(root, "actions.json", &library);
        let id = self.stage(root, Kind::Folder).unwrap().info.pack_id;
        self.finish(&id, true).unwrap();
        id
    }
}

#[test]
fn public_export_is_always_v3_and_keeps_optional_modules_independent() {
    for (version, library, bindings) in [
        (2, false, false),
        (3, false, false),
        (3, true, false),
        (3, false, true),
        (3, true, true),
    ] {
        let src = tempdir().unwrap();
        let root = src.path();
        let mut doc = custom(root);
        doc["schemaVersion"] = json!(version);
        for (key, keep) in [("actionLibrary", library), ("actionBindings", bindings)] {
            if !keep {
                doc.as_object_mut().unwrap().remove(key);
            }
        }
        write(root, "manifest.json", &doc);
        let home = tempdir().unwrap();
        let store = Packs::new(home.path().into());
        let id = store.stage(root, Kind::Folder).unwrap().info.pack_id;
        store.finish(&id, true).unwrap();
        let info = store.installed(&id).unwrap();
        for old in [1, 2, 4] {
            assert!(info.ensure_version(Some(old)).unwrap_err().contains("v3"));
        }
        info.ensure_version(Some(3)).unwrap();
        let dest = tempdir().unwrap();
        let dir = dest.path().join(store.export(&id, dest.path()).unwrap());
        assert_eq!(read(root, "manifest.json"), doc);
        let out = read(&dir, "manifest.json");
        assert_eq!(out["schemaVersion"], 3);
        assert_eq!(out["format"], "ai-fairy");
        for (key, keep) in [("actionLibrary", library), ("actionBindings", bindings)] {
            assert_eq!(out.get(key).is_some(), keep);
            if keep {
                assert!(dir.join(out[key].as_str().unwrap()).is_file());
            }
        }
        drop(src);
        let other = tempdir().unwrap();
        let receiver = Packs::new(other.path().into());
        let preview = receiver.stage(&dir, Kind::Folder).unwrap();
        let modules = preview.info.action_pack.as_ref();
        assert_eq!(modules.is_some(), library || bindings);
        assert_eq!(modules.is_some_and(|m| m.library.is_some()), library);
        assert_eq!(
            modules.is_some_and(|m| m.bindings.contains_key("picnic:bite")),
            bindings
        );
        assert_eq!(preview.info.actions["idle"], [0]);
        receiver.finish(&preview.info.pack_id, true).unwrap();
    }
}

#[test]
fn offline_interaction_kit_roundtrips_without_an_embedded_action_library() {
    let source = tempdir().unwrap();
    let root = source.path();
    let docs: Value = serde_json::from_str(include_str!(
        "../../../../../src/studio/interactions/fixture.json"
    ))
    .unwrap();
    for (file, data) in docs.as_object().unwrap() {
        write(root, file, data);
    }
    let art = root.join("art");
    fs::create_dir(&art).unwrap();
    image(&art.join("idle.png"), 2, 10);
    image(&art.join("edge-peek-left.png"), 2, 20);
    RgbaImage::from_fn(14, 4, |x, y| Rgba([x as u8, y as u8, 20, 255]))
        .save(art.join("land-soft.png"))
        .unwrap();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(root, Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let dest = tempdir().unwrap();
    let out = dest.path().join(store.export(&id, dest.path()).unwrap());
    let manifest = read(&out, "manifest.json");
    assert_eq!(manifest["schemaVersion"], 3);
    assert_eq!(manifest["author"], "AI Fairy");
    assert_eq!(manifest["license"], "CC0");
    assert!(manifest.get("actionLibrary").is_none());
    let other = tempdir().unwrap();
    let receiver = Packs::new(other.path().into());
    let copy = receiver.stage(&out, Kind::Folder).unwrap().info.pack_id;
    receiver.finish(&copy, true).unwrap();
    drop(dest);
    for (key, start, end, ms) in [("land-soft", 0, 5, 0), ("land-hard", 6, 13, 300)] {
        let action = format!("interaction:{key}");
        let plan = receiver
            .atomic_plan(&copy, &action, false, None, Some("builtin"))
            .unwrap();
        assert_eq!(plan.resolved_action, action);
        let data = serde_json::to_value(plan).unwrap();
        let cut = &data["candidates"][0]["cut"];
        assert_eq!(cut["firstFrame"], start);
        assert_eq!(cut["lastFrame"], end);
        assert_eq!(cut["markers"][0]["id"], "ground");
        assert_eq!(cut["markers"][0]["atMs"], ms);
    }
    let resolve = |key| {
        receiver
            .atomic_plan(&copy, key, false, None, None)
            .unwrap()
            .resolved_action
    };
    assert_eq!(
        resolve("interaction:edge-peek-left"),
        "interaction:edge-peek-left"
    );
    assert_eq!(resolve("interaction:edge-peek-right"), "core:idle");
    let mut invalid = docs["bindings.json"].clone();
    invalid["interaction:land-hard"][0]["lastFrame"] = json!(14);
    write(root, "bindings.json", &invalid);
    let problem = store.stage(root, Kind::Folder).err().unwrap();
    assert!(problem.contains("interaction:land-hard[0]"), "{problem}");
}

#[test]
fn studio_example_preserves_both_edge_images_and_head_zone_after_manifest_reimport() {
    // Same three documents as the downloadable example. Generate distinct
    // pixels at the published dimensions instead of checking in artwork.
    let docs: Value = serde_json::from_str(include_str!(
        "../../../../../src/studio/interactions/example.fixture.json"
    ))
    .unwrap();
    let source = tempdir().unwrap();
    let root = source.path();
    for (file, data) in docs.as_object().unwrap() {
        write(root, file, data);
    }
    fs::create_dir(root.join("art")).unwrap();
    for (name, color) in [
        ("idle", 10),
        ("edge-peek-left", 40),
        ("edge-peek-right", 200),
    ] {
        RgbaImage::from_pixel(128, 128, Rgba([color, 24, 48, 255]))
            .save(root.join(format!("art/{name}.png")))
            .unwrap();
    }
    RgbaImage::from_fn(896, 256, |x, y| {
        Rgba([(x / 128) as u8, (y / 128) as u8, 20, 255])
    })
    .save(root.join("art/land-soft.png"))
    .unwrap();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let original = store
        .stage(&root.join("manifest.json"), Kind::Native)
        .unwrap()
        .info;
    let id = &original.pack_id;
    assert_eq!(original.display_name, "芽芽");
    assert_eq!(json!(original.regions), docs["appearance.json"]["regions"]);
    store.finish(id, true).unwrap();
    drop(source);

    let edge = |packs: &Packs, pack: &str, side: &str| {
        let key = format!("interaction:edge-peek-{side}");
        let plan = packs
            .atomic_plan(pack, &key, false, None, Some("builtin"))
            .unwrap();
        assert_eq!(plan.resolved_action, key);
        packs
            .still(pack, Some(plan.candidates[0].asset_id), false)
            .unwrap()
    };
    let left = edge(&store, id, "left");
    let right = edge(&store, id, "right");
    assert_ne!(left, right);

    let dest = tempdir().unwrap();
    let out = dest.path().join(store.export(id, dest.path()).unwrap());
    let other = tempdir().unwrap();
    let receiver = Packs::new(other.path().into());
    let copy = receiver
        .stage(&out.join("manifest.json"), Kind::Native)
        .unwrap()
        .info;
    assert_eq!(json!(copy.regions), json!(original.regions));
    assert_eq!(copy.attribution, original.attribution);
    receiver.finish(&copy.pack_id, true).unwrap();
    drop(dest);
    assert_eq!(edge(&receiver, &copy.pack_id, "left"), left);
    assert_eq!(edge(&receiver, &copy.pack_id, "right"), right);
}

fn hinged(root: &Path) -> Value {
    custom(root);
    let dir = root.join("媒体");
    let mut look = read(&dir, "look.json");
    look["hotspots"] = json!([
        {"id":"bag","action":"core:idle","shape":"ellipse","x":0.25,"y":0.1,"width":0.2,"height":0.4,"priority":3,"accepts":["touch","grip"],"base":"body"},
        {"id":"star","action":"picnic:bite","shape":"rect","x":0.5,"y":0.2,"width":0.2,"height":0.3,"priority":5,"accepts":["prop"],"base":"body","firstFrame":1,"lastFrame":20}
    ]);
    let mut parts = Vec::new();
    for (index, id) in ["body", "arm", "bag", "tail", "face"].iter().enumerate() {
        let file = format!("{id}.png");
        let mut bitmap = RgbaImage::new(768, 192);
        for x in 100..150 {
            for y in 32..96 {
                bitmap.put_pixel(x, y, Rgba([index as u8, 120, 32, 255]));
            }
        }
        bitmap.save(dir.join(&file)).unwrap();
        look["assets"][id] = json!({"type":"image","src":file});
        let mut part = json!({"id":id,"asset":id,"z":5-index,"visible":true,"limit":15,
            "pivot":{"x":0.2,"y":0.3},"joint":{"x":0.2,"y":0.3}});
        if index != 0 {
            part["parent"] = json!(if *id == "bag" { "arm" } else { "body" });
        }
        if *id == "bag" {
            part["grips"] = json!(["bag"]);
        }
        if *id == "face" {
            part["expressions"] = json!({"shake":"a","long":"again"});
        }
        parts.push(part);
    }
    look["assets"]["again"] = json!({"type":"image","src":"face.png"});
    look["layers"] = json!({"version":1,"width":768,"height":192,"actions":["lift","shake","long","release"],
        "fallback":"core:idle","rootGrip":{"x":0.5,"y":0.3},"foot":{"x":0.5,"y":1},"parts":parts});
    write(&dir, "look.json", &look);
    look
}

#[test]
fn hinged_stills_and_pose_hotspots_survive_install_export_and_reimport() {
    let src = tempdir().unwrap();
    let look = hinged(src.path());
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(src.path(), Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    drop(src);
    let reopened = Packs::new(home.path().into());
    let data = serde_json::to_value(
        reopened
            .atomic_plan(&id, "picnic:bite", false, None, None)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(data["hotspots"], look["hotspots"]);
    assert_eq!(data["layers"]["parts"][2]["parent"], "arm");
    assert_eq!(
        data["layers"]["parts"][4]["expressions"]["long"],
        data["layers"]["parts"][4]["asset"]
    );
    assert!(
        serde_json::to_value(reopened.plan(&id, "touched", false).unwrap())
            .unwrap()
            .get("hotspots")
            .is_none()
    );
    let info = reopened.installed(&id).unwrap();
    assert_eq!(info.assets.len(), 7);
    assert!(info.validate(&id).is_ok());
    let parent = tempdir().unwrap();
    let output = parent
        .path()
        .join(reopened.export(&id, parent.path()).unwrap());
    let exported = read(&output, "appearance.json");
    assert_eq!(exported["hotspots"], look["hotspots"]);
    assert_eq!(
        exported["layers"]["parts"][1]["pivot"],
        look["layers"]["parts"][1]["pivot"]
    );
    let other = tempdir().unwrap();
    let receiver = Packs::new(other.path().into());
    let loaded = receiver
        .stage(&output.join("manifest.json"), Kind::Native)
        .unwrap();
    assert_eq!(loaded.info.assets.len(), 7);
    assert_eq!(loaded.info.hotspots.len(), 2);
    assert!(loaded.info.layers.is_some());
}

#[test]
fn reject_invalid_grips_ranges_and_bones_before_replacing_an_installation() {
    let src = tempdir().unwrap();
    let look = hinged(src.path());
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(src.path(), Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    for (path, value) in [
        ("/hotspots/0/id", json!("star")),
        ("/hotspots/0/width", json!(0)),
        ("/hotspots/0/action", json!("core:happy")),
        ("/hotspots/0/x", json!(0.9)),
        ("/hotspots/1/firstFrame", Value::Null),
        ("/hotspots/1/lastFrame", json!(24)),
        ("/hotspots", json!(vec![look["hotspots"][0].clone(); 65])),
        ("/layers/version", json!(2)),
        ("/layers/width", json!(2049)),
        ("/layers/parts/1/parent", json!("missing")),
        ("/layers/parts/1/parent", json!("bag")),
        ("/layers/parts/2/grips", json!(["star"])),
        ("/layers/parts/1/id", json!("bag")),
        ("/layers/parts/3/limit", json!(61)),
        ("/layers/parts/1/joint/y", json!(-0.1)),
        ("/layers/parts/1/asset", json!("../face.png")),
        ("/layers/parts/1/asset", json!("cookie")),
        ("/layers/parts/4/expressions/long", json!("missing")),
        (
            "/layers/parts",
            json!(vec![look["layers"]["parts"][0].clone(); 17]),
        ),
    ] {
        let mut invalid = look.clone();
        *invalid.pointer_mut(path).unwrap() = value;
        write(&src.path().join("媒体"), "look.json", &invalid);
        let error = store.stage(src.path(), Kind::Folder).err().expect(path);
        assert!(
            error.contains(path.split('/').nth(1).unwrap()),
            "{path} · {error}"
        );
    }
    assert!(store.installed(&id).is_ok());
}

#[test]
fn compiled_rebound_retains_held_pixels_contact_and_hotspot_on_reimport() {
    let docs: Value = serde_json::from_str(include_str!(
        "../../../../../src/studio/interactions/rebound.fixture.json"
    ))
    .unwrap();
    let src = tempdir().unwrap();
    for (file, data) in docs.as_object().unwrap() {
        write(src.path(), file, data);
    }
    let art = src.path().join("art");
    fs::create_dir(&art).unwrap();
    image(&art.join("idle.png"), 2, 10);
    let frames = [40, 40, 100, 100, 220, 220, 220];
    RgbaImage::from_fn(14, 2, |x, _| Rgba([frames[(x / 2) as usize], 0, 0, 255]))
        .save(art.join("land-hard.png"))
        .unwrap();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(src.path(), Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    drop(src);
    let dest = tempdir().unwrap();
    let out = dest.path().join(store.export(&id, dest.path()).unwrap());
    let other = tempdir().unwrap();
    let receiver = Packs::new(other.path().into());
    let copy = receiver.stage(&out, Kind::Folder).unwrap().info;
    assert_eq!(json!(copy.hotspots), docs["appearance.json"]["hotspots"]);
    let id = &copy.pack_id;
    receiver.finish(id, true).unwrap();
    drop(dest);
    let plan = receiver
        .atomic_plan(id, "interaction:land-hard", false, None, Some("builtin"))
        .unwrap();
    let sheet = &plan.candidates[0];
    let data = json!(sheet);
    assert_eq!(data["frameCount"], 7);
    assert_eq!(data["cut"]["lastFrame"], 6);
    assert_eq!(data["cut"]["markers"][0]["atMs"], 300);
    assert_eq!(data["cut"]["markers"][0]["y"].as_f64(), Some(1.0));
    let mut pixels = Vec::new();
    for index in 0..7_u32.div_ceil(sheet.per_strip) {
        let strip = receiver.strip(id, sheet.asset_id, index, false).unwrap();
        let png = image::load_from_memory(&strip.png).unwrap();
        let width = png.width() / strip.frames;
        for i in 0..strip.frames {
            pixels.push(png.get_pixel(i * width + width / 2, png.height() / 2)[0]);
        }
    }
    assert_eq!(pixels, frames);
}
