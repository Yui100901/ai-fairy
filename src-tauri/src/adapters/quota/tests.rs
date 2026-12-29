use super::*;
use serde_json::{from_value, json, to_value};

#[test]
fn every_registered_source_round_trips_as_one_string_and_one_snapshot() {
    let ids = [
        "codex",
        "antigravity",
        "dsh",
        "claude",
        "qwen",
        "glm",
        "zai",
    ];
    assert_eq!(to_value(QuotaAdapter::ALL).unwrap(), json!(ids));
    for (id, provider) in ids.into_iter().zip(QuotaAdapter::ALL) {
        assert_eq!(from_value::<QuotaAdapter>(json!(id)).unwrap(), provider);
        let snapshot = to_value(Snapshot::new(provider, None, Vec::new())).unwrap();
        assert_eq!(snapshot["runtime"], id);
        assert_eq!(snapshot["accountRef"], serde_json::Value::Null);
        assert!(snapshot["observedAt"].is_u64());
        assert_eq!(snapshot["items"], json!([]));
        assert_eq!(
            from_value::<Runtime>(json!(id)).is_ok(),
            matches!(provider, QuotaAdapter::Runtime(_))
        );
    }
}

#[test]
fn rejects_unknown_names_custom_paths_and_payloads() {
    for id in [
        "",
        "grok",
        "../bl",
        "glm?key",
        "https://test.invalid",
        "QWEN",
    ] {
        assert!(from_value::<QuotaAdapter>(json!(id)).is_err());
    }
    for value in [
        json!({"glm":null}),
        json!({"runtime":"codex"}),
        json!(null),
        json!(1),
        json!(["dsh"]),
    ] {
        assert!(from_value::<QuotaAdapter>(value).is_err());
    }
}

#[test]
fn locks_are_per_provider_and_shared_with_the_matching_runtime() {
    for (i, provider) in QuotaAdapter::ALL.into_iter().enumerate() {
        let gate = provider.gate();
        if let QuotaAdapter::Runtime(runtime) = provider {
            assert!(std::ptr::eq(gate, locations::gate(runtime)));
        }
        for other in &QuotaAdapter::ALL[i + 1..] {
            assert!(!std::ptr::eq(gate, other.gate()));
        }
    }
}
