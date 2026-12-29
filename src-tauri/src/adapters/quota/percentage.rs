use super::QuotaItem;
use serde_json::Value;

pub(super) fn percentage(
    id: &str,
    group: &str,
    window: &str,
    used: f64,
    reset: &Value,
) -> Option<QuotaItem> {
    if !(0.0..=100.0).contains(&used) {
        return None;
    }
    Some(QuotaItem {
        id: id.to_owned(),
        group: group.to_owned(),
        window: window.to_owned(),
        unit: "percent",
        currency: None,
        remaining: Some(100.0 - used),
        // Both protocols use Unix milliseconds. Never guess seconds or a new reset.
        reset_at: reset
            .as_u64()
            .filter(|n| (1_000_000_000_000..=253_402_300_799_999).contains(n)),
    })
}
