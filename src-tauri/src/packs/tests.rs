use super::*;
use image::{GenericImageView, Rgba, RgbaImage};
use serde_json::{json, Value};
use tempfile::tempdir;

impl Packs {
    fn frame(&self, id: &str, action: &str, main: bool) -> Result<String, String> {
        let plan = self.plan(id, action, main)?;
        let first = &plan.candidates[0];
        if first.kind == "video" && !first.has_poster {
            if plan.poster_available {
                return self.still(id, None, main).map(|b| STANDARD.encode(b));
            }
            if plan.idle_still_id.is_none() {
                return Ok(String::new());
            }
            return self
                .still(id, plan.idle_still_id, main)
                .map(|b| STANDARD.encode(b));
        }
        self.still(id, Some(first.asset_id), main)
            .map(|b| STANDARD.encode(b))
    }
}

pub(super) fn image(path: &Path, width: u32, color: u8) {
    RgbaImage::from_pixel(width, 2, Rgba([color, 24, 48, 255]))
        .save(path)
        .unwrap();
}

fn sheet(id: &str, file: &str) -> Value {
    json!({"id":id,"sources":{"webp":file},"spritesheet":{
        "frameWidth":2,"frameHeight":2,"rows":1,"columns":2,"frameCount":2,"fps":12
    }})
}

fn manifest(root: &Path, animations: Value) {
    fs::write(
        root.join("manifest.json"),
        json!({"name":"small", "idleAnimationId":"rest","animations":animations,
            "regions":[{"id":"head","x":0.12,"y":0.02,"width":0.4,"height":0.4,"priority":1}]
        })
        .to_string(),
    )
    .unwrap();
}

// Generate tiny EBML containers in memory. The test payloads are labels, not
// compressed frames. Real WebView frame decoding is exercised separately.
fn ebml(id: u32, body: &[u8]) -> Vec<u8> {
    let mut bytes = id
        .to_be_bytes()
        .into_iter()
        .skip_while(|&b| b == 0)
        .collect::<Vec<_>>();
    bytes.extend((0x10000000 | body.len() as u32).to_be_bytes());
    bytes.extend(body);
    bytes
}

pub(super) fn fake_webm(sound: Option<&str>, width: u16) -> Vec<u8> {
    let mut blocks = ebml(0xe7, &[0]);
    let frame = ebml(0xa1, &[&[0x81, 0, 0, 0][..], b"test-frame"].concat());
    blocks.extend(ebml(0xa0, &[frame, ebml(0x75a1, b"test-alpha")].concat()));
    if sound.is_some() {
        blocks.extend(ebml(0xa3, &[&[0x82, 0, 0, 0][..], b"test-sound"].concat()));
    }
    container(
        sound,
        width,
        &[],
        &[ebml(0x1f43b675, &blocks), ebml(0x1254c367, b"discard")].concat(),
    )
}

fn container(sound: Option<&str>, width: u16, timing: &[u8], clusters: &[u8]) -> Vec<u8> {
    container_with_fields(sound, width, timing, clusters, &[])
}

fn container_with_fields(
    sound: Option<&str>,
    width: u16,
    timing: &[u8],
    clusters: &[u8],
    video_fields: &[u8],
) -> Vec<u8> {
    let header = ebml(0x1a45dfa3, &ebml(0x4282, b"webm"));
    let dimensions = [ebml(0xb0, &width.to_be_bytes()), ebml(0xba, &[24])].concat();
    let picture = [
        ebml(0xd7, &[1]),
        ebml(0x83, &[1]),
        ebml(0x86, b"V_VP9"),
        ebml(0xe0, &dimensions),
        video_fields.to_vec(),
    ]
    .concat();
    let mut tracks = ebml(0xae, &picture);
    if let Some(codec) = sound {
        tracks.extend(ebml(
            0xae,
            &[
                ebml(0xd7, &[2]),
                ebml(0x83, &[2]),
                ebml(0x86, codec.as_bytes()),
            ]
            .concat(),
        ));
    }
    let segment = [
        ebml(0x1549a966, timing),
        ebml(0x1654ae6b, &tracks),
        clusters.to_vec(),
    ]
    .concat();
    [header, ebml(0x18538067, &segment)].concat()
}

// Boundary data are deliberately synthetic. The alpha additions and original
// track must survive byte-for-byte, including when timing is ambiguous.
fn clip_movie(ns: u64, flags: u8, duration: &[u8], timing: &[u8], next: i16) -> Vec<u8> {
    let block = |offset: i16, extra: &[u8]| {
        let [hi, lo] = offset.to_be_bytes();
        let frame = ebml(0xa1, &[0x81, hi, lo, flags, 42]);
        ebml(
            0xa0,
            &[frame, ebml(0x75a1, b"alpha"), extra.to_vec()].concat(),
        )
    };
    let cluster = |at: u16, frames: Vec<u8>| {
        ebml(
            0x1f43b675,
            &[ebml(0xe7, &at.to_be_bytes()), frames].concat(),
        )
    };
    let data = container_with_fields(
        None,
        40,
        timing,
        &[
            cluster(420, block(-3, duration)),
            cluster(500, [block(0, &[]), block(next, &[])].concat()),
        ]
        .concat(),
        &ebml(0x23e383, &ns.to_be_bytes()),
    );
    webm::split(&data).unwrap().video
}

