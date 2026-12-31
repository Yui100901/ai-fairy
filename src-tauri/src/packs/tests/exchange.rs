//! Run the actual authoring fixtures through both pickers and a second,
//! independent installation. No network, webview, service or private store.
use super::*;
mod v3;

#[test]
fn aboutme_index_requires_a_choice_and_preserves_ordered_candidates() {
    let src = tempdir().unwrap();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let index = src.path().join("pets.json");
    let first = json!({"manifest":"one/manifest.json"});
    for folder in ["one", "two"] {
        let root = src.path().join(folder);
        fs::create_dir(&root).unwrap();
        image(&root.join("a.webp"), 4, 11);
        image(&root.join("b.webp"), 4, 22);
        manifest(
            &root,
            json!([
                sheet("rest", "a.webp"),
                sheet("happy-a", "b.webp"),
                sheet("happy-b", "a.webp"),
                sheet("unmapped", "b.webp")
            ]),
        );
    }
    write(
        src.path(),
        "pets.json",
        &json!({"pets":[first,{"manifest":"two/manifest.json"}]}),
    );
    assert!(store
        .stage(&index, Kind::Native)
        .err()
        .unwrap()
        .contains("角色子目录"));
    assert!(store.list().unwrap().is_empty());
    write(src.path(), "pets.json", &json!({"pets":[first]}));
    let preview = store.stage(&index, Kind::Native).unwrap();
    assert_eq!(preview.info.actions["happy"], [1, 0]);
    assert!(preview
        .info
        .warnings
        .iter()
        .any(|warning| warning.contains("跳过")));
    store.finish(&preview.info.pack_id, false).unwrap();
    let file = src.path().join("one/manifest.json");
    let id = store.stage(&file, Kind::Native).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    drop(src);
    let portable = export::roundtrip(&store, &id);
    assert_eq!(portable["actions"]["happy"], json!(["a1", "a0"]));
}

#[test]
fn bad_assets_name_the_declaring_file_and_action_or_media_field() {
    let home = tempdir().unwrap();
    let src = tempdir().unwrap();
    minimal(src.path());
    let store = Packs::new(home.path().into());
    let media = src.path().join("媒体");
    let mut appearance = read(&media, "look.json");
    appearance["actions"]["idle"] = json!(["bad"]);
    write(&media, "look.json", &appearance);
    let error = store.stage(src.path(), Kind::Folder).err().unwrap();
    assert!(
        error.contains("媒体/look.json") && error.contains("actions.idle"),
        "{error}"
    );
    appearance["actions"]["idle"] = json!(["a"]);
    write(&media, "look.json", &appearance);
    fs::write(media.join("idle.png"), "malformed").unwrap();
    let error = store.stage(src.path(), Kind::Folder).err().unwrap();
    assert!(
        error.contains("媒体/look.json") && error.contains("assets.a"),
        "{error}"
    );
    assert!(store.list().unwrap().is_empty());
}

impl Packs {
    pub(crate) fn fixture_id(&self) -> String {
        let src = tempdir().unwrap();
        minimal(src.path());
        let id = self
            .stage(&src.path().join("manifest.json"), Kind::Native)
            .unwrap()
            .info
            .pack_id;
        self.finish(&id, true).unwrap();
        id
    }
}

fn generate(parent: &Path, options: &[&str]) -> PathBuf {
    let run = std::process::Command::new("node")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/generate-test-pack.mjs"
        ))
        .args(options)
        .arg(parent)
        .output()
        .unwrap();
    assert!(run.status.success(), "{:?}", run.stderr);
    parent.read_dir().unwrap().next().unwrap().unwrap().path()
}

fn write(dir: &Path, name: &str, data: &Value) {
    fs::write(dir.join(name), data.to_string()).unwrap();
}

fn read(dir: &Path, name: &str) -> Value {
    serde_json::from_slice(&fs::read(dir.join(name)).unwrap()).unwrap()
}

