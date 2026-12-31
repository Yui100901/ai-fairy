use super::*;

fn write(dir: &Path, data: &Value) {
    fs::write(dir.join(SIDECAR), data.to_string()).unwrap();
}

#[test]
fn closed_schema_checks_identifiers_fields_ranges_links_and_duplicate_keys() {
    let root = tempdir().unwrap();
    let dir = root.path();
    let good = json!({"name":"见面","lines":[line()]});
    write(dir, &good);
    assert!(Source::open(dir, 0).is_ok());
    let mut named = good.clone();
    named["lines"][0]["action"] = json!("library/picnic:bite");
    write(dir, &named);
    assert!(Source::open(dir, 0).is_ok());
    for (key, value) in [
        ("schemaVersion", json!(2)),
        ("schemaVersion", json!(1.0)),
        ("name", json!(" ")),
        ("name", json!("名".repeat(49))),
        ("name", json!("file:/no")),
        ("lines", json!([])),
        ("lines", json!([line(), line()])),
        ("grant", json!({})),
        ("ttsService", json!("private")),
        ("command", json!("x")),
    ] {
        let mut invalid = good.clone();
        invalid[key] = value;
        write(dir, &invalid);
        assert!(Source::open(dir, 0).is_err(), "{invalid}");
    }
    for (key, value) in [
        ("id", json!("非ASCII")),
        ("id", json!("a".repeat(65))),
        ("id", json!("a.b")),
        ("scene", json!("bad")),
        ("stage", json!("lift")),
        ("stage", Value::Null),
        ("hotspot", json!("ear")),
        ("hotspot", Value::Null),
        ("text", json!(" ")),
        ("text", json!("字".repeat(201))),
        ("text", json!("https://example.invalid")),
        ("text", json!("javascript:foo")),
        ("action", json!("launch")),
        ("action", json!("../../images/picnic:bite")),
        ("action", json!("library/picnic:bite/extra")),
        ("action", json!("library/picnic:Bad")),
        ("action", Value::Null),
        ("priority", json!(101)),
        ("priority", json!(-1)),
        ("weight", json!(0)),
        ("weight", json!(101)),
        ("weight", json!(1.5)),
        ("cooldown", json!(3601)),
        ("voice", json!("line")),
        ("audio", Value::Null),
        ("audio", json!("")),
        ("plugin", json!("run")),
        ("custom", json!({})),
    ] {
        let mut invalid = good.clone();
        invalid["lines"][0][key] = value;
        write(dir, &invalid);
        assert!(Source::open(dir, 0).is_err(), "{invalid}");
    }
    let mut many = good.clone();
    many["lines"] = Value::Array(
        (0..256)
            .map(|i| {
                let mut item = line();
                item["id"] = json!(i.to_string());
                item["text"] = json!("字".repeat(200));
                item["weight"] = json!(100);
                item["cooldown"] = json!(3600);
                item
            })
            .collect(),
    );
    write(dir, &many);
    assert!(Source::open(dir, 0).is_ok());
    many["lines"].as_array_mut().unwrap().push(line());
    write(dir, &many);
    assert!(Source::open(dir, 0).is_err());
    fs::write(
        dir.join(SIDECAR),
        good.to_string()
            .replace("\"id\":", "\"id\":\"first\",\"id\":"),
    )
    .unwrap();
    assert!(Source::open(dir, 0).is_err());
}

#[test]
fn import_rejects_traversal_wrong_media_and_partial_saves_without_leaks() {
    let root = tempdir().unwrap();
    let packs = Packs::new(root.path().into());
    let source = fixture();
    let dir = source.path();
    let path = dir.join(SIDECAR);
    let mut data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    for name in [
        "../other.wav",
        r"voices\clip.wav",
        "/tmp/test.wav",
        "C:/audio.wav",
        "https://example.invalid/a.wav",
        "/",
        "missing.wav",
        "copy.wav:secret",
        "image.png",
        "action.webm",
        "unrelated.mp3",
    ] {
        data["lines"][1]["audio"] = json!(name);
        write(dir, &data);
        assert!(packs.import_library(&path).is_err(), "{name}");
        assert!(packs.stage(dir, Kind::Folder).is_err(), "{name}");
    }
    assert!(packs.import_library(&dir.join("fairy.json")).is_err());
    // A picked image alone does not grant access to the malformed sidecar.
    let image = packs.stage(&dir.join("image.png"), Kind::Image).unwrap();
    assert!(image.info.lines.is_none());
    packs.finish(&image.info.pack_id, false).unwrap();

    fs::write(dir.join("z-broken.wav"), b"damaged").unwrap();
    data["lines"][0]["audio"] = json!("copy.wav");
    data["lines"][1]["audio"] = json!("z-broken.wav");
    write(dir, &data);
    assert!(packs.import_library(&path).is_err());
    assert_eq!(packs.dir.read_dir().unwrap().count(), 0);
    data["lines"][1]["audio"] = json!("copy.wav");
    write(dir, &data);
    // Renderer-provided strings resembling valid paths cannot read files.
    let draft = Book::read(dir).unwrap();
    assert!(packs.save_library(draft, None).is_err());
    assert_eq!(packs.dir.read_dir().unwrap().count(), 0);
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(dir.join("copy.wav"), dir.join("link.wav")).unwrap();
        data["lines"][1]["audio"] = json!("link.wav");
        write(dir, &data);
        assert!(packs.import_library(&path).is_err());
        assert!(packs.stage(dir, Kind::Native).is_err());
    }
}

