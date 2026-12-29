use super::*;
use std::fs;
use tempfile::tempdir;

pub(crate) fn fixture() -> Bundle {
    let mut manifest = read(include_bytes!("../../../../docs/solo.sample.json")).unwrap();
    manifest.runtime.os = std::env::consts::OS.into();
    manifest.runtime.arch = architecture().into();
    Bundle::new(manifest).unwrap()
}

#[test]
fn resource_round_trip_refuses_overwrite_and_cleans_up_cancellation() {
    let d = tempdir().unwrap();
    let path = d.path().join("形象.fairy");
    let mut bundle = fixture();
    bundle.append("behavior.json", br#"{"events":{}}"#).unwrap();
    let checks = std::cell::Cell::new(0);
    let cancelled = || {
        checks.set(checks.get() + 1);
        checks.get() > 2
    };
    assert_eq!(save_resource(&path, &bundle, &cancelled), Err(CANCELLED));
    assert_eq!(fs::read_dir(d.path()).unwrap().count(), 0);
    save_resource(&path, &bundle, &|| false).unwrap();
    assert!(save_resource(&path, &fixture(), &|| false).is_err());
    let loaded = open_resource(&path, &|| false).unwrap();
    assert_eq!(loaded.manifest, bundle.manifest);
    assert_eq!(loaded.payload, bundle.payload);
    assert_eq!(fs::read_dir(d.path()).unwrap().count(), 1);
    assert_eq!(open_resource(&path, &|| true).err(), Some(CANCELLED));
    let extended = d.path().join("extended");
    fs::write(&extended, b"FAIRY-SOLO-DATA1extra").unwrap();
    append(&extended, &bundle, &|| false).unwrap();
    assert!(open(&extended, &|| false).is_ok());
    assert!(open_resource(&extended, &|| false).is_err());
    #[cfg(unix)]
    {
        let link = d.path().join("alias");
        std::os::unix::fs::symlink(path, &link).unwrap();
        assert!(open_resource(&link, &|| false).is_err());
    }
}

#[test]
fn read_back_is_self_contained_detects_tampering_and_ignores_neighbor_files() {
    let d = tempdir().unwrap();
    let path = d.path().join("测试 小白.exe");
    let mut fixture = fixture();
    fixture
        .append("behavior.json", br#"{"events":{}}"#)
        .unwrap();
    fs::write(&path, b"stand-in runtime").unwrap();
    append(&path, &fixture, &|| false).unwrap();
    fs::write(d.path().join("manifest.json"), b"ignored").unwrap();
    let check = open(&path, &|| false).unwrap();
    assert!(open_resource(&path, &|| false).is_err());
    assert_eq!(check.manifest, fixture.manifest);
    assert_eq!(check.payload, fixture.payload);
    assert_eq!(open(&path, &|| true).err(), Some(CANCELLED));
    let original = fs::read(&path).unwrap();
    for at in [0, 20, original.len() - TRAILER - 1, original.len() - 8] {
        let mut edited = original.clone();
        edited[at] ^= 1;
        fs::write(&path, &edited).unwrap();
        assert!(open(&path, &|| false).is_err());
        fs::write(&path, &original[..at]).unwrap();
        assert!(open(&path, &|| false).is_err());
    }
    let mut oversized = original.clone();
    let start = original.len() - TRAILER + 16;
    oversized[start..start + 8].fill(255);
    fs::write(&path, oversized).unwrap();
    assert!(open(&path, &|| false).is_err());
    fs::write(&path, [original, b"extra".to_vec()].concat()).unwrap();
    assert!(open(&path, &|| false).is_err());
}

#[test]
fn template_identity_build_architecture_and_required_capabilities_must_match() {
    let mut manifest = fixture().manifest;
    let mut t = Template {
        bytes: b"trusted",
        sha256: "invalid",
        system: std::env::consts::OS,
        arch: architecture(),
        build: BUILD,
    };
    assert!(t.check(&manifest).is_err());
    t.sha256 = Box::leak(digest(t.bytes).into_boxed_str());
    t.check(&manifest).unwrap();
    t.arch = "other";
    assert!(t.check(&manifest).is_err());
    t.arch = architecture();
    t.build += 1;
    assert!(t.check(&manifest).is_err());
    t.build = BUILD;
    manifest.runtime.build += 1;
    assert!(t.check(&manifest).is_err());
    manifest.runtime.build = BUILD;
    manifest.required.push("chat".into());
    t.check(&manifest).unwrap();
    manifest.required.push("unknownFeature".into());
    assert!(t.check(&manifest).is_err());
}