fn minimal(root: &Path) -> Value {
    let media = root.join("媒体");
    fs::create_dir(&media).unwrap();
    image(&media.join("idle.png"), 8, 3);
    write(
        &media,
        "look.json",
        &json!({
            "assets":{"a":{"type":"image","src":"idle.png"}},
            "actions":{"idle":["a"]}
        }),
    );
    let doc =
        json!({"format":"ai-fairy","schemaVersion":2,"name":"云朵","appearance":"媒体/look.json"});
    write(root, "manifest.json", &doc);
    doc
}

#[test]
fn generated_optional_module_matrix_survives_source_removal_and_fresh_install() {
    let flags = ["--lines", "--persona", "--behavior"];
    for bits in 0..8 {
        let mut opts = vec!["--minimal"];
        for (index, flag) in flags.iter().enumerate() {
            if bits & (1 << index) != 0 {
                opts.push(*flag);
            }
        }
        let src = tempdir().unwrap();
        let root = generate(src.path(), &opts);
        let home = tempdir().unwrap();
        let store = Packs::new(home.path().into());
        let file = root.join("manifest.json");
        let by_file = store.stage(&file, Kind::Native).unwrap();
        let public = serde_json::to_value(&by_file).unwrap();
        assert_eq!(public.get("lineCount").is_some(), bits & 1 != 0);
        assert_eq!(public.get("persona").is_some(), bits & 2 != 0);
        assert_eq!(public.get("behavior").is_some(), bits & 4 != 0);
        if bits & 4 != 0 {
            assert_eq!(public["behavior"]["events"]["head"]["action"], "touched");
            assert_eq!(
                public["behavior"]["events"]["head"]
                    .get("lineIds")
                    .is_some(),
                bits & 1 != 0
            );
        }
        store.finish(&by_file.info.pack_id, false).unwrap();
        let by_folder = store.stage(&root, Kind::Folder).unwrap();
        let mut expected = public;
        let id = &by_folder.info.pack_id;
        expected["packId"] = json!(id);
        assert_eq!(expected, serde_json::to_value(&by_folder).unwrap());
        store.finish(id, true).unwrap();
        drop(src);
        let reopened = Packs::new(home.path().into());
        let result = export::roundtrip(&reopened, id);
        for (index, key) in ["lines", "persona", "behavior"].iter().enumerate() {
            assert_eq!(result.get(*key).is_some(), bits & (1 << index) != 0);
        }
        assert_eq!(
            reopened.line_matches(id, "hello", "我来啦，今天一起做什么？", true),
            bits & 1 != 0
        );
    }
}

