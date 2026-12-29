use super::*;
use sha2::{Digest, Sha256};

#[test]
fn native_mixed_pool_survives_removal_of_originals_and_preserves_audio_boundaries() {
    let source = tempdir().unwrap();
    let root = source.path();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let movie = fake_webm(Some("A_OPUS"), 40);
    let tracks = webm::split(&movie).unwrap();
    fs::write(root.join("blink.webm"), &movie).unwrap();
    fs::write(root.join("chime.webm"), tracks.audio.unwrap()).unwrap();
    image(&root.join("first.png"), 4, 13);
    image(&root.join("still.png"), 2, 17);
    image(&root.join("global.png"), 2, 29);
    let fairy = root.join("fairy.json");
    fs::write(
        &fairy,
        json!({
            "schemaVersion":1,"name":"小云","author":"云","license":"示例","attribution":"原创",
            "poster":"global.png",
            "regions":[{"id":"body","x":0,"y":0.1,"width":1,"height":0.8}],
            "assets":{
                "still":{"type":"image","src":"first.png","audio":"chime.webm"},
                "sheet":{"type":"spritesheet","src":"first.png","frameWidth":2,"frameHeight":2,
                        "columns":2,"rows":1,"frameCount":2,"fps":11.5},
                "blink":{"type":"video","src":"blink.webm","poster":"still.png"},
                "extra":{"type":"image","src":"global.png"}
            },
            "actions":{"idle":["blink","still","sheet","blink"],"happy":["sheet","still"]}
        })
        .to_string(),
    )
    .unwrap();
    let preview = store.stage(&fairy, Kind::Native).unwrap();
    let id = &preview.info.pack_id;
    assert_eq!(preview.info.assets.len(), 3);
    assert!(preview
        .info
        .warnings
        .iter()
        .any(|s| s.contains("未被动作引用")));
    assert!(preview.info.attribution.contains("原创"));
    let visible = serde_json::to_value(&preview).unwrap();
    assert_eq!(visible["kinds"], json!(["still", "strip", "video"]));
    assert_eq!(visible["counts"], json!({"idle":3,"happy":2}));
    assert_eq!(visible["regions"][0]["id"], "body");
    let plan = store.plan(id, "idle", true).unwrap();
    assert!(plan.poster_available && plan.candidates[0].has_poster);
    assert_eq!(plan.idle_still_id, Some(1));
    assert_eq!(store.still(id, Some(0), true).unwrap(), preview.preview);
    assert_ne!(store.still(id, None, true).unwrap(), preview.preview);
    let audio = store.media(id, 1, true, true).unwrap();
    assert!(!audio.is_empty());
    assert!(store.media(id, 1, true, false).is_err());
    assert!(store.plan(id, "idle", false).is_err());
    drop(source);
    store.finish(id, true).unwrap();
    let saved = store.dir.join(id);
    let written = fs::read_to_string(saved.join(MANIFEST)).unwrap();
    let info: Value = serde_json::from_str(&written).unwrap();
    assert_eq!(info["schemaVersion"], 2);
    assert_eq!(info["actions"]["idle"], json!([0, 1, 2]));
    assert_eq!(info["actions"]["happy"], json!([2, 1]));
    assert_eq!(
        info["assets"]["0"]["pictureSha256"].as_str().unwrap().len(),
        64
    );
    let public = format!("{} {}", visible, serde_json::to_string(&plan).unwrap());
    for raw in ["first.png", "blink.webm", "chime.webm"] {
        assert!(!written.contains(raw));
        assert!(!public.contains(raw));
    }
    assert!(!public.contains("pictureSha256") && !public.contains("movie-0.webm"));
    assert!(!saved.join(LEGACY).exists());
    let reopened = Packs::new(home.path().into());
    assert_eq!(reopened.media(id, 0, false, false).unwrap(), tracks.video);
    assert_eq!(reopened.media(id, 1, true, true).unwrap(), audio);
    assert!(reopened.media(id, 1, true, false).is_err());
    let touched = reopened.plan(id, "touched", false).unwrap();
    assert_eq!(touched.resolved_action, "happy");
    assert_eq!(touched.candidates[0].fps, 11.5);
    assert_eq!(reopened.strip(id, 2, 0, false).unwrap().frames, 2);
    let portable = export::roundtrip(&reopened, id);
    assert_eq!(portable["author"], "云");
    assert_eq!(portable["license"], "示例");
    assert_eq!(portable["attribution"], "原创");
    assert_eq!(portable["actions"]["idle"], json!(["a0", "a1", "a2"]));
    assert_eq!(portable["actions"]["happy"], json!(["a2", "a1"]));
    fs::write(saved.join("sound-1.webm"), b"changed").unwrap();
    let out = tempdir().unwrap();
    assert!(reopened.export(id, out.path()).is_err());
    assert_eq!(out.path().read_dir().unwrap().count(), 0);
    assert!(reopened.media(id, 1, true, true).is_err());
    assert!(reopened.still(id, Some(1), false).is_ok());
    reopened.remove(id).unwrap();
    assert!(!saved.exists());
}

