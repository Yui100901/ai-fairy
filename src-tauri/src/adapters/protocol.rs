use super::transport::Connection;
use super::{Check, Checked, Login, Report, Runtime};
use serde_json::{json, Value};

pub(super) fn version(bytes: &[u8]) -> Checked<String> {
    // Do not return arbitrary suffixes: build IDs, paths and custom tags
    // may contain personal data. Keep common pre-release numbers.
    let text = std::str::from_utf8(bytes).map_err(|_| Check::Invalid)?;
    for word in text.lines().next().unwrap_or("").split_whitespace() {
        let version = word.trim_start_matches('v');
        let (base, suffix) = version.split_once('-').unwrap_or((version, ""));
        let number = |part: &str| {
            !part.is_empty() && part.len() <= 5 && part.bytes().all(|c| c.is_ascii_digit())
        };
        if base.split('.').count() == 3 && base.split('.').all(number) {
            if let Some(("alpha" | "beta" | "rc", n)) = suffix.split_once('.') {
                if number(n) {
                    return Ok(version.to_owned());
                }
            }
            return Ok(base.to_owned());
        }
    }
    Err(Check::Invalid)
}

pub(super) fn failure(bytes: &[u8]) -> Check {
    let message = String::from_utf8_lossy(bytes)
        .to_ascii_lowercase()
        .replace(['_', '-'], " ");
    if [
        "not logged in",
        "not authenticated",
        "unauthenticated",
        "login required",
        "token expired",
        "sign in required",
        "signed out",
        "auth required",
    ]
    .iter()
    .any(|key| message.contains(key))
    {
        Check::SignedOut
    } else if [
        "network is unreachable",
        "network error",
        "connection refused",
        "dns error",
        "offline",
        "network unavailable",
    ]
    .iter()
    .any(|key| message.contains(key))
    {
        Check::Network
    } else if [
        "organization",
        "organisation",
        "permission denied",
        "admin policy",
        "policy restricted",
    ]
    .iter()
    .any(|key| message.contains(key))
    {
        Check::Restricted
    } else if message.contains("api key")
        || message.contains("apikey")
        || message.contains("unsupported")
    {
        Check::Unsupported
    } else {
        Check::Failed
    }
}

fn valid_window(item: &Value) -> bool {
    ["primary", "secondary"].iter().any(|name| {
        item[name]["usedPercent"]
            .as_f64()
            .is_some_and(|n| (0.0..=100.0).contains(&n))
    })
}

pub(super) fn codex_quota(result: &Value) -> Check {
    let multi = result["rateLimitsByLimitId"].as_object();
    if multi.is_some_and(|limits| limits.values().any(valid_window))
        || valid_window(&result["rateLimits"])
    {
        Check::Ready
    } else {
        Check::Invalid
    }
}

pub(super) fn agy_quota(bytes: &[u8]) -> Checked<Check> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| Check::Invalid)?;
    if value["status"] != "SUCCESS" {
        return Err(failure(bytes));
    }
    let groups = value
        .pointer("/command/data/groups")
        .and_then(Value::as_array)
        .ok_or(Check::Invalid)?;
    let available = groups.iter().any(|group| {
        group["buckets"].as_array().is_some_and(|buckets| {
            buckets.iter().any(|bucket| {
                bucket["remaining_fraction"]
                    .as_f64()
                    .is_some_and(|n| (0.0..=1.0).contains(&n))
                    || bucket["remaining_count"].is_u64()
            })
        })
    });
    Ok(if available {
        Check::Ready
    } else {
        Check::Unsupported
    })
}

pub(super) trait Wire {
    async fn send(&mut self, message: Value) -> Checked<()>;
    async fn receive(&mut self) -> Checked<Value>;
}
impl Wire for Connection {
    async fn send(&mut self, message: Value) -> Checked<()> {
        self.send(message).await.map_err(Check::from)
    }
    async fn receive(&mut self) -> Checked<Value> {
        self.recv().await.map_err(Check::from)
    }
}
// A routing-ready event refers to the same authenticated owner. Older
// versions omit the reason; treat all ambiguous changes as invalidations.
pub(super) fn account_changed(value: &Value) -> bool {
    value["method"] == "account/updated"
        && !(value["params"]["authMode"] == "chatgpt"
            && value["params"]["reason"] == "workspaceRoutingReady")
}

