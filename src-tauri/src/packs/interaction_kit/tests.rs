use super::*;
use crate::packs::Kind;
use image::{Rgba, RgbaImage};
use serde_json::{json, Value};
use std::{fs, io::Cursor, path::Path};
use zip::{Entry, BLOCK};

fn plan() -> Vec<String> {
    Plan {
        version: 1,
        entries: vec![
            Entry::Appearance,
            Entry::Art {
                key: "edge-peek-left".into(),
            },
            Entry::Art {
                key: "edge-peek-right".into(),
            },
            Entry::Art { key: "idle".into() },
            Entry::Art {
                key: "land-soft".into(),
            },
            Entry::Bindings,
            Entry::Manifest,
        ],
    }
    .names()
    .unwrap()
}

fn feed(job: &Job) {
    let docs: Value = serde_json::from_str(include_str!(
        "../../../../src/studio/interactions/example.fixture.json"
    ))
    .unwrap();
    for (index, name) in plan().iter().enumerate() {
        let data = if name.ends_with(".png") {
            let (w, h) = if name.ends_with("land-soft.png") {
                (896, 256)
            } else {
                (128, 128)
            };
            let image = RgbaImage::from_fn(w, h, |x, y| {
                if y % 128 == 0 {
                    Rgba([0; 4])
                } else {
                    let v = (x + y * w).wrapping_mul(2654435761u32);
                    Rgba([(v >> 24) as u8, (v >> 11) as u8, v as u8, 255])
                }
            });
            let mut buffer = Cursor::new(Vec::new());
            image
                .write_to(&mut buffer, image::ImageFormat::Png)
                .unwrap();
            let bytes = buffer.into_inner();
            if w == 896 {
                assert!(bytes.len() > BLOCK);
            }
            bytes
        } else {
            serde_json::to_vec(&docs[name]).unwrap()
        };
        for (n, chunk) in data.chunks(BLOCK).enumerate() {
            let mut packet = format!("AFK1{}", job.id).into_bytes();
            for field in [index, n * BLOCK, data.len()] {
                packet.extend_from_slice(&(field as u32).to_le_bytes());
            }
            packet.extend_from_slice(chunk);
            job.chunk(&packet).unwrap();
        }
    }
}

// Independent reader of the public ZIP records. The only extracted paths are
// fixed test expectations, never values supplied by the document.
fn unpack(zip: &[u8], dir: &Path) {
    let number = |p| u32::from_le_bytes(zip[p..p + 4].try_into().unwrap()) as usize;
    let end = zip.len() - 22;
    assert_eq!(number(end), 0x06054b50);
    let mut central = number(end + 16);
    assert_eq!(central + number(end + 12), end);
    fs::create_dir(dir.join("art")).unwrap();
    for name in plan() {
        assert_eq!(number(central), 0x02014b50);
        let local = number(central + 42);
        assert_eq!(number(local), 0x04034b50);
        assert_eq!(&zip[local + 6..local + 10], &[0, 8, 0, 0]);
        let start = local + 30 + name.len();
        assert_eq!(&zip[local + 30..start], name.as_bytes());
        let data = &zip[start..start + number(local + 18)];
        let mut crc = flate2::Crc::new();
        crc.update(data);
        assert_eq!(number(central + 16), crc.sum() as usize);
        assert_eq!(number(local + 14), number(central + 16));
        fs::write(dir.join(&name), data).unwrap();
        central += 46 + name.len();
    }
    assert_eq!(central, end);
}

