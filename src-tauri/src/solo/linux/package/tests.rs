use super::*;
use crate::solo::{digest, read};
use std::{cell::Cell, fs, os::unix::fs::symlink};

fn sample() -> Bundle {
    let mut sample: serde_json::Value =
        serde_json::from_slice(include_bytes!("../../../../../docs/solo.sample.json")).unwrap();
    sample["runtime"]["os"] = "linux".into();
    Bundle::new(read(sample.to_string().as_bytes()).unwrap()).unwrap()
}

// The full host is exercised by the independent CI extractor. A tiny
// non-runnable ELF makes repeated cancellation and collision tests cheap.
fn fixture() -> Template {
    let mut elf = [0u8; 64];
    elf[..7].copy_from_slice(b"\x7fELF\x02\x01\x01");
    elf[16] = 3;
    elf[18] = 62;
    elf[24] = 1;
    elf[40] = 64;
    let mut runtime = elf;
    runtime[8..11].copy_from_slice(b"AI\x02");
    let mut bytes = b"FAIRY-LNX-X64-01".to_vec();
    for n in [64_u32, 1, 1] {
        bytes.extend(n.to_le_bytes());
    }
    bytes.extend(runtime);
    bytes.extend(b"ab");
    bytes.extend(elf);
    Template {
        sha256: digest(&bytes).leak(),
        bytes: bytes.leak(),
        system: "linux",
        arch: "x64",
        build: BUILD,
    }
}

#[test]
fn rejects_truncation_wrong_image_offset_wrong_arch_and_bad_digest() {
    let mut template = fixture();
    assert!(parts(template.bytes).is_ok());
    for len in 0..template.bytes.len() {
        assert!(parts(&template.bytes[..len]).is_err());
    }
    for i in [0, 16, 20, 24, 28 + 8, 28 + 18, 28 + 40, 28 + 66 + 18] {
        let mut corrupt = template.bytes.to_vec();
        corrupt[i] ^= 1;
        assert!(parts(&corrupt).is_err(), "accepted offset {i}");
    }
    template.sha256 = "incorrect";
    let dir = tempfile::tempdir().unwrap();
    assert!(export(&template, dir.path(), &sample(), &|| false, &|_| {}).is_err());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn emits_one_executable_no_overwrite_no_staging_files() {
    let template = fixture();
    let dir = tempfile::tempdir().unwrap();
    let bundle = sample();
    let write = || export(&template, dir.path(), &bundle, &|| false, &|_| {});
    let result = write().unwrap();
    assert_eq!(result.name, "测试小白.AppImage");
    assert!(!result.signed && result.signature.is_none());
    let path = dir.path().join(&result.name);
    assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o755);
    assert_eq!(path.metadata().unwrap().len(), result.bytes);
    assert_eq!(write().unwrap_err(), EXISTS);
    fs::remove_file(&path).unwrap();
    symlink("nonexistent", &path).unwrap();
    assert_eq!(write().unwrap_err(), EXISTS);
    assert!(path.is_symlink());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

#[test]
fn cancellation_at_either_phase_and_malformed_icons_never_publish() {
    let dir = tempfile::tempdir().unwrap();
    let template = fixture();
    let mut bundle = sample();
    for stage in ["writing", "checking"] {
        let stopped = Cell::new(false);
        let result = export(
            &template,
            dir.path(),
            &bundle,
            &|| stopped.get(),
            &|phase| stopped.set(phase == stage),
        );
        assert_eq!(result.unwrap_err(), CANCELLED);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
    bundle.append("icon.png", b"not png").unwrap();
    assert_eq!(
        export(&template, dir.path(), &bundle, &|| false, &|_| {}).unwrap_err(),
        ICON
    );
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}