pub(super) async fn reply(wire: &mut impl Wire, expected: u64) -> Checked<Value> {
    loop {
        let mut value = wire.receive().await?;
        if value.get("method").is_some() {
            // Ignore notifications, refuse to service any inbound request.
            if expected > 2 && account_changed(&value) {
                return Err(Check::SignedOut);
            }
            if value.get("id").is_some() {
                return Err(Check::Unverified);
            }
            continue;
        }
        if value["id"] != expected {
            return Err(Check::Invalid);
        }
        if let Some(error) = value.get("error") {
            return Err(match error["code"].as_i64() {
                Some(-32601) => Check::Unsupported,
                Some(401) => Check::SignedOut,
                Some(403) => Check::Restricted,
                Some(429) => Check::Quota,
                _ => failure(error.to_string().as_bytes()),
            });
        }
        if !value["result"].is_object() {
            return Err(Check::Invalid);
        }
        return Ok(value["result"].take());
    }
}

// Only fixed diagnostic methods. A successful handshake does not prove a
// tool-free chat session. No session, thread, turn or authorization is opened.
pub(super) async fn initialize(
    runtime: Runtime,
    wire: &mut impl Wire,
    report: &mut Report,
    experimental: bool,
) -> Checked<()> {
    let client = json!({"name":"ai_fairy","version":env!("CARGO_PKG_VERSION")});
    let mut initialize = match runtime {
        Runtime::Dsh => return Err(Check::Unsupported),
        Runtime::Codex => json!({"id":1,"method":"initialize","params":{"clientInfo":client}}),
        Runtime::Antigravity => json!({"id":1,"jsonrpc":"2.0","method":"initialize","params":{
            "clientInfo":client,"protocolVersion":1,"clientCapabilities":{"fs": {
                "readTextFile": false, "writeTextFile":false
            }, "terminal":false}
        }}),
    };
    if experimental && runtime == Runtime::Codex {
        initialize["params"]["capabilities"] = json!({"experimentalApi":true});
    }
    wire.send(initialize).await?;
    let info = reply(wire, 1).await?;
    if matches!(runtime, Runtime::Antigravity) {
        if info["protocolVersion"] != 1 || !info["agentCapabilities"].is_object() {
            return Err(Check::Unsupported);
        }
        report.transport = Check::Ready;
        return Ok(());
    }
    if !info["userAgent"].is_string() {
        return Err(Check::Invalid);
    }
    wire.send(json!({"method":"initialized","params":{}}))
        .await?;
    report.transport = Check::Ready;
    wire.send(json!({"id":2,"method":"account/read","params":{"refreshToken":false}}))
        .await?;
    let payload = reply(wire, 2).await?;
    let account = payload.get("account").ok_or(Check::Invalid)?;
    if account.is_null() {
        return Err(Check::SignedOut);
    }
    report.login = match account["type"].as_str() {
        Some("chatgpt") => Login::Chatgpt,
        Some("apiKey") => Login::ApiKey,
        Some(_) => Login::Other,
        None => return Err(Check::Invalid),
    };
    if report.login != Login::Chatgpt {
        return Err(Check::Unsupported);
    }
    report.account_ref = codex_ref(&payload);
    Ok(())
}

// Scope a user to the selected workspace where the server exposes a
// routing ID. Without that ID a shared workspace is not safe to cache.
// Never derive an identifier from email, display name or login secrets.
fn codex_ref(payload: &Value) -> Option<String> {
    let user = super::account_ref(Runtime::Codex, payload["userId"].as_str()?)?;
    let account = &payload["account"];
    let scope = &payload["workspaceRouting"]["chatgptAccountId"];
    if !scope.is_null() {
        let workspace = super::account_ref(Runtime::Codex, scope.as_str()?)?;
        return super::account_ref(Runtime::Codex, &format!("{user}-{workspace}"));
    }
    if !account["workspaceName"].is_null()
        || !matches!(
            account["planType"].as_str(),
            Some("free" | "go" | "plus" | "pro" | "prolite")
        )
    {
        return None;
    }
    Some(user)
}

pub(super) async fn handshake(
    runtime: Runtime,
    wire: &mut impl Wire,
    report: &mut Report,
) -> Checked<()> {
    initialize(runtime, wire, report, false).await?;
    if runtime == Runtime::Antigravity {
        return Ok(());
    }
    wire.send(json!({"id":3,"method":"account/rateLimits/read"}))
        .await?;
    report.quota = codex_quota(&reply(wire, 3).await?);
    Ok(())
}