#[test]
fn streams_transparent_example_with_bindings_and_hotspots_back_through_native_import() {
    let dir = tempfile::tempdir().unwrap();
    let packs = Packs::new(dir.path().to_owned());
    let jobs = Jobs::default();
    let job = jobs.start().unwrap();
    job.open(&packs, dir.path().join("芽芽"), plan()).unwrap();
    feed(&job);
    job.save(&packs).unwrap();
    jobs.release(Some(&job.id));
    let zip = fs::read(dir.path().join("芽芽.zip")).unwrap();
    let expanded = tempfile::tempdir().unwrap();
    unpack(&zip, expanded.path());
    let source = image::open(expanded.path().join("art/idle.png"))
        .unwrap()
        .to_rgba8();
    assert_eq!(source.get_pixel(0, 0)[3], 0);
    let preview = packs.stage(expanded.path(), Kind::Folder).unwrap();
    let id = preview.info.pack_id;
    assert_eq!(preview.info.display_name, "芽芽");
    assert_eq!(preview.info.hotspots[0].id, "leaf");
    packs.finish(&id, true).unwrap();
    let plan = json!(packs
        .atomic_plan(&id, "interaction:land-hard", false, None, Some("builtin"))
        .unwrap());
    assert_eq!(plan["candidates"][0]["cut"]["firstFrame"], 6);
    assert_eq!(plan["candidates"][0]["cut"]["lastFrame"], 13);
}

#[test]
fn owns_one_task_and_one_chunk_and_drops_stale_writes_on_close_and_exit() {
    let dir = tempfile::tempdir().unwrap();
    let packs = Packs::new(dir.path().to_owned());
    let jobs = Jobs::default();
    assert!(main_only("pet").is_err());
    let job = jobs.start().unwrap();
    assert!(jobs.start().is_err());
    job.open(&packs, dir.path().join("x.zip"), plan()).unwrap();
    assert!(jobs.acquire("wrong").is_err());
    jobs.acquire(&job.id).unwrap();
    assert!(jobs.acquire(&job.id).is_err());
    jobs.close();
    assert!(job.save(&packs).is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    let next = jobs.start().unwrap();
    jobs.release(Some(&job.id));
    assert!(next.live());
    next.open(&packs, dir.path().join("new.zip"), plan())
        .unwrap();
    jobs.shutdown();
    assert!(!next.live());
    assert!(jobs.start().is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn protects_new_and_existing_destinations_and_separate_recipe_exports() {
    let dir = tempfile::tempdir().unwrap();
    let packs = Packs::new(dir.path().to_owned());
    fs::create_dir_all(&packs.dir).unwrap();
    assert!(destination(&packs, packs.dir.join("bad.zip")).is_err());
    assert!(destination(&packs, dir.path().join("bad.txt")).is_err());
    let path = dir.path().join("taken.zip");
    let jobs = Jobs::default();
    let job = jobs.start().unwrap();
    job.open(&packs, path.clone(), plan()).unwrap();
    feed(&job);
    fs::write(&path, b"original").unwrap();
    assert!(job.save(&packs).is_err());
    assert!(destination(&packs, path.clone()).is_err());
    assert_eq!(fs::read(&path).unwrap(), b"original");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    let recipe = dir.path().join("recipe.json");
    save_as(&packs, recipe.clone(), b"original", "json").unwrap();
    assert!(save_as(&packs, recipe.clone(), b"new", "json").is_err());
    assert_eq!(fs::read(recipe).unwrap(), b"original");
    assert!(public_recipe(&json!({"private":1})).is_err());
}

#[test]
fn oversize_only_revokes_its_own_upload_and_cleans_the_temporary_file() {
    let dir = tempfile::tempdir().unwrap();
    let packs = Packs::new(dir.path().to_owned());
    let jobs = Jobs::default();
    let job = jobs.start().unwrap();
    job.open(&packs, dir.path().join("x.zip"), plan()).unwrap();
    let mut bytes = vec![0; zip::HEADER + BLOCK + 1];
    bytes[..4].copy_from_slice(b"AFK1");
    assert!(jobs.acquire_packet(&bytes).is_err());
    assert!(job.live());
    bytes[4..36].copy_from_slice(job.id.as_bytes());
    assert!(jobs.acquire_packet(&bytes).is_err());
    assert!(!job.live());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}
