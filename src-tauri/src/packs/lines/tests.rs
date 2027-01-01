use super::*;
use crate::{
    core::Position,
    packs::tests::{fake_webm, image},
    tts::tests::silence,
};
use serde_json::{json, Value};
use tempfile::{tempdir, TempDir};

fn line() -> Value {
    json!({"id":"hello","text":"你好","scene":"summon","action":"happy",
        "priority":100,"weight":1,"cooldown":0,"voice":"tts"})
}

fn fixture() -> TempDir {
    let root = tempdir().unwrap();
    let dir = root.path();
    image(&dir.join("image.png"), 4, 42);
    let track = webm::split(&fake_webm(Some("A_OPUS"), 24))
        .unwrap()
        .audio
        .unwrap();
    fs::write(dir.join("action.webm"), track).unwrap();
    fs::write(
        dir.join("manifest.json"),
        json!({"format":"ai-fairy","schemaVersion":2,"name":"朋友","appearance":"appearance.json","lines":"lines.json"}).to_string(),
    ).unwrap();
    fs::write(
        dir.join("appearance.json"),
        json!({
            "assets":{"a":{"type":"image","src":"image.png","audio":"action.webm"}},
            "actions":{"idle":["a"]}
        })
        .to_string(),
    )
    .unwrap();
    fs::create_dir(dir.join("声音")).unwrap();
    fs::write(dir.join("声音/personal.WAV"), silence()).unwrap();
    fs::write(dir.join("copy.wav"), silence()).unwrap();
    fs::write(dir.join("unrelated.mp3"), b"unused").unwrap();
    let mut first = line();
    first["audio"] = json!("声音/personal.WAV");
    first["voice"] = json!("preferAudio");
    let mut second = first.clone();
    second["id"] = json!("pet");
    second["scene"] = json!("head");
    second["stage"] = json!("soothed");
    second["hotspot"] = json!("ear-left");
    second["text"] = json!("哇！");
    second["audio"] = json!("copy.wav");
    second["voice"] = json!("audio");
    fs::write(
        dir.join(SIDECAR),
        json!({"name":"见面","lines":[first,second]}).to_string(),
    )
    .unwrap();
    root
}

fn install(packs: &Packs, source: &Path) -> String {
    let preview = packs.stage(source, Kind::Folder).unwrap();
    let id = preview.info.pack_id;
    packs.finish(&id, true).unwrap();
    id
}

fn assert_book(packs: &Packs, id: &str) -> Book {
    let library = packs.book(id).unwrap().unwrap().library(id);
    let value = json!(&library);
    assert_eq!(value["id"], id);
    assert_eq!(value["name"], "见面");
    let first = &value["lines"][0];
    assert_eq!(first["action"], "happy");
    assert_eq!(value["lines"][1]["stage"], "soothed");
    assert_eq!(value["lines"][1]["hotspot"], "ear-left");
    assert_eq!(first["priority"], 100);
    assert_eq!(first["audio"], value["lines"][1]["audio"]);
    assert!(!value.to_string().contains(".wav"));
    let scene = packs.scene_lines(id).unwrap();
    assert_eq!(scene, value["lines"]);
    let token = scene[1]["audio"].as_str().unwrap();
    assert_eq!(packs.clip(token).unwrap().data, silence());
    assert!(packs.line_matches(id, "hello", "你好", false));
    assert!(!packs.line_matches(id, "pet", "哇！", false));
    assert!(packs.line_matches(id, "pet", "哇！", true));
    assert!(!packs.line_matches(id, "pet", "你好", true));
    library.book
}

#[test]
fn native_preview_cancel_and_reimport_keep_dialogue_separate_from_action_audio() {
    let home = tempdir().unwrap();
    let source = fixture();
    let packs = Packs::new(home.path().into());
    let preview = packs
        .stage(&source.path().join("manifest.json"), Kind::Native)
        .unwrap();
    let summary = json!(&preview);
    assert_eq!(summary["lineCount"], 2);
    assert_eq!(summary["lineAudioCount"], 1);
    assert_eq!(summary["hasAudio"], true);
    assert!(!summary.to_string().contains("你好"));
    assert!(!summary.to_string().contains("personal"));
    let pending = packs
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .dir
        .path()
        .to_owned();
    packs.finish(&preview.info.pack_id, false).unwrap();
    assert!(!pending.exists() && !packs.dir.exists());

    let preview = packs.stage(source.path(), Kind::Folder).unwrap();
    let id = preview.info.pack_id;
    packs.finish(&id, true).unwrap();
    drop(source);
    let track = packs.media(&id, 0, true, true).unwrap();
    let reopened = Packs::new(home.path().into());
    let list = json!(reopened.summaries().unwrap());
    assert_eq!(
        list,
        json!([{"id":id,"name":"见面","count":2,"audioCount":1}])
    );
    let draft = assert_book(&reopened, &id);
    let independent = reopened.save_library(draft, None).unwrap();
    assert_ne!(id, independent.id);
    let out = tempdir().unwrap();
    let dir = out.path().join(reopened.export(&id, out.path()).unwrap());
    let raw = fs::read_to_string(dir.join(SIDECAR)).unwrap();
    assert_eq!(dir.read_dir().unwrap().count(), 6);
    for private in [
        &id,
        "personal",
        "unrelated",
        "serviceId",
        "grant",
        "packId",
        "copy.wav",
    ] {
        assert!(!raw.contains(private));
    }
    let public: Value = serde_json::from_str(&raw).unwrap();
    assert!(public.get("schemaVersion").is_none());
    assert_eq!(public["lines"][0]["audio"], public["lines"][1]["audio"]);
    assert_eq!(public["lines"][0]["voice"], "preferAudio");
    assert!(reopened
        .delete_library(&Profiles::open(home.path().into()), &id)
        .is_err());
    reopened.remove(&id).unwrap();
    assert_book(&reopened, &independent.id);
    let target = tempdir().unwrap();
    let recipient = Packs::new(target.path().into());
    let imported = install(&recipient, &dir);
    drop(out);
    assert_book(&recipient, &imported);
    assert_eq!(recipient.media(&imported, 0, true, true).unwrap(), track);
}