#[test]
fn cut_seek_only_enters_a_proven_overlapping_video_block() {
    fn hint(video: &[u8], ms: u32) -> u16 {
        let packet = webm::playback(video.to_vec(), Some(ms), None);
        let (bytes, tail) = packet.split_at(video.len());
        assert_eq!(bytes, video);
        assert_eq!(&tail[..6], b"AFVT\x01\0");
        u16::from_le_bytes(tail[6..].try_into().unwrap())
    }
    let video = clip_movie(83_333_333, 0, &[], &[], 83);
    assert_eq!(webm::playback(video.clone(), None, None), video);
    for ms in [500, 583] {
        assert!((334..1000).contains(&hint(&video, ms)));
    }
    for ms in [0, 416, 417, 499, 501, 582, 584, u32::MAX] {
        assert_eq!(hint(&video, ms), 0);
    }
    for other in [
        clip_movie(83_000_000, 0, &[], &[], 83),
        clip_movie(84_000_000, 0, &[], &[], 83),
        clip_movie(83_333_333, 0, &ebml(0x9b, &[83]), &[], 83),
        clip_movie(83_333_333, 2, &[], &[], 83),
        clip_movie(83_333_333, 8, &[], &[], 83),
        clip_movie(83_333_333, 0, &[], &ebml(0x2ad7b1, &[1]), 83),
        clip_movie(83_333_333, 0, &[], &[], 0),
        clip_movie(83_333_333, 0, &[], &[], -1),
        fake_webm(None, 40),
        b"not a WebM".to_vec(),
    ] {
        assert_eq!(hint(&other, 500), 0);
    }
}

#[test]
fn cut_end_only_delays_the_excluded_suffix_in_the_decoder_copy() {
    let movie = |offset| clip_movie(83_333_333, 0, &[], &[], offset);
    let source = movie(83);
    let packet = webm::playback(source.clone(), Some(500), Some(583));
    let (copy, tail) = packet.split_at(source.len());
    assert_eq!(copy, movie(383));
    assert_eq!(&tail[..6], b"AFVT\x01\0");
    assert_eq!(u16::from_le_bytes(tail[6..].try_into().unwrap()), 666);
    assert_eq!(webm::split(copy).unwrap().video, copy);

    let bound = |end| webm::playback(source.clone(), None, Some(end));
    assert_eq!(bound(582), movie(383));
    assert_eq!(bound(583), movie(383));
    for end in [0, 416, 417, 584, u32::MAX] {
        assert_eq!(bound(end), source);
    }
    // The second cluster contains two blocks and keeps both alpha groups.
    let mut expected = movie(383);
    let at = expected
        .windows(5)
        .position(|b| b == [0x81, 0, 0, 0, 42])
        .unwrap();
    expected[at + 1..at + 3].copy_from_slice(&300i16.to_be_bytes());
    assert_eq!(bound(500), expected);
    assert_eq!(webm::playback(source.clone(), None, None), source);
}

#[test]
fn cut_end_handles_simple_blocks_and_rejects_ambiguous_timelines_atomically() {
    let simple = |delay: i16| {
        let mut blocks = ebml(0xe7, &[0]);
        for t in [0, 40 + delay, 80 + delay] {
            let [hi, lo] = t.to_be_bytes();
            blocks.extend(ebml(0xa3, &[0x81, hi, lo, 0x80, 17]));
        }
        let data = container_with_fields(
            None,
            24,
            &[],
            &ebml(0x1f43b675, &blocks),
            &ebml(0x23e383, &40_000_000u32.to_be_bytes()),
        );
        webm::split(&data).unwrap().video
    };
    assert_eq!(webm::playback(simple(0), None, Some(39)), simple(300));

    for invalid in [
        clip_movie(0, 0, &[], &[], 83),
        clip_movie(83_333_333, 0, &ebml(0x9b, &[83]), &[], 83),
        clip_movie(83_333_333, 2, &[], &[], 83),
        clip_movie(83_333_333, 8, &[], &[], 83),
        clip_movie(83_333_333, 0, &[], &ebml(0x2ad7b1, &[1]), 83),
        clip_movie(83_333_333, 0, &[], &[], 0),
        clip_movie(83_333_333, 0, &[], &[], -1),
        clip_movie(83_333_333, 0, &[], &[], 32_760),
        b"truncated".to_vec(),
    ] {
        assert_eq!(webm::playback(invalid.clone(), None, Some(490)), invalid);
    }
}

