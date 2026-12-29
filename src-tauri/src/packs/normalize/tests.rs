use super::*;
use image::{Rgba, RgbaImage};
use std::fs;
use tempfile::tempdir;

fn image(path: &Path, audio: Option<&Path>) -> Source {
    Source::Image {
        src: path.into(),
        audio: audio.map(Path::to_owned),
    }
}

fn sheet(src: &Path, fps: f64, audio: Option<&Path>) -> Source {
    Source::Sheet {
        src: src.into(),
        sheet: decode::Sheet {
            frame_width: 2,
            frame_height: 1,
            columns: 4,
            rows: 2,
            frame_count: 7,
            fps,
        },
        audio: audio.map(Path::to_owned),
    }
}

#[test]
fn candidates_share_files_across_actions_but_preserve_layout_timing_and_order() {
    let root = tempdir().unwrap();
    let dir = tempdir().unwrap();
    let src = root.path().join("grid.png");
    let copy = root.path().join("same.PNG");
    RgbaImage::from_fn(8, 2, |x, y| Rgba([(x / 2 + y * 4) as u8, 0, 0, 255]))
        .save(&src)
        .unwrap();
    fs::copy(&src, &copy).unwrap();
    let spec = PackSpec {
        assets: BTreeMap::from([
            ("a".into(), image(&src, None)),
            ("b".into(), image(&copy, None)),
            ("c".into(), sheet(&src, 12.0, None)),
            ("d".into(), sheet(&copy, 12.0, None)),
            ("e".into(), sheet(&copy, 8.5, None)),
            (
                "unused".into(),
                image(&root.path().join("missing.png"), None),
            ),
        ]),
        actions: BTreeMap::from([
            (
                "idle".into(),
                vec!["a".into(), "c".into(), "b".into(), "c".into()],
            ),
            ("happy".into(), vec!["e".into(), "d".into(), "a".into()]),
        ]),
        ..PackSpec::default()
    };
    let info = normalize(spec, "id".into(), dir.path()).unwrap();
    assert_eq!(info.schema_version, 2);
    assert!(!info.legacy);
    assert_eq!(info.actions["idle"], [0, 1]);
    assert_eq!(info.actions["happy"], [2, 1, 0]);
    assert_eq!(info.assets.len(), 3);
    let files: Vec<_> = dir
        .path()
        .read_dir()
        .unwrap()
        .map(|f| f.unwrap().metadata().unwrap().len())
        .collect();
    assert_eq!(files.len(), 7);
    assert_eq!(info.bytes, files.into_iter().sum::<u64>());
    let tail = image::open(dir.path().join("asset-1-1.png"))
        .unwrap()
        .into_rgba8();
    assert_eq!(tail.dimensions(), (2, 1));
    assert_eq!(tail.get_pixel(0, 0).0[0], 6);
    assert!(matches!(info.assets[&2], Asset::Strip { fps: 8.5, .. }));
}

fn element(id: u32, data: &[u8]) -> Vec<u8> {
    let mut out: Vec<_> = id
        .to_be_bytes()
        .into_iter()
        .skip_while(|&b| b == 0)
        .collect();
    out.extend((0x10000000 | data.len() as u32).to_be_bytes());
    out.extend(data);
    out
}

// Tiny synthetic EBML data blocks. No audio is decoded or played.
fn audio(codec: &[u8], cluster_ms: u32) -> Vec<u8> {
    let track = [
        element(0xd7, &[1]),
        element(0x83, &[2]),
        element(0x86, codec),
    ]
    .concat();
    let block = [
        element(0xe7, &cluster_ms.to_be_bytes()),
        element(0xa3, &[0x81, 0, 0, 0, 42]),
    ]
    .concat();
    let segment = [
        element(0x1549a966, &[]),
        element(0x1654ae6b, &element(0xae, &track)),
        element(0x1f43b675, &block),
        element(0x1254c367, b"ignored"),
    ]
    .concat();
    [
        element(0x1a45dfa3, &element(0x4282, b"webm")),
        element(0x18538067, &segment),
    ]
    .concat()
}

#[test]
fn a_standalone_sound_has_one_supported_track_and_bounded_timestamps() {
    for codec in [b"A_VORBIS".as_slice(), b"A_OPUS"] {
        let source = audio(codec, 1000);
        let track = webm::audio(&source).unwrap();
        assert!(!track.windows(7).any(|bytes| bytes == b"ignored"));
        assert!(webm::split(&source).is_err());
        assert!(webm::audio(&audio(codec, 120_001)).is_err());
    }
    assert!(webm::audio(&audio(b"unknown", 0)).is_err());
    assert!(webm::audio(b"invalid").is_err());
}

