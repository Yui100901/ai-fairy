use super::*;
use serde_json::Value;

const SAMPLE: &str = include_str!("../../../docs/solo.sample.json");
const CASES: &str = include_str!("../../../docs/solo.cases.json");

fn merge(base: &mut Value, patch: &Value) {
    if let Some(fields) = patch.as_object() {
        for (key, value) in fields {
            merge(&mut base[key], value)
        }
    } else {
        *base = patch.clone()
    }
}

#[test]
fn shared_examples_and_read_back() {
    let fixtures: Vec<Value> = serde_json::from_str(CASES).unwrap();
    for case in fixtures {
        let mut value: Value = serde_json::from_str(SAMPLE).unwrap();
        merge(&mut value, &case["patch"]);
        let result = read(&serde_json::to_vec(&value).unwrap());
        if let Some(code) = case["error"].as_str() {
            let error = result.unwrap_err();
            assert_eq!(error.code, code, "{}", case["name"]);
            assert!(error.path.starts_with('$'));
            continue;
        }
        let m = result.unwrap();
        assert_eq!(read(&serde_json::to_vec(&m).unwrap()).unwrap(), m);
        let mut bytes = b"abc".repeat(m.files.len());
        m.verify(&bytes).unwrap();
        if !bytes.is_empty() {
            bytes[0] = 0;
            assert_eq!(m.verify(&bytes).unwrap_err().code, "digest");
            assert_eq!(m.verify(&bytes[1..]).unwrap_err().code, "bounds");
        }
    }
}

#[test]
fn duplicate_key_escaped_in_nested_object_is_not_a_second_choice() {
    let json = SAMPLE.replace(r#""name": "小白""#, r#""name": "a", "na\u006de":"b""#);
    assert_eq!(read(json.as_bytes()).unwrap_err().code, "duplicate");
}

#[test]
fn no_implicit_grants_and_stale_confirmation() {
    let mut m = read(SAMPLE.as_bytes()).unwrap();
    m.preset = "full".into();
    m.optional.extend(["memory".into(), "work".into()]);
    assert_eq!(
        m.effective(FEATURES, &["memory"]).unwrap(),
        ["play", "audio", "memory"]
    );
    assert!(m.effective(&[], FEATURES).is_err());
    let p = m.preflight("r1".into(), &["play", "audio"]).unwrap();
    let mut a = Approval {
        source_revision: "r1".into(),
        manifest_digest: p.manifest_digest.clone(),
        accepted: vec![],
    };
    assert_eq!(p.confirm(&a).unwrap_err().code, "confirmation");
    a.accepted = p.missing_optional.clone();
    p.confirm(&a).unwrap();
    a.source_revision = "r2".into();
    assert_eq!(p.confirm(&a).unwrap_err().code, "stale");
}