#[test]
fn v1_static_animation_and_video_are_read_in_place_without_migrating_files() {
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let profiles = Profiles::open(home.path().join("settings"));
    let tracks = webm::split(&fake_webm(Some("A_OPUS"), 40)).unwrap();
    let picture: [u8; 32] = Sha256::digest(&tracks.video).into();
    let sound = tracks.audio.unwrap();
    let hash: [u8; 32] = Sha256::digest(&sound).into();
    for (i, kind) in ["still", "strip", "video"].iter().enumerate() {
        let id = format!("pack-{i:024}");
        let dir = store.dir.join(&id);
        fs::create_dir_all(&dir).unwrap();
        image(&dir.join("idle.png"), 2, 55);
        let mut original = json!({"packId":id,"displayName":"旧形象","attribution":"本机","warnings":[],
            "bytes":1024,"actions":["idle"],"regions":[]});
        if i == 1 {
            image(&dir.join("idle-0.png"), 4, 55);
            original["clips"] = json!({"idle":{"frameCount":2,"fps":12.5}});
        }
        if i == 2 {
            fs::write(dir.join("movie-5.webm"), &tracks.video).unwrap();
            fs::write(dir.join("sound-5.webm"), &sound).unwrap();
            original["videos"] =
                json!({"photo":true,"pools":{"idle":[{"id":5,"picture":picture,"sound":hash}]}});
        }
        let file = dir.join(LEGACY);
        fs::write(&file, original.to_string()).unwrap();
        let plan = store.plan(&id, "restored", false).unwrap();
        assert_eq!(plan.candidates[0].kind, *kind);
        assert!(!store.frame(&id, "idle", false).unwrap().is_empty());
        if i == 1 {
            assert_eq!(store.strip(&id, 0, 0, false).unwrap().frames, 2)
        }
        if i == 2 {
            assert_eq!(store.media(&id, 5, false, false).unwrap(), tracks.video);
            assert_eq!(store.media(&id, 5, true, true).unwrap(), sound);
            assert!(store.media(&id, 5, true, false).is_err());
        }
        export::roundtrip(&store, &id);
        store.mark_used(&id);
        assert_eq!(fs::read_to_string(&file).unwrap(), original.to_string());
        assert!(!dir.join(MANIFEST).exists());
        assert!(store.inventory(&profiles).unwrap()[0].can_remove);
        fs::write(dir.join(MANIFEST), r#"{"schemaVersion":3}"#).unwrap();
        assert!(!store.contains(&id));
        fs::remove_file(dir.join(MANIFEST)).unwrap();
        store.remove_if_unused(&profiles, &id).unwrap();
        assert!(!dir.exists());
    }
}

#[test]
fn generated_native_and_aboutme_packs_share_frame_encoding_and_plans() {
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let mut results = vec![];
    for (native, lines) in [(false, false), (true, false), (true, true)] {
        let root = tempdir().unwrap();
        let mut command = std::process::Command::new("node");
        command.arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/generate-test-pack.mjs"
        ));
        if native {
            command.arg("--fairy");
        }
        if lines {
            command.arg("--lines");
        }
        let run = command.arg(root.path()).output().unwrap();
        assert!(run.status.success(), "{:?}", run.stderr);
        let folder = root
            .path()
            .read_dir()
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let p = store.stage(&folder, Kind::Folder).unwrap();
        let id = &p.info.pack_id;
        let plan = store.plan(id, "idle", true).unwrap();
        assert_eq!(plan.candidates.len(), if native { 2 } else { 1 });
        assert_eq!(plan.candidates[0].frame_count, 12);
        if native {
            assert_eq!(plan.candidates[1].kind, "still");
            assert_eq!(p.info.regions.len(), 2);
            assert_eq!(
                store.still(id, None, true).unwrap(),
                store.still(id, Some(1), true).unwrap()
            );
        }
        let summary = serde_json::to_value(&p).unwrap();
        if lines {
            assert_eq!(summary["lineCount"], 7);
            assert_eq!(summary["lineAudioCount"], 1);
        } else {
            assert!(p.info.lines.is_none());
        }
        results.push((p.preview, store.strip(id, 0, 1, true).unwrap().png));
        store.finish(id, false).unwrap();
        assert!(!store.contains(id));
    }
    assert_eq!(results[0], results[1]);
    assert_eq!(results[1], results[2]);
}