#[test]
fn external_audio_changes_the_candidate_and_is_hashed_after_separation() {
    let root = tempdir().unwrap();
    let output = tempdir().unwrap();
    let src = root.path().join("grid.webp");
    let sound = root.path().join("effect.webm");
    RgbaImage::from_pixel(8, 2, Rgba([90, 30, 20, 255]))
        .save(&src)
        .unwrap();
    fs::write(&sound, audio(b"A_OPUS", 0)).unwrap();
    let spec = PackSpec {
        assets: BTreeMap::from([
            ("mute".into(), image(&src, None)),
            ("sound".into(), image(&src, Some(&sound))),
            ("strip".into(), sheet(&src, 12.0, Some(&sound))),
        ]),
        actions: BTreeMap::from([(
            "idle".into(),
            vec!["mute".into(), "sound".into(), "strip".into()],
        )]),
        ..PackSpec::default()
    };
    let info = normalize(spec, "id".into(), output.path()).unwrap();
    assert_eq!(info.actions["idle"], [0, 1, 2]);
    assert!(!output.path().join("sound-0.webm").exists());
    for id in [1, 2] {
        let (Asset::Still {
            audio: Some(track), ..
        }
        | Asset::Strip {
            audio: Some(track), ..
        }) = &info.assets[&id]
        else {
            panic!("missing audio")
        };
        assert_eq!(track.file, format!("sound-{id}.webm"));
        let bytes = fs::read(output.path().join(&track.file)).unwrap();
        assert_eq!(track.sha256, Fingerprint::from(Sha256::digest(bytes)));
    }
}

#[test]
fn duplicate_bytes_do_not_bypass_extension_checks_or_exhaust_the_source_budget() {
    let mut sources = Sources {
        bytes: STORAGE - 1,
        ..Sources::default()
    };
    assert_eq!(
        sources.account(b"x").unwrap(),
        sources.account(b"x").unwrap()
    );
    assert!(sources.account(b"y").is_err());

    let root = tempdir().unwrap();
    let src = root.path().join("file.png");
    let copy = root.path().join("wrong.webp");
    RgbaImage::new(1, 1).save(&src).unwrap();
    fs::copy(&src, &copy).unwrap();
    assert!(decode::image(&src).is_ok());
    assert!(decode::image(&copy).is_err());
}

#[test]
fn distinct_posters_keep_video_candidates_separate_and_mixed_media_is_not_a_sidecar() {
    let dimensions = [element(0xb0, &[2]), element(0xba, &[2])].concat();
    let tracks = [
        element(
            0xae,
            &[
                element(0xd7, &[1]),
                element(0x83, &[1]),
                element(0x86, b"V_VP8"),
                element(0xe0, &dimensions),
            ]
            .concat(),
        ),
        element(
            0xae,
            &[
                element(0xd7, &[2]),
                element(0x83, &[2]),
                element(0x86, b"A_OPUS"),
            ]
            .concat(),
        ),
    ]
    .concat();
    let blocks = [
        element(0xe7, &[0]),
        element(0xa3, &[0x81, 0, 0, 0, 1]),
        element(0xa3, &[0x82, 0, 0, 0, 2]),
    ]
    .concat();
    let segment = [
        element(0x1549a966, &[]),
        element(0x1654ae6b, &tracks),
        element(0x1f43b675, &blocks),
    ]
    .concat();
    let movie = [
        element(0x1a45dfa3, &element(0x4282, b"webm")),
        element(0x18538067, &segment),
    ]
    .concat();
    assert!(webm::audio(&movie).is_err());

    let root = tempdir().unwrap();
    let out = tempdir().unwrap();
    let src = root.path().join("clip.webm");
    fs::write(&src, movie).unwrap();
    let mut spec = PackSpec::default();
    for (id, color) in [("a", 80), ("b", 90), ("copy", 80)] {
        let poster = root.path().join(format!("{id}.png"));
        RgbaImage::from_pixel(2, 2, Rgba([color, 1, 2, 255]))
            .save(&poster)
            .unwrap();
        spec.assets.insert(
            id.into(),
            Source::Video {
                src: src.clone(),
                poster: Some(poster),
            },
        );
    }
    spec.actions
        .insert("idle".into(), vec!["a".into(), "b".into(), "copy".into()]);
    let info = normalize(spec, "id".into(), out.path()).unwrap();
    assert_eq!(info.actions["idle"], [0, 1]);
    assert_eq!(info.assets.len(), 2);
    for id in [0, 1] {
        assert!(out.path().join(format!("movie-{id}.webm")).is_file());
        assert!(out.path().join(format!("sound-{id}.webm")).is_file());
        assert!(out.path().join(format!("poster-{id}.png")).is_file());
    }
}