#[test]
fn standalone_export_studio_selection_and_default_references_survive_restart() {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let source = fixture();
    let pack = install(&packs, source.path());
    let original = packs
        .import_library(&source.path().join(SIDECAR))
        .unwrap()
        .id;
    drop(source);
    let replacement = packs.test_book();
    let out = tempdir().unwrap();
    let dir = out
        .path()
        .join(packs.export_library(&original, out.path()).unwrap());
    assert_eq!(dir.read_dir().unwrap().count(), 2);
    assert!(!dir.join("fairy.json").exists());
    let target = tempdir().unwrap();
    let receiver = Packs::new(target.path().into());
    let restored = receiver.import_library(&dir.join(SIDECAR)).unwrap();
    assert_ne!(restored.id, original);
    assert_book(&receiver, &restored.id);

    let path = home.path().join("profiles.json");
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
    let mut config: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    config["studio"]["defaults"][&pack] = json!(replacement);
    fs::write(&path, config.to_string()).unwrap();
    let profiles = Profiles::open(home.path().into());
    let default = profiles.default_book(&pack);
    assert_eq!(default.as_ref(), Some(&replacement));
    assert_eq!(profiles.pack_protection(&pack), Some("studio"));
    assert!(packs.delete_library(&profiles, &replacement).is_err());
    assert!(packs.remove_if_unused(&profiles, &pack).is_err());
    packs.delete_library(&profiles, &original).unwrap();
    assert!(!packs.has_book(&original));

    let combo = out.path().join(
        packs
            .export_with(&pack, out.path(), default.as_deref())
            .unwrap(),
    );
    let stripped = out
        .path()
        .join(packs.export_with(&pack, out.path(), Some("none")).unwrap());
    assert!(!stripped.join(SIDECAR).exists());
    assert_eq!(combo.read_dir().unwrap().count(), 5);
    assert!(packs
        .export_with(&pack, out.path(), Some(&original))
        .is_err());
    let new_id = install(&receiver, &combo);
    let bare_id = install(&receiver, &stripped);
    drop(out);
    assert!(receiver.line_matches(&new_id, "hello", "你好", false));
    assert_eq!(receiver.book(&new_id).unwrap().unwrap().name, "测试台词");
    assert!(receiver.book(&bare_id).unwrap().is_none());
    assert_eq!(receiver.scene_lines(&bare_id).unwrap(), json!([]));
    assert!(receiver.media(&bare_id, 0, true, true).is_ok());
    assert_book(&receiver, &restored.id);
    assert_book(&packs, &pack);
}

