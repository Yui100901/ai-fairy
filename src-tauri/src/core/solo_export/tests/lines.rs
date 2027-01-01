use super::*;
use ai_fairy::solo::archive;
use serde_json::Value;

fn roundtrip(profiles: &Profiles, packs: &Packs, input: Selection) -> Bundle {
    let dest = tempdir().unwrap();
    let path = dest.path().join("solo.data");
    let jobs = Jobs::default();
    let preview = jobs
        .review(input, icon::Choice::Default, profiles, packs)
        .unwrap();
    let approval = approve(&preview);
    jobs.save(&approval, |request, flag| {
        let bundle = request.approved(profiles, packs, &approval)?;
        archive::save_resource(&path, &bundle, &|| flag.load(Ordering::Acquire))?;
        Ok(Some(((), dest.path().to_owned())))
    })
    .unwrap()
    .unwrap();
    let bundle = archive::open_resource(&path, &|| false).unwrap();
    assert_eq!(bundle.manifest, preview.review.manifest);
    for (name, value) in &preview.review.modules {
        assert_eq!(
            serde_json::from_slice::<Value>(bundle.file(name).unwrap()).unwrap(),
            *value
        );
    }
    assert!(!serde_json::to_string(&preview.review)
        .unwrap()
        .contains("private-marker"));
    assert!(bundle
        .manifest
        .effective(CAPABILITIES, &[])
        .unwrap()
        .iter()
        .all(|v| matches!(*v, "play" | "audio")));
    bundle
}

#[test]
fn solo_lines_switch_covers_both_sources_all_presets_and_independent_audio() {
    let tmp = tempdir().unwrap();
    let profiles = Profiles::open(tmp.path().into());
    let packs = Packs::new(tmp.path().into());
    let id = packs.solo_parts_fixture(true);
    let installed = tmp
        .path()
        .join("packs-v2")
        .join(&id)
        .join("installation.json");
    let original = std::fs::read(&installed).unwrap();
    let config = {
        let mut store = profiles.store().unwrap();
        let config = &mut store.snapshot.config;
        let design = json!({"packId":id,"notes":{"ear":{"source":"manual","locked":true}},
            "interactions":{"rules":[{"id":"local","partId":"ear-left","gesture":"tap","line":"private-marker"}]}});
        let pet = &mut config.pets[0];
        pet.pack_id = Some(id.clone());
        pet.part_designs
            .insert(id.clone(), serde_json::from_value(design.clone()).unwrap());
        pet.account_ref = Some("acct-1234567890abcdef".into());
        config.studio = serde_json::from_value(json!({"revision":1,"defaults":{},"works":[{
            "id":"work-aa","name":"朋友","appearance":"codex","packId":id,"scale":1,"partDesign":design,
            "dialogue":{"voice":"line","idleSeconds":45},"shortcuts":["snack"]
        }]})).unwrap();
        config.clone()
    };
    for source in [
        Source::Pet { id: PetId::Codex },
        Source::Work {
            id: "work-aa".into(),
        },
    ] {
        for preset in ["offline", "ai", "full"] {
            for (lines, audio) in [(true, true), (false, true), (false, false), (true, false)] {
                let bundle = roundtrip(
                    &profiles,
                    &packs,
                    Selection {
                        source: source.clone(),
                        preset: Some(preset.into()),
                        lines,
                        audio,
                        ..options()
                    },
                );
                verify_output(&bundle, &id, lines, audio);
            }
        }
    }
    assert_eq!(std::fs::read(installed).unwrap(), original);
    assert_eq!(profiles.store().unwrap().snapshot.config, config);
}

