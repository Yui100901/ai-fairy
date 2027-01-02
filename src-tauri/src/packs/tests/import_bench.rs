//! Native import after the picker returns. No UI, IPC or user files.
use super::*;
use sha2::{Digest, Sha256};
use std::time::Instant;

// Columns, used cells, frames per second. Both multi-row grids have padding.
const SHEETS: [(u32, u32, f64); 3] = [(4, 7, 12.5), (3, 8, 20.0), (1, 1, 8.0)];

fn fixture(root: &Path, side: u32) -> Vec<Vec<u8>> {
    let mut assets = json!({});
    let mut expected = Vec::new();
    for (id, (cols, count, fps)) in SHEETS.into_iter().enumerate() {
        let pixel = |frame: u32, x: u32, y: u32| {
            if frame >= count {
                return Rgba([255, 0, 255, 255]);
            }
            let tag = if frame == 1 { 0 } else { frame as u8 };
            let alpha = [0, 1, 23, 24, 128, 255][((x + y) % 6) as usize];
            Rgba([id as u8 * 32 + tag, x as u8, y as u8, alpha])
        };
        let rows = count.div_ceil(cols);
        let grid = RgbaImage::from_fn(side * cols, side * rows, |x, y| {
            pixel(y / side * cols + x / side, x % side, y % side)
        });
        let name = format!("s{id}.png");
        grid.save(root.join(&name)).unwrap();
        assets[format!("s{id}")] = json!({
            "type":"spritesheet","src":name,"frameWidth":side,"frameHeight":side,
            "columns":cols,"rows":rows,"frameCount":count,"fps":fps
        });

        // Draw expected files directly in frame order, independently of
        // cropping and strip assembly. Include RGB under transparent pixels.
        let png = |start, n| {
            decode::png(&RgbaImage::from_fn(side * n, side, |x, y| {
                pixel(start + x / side, x % side, y)
            }))
            .unwrap()
        };
        expected.push(png(0, 1));
        for start in (0..count).step_by(6) {
            expected.push(png(start, 6.min(count - start)));
        }
    }
    let look = json!({"assets":assets,"actions":{"idle":["s0","s1","s2"],"happy":["s2","s0"]}});
    let doc =
        json!({"format":"ai-fairy","schemaVersion":3,"name":"合成图集","appearance":"look.json"});
    fs::write(root.join("look.json"), look.to_string()).unwrap();
    fs::write(root.join("manifest.json"), doc.to_string()).unwrap();
    expected
}

fn import(root: &Path, expected: &[Vec<u8>]) -> [u128; 2] {
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let manifest = root.join("manifest.json");
    let start = Instant::now();
    let preview = packs.stage(&manifest, Kind::Native).unwrap();
    let stage = start.elapsed().as_micros();
    let id = &preview.info.pack_id;
    let start = Instant::now();
    packs.finish(id, true).unwrap();
    let finish = start.elapsed().as_micros();
    drop(packs);

    let reopened = Packs::new(home.path().into());
    let info = reopened.installed(id).unwrap();
    assert_eq!(info.actions["idle"], [0, 1, 2]);
    assert_eq!(info.actions["happy"], [2, 0]);
    assert_eq!(info.files().unwrap().len(), expected.len());
    assert_eq!(
        info.bytes,
        expected.iter().map(|b| b.len() as u64).sum::<u64>()
    );
    assert_eq!(preview.preview, STANDARD.encode(&expected[0]));
    let plan = reopened.plan(id, "idle", false).unwrap();
    assert_eq!(plan.candidates.len(), SHEETS.len());
    let mut files = expected.iter();
    for (asset, (_, count, fps)) in plan.candidates.iter().zip(SHEETS) {
        assert_eq!(
            (asset.frame_count, asset.fps, asset.per_strip),
            (count, fps, 6)
        );
        let still = reopened.still(id, Some(asset.asset_id), false).unwrap();
        assert!(&still == files.next().unwrap(), "changed first frame");
        for index in 0..count.div_ceil(6) {
            let strip = reopened.strip(id, asset.asset_id, index, false).unwrap();
            assert_eq!(strip.frames, 6.min(count - index * 6));
            assert!(&strip.png == files.next().unwrap(), "changed strip");
        }
    }
    assert!(files.next().is_none());
    [stage, finish]
}