#[test]
fn drafts_export_noclobber_save_new_library_reuse_and_release() {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let picked = home.path().join("private-name.wav");
    fs::write(&picked, silence()).unwrap();
    let first = packs.keep_clip(Clip::read(&picked).unwrap()).unwrap();
    fs::remove_file(&picked).unwrap();
    let mut mp3 = vec![0xff, 0xfb, 0x90, 0];
    mp3.resize(417, 0);
    let generated = packs.stage_audio(mp3.clone(), "mp3").unwrap();
    assert!(packs.stage_audio(mp3.clone(), "wav").is_err());
    let output = home.path().join("voice");
    let clip = packs.clip(&generated).unwrap();
    clip.export(&packs, output.clone()).unwrap();
    assert_eq!(fs::read(output.with_extension("mp3")).unwrap(), mp3);
    assert!(clip.export(&packs, output.clone()).is_err());
    assert!(clip.export(&packs, output.with_extension("wav")).is_err());
    assert!(!output.with_extension("wav").exists());
    let mut lines = vec![line(); 3];
    for (i, token) in [&first, &first, &generated].into_iter().enumerate() {
        lines[i]["id"] = json!(format!("voice-{i}"));
        lines[i]["audio"] = json!(token);
    }
    let book: Book = serde_json::from_value(json!({"name":"语音","lines":lines})).unwrap();
    let saved = packs.save_library(book, None).unwrap();
    let response = json!(&saved);
    let scene = packs.scene_lines(&saved.id).unwrap();
    assert_eq!(scene, response["lines"]);
    assert_eq!(response["lines"][0]["audio"], response["lines"][1]["audio"]);
    assert!(!response.to_string().contains("draft-"));
    assert!(!response.to_string().contains("private-name"));
    packs.discard_clip(&first).unwrap();
    assert!(packs.clip(&first).is_err());
    let token = scene[2]["audio"].as_str().unwrap();
    packs.discard_clip(token).unwrap();
    assert_eq!(packs.clip(token).unwrap().data, mp3);
    assert!(clip.export(&packs, packs.dir.join("clip.mp3")).is_err());
    assert!(packs.clip("../private-name.wav").is_err());
    assert!(packs.clip(&format!("{}:100", saved.id)).is_err());
    assert!(packs.clip(&format!("{}:../clip.wav", saved.id)).is_err());
    let new_book = packs.save_library(saved.book, None).unwrap();
    assert_ne!(new_book.id, saved.id);
    packs
        .delete_library(&Profiles::open(home.path().into()), &saved.id)
        .unwrap();
    assert!(packs.has_book(&new_book.id));
    assert!(packs.clip(token).is_err());
    packs.shutdown();
    assert!(packs.clip(&generated).is_err());
    assert!(packs.stage_audio(silence(), "wav").is_err());
    assert!(packs.save_library(new_book.book, None).is_err());
}

mod invalid;

impl Packs {
    pub(crate) fn solo_fixture(&self) -> String {
        let source = fixture();
        let dir = source.path();
        image(&dir.join("sheet.png"), 4, 87);
        fs::write(dir.join("movie.webm"), fake_webm(Some("A_OPUS"), 24)).unwrap();
        fs::write(
            dir.join("appearance.json"),
            json!({
                "assets":{
                    "a":{"type":"image","src":"image.png","audio":"action.webm"},
                    "s":{"type":"spritesheet","src":"sheet.png","columns":2,"rows":1,
                        "frameWidth":2,"frameHeight":2,"frameCount":2,"fps":12.5},
                    "v":{"type":"video","src":"movie.webm","poster":"image.png"}
                },
                "actions":{"idle":["a"],"playing":["s","v"]},"poster":"image.png"
            })
            .to_string(),
        )
        .unwrap();
        install(self, dir)
    }

    pub(crate) fn solo_parts_fixture(&self, with_book: bool) -> String {
        let source = fixture();
        let dir = source.path();
        let mut manifest = json!({
            "format":"ai-fairy","schemaVersion":3,"name":"朋友","appearance":"appearance.json",
            "actionBindings":"bindings.json"
        });
        if with_book {
            manifest["lines"] = json!(SIDECAR);
            manifest["behavior"] = json!("behavior.json");
            fs::write(
                dir.join("behavior.json"),
                json!({"events":{
                    "summon":{"lineIds":["hello"]},
                    "head":{"lineIds":["pet"],"action":"happy","cooldown":0},
                    "idle":{"enabled":false}
                }})
                .to_string(),
            )
            .unwrap();
        }
        fs::write(dir.join("manifest.json"), manifest.to_string()).unwrap();
        fs::write(
            dir.join("bindings.json"),
            json!({"local:ear":[{"asset":"a"}]}).to_string(),
        )
        .unwrap();
        fs::write(dir.join("appearance.json"), json!({
            "assets":{"a":{"type":"image","src":"image.png","audio":"action.webm"}},
            "actions":{"idle":["a"]},
            "hotspots":[{"id":"ear","action":"core:idle","base":"head","shape":"ellipse",
                "x":0.5,"y":0.1,"width":0.2,"height":0.2,"priority":1,"accepts":["touch"]}],
            "interactions":{"zones":{"ear":"ear-left"},"rules":[
                {"id":"inline","partId":"ear-left","gesture":"tap","line":"耳尖收到一封信。"},
                {"id":"ref","partId":"ear-left","gesture":"hold","lineId":"pet"},
                {"id":"mix","partId":"body","gesture":"tap","line":"靠近点。","action":"core:happy","emotion":"joy"},
                {"id":"missing-action","partId":"head","gesture":"stroke","action":"local:ear","line":"摸摸。"},
                {"id":"missing-line","partId":"head","gesture":"tap","lineId":"lost","emotion":"curiosity"},
                {"id":"keep-action","partId":"head","gesture":"double","lineId":"pet","action":"core:idle"},
                {"id":"stop","partId":"body","gesture":"hold","disabled":true}
            ]}
        }).to_string()).unwrap();
        install(self, dir)
    }
}