#[test]
fn bounded_media_budget_includes_shared_clips_once_and_counts_pack_and_library_data() {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let source = fixture();
    let dir = source.path();
    let data = json!({"name":"共同","lines":[
        {"id":"a","text":"一","scene":"idle","priority":0,"weight":50,"cooldown":0,"voice":"audio","audio":"copy.wav"},
        {"id":"b","text":"二","scene":"land","priority":0,"weight":50,"cooldown":0,"voice":"silent","audio":"copy.wav"}
    ]});
    write(dir, &data);
    let room = STORAGE - silence().len() as u64;
    assert!(Source::open(dir, room).is_ok());
    assert!(Source::open(dir, room + 1).is_err());
    let src = Source::open(dir, 0).unwrap();
    let target = tempdir().unwrap();
    let mut used = STORAGE;
    assert!(src.install(target.path(), &mut used).is_err());
    fs::File::create(dir.join("copy.wav"))
        .unwrap()
        .set_len(MAX_AUDIO + 1)
        .unwrap();
    assert!(Source::open(dir, 0).is_err());
    assert!(Clip::read(&dir.join("copy.wav")).is_err());
    fs::File::create(dir.join(SIDECAR))
        .unwrap()
        .set_len(MAX_JSON + 1)
        .unwrap();
    assert!(Source::open(dir, 0).is_err());
    let id = packs.test_book();
    let path = packs.dir.join(&id).join("library.json");
    let mut info: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    info["bytes"] = json!(STORAGE);
    fs::write(path, info.to_string()).unwrap();
    let draft = packs.book(&id).unwrap().unwrap();
    assert!(packs.save_library(draft, None).is_err());
    assert_eq!(packs.dir.read_dir().unwrap().count(), 1);
    for _ in 0..256 {
        packs.stage_audio(silence(), "wav").unwrap();
    }
    assert!(packs.stage_audio(silence(), "wav").is_err());
    packs.shutdown();
    assert!(packs.drafts.lock().unwrap().is_empty());
}

#[test]
fn modified_clips_or_sidecars_fail_closed_without_losing_appearance_or_user_files() {
    let source = fixture();
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let pack = install(&packs, source.path());
    let lib = packs
        .import_library(&source.path().join(SIDECAR))
        .unwrap()
        .id;
    let out = tempdir().unwrap();
    let profiles = Profiles::open(home.path().into());
    for id in [&pack, &lib] {
        let root = packs.dir.join(id);
        let book = packs.book(id).unwrap().unwrap();
        let path = root.join(book.clips().first().unwrap());
        let mut changed = silence();
        *changed.last_mut().unwrap() = 1;
        fs::write(&path, changed).unwrap();
        assert!(!packs.has_book(id));
        if id == &pack {
            assert!(packs.check_selection(Some(id), None).is_err());
            assert!(packs.check_selection(Some(id), Some(id)).is_err());
            assert!(!packs.check_selection(Some(id), Some("none")).unwrap());
        }
        assert!(packs.clip(&format!("{id}:0")).is_err());
        assert!(packs.export_library(id, out.path()).is_err());
        assert!(packs.export_with(&pack, out.path(), Some(id)).is_err());
        assert_eq!(out.path().read_dir().unwrap().count(), 0);
        fs::write(path, silence()).unwrap();
        assert!(packs.has_book(id));
        let path = root.join(SIDECAR);
        let edited = fs::read_to_string(&path).unwrap().replace("你好", "改写");
        fs::write(path, edited).unwrap();
        assert!(!packs.line_matches(id, "hello", "改写", true));
        assert!(packs.book(id).is_err());
    }
    assert!(packs.still(&pack, Some(0), false).is_ok());
    assert!(packs.export_with(&pack, out.path(), Some("none")).is_ok());
    let extra = packs.dir.join(&lib).join("my-file.txt");
    fs::write(&extra, b"private").unwrap();
    assert!(packs.delete_library(&profiles, &lib).is_err());
    assert_eq!(fs::read(&extra).unwrap(), b"private");
    fs::remove_file(extra).unwrap();
    packs.delete_library(&profiles, &lib).unwrap();
    packs.remove(&pack).unwrap();
    assert_eq!(packs.dir.read_dir().unwrap().count(), 0);
}

#[test]
fn interaction_conditions_are_specific_to_scene_and_visible_touch() {
    let root = tempdir().unwrap();
    for (scene, stage, valid) in [
        ("play", "lift", true),
        ("play", "body", true),
        ("head", "soothed", true),
        ("land", "collision", true),
        ("idle", "sleep-call", true),
        ("play", "sleep-call", false),
        ("idle", "lift", false),
        ("head", "耳朵", false),
    ] {
        let mut data = json!({"name":"星星","lines":[line()]});
        data["lines"][0]["scene"] = json!(scene);
        data["lines"][0]["stage"] = json!(stage);
        write(root.path(), &data);
        assert_eq!(Source::open(root.path(), 0).is_ok(), valid);
        for zone in ["tail", "", "中文", "test/name"] {
            data["lines"][0]["hotspot"] = json!(zone);
            write(root.path(), &data);
            assert_eq!(
                Source::open(root.path(), 0).is_ok(),
                matches!(stage, "body" | "soothed") && zone == "tail"
            );
        }
    }
}