#[test]
fn full_pack_export_requires_matching_lines_and_shares_only_chosen_modules() {
    let src = tempdir().unwrap();
    let root = generate(src.path(), &["--full"]);
    let home = tempdir().unwrap();
    let out = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(&root, Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    drop(src);
    fs::write(store.dir.join(&id).join("LOCAL_PRIVATE"), "LOCAL_PRIVATE").unwrap();
    let wrong = store.test_book();
    for library in ["none", &wrong] {
        let error = store
            .export_with(&id, out.path(), Some(library))
            .unwrap_err();
        assert!(error.contains("behavior.events.head.lineIds[0]"), "{error}");
        assert_eq!(out.path().read_dir().unwrap().count(), 0);
    }
    let portable = export::roundtrip(&store, &id);
    assert_eq!(portable["persona"], "persona.json");
    assert_eq!(portable["behavior"], "behavior.json");
    assert_eq!(portable["lines"], "lines.json");
    let selected = PublicModules {
        persona: Some(serde_json::from_value(json!({"style":"温柔"})).unwrap()),
        behavior: None,
        psychology: None,
    };
    let name = store
        .export_modules(&id, out.path(), Some("none"), Some(selected))
        .unwrap();
    let dir = out.path().join(name);
    let manifest = read(&dir, "manifest.json");
    assert_eq!(read(&dir, "persona.json"), json!({"style":"温柔"}));
    assert!(manifest.get("behavior").is_none() && manifest.get("lines").is_none());
    for entry in dir.read_dir().unwrap() {
        let path = entry.unwrap().path();
        let file = path.file_name().unwrap().to_str().unwrap();
        assert!(![
            "lines.json",
            "behavior.json",
            "fairy.json",
            "fairy.lines.json",
            "LOCAL_PRIVATE"
        ]
        .contains(&file));
        assert!(!file.ends_with(".wav"));
        let bytes = fs::read(&path).unwrap();
        for marker in ["LOCAL_PRIVATE", &id, "memoryRevision", "credential"] {
            assert!(!bytes
                .windows(marker.len())
                .any(|slice| slice == marker.as_bytes()));
        }
    }
}

#[test]
fn selecting_a_retired_file_does_not_scan_or_import_its_neighbors() {
    let src = tempdir().unwrap();
    // A directory with the retired filename is still a directory.
    let root = src.path().join("fairy.json");
    fs::create_dir(&root).unwrap();
    let legacy = root.join("fairy.json");
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    fs::write(&legacy, "unchanged").unwrap();
    let migration = store.stage(&legacy, Kind::Native).err().unwrap();
    assert!(migration.contains("manifest.json"));
    assert!(store.list().unwrap().is_empty());

    minimal(&root);
    let native = root.join("manifest.json");
    let other = root.join("character.json");
    write(&root, "character.json", &json!({"name":"Sprite"}));
    image(&root.join("idle.webp"), 4, 60);
    let id = store.stage(&native, Kind::Native).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let idle = store.frame(&id, "idle", true).unwrap();
    let third_party = store.stage(&other, Kind::Native).unwrap();
    assert_eq!(third_party.info.display_name, "Sprite");
    store.finish(&third_party.info.pack_id, false).unwrap();

    let extra = root.join("unrelated.exe");
    let index = root.join("pets.json");
    fs::write(&extra, []).unwrap();
    fs::write(&index, "{}").unwrap();
    assert_eq!(store.stage(&legacy, Kind::Native).err().unwrap(), migration);
    for (input, kind) in [
        (&native, Kind::Native),
        (&other, Kind::Native),
        (&index, Kind::Native),
        (&root, Kind::Native),
        (&root, Kind::Folder),
    ] {
        let error = store.stage(input, kind).err().unwrap();
        assert!(error.contains("可执行文件"), "{error}");
    }
    assert_eq!(fs::read_to_string(&legacy).unwrap(), "unchanged");
    assert!(extra.is_file());
    assert_eq!(store.list().unwrap().len(), 1);
    assert_eq!(store.frame(&id, "idle", true).unwrap(), idle);
}

#[test]
fn marked_manifest_wins_and_broken_input_never_downgrades_to_a_neighbor() {
    let src = tempdir().unwrap();
    let root = src.path();
    let good = minimal(root);
    write(
        root,
        "fairy.json",
        &json!({
            "schemaVersion":1,"name":"旧入口",
            "assets":{"rest":{"type":"image","src":"媒体/idle.png"}},
            "actions":{"idle":["rest"]}
        }),
    );
    write(
        root,
        "fairy.lines.json",
        &json!({
            "schemaVersion":1, "name":"问候","lines":[{
                "id":"greet","scene":"summon","text":"你好","priority":10,"weight":2,"cooldown":0,"voice":"silent"
            }]
        }),
    );
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let by_folder = store.stage(root, Kind::Folder).unwrap();
    assert!(by_folder.info.lines.is_none());
    assert_eq!(by_folder.info.display_name, "云朵");
    store.finish(&by_folder.info.pack_id, false).unwrap();
    for key in ["format", "schemaVersion", "name", "appearance"] {
        let mut invalid = good.clone();
        invalid.as_object_mut().unwrap().remove(key);
        write(root, "manifest.json", &invalid);
        let error = store.stage(root, Kind::Folder).err().unwrap();
        assert!(error.contains(key), "{error}");
    }
    for (key, value) in [
        ("schemaVersion", json!(1)),
        ("schemaVersion", json!(2.0)),
        ("name", json!(" ")),
        ("modelKey", json!("LOCAL_PRIVATE")),
        ("petId", json!("id")),
        ("appearance", json!(null)),
        ("persona", json!("")),
        ("persona", json!("manifest.json")),
        ("behavior", json!("媒体/look.json")),
        ("lines", json!("../outside.json")),
        ("lines", json!("missing.json")),
    ] {
        let mut invalid = good.clone();
        invalid[key] = value;
        write(root, "manifest.json", &invalid);
        let error = store.stage(root, Kind::Folder).err().unwrap();
        assert!(error.contains(key), "{key} · {error}");
        assert!(!error.contains("LOCAL_PRIVATE"));
    }
    fs::write(root.join("manifest.json"), "{").unwrap();
    assert!(store.stage(root, Kind::Folder).is_err());
    let legacy = root.join("fairy.json");
    let original = fs::read(&legacy).unwrap();
    for input in [&legacy, &root.join("fairy.lines.json")] {
        assert!(store.stage(input, Kind::Native).is_err());
    }
    fs::remove_file(root.join("manifest.json")).unwrap();
    assert!(store
        .stage(root, Kind::Folder)
        .err()
        .unwrap()
        .contains("manifest.json"));
    assert_eq!(fs::read(&legacy).unwrap(), original);
    let independent = store
        .import_library(&root.join("fairy.lines.json"))
        .unwrap();
    assert_eq!(serde_json::to_value(independent).unwrap()["name"], "问候");
}

#[test]
fn declared_modules_are_strict_and_preview_receipts_ignore_unreferenced_files() {
    let src = tempdir().unwrap();
    let root = src.path();
    let mut doc = minimal(root);
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    fs::write(root.join("persona.json"), "not declared").unwrap();
    let pack = store.stage(root, Kind::Folder).unwrap();
    assert!(pack.info.persona.is_none());
    fs::write(root.join("persona.json"), "also ignored").unwrap();
    store.finish(&pack.info.pack_id, true).unwrap();
    doc["persona"] = json!("persona.json");
    write(root, "manifest.json", &doc);
    for invalid in [
        r#"{"style":"a","style":"b"}"#,
        r#"{"style":null}"#,
        r#"{"petId":"x"}"#,
        r#"{"style":" "}"#,
        "{}",
    ] {
        fs::write(root.join("persona.json"), invalid).unwrap();
        let error = store.stage(root, Kind::Folder).err().unwrap();
        assert!(error.contains("persona.json"), "{error}");
    }
    write(root, "persona.json", &json!({"style":"云".repeat(501)}));
    assert!(store
        .stage(root, Kind::Folder)
        .err()
        .unwrap()
        .contains("persona.style"));
    write(root, "persona.json", &json!({"style":"轻声"}));
    doc["behavior"] = json!("rules.json");
    write(root, "manifest.json", &doc);
    for invalid in [
        json!({}),
        json!({"idleSeconds":5}),
        json!({"idleSeconds":null}),
        json!({"idleSeconds":3601}),
        json!({"events":{"hidden":{"enabled":true}}}),
        json!({"events":{"play":{}}}),
        json!({"events":{"play":{"action":"dance"}}}),
        json!({"events":{"play":{"command":"script"}}}),
        json!({"events":{"play":{"lineIds":[]}}}),
        json!({"events":{"play":{"lineIds":["missing"]}}}),
    ] {
        write(root, "rules.json", &invalid);
        assert!(store
            .stage(root, Kind::Folder)
            .err()
            .unwrap()
            .contains("rules.json"));
    }
    write(
        root,
        "rules.json",
        &json!({"idleSeconds":0,"events":{"play":{"action":"happy"}}}),
    );
    let id = store.stage(root, Kind::Folder).unwrap().info.pack_id;
    write(root, "persona.json", &json!({"style":"已修改"}));
    assert!(store.finish(&id, true).unwrap_err().contains("重新预览"));
    assert!(!store.contains(&id));
    store.finish(&id, false).unwrap();
    assert_eq!(store.list().unwrap().len(), 1);
}

#[test]
fn aboutme_duets_keep_exact_aliases_and_standard_poses_independent() {
    let src = tempdir().unwrap();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let root = src.path();
    for (file, shade) in [("rest.webp", 1), ("snack.webp", 2), ("other.webp", 3)] {
        image(&root.join(file), 4, shade);
    }
    for category in ["玩耍", "小动作", "吃喝", "情绪"] {
        let mut snack = sheet("偷吃零食被抓住", "snack.webp");
        snack["category"] = json!(category);
        manifest(root, json!([sheet("rest", "rest.webp"), snack]));
        write(
            root,
            "actions.json",
            &json!({"animations":[
                sheet("偷吃零食被抓住", "other.webp"),
                sheet("点击回应-元气挥手", "other.webp"),
                sheet("挥手", "snack.webp"),
                sheet("玩耍", "other.webp"),
                sheet("被雨淋", "other.webp"),
                sheet("不应误匹配偷吃零食", "other.webp")
            ]}),
        );
        let preview = store.stage(root, Kind::Folder).unwrap();
        let info = &preview.info;
        let id = &info.pack_id;
        assert!(info.warnings.iter().any(|w| w.contains("重复")));
        assert!(info.warnings.iter().any(|w| w.contains("1 个动画")));
        assert_eq!(info.actions["duet-snack"].len(), 1);
        let snack_id = info.actions["duet-snack"][0];
        assert_eq!(
            info.actions["playing"].contains(&snack_id),
            category == "玩耍"
        );
        assert_eq!(
            info.actions["duet-wave"],
            [info.actions["touched"][0], snack_id]
        );
        assert_eq!(info.assets.len(), 3);
        assert!(store.plan(id, "duet-invalid", true).is_err());
        assert!(!valid_action("duet-snack"));
        assert_eq!(
            store.plan(id, "duet-open", true).unwrap().resolved_action,
            "idle"
        );
        let first = store.frame(id, "duet-snack", true).unwrap();
        let picture = image::load_from_memory(&STANDARD.decode(first).unwrap()).unwrap();
        assert_eq!(picture.get_pixel(0, 0)[0], 2);
        store.finish(id, true).unwrap();
        let portable = export::roundtrip(&store, id);
        assert_eq!(
            portable["actions"]["duet-wave"].as_array().unwrap().len(),
            2
        );
    }
}

#[test]
fn public_recipe_is_an_independent_validated_companion_and_never_a_grant() {
    let src = tempdir().unwrap();
    let root = generate(src.path(), &["--full"]);
    let home = tempdir().unwrap();
    let out = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let id = store.stage(&root, Kind::Folder).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let module: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../schemas/psychology/slow-warmup.json"
    ))
    .unwrap();
    let modules = PublicModules {
        psychology: Some(module.clone()),
        ..Default::default()
    };
    let name = store
        .export_modules(&id, out.path(), Some("none"), Some(modules))
        .unwrap();
    let folder = out.path().join(name);
    assert!(read(&folder, "manifest.json").get("psychology").is_none());
    assert_eq!(read(&folder, "psychology.json"), module);
    let other = tempdir().unwrap();
    let fresh = Packs::new(other.path().into());
    let preview = fresh.stage(&folder, Kind::Folder).unwrap();
    assert_eq!(preview.info.psychology.as_ref(), Some(&module));
    let second = preview.info.pack_id;
    fresh.finish(&second, true).unwrap();
    let mut invalid = module.clone();
    invalid["local"] = json!({"tracking":true});
    let next = tempdir().unwrap();
    let default = fresh
        .export_with(&second, next.path(), Some("none"))
        .unwrap();
    assert!(!next.path().join(default).join("psychology.json").exists());
    let previous = next.path().read_dir().unwrap().count();
    let private = PublicModules {
        psychology: Some(invalid.clone()),
        ..Default::default()
    };
    assert!(fresh
        .export_modules(&second, next.path(), Some("none"), Some(private))
        .is_err());
    assert_eq!(next.path().read_dir().unwrap().count(), previous);
    let mut unknown = module.clone();
    unknown["version"] = json!(99);
    fs::write(folder.join("psychology.json"), unknown.to_string()).unwrap();
    assert!(fresh.stage(&folder, Kind::Folder).is_err());
    let mut oversized = module.to_string();
    oversized.push_str(&" ".repeat(128 * 1024));
    fs::write(folder.join("psychology.json"), oversized).unwrap();
    assert!(fresh.stage(&folder, Kind::Folder).is_err());
    fs::write(folder.join("psychology.json"), invalid.to_string()).unwrap();
    assert!(fresh.stage(&folder, Kind::Folder).is_err());
    assert_eq!(fresh.installed(&second).unwrap().psychology, Some(module));
}