#[test]
fn synthetic_pack_import_roundtrip() {
    let source = tempdir().unwrap();
    let root = source.path();
    let expected = fixture(root, 13);
    import(root, &expected);

    // Change a non-preview source in place without changing its length.
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let id = packs
        .stage(&root.join("manifest.json"), Kind::Native)
        .unwrap()
        .info
        .pack_id;
    let pending = packs
        .pending
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .dir
        .path()
        .to_owned();
    let file = root.join("s1.png");
    let mut data = fs::read(&file).unwrap();
    data[0] ^= 1;
    fs::write(&file, &data).unwrap();
    assert!(packs
        .finish(&id, true)
        .unwrap_err()
        .contains("源文件已更改"));
    assert!(packs.list().unwrap().is_empty());
    assert_eq!(packs.strip(&id, 1, 1, true).unwrap().png, expected[5]);
    packs.finish(&id, false).unwrap();
    assert!(!pending.exists());
    assert_eq!(fs::read(file).unwrap(), data);
}

#[test]
#[ignore = "manual release timing of native pack preview and installation"]
fn synthetic_pack_import_timing() {
    let source = tempdir().unwrap();
    let root = source.path();
    let expected = fixture(root, 384);
    import(root, &expected); // warm-up
    let times = [(); 20].map(|_| import(root, &expected));
    let sources = ["manifest.json", "look.json", "s0.png", "s1.png", "s2.png"]
        .map(|name| fs::read(root.join(name)).unwrap());
    for (label, files) in [
        ("input", sources.as_slice()),
        ("output", expected.as_slice()),
    ] {
        let mut digest = Sha256::new();
        for file in files {
            digest.update((file.len() as u64).to_le_bytes());
            digest.update(file);
        }
        println!(
            "{label} files={} bytes={} sha256-base64={}",
            files.len(),
            files.iter().map(Vec::len).sum::<usize>(),
            STANDARD.encode(digest.finalize())
        );
    }
    for (index, phase) in ["stage", "finish"].into_iter().enumerate() {
        let mut samples = times.map(|pair| pair[index]);
        println!("{phase} us samples={samples:?}");
        samples.sort_unstable();
        println!(
            "{phase} us n=20 p50={} p95={} max={}",
            samples[9], samples[18], samples[19]
        );
    }
}

#[test]
#[ignore]
fn qa_large_pack() {
    let root = std::path::PathBuf::from(std::env::var("QA_ROOT").unwrap());
    let variant = root.file_name().unwrap().to_str().unwrap();
    let home = tempdir().unwrap();
    let packs = Packs::new(home.path().into());
    let manifest = root.join("manifest.json");
    let t = Instant::now();
    let preview = packs.stage(&manifest, Kind::Native).unwrap();
    let stage = t.elapsed().as_micros();
    let id = &preview.info.pack_id;
    let t = Instant::now();
    packs.finish(id, true).unwrap();
    let finish = t.elapsed().as_micros();
    drop(packs);
    let reopened = Packs::new(home.path().into());
    let info = reopened.installed(id).unwrap();
    assert_eq!(info.actions["idle"], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert_eq!(info.actions["happy"], [10, 1, 0]);
    let plan = reopened.plan(id, "idle", false).unwrap();
    assert_eq!(plan.candidates.len(), 11);
    let mut buf = Sha256::new();
    let mut bytes = 0u64;
    let mut files = 0usize;
    let mut frames = 0u32;
    let mut add = |data: &[u8]| {
        files += 1;
        bytes += data.len() as u64;
        buf.update((data.len() as u64).to_le_bytes());
        buf.update(data);
    };
    for (i, asset) in plan.candidates.iter().enumerate() {
        let count: u32 = if i == 10 {
            1
        } else if i == 9 {
            if variant == "A" {
                3
            } else {
                9
            }
        } else {
            14
        };
        assert_eq!(
            (asset.frame_count, asset.fps, asset.per_strip),
            (count, 12.0, 6)
        );
        frames += count;
        let still = reopened.still(id, Some(asset.asset_id), false).unwrap();
        if i == 0 {
            assert_eq!(preview.preview, STANDARD.encode(&still));
        }
        add(&still);
        for index in 0..count.div_ceil(6) {
            let strip = reopened.strip(id, asset.asset_id, index, false).unwrap();
            assert_eq!(strip.frames, 6.min(count - index * 6));
            add(&strip.png);
        }
    }
    assert_eq!(info.bytes, bytes);
    assert_eq!(info.files().unwrap().len(), files);
    use std::fmt::Write;
    let mut digest = String::with_capacity(64);
    for byte in buf.finalize() {
        write!(digest, "{byte:02x}").unwrap();
    }
    println!("QA {variant} {stage} {finish} {frames} {files} {bytes} {digest}");
}