#[test]
fn portable_webm_merges_sparse_clusters_and_signed_offsets_without_transcoding() {
    let cluster = |time: u16, blocks: &[(u8, i16)]| {
        let mut contents = ebml(0xe7, &time.to_be_bytes());
        for &(track, offset) in blocks {
            let [high, low] = offset.to_be_bytes();
            let data = [0x80 | track, high, low, 0, 42];
            if track == 1 {
                let group = [ebml(0xa1, &data), ebml(0x9b, &[7]), ebml(0x75a1, b"alpha")].concat();
                contents.extend(ebml(0xa0, &group));
            } else {
                contents.extend(ebml(0xa3, &data));
            }
        }
        ebml(0x1f43b675, &contents)
    };
    let blocks = [
        cluster(0, &[(2, 0)]),
        cluster(30, &[(2, -10), (1, 0), (2, 5), (1, 10), (2, 12)]),
        cluster(60, &[(1, 0)]),
        cluster(100, &[(1, 0), (2, 0)]),
    ]
    .concat();
    let original = container(Some("A_OPUS"), 24, &[], &blocks);
    let media = webm::split(&original).unwrap();
    let audio = media.audio.unwrap();
    let combined = webm::join(&media.video, &audio).unwrap();
    assert_eq!(combined, original);
    let restored = webm::split(&combined).unwrap();
    assert_eq!(restored.video, media.video);
    assert_eq!(restored.audio.as_ref(), Some(&audio));
    let timing = ebml(0x2ad7b1, &500000u32.to_be_bytes());
    let different = container(Some("A_OPUS"), 24, &timing, &blocks);
    let wrong_time = webm::split(&different).unwrap().audio.unwrap();
    assert!(webm::join(&media.video, &wrong_time).is_err());
    assert!(webm::join(&original, &audio).is_err());
    assert!(webm::join(&audio, &media.video).is_err());
    let unordered = [
        cluster(50, &[(2, 0)]),
        cluster(30, &[(2, 0)]),
        cluster(60, &[(1, 0)]),
    ]
    .concat();
    let malformed = container(Some("A_OPUS"), 24, &[], &unordered);
    let bad = webm::split(&malformed).unwrap().audio.unwrap();
    assert!(webm::join(&media.video, &bad).is_err());
}

#[test]
fn portable_webm_requires_distinct_track_numbers_and_matching_blocks() {
    let source = fake_webm(Some("A_VORBIS"), 32);
    let parts = webm::split(&source).unwrap();
    let mut sound = parts.audio.unwrap();
    let combined = webm::join(&parts.video, &sound).unwrap();
    let restored = webm::split(&combined).unwrap();
    assert_eq!(restored.audio.as_ref(), Some(&sound));
    assert_eq!(restored.video, parts.video);
    assert!(!String::from_utf8_lossy(&combined).contains("discard"));
    let number = ebml(0xd7, &[2]);
    let offset = sound
        .windows(number.len())
        .position(|w| w == number)
        .unwrap()
        + number.len()
        - 1;
    sound[offset] = 1;
    assert!(webm::join(&parts.video, &sound).is_err());
    sound[offset] = 3;
    assert!(webm::join(&parts.video, &sound).is_err());
}

#[test]
fn a23_separates_audio_and_alpha_without_leaking_metadata() {
    let input = fake_webm(Some("A_OPUS"), 40);
    let media = webm::split(&input).unwrap();
    let picture = String::from_utf8_lossy(&media.video);
    assert!(picture.contains("test-frame") && picture.contains("test-alpha"));
    assert!(!picture.contains("test-sound") && !picture.contains("discard"));
    let sound = String::from_utf8_lossy(media.audio.as_ref().unwrap());
    assert!(sound.contains("test-sound") && !sound.contains("test-frame"));
    assert!(
        webm::split(&fake_webm(Some("unsupported"), 40))
            .unwrap()
            .muted
    );
    assert!(!webm::split(&fake_webm(None, 40)).unwrap().muted);
    assert!(webm::split(&fake_webm(None, 2000)).is_err());
    assert!(webm::split(&fake_webm(None, 0)).is_err());
    for n in 0..input.len() {
        assert!(webm::split(&input[..n]).is_err());
    }
}

