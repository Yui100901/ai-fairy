//! Small synthetic artifacts exercise the production extraction path in CI.
use super::*;
use flate2::{write::DeflateEncoder, Compression};
use tempfile::{tempdir, TempDir};

fn digest(data: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut hex = String::new();
    for byte in Sha256::digest(data) {
        write!(hex, "{byte:02x}").unwrap();
    }
    hex
}

fn fixture() -> (TempDir, [Download; 2], Platform) {
    let dir = tempdir().unwrap();
    let download = |name: &str, data: &[u8]| {
        fs::write(dir.path().join(name), data).unwrap();
        Download {
            name: name.to_owned(),
            bytes: data.len() as u64,
            sha256: digest(data),
            url: String::new(),
        }
    };
    let mut wheel = b"ignore untrusted names/../".to_vec();
    let libraries = ["runtime", "engine"].map(|name| {
        let offset = wheel.len();
        let mut encoder = DeflateEncoder::new(&mut wheel, Compression::fast());
        encoder.write_all(name.as_bytes()).unwrap();
        encoder.finish().unwrap();
        Library {
            name: name.to_owned(),
            bytes: name.len() as u64,
            sha256: digest(name.as_bytes()),
            deflate_offset: offset,
            compressed_bytes: wheel.len() - offset,
        }
    });
    let platform = Platform {
        wheel: download("test.whl", &wheel),
        libraries,
    };
    let models = [download("model", b"abc"), download("tokens", b"def")];
    (dir, models, platform)
}

#[test]
fn pins_are_consistent_for_each_platform() {
    let manifest: Manifest = serde_json::from_str(include_str!("../manifest.json")).unwrap();
    for platform in manifest.platforms.values() {
        let wheel = &platform.wheel;
        assert!(wheel.url.starts_with("https://files.pythonhosted.org/"));
        for file in manifest.model_files.iter().chain([wheel]) {
            assert!(file.url.ends_with(&file.name));
            assert!(!file.name.contains(['/', '\\']));
            assert_eq!(file.sha256.len(), 64);
            assert!(file.bytes > 0);
        }
        for lib in &platform.libraries {
            assert!(lib.deflate_offset + lib.compressed_bytes <= wheel.bytes as usize);
            assert_eq!(lib.sha256.len(), 64);
            assert!(!lib.name.contains(['/', '\\']));
        }
    }
    if let Some(info) = info() {
        assert_eq!(info.downloads.len(), 3);
        let json = serde_json::to_value(&info).unwrap();
        assert_eq!(json["diskBytes"], info.disk_bytes);
        assert!(json["modelSource"]
            .as_str()
            .unwrap()
            .starts_with("https://huggingface.co/"));
    }
}

#[test]
fn install_only_the_four_expected_files_reject_replacement_or_tampering() {
    let (dir, models, platform) = fixture();
    let destination = tempdir().unwrap();
    let root = destination.path();
    stage(dir.path(), root, &models, &platform).unwrap();
    assert_eq!(fs::read(root.join("engine")).unwrap(), b"engine");
    assert_eq!(root.read_dir().unwrap().count(), 4);
    assert_eq!(
        stage(dir.path(), root, &models, &platform),
        Err(Fault::Invalid)
    );
    fs::write(root.join("unrelated"), "extra").unwrap();
    assert_eq!(verify_files(root, &models, &platform), Err(Fault::Invalid));
    fs::remove_file(root.join("unrelated")).unwrap();
    fs::write(root.join("engine"), b"broken").unwrap();
    assert_eq!(verify_files(root, &models, &platform), Err(Fault::Invalid));
}

#[test]
fn reject_corrupt_download_before_extracting_any_member() {
    let (dir, models, platform) = fixture();
    let destination = tempdir().unwrap();
    let root = destination.path();
    fs::write(
        dir.path().join("test.whl"),
        vec![0; platform.wheel.bytes as usize],
    )
    .unwrap();
    assert_eq!(
        stage(dir.path(), root, &models, &platform),
        Err(Fault::Invalid)
    );
    assert_eq!(root.read_dir().unwrap().count(), 0);
}

#[test]
fn invalid_ranges_and_excess_output_are_rejected() {
    let (dir, models, mut platform) = fixture();
    let destination = tempdir().unwrap();
    let root = destination.path();
    platform.libraries[0].compressed_bytes = usize::MAX;
    assert_eq!(
        stage(dir.path(), root, &models, &platform),
        Err(Fault::Invalid)
    );
    let (dir, models, mut platform) = fixture();
    platform.libraries[0].bytes = 2;
    assert_eq!(
        stage(dir.path(), root, &models, &platform),
        Err(Fault::Invalid)
    );
    assert!(root.join("runtime").metadata().unwrap().len() <= 2);
}

#[cfg(unix)]
#[test]
fn reject_symbolic_links_even_with_expected_digest() {
    let (dir, models, platform) = fixture();
    let destination = tempdir().unwrap();
    let root = destination.path();
    stage(dir.path(), root, &models, &platform).unwrap();
    fs::remove_file(root.join("model")).unwrap();
    std::os::unix::fs::symlink(dir.path().join("model"), root.join("model")).unwrap();
    assert_eq!(
        verify_files(root, &models, &platform),
        Err(Fault::Restricted)
    );
}
