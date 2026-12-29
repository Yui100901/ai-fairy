//! Alibaba Cloud Bailian subscription plans usable by Qwen Code. The CLI
//! returns fractions used, not the local token counts from Qwen /stats.
use super::{percentage, Fault, Processes, QuotaItem};
use serde_json::Value;
use std::time::Duration;
use tokio::time::timeout;

mod cli;

pub(super) fn available() -> bool {
    cli::program("bl").is_some()
}

pub(super) async fn read(processes: &Processes) -> Result<Vec<QuotaItem>, Fault> {
    let path = cli::program("bl").ok_or(Fault::Missing)?;
    let mut rows = Vec::new();
    let mut error = Fault::Unsupported;
    // A single official login can have either plan, both, or neither. Avoid
    // simultaneous refresh of the same CLI login. Keep a partial success.
    for name in ["token-plan", "coding-plan"] {
        let args = ["usage", name, "--output", "json"];
        let result = timeout(Duration::from_secs(4), cli::output(processes, &path, &args))
            .await
            .unwrap_or(Err(Fault::Timeout))
            .and_then(|data| parse(name, &data));
        match result {
            Ok(mut items) => rows.append(&mut items),
            Err(Fault::Cancelled) => return Err(Fault::Cancelled),
            Err(reason) => error = reason,
        }
    }
    if rows.is_empty() {
        Err(error)
    } else {
        Ok(rows)
    }
}

// Token Plan v2 discovers its windows from perN{Hour,Day,Week,Month} fields.
// The relative duration is for display order only. Reset times come from bl.
fn token_period(prefix: &str) -> Option<(u32, String)> {
    let value = prefix.strip_prefix("per")?;
    let (digits, unit) = value.split_at(value.find(|c: char| !c.is_ascii_digit())?);
    if digits.starts_with('0') {
        return None;
    }
    let count = u32::from(digits.parse::<u16>().ok()?);
    match unit {
        "Hour" => Some((count, format!("{count} 小时"))),
        "Day" => Some((count * 24, format!("{count} 天"))),
        "Week" => Some((count * 168, format!("{} 天", count * 7))),
        "Month" if count == 1 => Some((720, "月度".to_owned())),
        "Month" => Some((count * 720, format!("{count} 个月"))),
        _ => None,
    }
}

fn parse(name: &str, bytes: &[u8]) -> Result<Vec<QuotaItem>, Fault> {
    let payload: Value = serde_json::from_slice(bytes).map_err(|_| Fault::Invalid)?;
    let fields = payload.as_object().ok_or(Fault::Invalid)?;
    if payload.get("error").is_some() || payload["success"] == false {
        return Err(Fault::Invalid);
    }
    let mut rows = Vec::new();
    match name {
        "token-plan" => {
            if payload.get("hasQuotaData").is_some_and(|flag| flag != true) {
                return Ok(rows);
            }
            let mut windows = Vec::new();
            for (field, value) in fields {
                let Some(prefix) = field.strip_suffix("Percentage") else {
                    continue;
                };
                let (Some((hours, label)), Some(used)) = (token_period(prefix), value.as_f64())
                else {
                    continue;
                };
                let reset = &payload[format!("{prefix}ResetTime")];
                if let Some(item) = percentage(
                    &format!("token/{prefix}"),
                    "Token Plan",
                    &label,
                    used * 100.0,
                    reset,
                ) {
                    if windows.len() == 32 {
                        return Err(Fault::Invalid);
                    }
                    windows.push((hours, item));
                }
            }
            windows.sort_by_key(|(hours, _)| *hours);
            rows.extend(windows.into_iter().map(|(_, item)| item));
        }
        "coding-plan" => {
            for (prefix, label) in [
                ("per5Hour", "5 小时"),
                ("perWeek", "7 天"),
                ("perBillMonth", "账单月"),
            ] {
                let data = &payload[prefix];
                let Some(used) = data["percentage"].as_f64() else {
                    continue;
                };
                if let Some(item) = percentage(
                    &format!("coding/{prefix}"),
                    "Coding Plan",
                    label,
                    used * 100.0,
                    &data["resetTime"],
                ) {
                    rows.push(item);
                }
            }
        }
        _ => return Err(Fault::Unsupported),
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_plan_requires_real_ratios_and_keeps_true_zero() {
        let rows = parse(
            "token-plan",
            br#"{
            "hasQuotaData":true,"per5HourPercentage":1,"per1WeekPercentage":0.25,
            "per1WeekResetTime":1786417680000,"per1MonthPercentage":0,
            "per1DayPercentage":42,"private":"secret"
        }"#,
        )
        .unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].remaining, Some(0.0));
        assert_eq!(rows[1].remaining, Some(75.0));
        assert_eq!(rows[1].reset_at, Some(1786417680000));
        assert_eq!(rows[2].remaining, Some(100.0));
        assert!(!serde_json::to_string(&rows).unwrap().contains("secret"));
        for body in [
            r#"{"hasQuotaData":false,"per1MonthPercentage":0}"#,
            r#"{"per1WeekResetTime":1786417680000}"#,
            r#"{"per5HourPercentage":"0"}"#,
        ] {
            assert!(parse("token-plan", body.as_bytes()).unwrap().is_empty());
        }
    }

    #[test]
    fn token_plan_supports_variable_windows_without_echoing_untrusted_labels() {
        let rows = parse(
            "token-plan",
            br#"{
            "per12HourPercentage":0.5, "per2DayPercentage":0.75, "per3MonthPercentage":0,
            "per0DayPercentage":0, "per02HourPercentage":0.1, "per1PrivatePercentage":0,
            "per1WeekUsage":0.3, "per9999999999DayPercentage":1
        }"#,
        )
        .unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].window, "12 小时");
        assert_eq!(rows[1].window, "2 天");
        assert_eq!(rows[2].window, "3 个月");
        assert_eq!(rows[1].remaining, Some(25.0));
    }

    #[test]
    fn coding_plan_does_not_invent_missing_or_unlimited_windows() {
        let rows = parse(
            "coding-plan",
            br#"{
            "per5Hour":{"percentage":0.38,"resetTime":1786000000000},
            "perWeek":{"totalQuota":0},"perBillMonth":{"percentage":1}
        }"#,
        )
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].remaining, Some(62.0));
        assert_eq!(rows[0].reset_at, Some(1786000000000));
        assert_eq!(rows[1].window, "账单月");
        assert_eq!(rows[1].remaining, Some(0.0));
        assert!(parse("coding-plan", b"{}").unwrap().is_empty());
        assert!(parse("coding-plan", br#"{"perWeek":{"percentage":-1}}"#)
            .unwrap()
            .is_empty());
        assert_eq!(
            parse("coding-plan", br#"{"success":false}"#),
            Err(Fault::Invalid)
        );
        assert_eq!(parse("coding-plan", b"not json"), Err(Fault::Invalid));
    }
}