#[test]
fn a23_imports_only_the_selected_species_and_releases_owned_tracks() {
    let source = tempdir().unwrap();
    let home = tempdir().unwrap();
    let root = source.path();
    let store = Packs::new(home.path().into());
    let config = root.join("云-config.json");
    let shape = json!({"name":"云朵","pets":[{"id":"not-the-prefix"}],"animations":{
        "idle":["停留","等待.webm"],"clicks":["停留"],"drag":["拖动"],
        "moves":{"actions":[{"name":"拖动"}]},
        "categories":[{"id":"玩耍","actions":["拖动"]}],
        "sleep":[{"loop":["停留"]}],
        "events":{"workStatus":["停留","拖动","停留","停留","等待","拖动"],
                  "balance":["停留","等待","拖动","停留","等待","拖动"],"whisper":["停留"]}
    }});
    fs::write(&config, shape.to_string()).unwrap();
    let animation = root.join("云-animation");
    fs::create_dir(&animation).unwrap();
    for (i, name) in ["停留", "等待", "拖动"].into_iter().enumerate() {
        fs::write(
            animation.join(format!("{name}.webm")),
            fake_webm(Some("A_OPUS"), 40 + i as u16),
        )
        .unwrap();
    }
    image(&animation.join("idle.png"), 2, 11);
    fs::write(root.join("fairy.json"), "ignored").unwrap();
    let folder = store.stage(root, Kind::Folder).unwrap();
    assert!(!folder.info.actions["idle"].is_empty());
    store.finish(&folder.info.pack_id, false).unwrap();
    fs::write(root.join("星-config.json"), "{}").unwrap();
    assert!(store.stage(root, Kind::Folder).is_err());
    let preview = store.stage(&config, Kind::Dsh).unwrap();
    let id = &preview.info.pack_id;
    assert_eq!(preview.info.display_name, "云朵");
    let visible = serde_json::to_value(&preview).unwrap();
    assert_eq!(visible["hasPoster"], true);
    assert_eq!(visible["counts"]["idle"], 2);
    assert_eq!(visible["hasAudio"], true);
    assert!(visible.get("assets").is_none());
    assert_eq!(&visible["packId"], id);
    assert_eq!(preview.info.actions.len(), 15);
    assert_eq!(store.frame(id, "touched", true).unwrap(), preview.preview);
    let plan = store.plan(id, "idle", true).unwrap();
    assert_eq!(plan.candidates.len(), 2);
    let index = plan.candidates[0].asset_id;
    assert!(plan.candidates[0].has_audio);
    assert!(store.media(id, index, false, false).is_err());
    let bytes = store.media(id, index, false, true).unwrap();
    assert!(store
        .media_packet(id, index, false, false, Some(500), None)
        .is_err());
    assert!(store
        .media_packet(id, index, true, true, Some(500), None)
        .is_err());
    assert!(store
        .media_packet(id, index, true, true, None, Some(1500))
        .is_err());
    assert!(store
        .media_packet(id, index, false, false, None, Some(1500))
        .is_err());
    let packet = store
        .media_packet(id, index, false, true, Some(500), None)
        .unwrap();
    assert_eq!(
        packet.split_at(bytes.len()),
        (bytes.as_slice(), &b"AFVT\x01\0\0\0"[..])
    );
    store.finish(id, true).unwrap();
    fs::write(animation.join("停留.webm"), b"changed").unwrap();
    let reopened = Packs::new(home.path().into());
    assert_eq!(reopened.media(id, index, false, false).unwrap(), bytes);
    assert!(reopened.media(id, index, true, true).is_ok());
    assert!(reopened.media(id, index, true, false).is_err());
    assert!(reopened.media(id, u16::MAX, false, true).is_err());
    assert!(reopened
        .plan(id, "dragging", true)
        .unwrap()
        .candidates
        .iter()
        .all(|asset| asset.asset_id != index));
    export::roundtrip(&reopened, id);
    assert_eq!(fs::read_dir(reopened.dir.join(id)).unwrap().count(), 8);
    fs::write(
        reopened.dir.join(id).join(format!("movie-{index}.webm")),
        b"changed",
    )
    .unwrap();
    assert!(reopened.media(id, index, false, true).is_err());
    assert!(reopened
        .media_packet(id, index, false, true, Some(500), None)
        .is_err());
    reopened.remove(id).unwrap();
    assert!(reopened.list().unwrap().is_empty());
    assert_eq!(fs::read(animation.join("停留.webm")).unwrap(), b"changed");
}

#[test]
fn a23_rejects_remote_scripts_escapes_bad_idle_and_oversize_before_commit() {
    let root = tempdir().unwrap();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let config = root.path().join("test-config.json");
    let dir = root.path().join("test-animation");
    let write = |data: Value| fs::write(&config, data.to_string()).unwrap();
    let valid = json!({"animations":{"idle":["still"]}});
    write(valid.clone());
    assert!(store.stage(root.path(), Kind::Folder).is_err());
    fs::create_dir(&dir).unwrap();
    let file = dir.join("still.webm");
    fs::write(&file, b"corrupt").unwrap();
    assert!(store.stage(root.path(), Kind::Folder).is_err());
    fs::File::create(&file)
        .unwrap()
        .set_len(16 * 1024 * 1024 + 1)
        .unwrap();
    assert!(store.stage(root.path(), Kind::Folder).is_err());
    fs::write(&file, fake_webm(None, 32)).unwrap();
    for data in [
        json!({"animations":{"idle":[]}}),
        json!({"animations":{"idle":["../still"]}}),
        json!({"animations":{"idle":["/still"]}}),
        json!({"animations":{"idle":["still"],"clicks":["https://invalid.test/remote"]}}),
        json!({"animations":{"idle":["still"]},"scripts":["run"]}),
        json!({"animations":{"idle":["still"]},"voice":"data:text/plain,unknown"}),
    ] {
        write(data);
        assert!(store.stage(root.path(), Kind::Folder).is_err());
    }
    write(valid);
    let script = dir.join("plugin.js");
    fs::write(&script, "ignored").unwrap();
    assert!(store.stage(&config, Kind::Dsh).is_err());
    fs::remove_file(&script).unwrap();
    #[cfg(unix)]
    {
        let link = dir.join("alias.webm");
        std::os::unix::fs::symlink(&file, &link).unwrap();
        assert!(store.stage(&config, Kind::Dsh).is_err());
        fs::remove_file(&link).unwrap();
    }
    let preview = store.stage(root.path(), Kind::Folder).unwrap();
    assert!(preview.preview.is_empty());
    let id = &preview.info.pack_id;
    store.finish(id, true).unwrap();
    assert!(store.contains(id));
    assert_eq!(store.frame(id, "touched", false).unwrap(), "");
    assert!(store.media(id, 0, true, true).is_err());
    assert!(store.media(id, 0, false, false).is_ok());
    store.remove(id).unwrap();
}

