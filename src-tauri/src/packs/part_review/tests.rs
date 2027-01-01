use super::*;
use crate::core::Position;
use tempfile::tempdir;

#[test]
fn part_review_checks_exact_saved_sources_and_reimports_the_confirmed_words() {
    assert!(main_only("pet-codex").is_err());
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let pack = packs.fixture_id();
    let save = |name: &str, text: &str| {
        let book=serde_json::from_value(json!({"name":name,"lines":[
            {"id":"ear-clip","text":text,"scene":"head","priority":0,"weight":1,"cooldown":0,"voice":"silent"},
            {"id":"fall","text":"下落","stage":"falling","scene":"play","priority":0,"weight":1,"cooldown":0,"voice":"silent"},
            {"id":"invalid","text":"晚安","scene":"idle","priority":0,"weight":1,"cooldown":0,"voice":"silent"}
        ]})).unwrap();
        json!(packs.save_library(book, None).unwrap())["id"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let original = save("本只", "耳朵上有花");
    let target = save("作品", "邮包送达");
    let design = json!({"packId":pack,"interactions":{"rules":[
        {"id":"ear","partId":"head","gesture":"tap","lineId":"ear-clip"},
        {"id":"old","partId":"body","gesture":"double","lineId":"missing"},
        {"id":"sleep","partId":"body","gesture":"tap","lineId":"invalid"},
        {"id":"fall","partId":"body","gesture":"stroke","lineId":"fall"},
        {"id":"no","partId":"body","gesture":"hold","disabled":true}
    ]}});
    Profiles::open(home.path().into())
        .save_position(
            "codex",
            Some(Position {
                monitor: "test".into(),
                x: 0.5,
                y: 0.5,
            }),
        )
        .unwrap();
    let path = home.path().join("profiles.json");
    let mut config: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    config["pets"][0]["packId"] = json!(pack);
    config["pets"][0]["partDesigns"][&pack] = design;
    config["pets"][0]["dialogue"]["libraryId"] = json!(original);
    config["studio"]["works"] = json!([{"id":"parcel","name":"作品","appearance":"codex","packId":pack,"scale":1,
        "shortcuts":["bubble"],"dialogue":{"libraryId":target,"voice":"line","idleSeconds":30},
        "partDesign":{"packId":pack,"interactions":{"rules":[{"id":"ear","partId":"head","gesture":"tap","line":"旧作品快照"}]}}
    }]);
    std::fs::write(&path, config.to_string()).unwrap();
    let profiles = Profiles::open(home.path().into());
    let input = json!({"workId":"parcel","studioRevision":0,"petId":"codex","revision":0});
    let read = |i: &Value| profiles.part_export_source(&serde_json::from_value(i.clone()).unwrap());
    let mut stale = input.clone();
    stale["revision"] = json!(1);
    assert!(read(&stale).is_err());
    stale = input.clone();
    stale["studioRevision"] = json!(1);
    assert!(read(&stale).is_err());
    stale = input.clone();
    stale["petId"] = json!("antigravity");
    assert!(read(&stale).is_err());
    let source = read(&input).unwrap();
    let preview = |s: &PartSource| {
        packs
            .preview_parts(&serde_json::from_value(input.clone()).unwrap(), s)
            .unwrap()
    };
    let review = preview(&source);
    assert_eq!(review["references"]["ear"]["before"], "耳朵上有花");
    assert_eq!(review["references"]["ear"]["text"], "邮包送达");
    assert_eq!(review["changed"], true);
    assert!(!review.to_string().contains("旧作品快照"));
    assert!(review["references"]["old"]["text"].is_null());
    assert!(review["references"]["sleep"]["problem"].is_string());
    assert!(review["references"]["fall"]["problem"].is_string());
    let mut same = read(&input).unwrap();
    same.target = same.original.clone();
    assert_eq!(preview(&same)["changed"], false);
    same.target = None;
    assert!(preview(&same)["references"]["ear"]["text"].is_null());
    let out = tempdir().unwrap();
    let export = |confirmed: bool, fingerprint: &Value, book: &str| {
        let approval: Approval = serde_json::from_value(
            json!({"input":input,"fingerprint":fingerprint,"confirmed":confirmed}),
        )
        .unwrap();
        packs.export_checked(
            &pack,
            out.path(),
            Some(book),
            Some(PublicModules::default()),
            Some(&source.design),
            Some((&approval, &source, &profiles)),
        )
    };
    assert!(export(false, &review["fingerprint"], &target).is_err());
    assert!(export(true, &json!("0".repeat(64)), &target).is_err());
    assert!(export(true, &review["fingerprint"], &original).is_err());
    assert_eq!(out.path().read_dir().unwrap().count(), 0);
    let check = |folder: String, merged: bool| {
        let dir = out.path().join(folder);
        let lines = std::fs::read_to_string(dir.join("lines.json")).unwrap();
        assert!(lines.contains("邮包送达"));
        assert!(!lines.contains("耳朵上有花"));
        let copy = packs.stage(&dir, Kind::Folder).unwrap().info.pack_id;
        packs.finish(&copy, true).unwrap();
        let info = packs.installed(&copy).unwrap();
        if merged {
            assert_eq!(json!(info.interactions), review["interactions"]);
            use ai_fairy::psychology::scene::{SceneIndex, Scenes};
            let book = packs.book(&copy).unwrap().unwrap();
            let mut scenes = Scenes::default();
            scenes.install(
                SceneIndex {
                    profile: json!({"library":copy, "look":copy, "seconds":90,
                    "group":{"copies":[1]}, "interactions":packs.part_index(&copy,None)}),
                    lines: json!(book)["lines"].clone(),
                    ..Default::default()
                },
                &Value::Null,
                0,
            );
            let hit =
                json!({"member":0,"scene":"head","stage":"head","partId":"head","gesture":"tap"});
            let mut plan = json!({});
            scenes
                .prepare("pet.head", 1, &hit, &mut Value::Null)
                .unwrap();
            scenes.scene("pet.head", 1, &hit, &mut plan, || 0.);
            assert_eq!(plan["single"]["part"]["ruleId"], "ear");
            assert_eq!(
                plan["single"]["line"]["text"],
                review["references"]["ear"]["text"]
            );
        } else {
            assert!(info.interactions.is_none());
        }
    };
    check(
        packs
            .export_with_design(&pack, out.path(), Some(&target), None, None)
            .unwrap(),
        false,
    );
    check(export(true, &review["fingerprint"], &target).unwrap(), true);
}
