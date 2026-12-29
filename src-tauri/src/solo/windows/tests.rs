use super::*;
use std::io::Cursor;
use tempfile::tempdir;

fn sample() -> Bundle {
    let mut manifest =
        super::super::read(include_bytes!("../../../../docs/solo.sample.json")).unwrap();
    manifest.program = "测试 小白".into();
    Bundle::new(manifest).unwrap()
}

#[test]
fn rejects_reserved_names_wrong_architectures_dlls_and_certificates() {
    for invalid in [
        "CON",
        "aux.txt",
        "lpt1",
        "COM¹.txt",
        "NUL .exe",
        ".hidden",
        "a.",
        "../admin",
        "a\\b",
        "x:y",
    ] {
        assert!(filename(invalid).is_err(), "{invalid}");
    }
    assert_eq!(filename("测试 小白").unwrap(), "测试 小白.exe");
    let mut data = [0u8; 320];
    data[..2].copy_from_slice(b"MZ");
    data[60] = 64;
    data[64..68].copy_from_slice(b"PE\0\0");
    for (offset, value) in [
        (4, 0x8664u16),
        (6, 1),
        (20, 240),
        (22, 2),
        (24, 0x20b),
        (92, 2),
    ] {
        data[64 + offset..66 + offset].copy_from_slice(&value.to_le_bytes());
    }
    check_image(&mut Cursor::new(data)).unwrap();
    for (offset, value) in [
        (4, 0xaa64u16),
        (22, 0x2002),
        (24, 0x10b),
        (92, 3),
        (168, 512),
        (172, 64),
    ] {
        let mut bad = data;
        bad[64 + offset..66 + offset].copy_from_slice(&value.to_le_bytes());
        assert!(check_image(&mut Cursor::new(bad)).is_err());
    }
}

#[test]
fn checks_space_and_conflicts_before_staging_and_validates_icon_dimensions() {
    let mut bundle = sample();
    let d = tempdir().unwrap();
    let dir = d.path();
    assert!(room(dir, 1, 1024, &bundle).is_err());
    let target = room(dir, 10_000_000, 1024, &bundle).unwrap();
    let file = File::create(&target).unwrap();
    assert_eq!(room(dir, 10_000_000, 1024, &bundle).err(), Some(EXISTS));
    assert_eq!(file.metadata().unwrap().len(), 0);
    bundle.append("icon.png", b"invalid image").unwrap();
    assert!(Identity::for_bundle(&bundle).is_err());
}

#[test]
fn resource_round_trip_uses_a_temporary_copy_without_executing_it() {
    let d = tempdir().unwrap();
    let path = d.path().join("测试 小白.tmp");
    fs::copy(std::env::current_exe().unwrap(), &path).unwrap();
    let fixture = sample();
    let id = Identity::for_bundle(&fixture).unwrap();
    id.apply(&path).unwrap();
    id.verify(&path).unwrap();
    if archive::architecture() == "x64" {
        archive::append(&path, &fixture, &|| false).unwrap();
        id.verify(&path).unwrap();
        let copy = archive::open(&path, &|| false).unwrap();
        assert_eq!(copy.manifest, fixture.manifest);
    }
}

#[cfg(feature = "embed-solo")]
#[test]
fn no_partial_files_on_cancellation_or_late_conflicts() {
    use std::cell::Cell;
    let dir = tempdir().unwrap();
    let bundle = sample();
    let template = bundled();
    for when in [1, 4, template.bytes.len().div_ceil(64 * 1024) + 2] {
        let count = Cell::new(0);
        let result = template.export_windows(dir.path(), &bundle, &|| {
            count.set(count.get() + 1);
            count.get() >= when
        });
        assert_eq!(result.err(), Some(CANCELLED));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    let first = template
        .export_windows(dir.path(), &bundle, &|| false)
        .unwrap();
    assert!(!first.signed);
    let path = dir.path().join(first.name);
    let lock = File::open(&path).unwrap();
    assert_eq!(
        template
            .export_windows(dir.path(), &bundle, &|| false)
            .err(),
        Some(EXISTS)
    );
    assert_eq!(lock.metadata().unwrap().len(), first.bytes);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}