#[test]
fn preview_is_private_and_commit_uses_approved_bytes() {
    let source = tempdir().unwrap();
    let home = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let original = source.path().join("portrait.png");
    image(&original, 600, 30);
    let result = store.stage(&original, Kind::Image).unwrap();
    let id = &result.info.pack_id;
    assert!(valid_id(id));
    assert_eq!(store.frame(id, "idle", true).unwrap(), result.preview);
    assert!(store.frame(id, "idle", false).is_err());
    assert!(!store.dir.exists());
    let png = STANDARD.decode(&result.preview).unwrap();
    assert_eq!(image::load_from_memory(&png).unwrap().width(), 384);
    image(&original, 12, 120);
    let changed = fs::read(&original).unwrap();
    assert!(store.finish(id, true).unwrap_err().contains("重新预览"));
    assert!(!store.contains(id));
    store.finish(id, false).unwrap();
    let result = store.stage(&original, Kind::Image).unwrap();
    let id = &result.info.pack_id;
    store.finish(id, true).unwrap();
    assert!(store.finish(id, true).is_err());
    assert!(store.contains(id));
    let reopened = Packs::new(home.path().into());
    assert_eq!(reopened.frame(id, "tired", false).unwrap(), result.preview);
    assert_eq!(reopened.list().unwrap().len(), 1);
    reopened.remove(id).unwrap();
    assert!(reopened.list().unwrap().is_empty());
    assert_eq!(fs::read(&original).unwrap(), changed);
}

#[test]
fn cancellation_stale_ids_and_duplicate_names_do_not_replace_a_saved_pack() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("foo.webp");
    image(&file, 2, 12);
    let store = Packs::new(dir.path().into());
    let id = store.stage(&file, Kind::Image).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    let again = store.stage(&file, Kind::Image).unwrap().info;
    assert_ne!(again.pack_id, id);
    assert!(!again.warnings.is_empty());
    assert!(store.finish(&id, false).is_err());
    store.finish(&again.pack_id, false).unwrap();
    assert!(store.finish(&again.pack_id, true).is_err());
    assert_eq!(store.list().unwrap().len(), 1);
    assert!(store.contains(&id));
}

#[test]
fn crosspet_requires_idle_and_imports_only_picture_poses() {
    let dir = tempdir().unwrap();
    let path = dir.path();
    let store = Packs::new(path.into());
    fs::write(path.join("character.json"),r#"{"name":"Sprite","author":"A","license":"Test","apps":["ignored"],"scripts":["ignore"]}"#).unwrap();
    image(&path.join("happy.webp"), 3, 44);
    assert!(store.stage(path, Kind::Folder).is_err());
    image(&path.join("idle.webp"), 4, 60);
    let p = store.stage(path, Kind::Folder).unwrap();
    assert_eq!(p.info.display_name, "Sprite");
    assert_eq!(p.info.attribution, "A · Test");
    assert_eq!(
        p.info
            .actions
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["happy", "idle"]
    );
    let id = &p.info.pack_id;
    assert_ne!(store.frame(id, "happy", true).unwrap(), p.preview);
    store.finish(id, true).unwrap();
    let folder = store.dir.join(id);
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 3);
    let exported = export::roundtrip(&store, id);
    assert_eq!(exported["author"], "A");
    assert_eq!(exported["license"], "Test");
    assert!(exported.get("scripts").is_none() && exported.get("apps").is_none());
    fs::write(folder.join("unexpected"), "user data").unwrap();
    assert!(store.remove(id).is_err());
    assert!(store.contains(id));
}

#[test]
fn aboutme_follows_actual_path_merges_actions_and_crops_one_frame() {
    let root = tempdir().unwrap();
    fs::write(root.path().join("fairy.json"), "ignored").unwrap();
    let folder = root.path().join("different-local-id");
    fs::create_dir(&folder).unwrap();
    fs::write(
        root.path().join("pets.json"),
        r#"{"pets":[{"id":"not-the-real-folder","manifest":"different-local-id/manifest.json"}]}"#,
    )
    .unwrap();
    image(&folder.join("idle.webp"), 4, 34);
    image(&folder.join("happy.webp"), 4, 98);
    manifest(&folder, json!([sheet("rest", "idle.webp")]));
    fs::write(
        folder.join("actions.json"),
        json!({"animations":[sheet("rest","happy.webp"),sheet("雀跃庆祝","happy.webp")]})
            .to_string(),
    )
    .unwrap();
    let store = Packs::new(root.path().into());
    let p = store.stage(root.path(), Kind::Folder).unwrap();
    assert_eq!(p.info.regions.len(), 1);
    assert_eq!(
        p.info
            .actions
            .keys()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["happy", "idle"]
    );
    assert!(p.info.warnings.iter().any(|m| m.contains("重复")));
    let image = image::load_from_memory(&STANDARD.decode(&p.preview).unwrap()).unwrap();
    assert_eq!(image.dimensions(), (2, 2));
    assert_eq!(image.get_pixel(0, 0)[0], 34);
}

