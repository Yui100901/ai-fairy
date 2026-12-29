use super::*;
use serde_json::json;

#[test]
fn endpoints_are_fixed_and_credentials_never_fall_back_between_regions() {
    let domestic = glm("glm").unwrap();
    let global = glm("zai").unwrap();
    assert_ne!(domestic.variable, global.variable);
    assert_eq!(
        domestic.url,
        "https://open.bigmodel.cn/api/monitor/usage/quota/limit"
    );
    assert_eq!(global.url, "https://api.z.ai/api/monitor/usage/quota/limit");
    for name in ["grok", "qwen", "glm/../zai", "https://example.invalid"] {
        assert!(glm(name).is_none());
    }
    assert!(authorization("synthetic.test").unwrap().is_sensitive());
    for invalid in ["", "Bearer synthetic", "x\r\nHeader: change", " leading"] {
        assert_eq!(authorization(invalid).unwrap_err(), Fault::SignedOut);
    }
    assert_eq!(check_code(302), Err(Fault::Invalid));
    assert_eq!(check_code(401), Err(Fault::SignedOut));
    assert_eq!(check_code(403), Err(Fault::Restricted));
    assert_eq!(check_code(429), Err(Fault::Busy));
    assert_eq!(check_code(503), Err(Fault::Network));
}

fn parse(entries: Value) -> Result<Vec<QuotaItem>, Fault> {
    let sample = json!({"code":200,"success":true,"data":{"limits":entries},"msg":"private"});
    limits(&serde_json::to_vec(&sample).unwrap(), "Test")
}

#[test]
fn order_is_stable_for_token_and_credit_plans_and_omits_details() {
    for kind in ["TOKENS_LIMIT", "CREDIT_LIMIT"] {
        let weekly = json!({"type":kind,"unit":6,"number":1,"percentage":42.5,"nextResetTime":1787210351998u64});
        let rows = parse(json!([
            {"type":"TIME_LIMIT","unit":5,"number":1,"percentage":0,"usageDetails":[{"modelCode":"private"}]},
            weekly, weekly,
            {"type":kind,"unit":3,"number":5,"percentage":100,"nextResetTime":0},
            {"type":"other","unit":3,"number":5,"percentage":100}
        ])).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].remaining, Some(0.0));
        assert_eq!(rows[0].reset_at, None);
        assert_eq!(rows[1].remaining, Some(57.5));
        assert_eq!(rows[1].reset_at, Some(1787210351998));
        assert_eq!(rows[2].remaining, Some(100.0));
        assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
    }
}

#[test]
fn absent_invalid_and_conflicting_data_never_become_zero_quota() {
    for percentage in [json!(null), json!(101), json!(-1), json!("0")] {
        assert_eq!(
            parse(json!([{"type":"TOKENS_LIMIT","unit":3,"number":5,"percentage":percentage}])),
            Err(Fault::Unsupported)
        );
    }
    assert_eq!(
        parse(json!([
            {"type":"TOKENS_LIMIT","unit":6,"percentage":1},
            {"type":"TOKENS_LIMIT","unit":6,"percentage":3}
        ])),
        Err(Fault::Invalid)
    );
    assert_eq!(
        limits(br#"{"code":403,"msg":"private"}"#, "Test"),
        Err(Fault::Restricted)
    );
    assert_eq!(
        limits(br#"{"code":200,"success":false}"#, "Test"),
        Err(Fault::Invalid)
    );
    assert_eq!(limits(b"[]", "Test"), Err(Fault::Invalid));
}
