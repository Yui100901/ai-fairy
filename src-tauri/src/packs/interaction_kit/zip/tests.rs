use super::*;
use serde_json::json;

#[test]
fn plans_and_framing_reject_duplicates_traversal_wrong_order_and_sizes() {
    let plan = |n| {
        let mut entries = vec![Entry::Appearance, Entry::Art { key: "idle".into() }];
        entries.extend((0..n - 3).map(|i| Entry::Diagram {
            key: format!("image-{i:04}"),
        }));
        entries.push(Entry::Manifest);
        Plan {
            version: 1,
            entries,
        }
    };
    assert_eq!(plan(1024).names().unwrap().len(), 1024);
    assert!(plan(1025).names().is_err());
    let mut old = plan(3);
    old.version = 2;
    assert!(old.names().is_err());
    let mut wrong = plan(3);
    wrong.entries.swap(0, 1);
    assert!(wrong.names().is_err());
    let mut duplicate = plan(3);
    duplicate.entries.push(Entry::Manifest);
    assert!(duplicate.names().is_err());
    for key in [
        "../home", "a/b", "a\\b", "c:", "aux", "com1", "idle.png", "",
    ] {
        assert!(Entry::Art { key: key.into() }.name().is_err());
    }
    assert!(
        serde_json::from_value::<Entry>(json!({"kind":"art", "key":"idle", "path":"/tmp/x"}))
            .is_err()
    );
    let mut bytes = vec![0; HEADER + BLOCK + 1];
    bytes[..4].copy_from_slice(b"AFK1");
    assert!(Packet::parse(&bytes).is_err());
    assert!(Packet::parse(&bytes[..HEADER]).is_err());
    assert!(Packet::parse(&bytes[..HEADER + BLOCK]).is_ok());
}

#[test]
fn local_directory_and_combined_limits_include_every_header_and_the_end_record() {
    for extra in [0, 1] {
        let mut full = Totals {
            local: STORAGE - 32 + extra,
            central: 0,
        };
        assert_eq!(full.add("a", 1).is_ok(), extra == 0);
        let mut directory = Totals {
            local: 0,
            central: DIRECTORY - 47 + extra,
        };
        assert_eq!(directory.add("a", 1).is_ok(), extra == 0);
        let mut both = Totals {
            local: STORAGE - 32,
            central: DIRECTORY - 47 - 22 + extra,
        };
        assert_eq!(both.add("a", 1).is_ok(), extra == 0);
    }
}

#[test]
fn refuses_out_of_order_truncated_or_corrupt_entries_and_handles_disk_failure() {
    let dir = tempfile::tempdir().unwrap();
    let packet = |offset, size, data| Packet {
        id: "",
        index: 0,
        offset,
        size,
        data,
    };
    let mut archive = Archive::new(dir.path().join("x.zip"), vec!["art/idle.png".into()]).unwrap();
    assert!(archive.write(packet(0, 5, b"four"), &|| true).is_err());
    assert!(archive
        .write(packet(0, MAX_SOURCE as u32 + 1, &[1; BLOCK]), &|| true)
        .is_err());
    assert!(archive.write(packet(0, 3, b"bad"), &|| true).is_err());
    assert!(archive.finish(&|| true).is_err());
    drop(archive);
    let mut archive = Archive::new(dir.path().join("x.zip"), vec!["README.md".into()]).unwrap();
    archive
        .write(packet(0, BLOCK as u32 + 1, &[1; BLOCK]), &|| true)
        .unwrap();
    assert!(archive
        .write(packet(0, BLOCK as u32 + 1, &[1; BLOCK]), &|| true)
        .is_err());
    assert!(archive
        .write(packet(BLOCK as u32, BLOCK as u32 + 2, b"ab"), &|| true)
        .is_err());
    let read_only = std::fs::File::open(archive.file.path()).unwrap();
    *archive.file.as_file_mut() = read_only;
    assert_eq!(
        archive
            .write(packet(BLOCK as u32, BLOCK as u32 + 1, b"a"), &|| true)
            .unwrap_err(),
        WRITE_FAILED
    );
    drop(archive);
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}