#[test]
fn invalid_frames_paths_and_headers_do_not_mutate_saved_bindings() {
    let dir = tempdir().unwrap();
    let path = dir.path();
    let store = Packs::new(path.into());
    image(&path.join("valid.webp"), 4, 48);
    let id = store
        .stage(&path.join("valid.webp"), Kind::Image)
        .unwrap()
        .info
        .pack_id;
    store.finish(&id, true).unwrap();
    for (key, value) in [
        ("frameCount", 3),
        ("rows", 0),
        ("columns", 0),
        ("fps", 61),
        ("frameWidth", 99),
    ] {
        let mut entry = sheet("rest", "valid.webp");
        entry["spritesheet"][key] = json!(value);
        manifest(path, json!([entry]));
        assert!(store.stage(path, Kind::Folder).is_err());
    }
    for file in [
        "../valid.webp",
        "/valid.webp",
        "https://example.invalid/valid.webp",
        r"C:\valid.webp",
        "missing.webp",
    ] {
        manifest(path, json!([sheet("rest", file)]));
        assert!(store.stage(path, Kind::Folder).is_err());
    }
    fs::write(path.join("bad.webp"), "not an image").unwrap();
    assert!(store.stage(&path.join("bad.webp"), Kind::Image).is_err());
    assert!(store.contains(&id));
    assert_eq!(store.list().unwrap().len(), 1);
    assert!(store.remove("../").is_err());
    assert!(store.frame(&id, "../idle", false).is_err());
    assert!(main_only("pet-codex").is_err());
}

#[cfg(unix)]
#[test]
fn symlinked_files_and_nested_directories_are_rejected() {
    use std::os::unix::fs::symlink;
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let file = outside.path().join("idle.webp");
    image(&file, 4, 56);
    symlink(&file, root.path().join("link.webp")).unwrap();
    symlink(outside.path(), root.path().join("hidden")).unwrap();
    let store = Packs::new(root.path().into());
    assert!(store
        .stage(&root.path().join("link.webp"), Kind::Image)
        .is_err());
    manifest(root.path(), json!([sheet("rest", "hidden/idle.webp")]));
    assert!(store.stage(root.path(), Kind::Folder).is_err());
}

#[test]
fn unknown_actions_still_require_safe_paths_and_sane_frame_geometry() {
    let root = tempdir().unwrap();
    let p = root.path();
    let store = Packs::new(p.into());
    image(&p.join("frame.webp"), 4, 34);
    let idle = sheet("rest", "frame.webp");
    manifest(p, json!([idle, sheet("unused", "../outside.webp")]));
    assert!(store.stage(p, Kind::Folder).is_err());
    let mut other = sheet("unused", "frame.webp");
    other["spritesheet"]["columns"] = json!(u32::MAX);
    manifest(p, json!([idle, other]));
    assert!(store.stage(p, Kind::Folder).is_err());
}

#[test]
fn tampered_oversized_thumbnails_do_not_reach_webviews() {
    let root = tempdir().unwrap();
    let p = root.path();
    let store = Packs::new(p.into());
    let file = p.join("smooth.png");
    image(&file, 4, 32);
    let id = store.stage(&file, Kind::Image).unwrap().info.pack_id;
    store.finish(&id, true).unwrap();
    image(&store.dir.join(&id).join("asset-0.png"), 385, 66);
    assert!(store.frame(&id, "idle", false).is_err());
}

#[test]
fn animation_strips_keep_row_order_partial_tail_and_original_fps() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let store = Packs::new(root.into());
    // Thirteen distinct frames in a five-by-three sheet. The last two slots
    // are padding and must not appear on the last strip.
    let sheet = RgbaImage::from_fn(10, 6, |x, y| {
        Rgba([((y / 2) * 5 + x / 2) as u8, 16, 32, 255])
    });
    sheet.save(root.join("dance.webp")).unwrap();
    manifest(
        root,
        json!([{
            "id":"rest","sources":{"webp":"dance.webp"},"spritesheet":{
                "frameWidth":2,"frameHeight":2,"columns":5,"rows":3,"frameCount":13,"fps":12.5
            }
        }]),
    );
    let staged = store.stage(root, Kind::Folder).unwrap();
    let id = &staged.info.pack_id;
    assert!(store.plan(id, "idle", false).is_err());
    assert!(store.strip(id, 0, 0, false).is_err());
    let preview = store.strip(id, 0, 0, true).unwrap().png;
    assert!(!preview.is_empty());
    assert_eq!(
        STANDARD.encode(store.still(id, Some(0), true).unwrap()),
        staged.preview
    );
    let temp = store
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .dir
        .path()
        .to_owned();
    store.finish(id, true).unwrap();
    assert!(!temp.exists());
    assert_eq!(store.strip(id, 0, 0, false).unwrap().png, preview);
    let restored = Packs::new(root.into());
    let mut values = Vec::new();
    for index in 0..3 {
        let strip = restored.strip(id, 0, index, false).unwrap();
        let data = serde_json::to_value(restored.plan(id, "idle", false).unwrap()).unwrap();
        assert_eq!(data["candidates"][0]["fps"], 12.5);
        assert_eq!(data["candidates"][0]["frameCount"], 13);
        assert_eq!(data["regions"][0]["id"], "head");
        let image = image::load_from_memory(&strip.png).unwrap();
        assert_eq!(image.width(), 2 * strip.frames);
        for local in 0..strip.frames {
            values.push(image.get_pixel(local * 2, 0)[0]);
        }
    }
    assert_eq!(values, (0..13).collect::<Vec<_>>());
    export::roundtrip(&restored, id);
    assert!(restored.strip(id, 0, 3, false).is_err());
    assert!(restored.strip(id, 0, u32::MAX, false).is_err());
    fs::remove_file(restored.dir.join(id).join("asset-0-1.png")).unwrap();
    assert!(restored.strip(id, 0, 1, false).is_err());
    assert_eq!(restored.frame(id, "idle", false).unwrap(), staged.preview);
    restored.remove(id).unwrap();
    assert!(root.join("dance.webp").exists());
}

