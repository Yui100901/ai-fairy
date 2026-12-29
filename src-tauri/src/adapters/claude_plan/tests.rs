use super::*;

const NOW: u64 = 1_800_000_000_000;
const PACKET: &[u8] = br#"{
    "session_id":"hidden-session","transcript_path":"hidden-path",
    "context_window":{"used_percentage":97},
    "rate_limits":{
        "five_hour":{"used_percentage":23.5,"resets_at":1800000060},
        "seven_day":{"used_percentage":0,"resets_at":1800000240},
        "spend_limit":{"used_percentage":107.1,"resets_at":1800000999,
                       "period":"hidden-period","spend_usd":55,"limit_usd":50}
    }
}"#;

#[test]
fn stores_only_observation_and_three_windows() {
    let dir = tempfile::tempdir().unwrap();
    let line = update(dir.path(), PACKET, NOW).unwrap();
    assert_eq!(line, "Claude remaining 5h 76.5% 7d 100.0% spend 0.0%");
    let path = cache_path(dir.path(), false).unwrap();
    let payload: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        payload,
        serde_json::json!({
            "observed_at": NOW,
            "windows": [
                {"remaining":76.5,"reset_at":NOW+60_000},
                {"remaining":100.0,"reset_at":NOW+240_000},
                {"remaining":0.0,"reset_at":NOW+999_000}
            ]
        })
    );
    assert_eq!(path.parent().unwrap().read_dir().unwrap().count(), 1);
    let (observed, rows) = load(dir.path(), NOW + 500).unwrap();
    assert_eq!(observed, NOW);
    assert_eq!(rows[0].remaining, Some(76.5));
    assert_eq!(rows[0].reset_at, Some(NOW + 60_000));
    assert_eq!(rows[1].remaining, Some(100.0));
    assert_eq!(rows[2].remaining, Some(0.0));
    assert_eq!(rows[2].unit, "percent");
}

#[test]
fn individual_resets_and_cache_expiry_are_independent() {
    let dir = tempfile::tempdir().unwrap();
    update(dir.path(), PACKET, NOW).unwrap();
    assert_eq!(load(dir.path(), NOW - 1), Err(Fault::Stale));
    let (_, rows) = load(dir.path(), NOW + 60_000).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].id, "claude/7d");
    let (_, rows) = load(dir.path(), NOW + LIFETIME_MS - 1).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "claude/spend");
    assert_eq!(load(dir.path(), NOW + LIFETIME_MS), Err(Fault::Stale));
}

#[test]
fn updates_replace_all_windows_and_reject_out_of_range_data() {
    let dir = tempfile::tempdir().unwrap();
    update(dir.path(), PACKET, NOW).unwrap();
    let next: &[u8] = br#"{"rate_limits":{
        "five_hour":{"used_percentage":100},
        "seven_day":{"used_percentage":101},
        "spend_limit":{"used_percentage":-1}
    }}"#;
    update(dir.path(), next, NOW + 1).unwrap();
    let (observed, rows) = load(dir.path(), NOW + 2).unwrap();
    assert_eq!(observed, NOW + 1);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "claude/5h");
    assert_eq!(rows[0].remaining, Some(0.0));
    assert_eq!(rows[0].reset_at, None);
}

#[test]
fn missing_invalid_or_oversized_packets_clear_prior_data() {
    let dir = tempfile::tempdir().unwrap();
    let large = " ".repeat(MAX_INPUT as usize + 1);
    for packet in [
        r#"{"context_window":{"used_percentage":30}}"#,
        r#"{"rate_limits":null}"#,
        r#"{"rate_limits":{"seven_day":{"used_percentage":"5"}}}"#,
        r#"{"rate_limits":{"five_hour":{"used_percentage":60,"resets_at":1800000000}}}"#,
        r#"{"rate_limits":{"five_hour":{"used_percentage":60,"resets_at":1800000000000}}}"#,
        r#"{"rate_limits":{"other":{"used_percentage":50}}}"#,
        "{",
        "",
        &large,
    ] {
        update(dir.path(), PACKET, NOW).unwrap();
        assert!(update(dir.path(), packet.as_bytes(), NOW + 1).is_err());
        assert_eq!(load(dir.path(), NOW + 2), Err(Fault::Missing));
    }
}

#[test]
fn disk_format_and_size_are_checked_again_when_reading() {
    let dir = tempfile::tempdir().unwrap();
    update(dir.path(), PACKET, NOW).unwrap();
    let path = cache_path(dir.path(), false).unwrap();
    fs::write(&path, vec![b' '; MAX_CACHE as usize + 1]).unwrap();
    assert_eq!(load(dir.path(), NOW), Err(Fault::Invalid));
    fs::write(&path, br#"{"observed_at":1800000000000,"windows":[null,null,{"remaining":120.0,"reset_at":null}]}"#).unwrap();
    assert_eq!(load(dir.path(), NOW), Err(Fault::Invalid));
}

#[cfg(unix)]
#[test]
fn redirected_paths_are_never_used_for_storage_or_cleanup() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    symlink(other.path(), dir.path().join(".ai-fairy")).unwrap();
    assert_eq!(update(dir.path(), PACKET, NOW), Err(Fault::Restricted));
    assert_eq!(load(dir.path(), NOW), Err(Fault::Restricted));
    assert_eq!(other.path().read_dir().unwrap().count(), 0);

    let valid = tempfile::tempdir().unwrap();
    let cache = cache_path(valid.path(), true).unwrap();
    let target = other.path().join("other");
    fs::write(&target, "unchanged").unwrap();
    symlink(&target, &cache).unwrap();
    assert_eq!(update(valid.path(), PACKET, NOW), Err(Fault::Restricted));
    assert!(update(valid.path(), &b"{}"[..], NOW).is_err());
    assert!(cache.is_symlink());
    assert_eq!(fs::read_to_string(target).unwrap(), "unchanged");
}
