//! Read-only plan sources. The webview supplies only a fixed source ID, never
//! credentials, URLs, installation paths, command names or arguments.
use super::{plan_cli, Fault, Processes, QuotaItem};
use reqwest::header::{HeaderValue, ACCEPT, AUTHORIZATION};
use serde_json::Value;
use std::{env, time::Duration};

mod bailian;

const MAX_BYTES: usize = 64 * 1024;

struct Plan {
    variable: &'static str,
    url: &'static str,
    group: &'static str,
}

fn glm(source: &str) -> Option<Plan> {
    match source {
        "glm" => Some(Plan {
            variable: "AI_FAIRY_GLM_API_KEY",
            url: "https://open.bigmodel.cn/api/monitor/usage/quota/limit",
            group: "智谱 Coding Plan",
        }),
        "zai" => Some(Plan {
            variable: "AI_FAIRY_ZAI_API_KEY",
            url: "https://api.z.ai/api/monitor/usage/quota/limit",
            group: "Z.ai Coding Plan",
        }),
        _ => None,
    }
}

fn authorization(value: &str) -> Result<HeaderValue, Fault> {
    if value.is_empty() || value.len() > 4096 || !value.bytes().all(|b| b.is_ascii_graphic()) {
        return Err(Fault::SignedOut);
    }
    // ZCode documents the raw Coding Plan key, without a Bearer prefix.
    let mut header = HeaderValue::from_bytes(value.as_bytes()).map_err(|_| Fault::SignedOut)?;
    header.set_sensitive(true);
    Ok(header)
}

fn grant(plan: &Plan) -> Result<HeaderValue, Fault> {
    authorization(&env::var(plan.variable).map_err(|_| Fault::Missing)?)
}

pub(super) fn available(source: &str) -> bool {
    match source {
        "qwen" => plan_cli::program("bl").is_some(),
        _ => glm(source).is_some_and(|plan| grant(&plan).is_ok()),
    }
}

pub(super) async fn read(source: &str, processes: &Processes) -> Result<Vec<QuotaItem>, Fault> {
    if source == "qwen" {
        return bailian::read(processes).await;
    }
    let plan = glm(source).ok_or(Fault::Unsupported)?;
    let key = grant(&plan)?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(network)?;
    let mut response = client
        .get(plan.url)
        .header(ACCEPT, "application/json")
        .header(AUTHORIZATION, key)
        .send()
        .await
        .map_err(network)?;
    check_code(response.status().as_u16().into())?;
    if response
        .content_length()
        .is_some_and(|size| size > MAX_BYTES as u64)
    {
        return Err(Fault::Invalid);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(network)? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return Err(Fault::Invalid);
        }
        bytes.extend_from_slice(&chunk);
    }
    limits(&bytes, plan.group)
}

fn network(error: reqwest::Error) -> Fault {
    if error.is_timeout() {
        Fault::Timeout
    } else {
        Fault::Network
    }
}

fn check_code(status: u64) -> Result<(), Fault> {
    match status {
        200 => Ok(()),
        401 => Err(Fault::SignedOut),
        403 => Err(Fault::Restricted),
        408 | 504 => Err(Fault::Timeout),
        429 => Err(Fault::Busy),
        500..=599 => Err(Fault::Network),
        _ => Err(Fault::Invalid),
    }
}

fn percentage(id: &str, group: &str, window: &str, used: f64, reset: &Value) -> Option<QuotaItem> {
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

fn limits(bytes: &[u8], group: &str) -> Result<Vec<QuotaItem>, Fault> {
    let payload: Value = serde_json::from_slice(bytes).map_err(|_| Fault::Invalid)?;
    check_code(payload["code"].as_u64().ok_or(Fault::Invalid)?)?;
    if payload.get("success").is_some_and(|value| value != true) {
        return Err(Fault::Invalid);
    }
    let entries = payload["data"]["limits"].as_array().ok_or(Fault::Invalid)?;
    let mut windows = [None, None, None];
    for entry in entries {
        let (slot, id, label) = match (
            entry["type"].as_str(),
            entry["unit"].as_u64(),
            entry["number"].as_u64(),
        ) {
            (Some("TOKENS_LIMIT" | "CREDIT_LIMIT"), Some(3), Some(5)) => (0, "plan/5h", "5 小时"),
            (Some("TOKENS_LIMIT" | "CREDIT_LIMIT"), Some(6), _) => (1, "plan/week", "7 天"),
            (Some("TIME_LIMIT"), Some(5), Some(1)) => (2, "plan/mcp", "MCP 月度"),
            _ => continue,
        };
        let Some(item) = entry["percentage"]
            .as_f64()
            .and_then(|used| percentage(id, group, label, used, &entry["nextResetTime"]))
        else {
            continue;
        };
        if windows[slot].as_ref().is_some_and(|old| old != &item) {
            // Conflicting windows are ambiguous. Never add them together.
            return Err(Fault::Invalid);
        }
        windows[slot] = Some(item);
    }
    let items: Vec<_> = windows.into_iter().flatten().collect();
    if items.is_empty() {
        return Err(Fault::Unsupported);
    }
    Ok(items)
}

#[cfg(test)]
mod tests;