#[test]
fn a_bad_sheet_keeps_the_pending_preview_and_changed_input_cannot_install() {
    let home = tempdir().unwrap();
    let valid = tempdir().unwrap();
    let bad = tempdir().unwrap();
    let store = Packs::new(home.path().into());
    let source = valid.path().join("idle.webp");
    image(&source, 4, 31);
    manifest(valid.path(), json!([sheet("rest", "idle.webp")]));
    let id = store
        .stage(valid.path(), Kind::Folder)
        .unwrap()
        .info
        .pack_id;
    let before = store.strip(&id, 0, 0, true).unwrap().png;
    let pending = store
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .dir
        .path()
        .to_owned();

    image(&bad.path().join("idle.webp"), 4, 54);
    image(&bad.path().join("mismatch.webp"), 5, 67);
    manifest(
        bad.path(),
        json!([sheet("rest", "idle.webp"), sheet("happy", "mismatch.webp")]),
    );
    assert!(store.stage(bad.path(), Kind::Folder).is_err());
    assert_eq!(store.strip(&id, 0, 0, true).unwrap().png, before);
    image(&source, 4, 32);
    assert!(store
        .finish(&id, true)
        .unwrap_err()
        .contains("源文件已更改"));
    assert!(store.list().unwrap().is_empty());
    assert_eq!(store.strip(&id, 0, 0, true).unwrap().png, before);
    store.finish(&id, false).unwrap();
    assert!(!pending.exists());
    assert!(source.exists());
}

#[test]
fn same_group_fallback_applies_to_both_static_and_animated_assets() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    image(&root.join("idle.webp"), 4, 44);
    image(&root.join("other.webp"), 4, 99);
    manifest(
        root,
        json!([sheet("rest", "idle.webp"), sheet("happy", "other.webp")]),
    );
    let store = Packs::new(root.into());
    let p = store.stage(root, Kind::Folder).unwrap();
    let id = &p.info.pack_id;
    for action in ["touched", "done", "playing", "restored"] {
        assert_ne!(store.frame(id, action, true).unwrap(), p.preview);
        let action_plan = store.plan(id, action, true).unwrap();
        assert_eq!(action_plan.resolved_action, "happy");
        let candidate = action_plan.candidates[0].asset_id;
        assert_eq!(
            store.strip(id, candidate, 0, true).unwrap().png,
            store
                .strip(
                    id,
                    store.plan(id, "happy", true).unwrap().candidates[0].asset_id,
                    0,
                    true
                )
                .unwrap()
                .png
        );
    }
    assert_eq!(store.frame(id, "sleep", true).unwrap(), p.preview);
    let temp = store
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .dir
        .path()
        .to_owned();
    store.finish(id, false).unwrap();
    assert!(!temp.exists());
}

#[test]
fn new_single_image_is_a_static_candidate() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let path = root.join("single.png");
    image(&path, 20, 66);
    let store = Packs::new(root.into());
    let preview = store.stage(&path, Kind::Image).unwrap();
    let id = &preview.info.pack_id;
    store.finish(id, true).unwrap();
    let stored = fs::read_to_string(store.dir.join(id).join(MANIFEST)).unwrap();
    assert!(!stored.contains("clips"));
    assert_eq!(store.frame(id, "idle", false).unwrap(), preview.preview);
    assert_eq!(
        store.plan(id, "idle", false).unwrap().candidates[0].kind,
        "still"
    );
    assert!(store.strip(id, 0, 0, false).is_err());
    assert!(store.strip(id, 0, 1, false).is_err());
}

#[test]
fn exiting_during_preview_removes_only_staged_strips_and_blocks_late_pickers() {
    let source = tempdir().unwrap();
    let home = tempdir().unwrap();
    let root = source.path();
    image(&root.join("idle.webp"), 4, 67);
    manifest(root, json!([sheet("rest", "idle.webp")]));
    let store = Packs::new(home.path().into());
    let installed = store.stage(root, Kind::Folder).unwrap().info.pack_id;
    store.finish(&installed, true).unwrap();
    let preview = store.stage(root, Kind::Folder).unwrap().info.pack_id;
    let dir = store
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .dir
        .path()
        .to_owned();
    assert!(dir.join("asset-0-0.png").exists());

    store.shutdown();
    store.shutdown();
    assert!(!dir.exists());
    assert!(store.finish(&preview, true).is_err());
    assert!(store.stage(root, Kind::Folder).is_err());
    assert!(root.join("idle.webp").exists());
    assert!(!store.strip(&installed, 0, 0, false).unwrap().png.is_empty());
}