fn verify_output(bundle: &Bundle, id: &str, lines: bool, audio: bool) {
    let doc = |name| serde_json::from_slice::<Value>(bundle.file(name).unwrap()).unwrap();
    let appearance = doc("appearance.json");
    let map = &appearance["interactions"];
    assert_eq!(map["zones"]["ear"], "ear-left");
    let rules = map["rules"].as_array().unwrap();
    let rule = |id: &str| rules.iter().find(|r| r["id"] == id).unwrap();
    assert_eq!(rule("mix")["action"], "core:happy");
    assert_eq!(rule("mix")["emotion"], "joy");
    assert_eq!(rule("keep-action")["action"], "core:idle");
    assert_eq!(rule("missing-line")["emotion"], "curiosity");
    assert!(rule("missing-line").get("lineId").is_none());
    assert_eq!(rule("stop")["disabled"], true);
    let events = &doc("behavior.json")["events"];
    assert_eq!(events["head"]["action"], "happy");
    assert_eq!(events["head"]["cooldown"], 0);
    assert_eq!(events["idle"]["enabled"], false);
    assert_eq!(bundle.file("lines.json").is_some(), lines);
    assert_eq!(doc("manifest.json").get("lines").is_some(), lines);
    let files = &bundle.manifest.files;
    assert_eq!(files.iter().any(|f| f.kind == "wav"), lines && audio);
    assert_eq!(files.iter().any(|f| f.key.starts_with("audio-")), audio);
    let cache = tempdir().unwrap();
    let content = Content::open(bundle, cache.path()).unwrap();
    let pack = format!("pack-{}", &bundle.manifest.release[..24]);
    // Check the declared idle audio in the archive and recipient
    // plan without granting a live window house preview access.
    let plan = content.plan(&pack, "idle", None).unwrap();
    assert_eq!(plan["candidates"][0]["hasAudio"], audio);
    let idle = appearance["actions"]["idle"][0].as_str().unwrap();
    let track = appearance["assets"][idle]["audio"].as_str();
    assert_eq!(track.and_then(|key| bundle.file(key)).is_some(), audio);
    let book = content.book(&pack);
    let payload = String::from_utf8_lossy(&bundle.payload);
    for private in ["private-marker", "notes", "acct-1234567890abcdef", id] {
        assert!(!payload.contains(private), "{private}");
    }
    if lines {
        assert_eq!(rule("inline")["line"], "耳尖收到一封信。");
        assert_eq!(rule("ref")["lineId"], "pet");
        assert_eq!(rule("missing-action")["line"], "摸摸。");
        assert!(rule("missing-action").get("action").is_none());
        assert_eq!(events["summon"]["lineIds"], json!(["hello"]));
        let book = book.unwrap();
        let line = &book["lines"][1];
        assert_eq!(line["text"], "哇！");
        assert_eq!(line["id"], rule("ref")["lineId"]);
        assert_eq!(line.get("audio").is_some(), audio);
        if audio {
            assert_eq!(
                content.audio(line["audio"].as_str().unwrap()).unwrap(),
                crate::tts::tests::silence()
            );
        }
    } else {
        assert_eq!(rules.len(), 4);
        assert!(events.get("summon").is_none());
        assert!(book.is_err());
        for omitted in [
            "耳尖收到一封信。",
            "靠近点。",
            "摸摸。",
            "哇！",
            "你好",
            "lineId",
            ".wav",
        ] {
            assert!(!payload.contains(omitted), "{omitted}");
        }
    }
}

#[test]
fn solo_inline_lines_work_without_a_library() {
    let tmp = tempdir().unwrap();
    let profiles = Profiles::open(tmp.path().into());
    let packs = Packs::new(tmp.path().into());
    profiles.store().unwrap().snapshot.config.pets[0].pack_id =
        Some(packs.solo_parts_fixture(false));
    for lines in [true, false] {
        let bundle = roundtrip(&profiles, &packs, Selection { lines, ..options() });
        assert!(bundle.manifest.pet.lines.is_none());
        let text = std::str::from_utf8(bundle.file("appearance.json").unwrap()).unwrap();
        assert_eq!(text.contains("耳尖收到一封信。"), lines);
        assert!(!text.contains("lineId"));
    }
}

#[test]
fn solo_lines_remove_dialogue_from_the_frozen_action_only() {
    let tmp = tempdir().unwrap();
    let profiles = Profiles::open(tmp.path().into());
    let packs = Packs::new(tmp.path().into());
    let id = packs.solo_custom_fixture();
    packs.solo_publish_menu(&id, 1);
    {
        let mut store = profiles.store().unwrap();
        let pet = &mut store.snapshot.config.pets[0];
        pet.pack_id = Some(id.clone());
        pet.shortcuts.clear();
    }
    for lines in [false, true] {
        let bundle = roundtrip(
            &profiles,
            &packs,
            Selection {
                extras: vec![format!("{id}/picnic:snack")],
                lines,
                ..options()
            },
        );
        let text = std::str::from_utf8(bundle.file("actions.json").unwrap()).unwrap();
        assert_eq!(text.contains("真甜"), lines);
        assert!(text.contains("picnic:bite") && text.contains("cookie"));
        Content::open(&bundle, tmp.path()).unwrap();
    }
}