#[test]
fn a20_smoke_import_generated_256px_animation() {
    let root = tempdir().unwrap();
    let user = tempdir().unwrap();
    let sample = std::process::Command::new("node")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/generate-test-pack.mjs"
        ))
        .arg(root.path())
        .output()
        .unwrap();
    assert!(sample.status.success(), "{:?}", sample.stderr);
    let source = root
        .path()
        .read_dir()
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let store = Packs::new(user.path().into());
    let test = store.stage(&source, Kind::Folder).unwrap();
    let id = test.info.pack_id;
    for i in 0..2 {
        let chunk = store.strip(&id, 0, i, true).unwrap();
        let data =
            &serde_json::to_value(store.plan(&id, "idle", true).unwrap()).unwrap()["candidates"][0];
        assert_eq!(data["frameCount"], 12);
        assert_eq!(data["fps"].as_f64(), Some(12.));
        let frame = image::load_from_memory(&chunk.png).unwrap();
        assert_eq!(frame.dimensions(), (6 * 256, 256));
    }
    store.finish(&id, true).unwrap();
    store.remove(&id).unwrap();
    assert!(source.join("sheet.png").is_file());
}

#[test]
fn over_capacity_keeps_preview_and_source_until_the_selected_copy_is_removed() {
    let root = tempdir().unwrap();
    let store = Packs::new(root.path().into());
    let profiles = Profiles::open(root.path().join("settings"));
    let file = root.path().join("original.webp");
    image(&file, 4, 7);
    let original = fs::read(&file).unwrap();
    let first = store.stage(&file, Kind::Image).unwrap();
    let id = &first.info.pack_id;
    store.finish(id, true).unwrap();
    let copy = store.dir.join(id).join(MANIFEST);
    // Keep the test tiny. Simulate an existing installation at its budget.
    let mut data: Value = serde_json::from_slice(&fs::read(&copy).unwrap()).unwrap();
    data["bytes"] = json!(STORAGE);
    fs::write(&copy, data.to_string()).unwrap();
    let staged = store.stage(&file, Kind::Image).unwrap();
    assert!(staged.duplicate);
    let report = serde_json::to_value(&staged).unwrap();
    assert_eq!(report["maxBytes"], STORAGE);
    assert_eq!(report["maxPacks"], 256);
    let next = &staged.info.pack_id;
    assert!(store.finish(next, true).is_err());
    assert!(store.contains(id));
    assert_eq!(store.frame(next, "idle", true).unwrap(), staged.preview);
    assert!(store.inventory(&profiles).unwrap()[0].can_remove);
    let extra = store.dir.join(id).join("unrelated.txt");
    fs::write(&extra, "leave me").unwrap();
    assert!(!store.inventory(&profiles).unwrap()[0].can_remove);
    assert!(store.remove_if_unused(&profiles, id).is_err());
    assert_eq!(fs::read_to_string(&extra).unwrap(), "leave me");
    fs::remove_file(extra).unwrap();
    store.remove_if_unused(&profiles, id).unwrap();
    store.finish(next, true).unwrap();
    assert!(store.contains(next));
    assert_eq!(fs::read(file).unwrap(), original);
}

#[test]
fn namesakes_have_independent_usage_times_and_frame_reads_do_not_touch_them() {
    let root = tempdir().unwrap();
    let store = Packs::new(root.path().into());
    let profiles = Profiles::open(root.path().join("settings"));
    let file = root.path().join("moon.webp");
    image(&file, 2, 14);
    let old = store.stage(&file, Kind::Image).unwrap();
    assert!(!old.duplicate);
    let old_id = &old.info.pack_id;
    store.finish(old_id, true).unwrap();
    image(&file, 2, 21);
    let new = store.stage(&file, Kind::Image).unwrap();
    assert!(new.duplicate);
    let new_id = &new.info.pack_id;
    store.finish(new_id, true).unwrap();
    let path = store.dir.join(old_id).join(MANIFEST);
    let earlier = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(earlier)
        .unwrap();
    let read_time = |key: &str| -> u64 {
        Packs::new(root.path().into())
            .inventory(&profiles)
            .unwrap()
            .into_iter()
            .find(|p| p.info.pack_id == key)
            .unwrap()
            .last_used_at
            .unwrap()
    };
    let before = read_time(old_id);
    let untouched = read_time(new_id);
    assert!(before < untouched);
    assert_eq!(store.frame(old_id, "idle", true).unwrap(), old.preview);
    assert_eq!(store.frame(new_id, "idle", false).unwrap(), new.preview);
    assert_eq!(read_time(old_id), before);
    store.mark_used(old_id);
    assert!(read_time(old_id) > before);
    assert_eq!(read_time(new_id), untouched);
}
mod compatibility;
mod exchange;
mod export;
mod import_bench;

impl Packs {
    pub(crate) fn remove_fixture(&self, profiles: &Profiles, id: &str) {
        self.remove_if_unused(profiles, id).unwrap();
    }
}
