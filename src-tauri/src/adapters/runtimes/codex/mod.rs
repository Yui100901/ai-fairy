//! A dedicated Codex App Server for each lookup or turn. The diagnostic RPC
//! sequence is also the account preflight. No workspace thread is resumed.
use crate::adapters::{
    protocol::{self, Wire},
    transport::Connection,
    Fault, Probe, Processes, QuotaItem, Report, Runtime,
};
use ai_fairy::session::{Access, Driver, Event, Exchange};
use serde_json::{json, Value};

fn label(value: &str) -> Option<&str> {
    let word = value.trim();
    (!word.is_empty()
        && word.chars().count() <= 96
        && word
            .chars()
            .all(|c| c.is_alphanumeric() || " -_+./()".contains(c)))
    .then_some(word)
}

fn window(minutes: Option<u64>, key: &str) -> String {
    match minutes {
        Some(10080) => "7 天".into(),
        Some(n) if n > 0 && n % 60 == 0 => format!("{} 小时", n / 60),
        Some(n) if n > 0 => format!("{n} 分钟"),
        _ if key == "primary" => "主要窗口".into(),
        _ => "次要窗口".into(),
    }
}

fn group(rows: &mut Vec<QuotaItem>, fallback: &str, value: &Value) {
    let Some(id) = value["limitId"]
        .as_str()
        .and_then(label)
        .or_else(|| label(fallback))
    else {
        return;
    };
    let name = value["limitName"].as_str().and_then(label).unwrap_or(id);
    for key in ["primary", "secondary"] {
        let bound = &value[key];
        if !bound.is_object() {
            continue;
        }
        let remaining = bound["usedPercent"]
            .as_f64()
            .filter(|n| (0.0..=100.0).contains(n))
            .map(|used| 100.0 - used);
        let row = QuotaItem {
            id: format!("{id}/{key}"),
            group: name.into(),
            window: window(bound["windowDurationMins"].as_u64(), key),
            unit: "percent",
            currency: None,
            remaining,
            reset_at: bound["resetsAt"]
                .as_u64()
                .filter(|n| (1..=253402300799).contains(n))
                .map(|n| n * 1000),
        };
        if let Some(old) = rows.iter_mut().find(|r| r.id == row.id) {
            if remaining.is_some() {
                *old = row
            }
        } else {
            rows.push(row)
        }
    }
}

fn rows(value: &Value) -> Vec<QuotaItem> {
    let mut out = Vec::new();
    if let Some(groups) = value["rateLimitsByLimitId"].as_object() {
        for (id, view) in groups {
            group(&mut out, id, view);
        }
    }
    // Never replace an invalid main bucket with another model's limits.
    // Older servers may only supply the main bucket in the legacy field.
    let legacy = &value["rateLimits"];
    let legacy_id = legacy["limitId"]
        .as_str()
        .and_then(label)
        .unwrap_or("codex");
    let covered = value["rateLimitsByLimitId"]
        .as_object()
        .is_some_and(|groups| {
            groups.contains_key(legacy_id)
                || groups
                    .values()
                    .any(|entry| entry["limitId"].as_str().and_then(label) == Some(legacy_id))
        });
    if !covered {
        group(&mut out, "codex", legacy);
    }
    out
}

// A notification carries just one limit. Preserve other groups in the
// current snapshot, and coalesce identical pushes by stable group/window ID.
fn overlay(base: &mut Vec<QuotaItem>, update: Vec<QuotaItem>) -> bool {
    let mut changed = false;
    for item in update.into_iter().filter(|item| item.remaining.is_some()) {
        if let Some(old) = base.iter_mut().find(|r| r.id == item.id) {
            if old != &item {
                *old = item;
                changed = true;
            }
        } else {
            base.push(item);
            changed = true;
        }
    }
    changed
}

fn error(value: &Value) -> Fault {
    match value["code"].as_i64() {
        Some(-32601) => Fault::Unsupported,
        Some(401) => Fault::SignedOut,
        Some(403) => Fault::Restricted,
        Some(429) => Fault::Quota,
        _ if value["codexErrorInfo"] == "usageLimitExceeded" => Fault::Quota,
        _ => protocol::failure(value.to_string().as_bytes()).into(),
    }
}

pub(in crate::adapters) async fn limits(wire: &mut impl Wire) -> Result<Vec<QuotaItem>, Fault> {
    wire.send(json!({"id":3,"method":"account/rateLimits/read"}))
        .await?;
    let mut pushes = Vec::new();
    loop {
        let packet = wire.receive().await?;
        if let Some(method) = packet["method"].as_str() {
            if packet.get("id").is_some() {
                return Err(Fault::Restricted);
            }
            match method {
                "account/updated" if protocol::account_changed(&packet) => {
                    return Err(Fault::Stale)
                }
                "account/rateLimits/updated" => {
                    overlay(&mut pushes, rows(&packet["params"]));
                }
                _ => {}
            }
            continue;
        }
        if packet["id"] != 3 {
            return Err(Fault::Invalid);
        }
        if let Some(e) = packet.get("error") {
            return Err(error(e));
        }
        if !packet["result"].is_object() {
            return Err(Fault::Invalid);
        }
        let mut values = rows(&packet["result"]);
        overlay(&mut values, pushes);
        return if !values.iter().any(|item| item.remaining.is_some()) {
            Err(Fault::Invalid)
        } else {
            Ok(values)
        };
    }
}

pub(in crate::adapters) async fn quota(
    processes: &Processes,
    probe: &Probe,
    confirmed: &mut Option<String>,
    mut ticket: Option<crate::adapters::watch::Ticket>,
) -> Result<(Option<String>, Vec<QuotaItem>), Fault> {
    let mut wire = processes.spawn(probe, Runtime::Codex).await?;
    let mut report = Report::default();
    let query = async {
        if let Err(reason) =
            protocol::initialize(Runtime::Codex, &mut wire, &mut report, false).await
        {
            return Err(
                if matches!(
                    report.login,
                    crate::adapters::Login::ApiKey | crate::adapters::Login::Other
                ) {
                    Fault::SubscriptionRequired
                } else {
                    reason.into()
                },
            );
        }
        confirmed.clone_from(&report.account_ref);
        Ok((report.account_ref, limits(&mut wire).await?))
    };
    let result = match ticket.as_mut() {
        Some(listener) => tokio::select! {
            biased;
            _ = listener.cancelled() => Err(Fault::Cancelled),
            result = query => result,
        },
        None => query.await,
    };
    if let (Ok(_), Some(listener)) = (&result, ticket) {
        listener.watch(wire);
    } else {
        wire.close().await;
    }
    result
}

fn start() -> Value {
    // Isolated dynamic tools requires a nonempty allowlist. This client
    // never services incoming tools, including this inert declaration.
    json!({"id":4,"method":"thread/start","params":{
        "ephemeral":true,"environments":[],"isolatedDynamicTools":true,
        "approvalPolicy":"never","sandbox":"read-only","config":{"web_search":"disabled"},
        "baseInstructions":"Chat in plain text. Never use tools, external data or the user's workspace.",
        "developerInstructions":"Only answer the current message. No actions or tool calls.",
        "dynamicTools":[{"type":"function","name":"fairy_mood","description":"Unavailable.",
            "inputSchema":{"type":"object","properties":{},"additionalProperties":false}}]
    }})
}

fn isolated(result: &Value, version: &str) -> Result<String, Fault> {
    let thread = &result["thread"];
    if result["isolatedDynamicTools"] != true
        || result["instructionSources"] != json!([])
        || result["approvalPolicy"] != "never"
        || result["sandbox"]["type"] != "readOnly"
        || result["sandbox"]["networkAccess"] != false
        || thread["cliVersion"] != version
        || thread["ephemeral"] != true
        || thread["environments"] != json!([])
        || !thread["path"].is_null()
        || !thread["parentThreadId"].is_null()
    {
        return Err(Fault::Restricted);
    }
    identifier(&thread["id"])
}

fn identifier(value: &Value) -> Result<String, Fault> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 256)
        .map(str::to_owned)
        .ok_or(Fault::Invalid)
}

fn prompt(thread: &str, history: &[Exchange], text: &str) -> Value {
    let text = if history.is_empty() {
        text.to_owned()
    } else {
        json!({"previous":history.iter().map(|x|json!({"user":x.question,"assistant":x.answer})).collect::<Vec<_>>(),
            "current":text}).to_string()
    };
    json!({"id":5,"method":"turn/start","params":{"threadId":thread,"input":[{"type":"text","text":text}]}})
}

fn event(packet: &Value, thread: &str, turn: &str) -> Result<Option<Event>, Fault> {
    if packet.get("id").is_some() {
        return Err(Fault::Restricted);
    }
    let data = &packet["params"];
    let method = packet["method"].as_str().ok_or(Fault::Invalid)?;
    if protocol::account_changed(packet) {
        return Err(Fault::Stale);
    }
    if data.get("threadId").is_some() && data["threadId"] != thread {
        return Err(Fault::Stale);
    }
    if data.get("turnId").is_some() && data["turnId"] != turn {
        return Err(Fault::Stale);
    }
    match method {
        "item/agentMessage/delta" if data["threadId"] == thread && data["turnId"] == turn => {
            Ok(Some(Event::Text(
                data["delta"].as_str().ok_or(Fault::Invalid)?.to_owned(),
            )))
        }
        "turn/completed" if data["threadId"] == thread && data["turn"]["id"] == turn => {
            match data["turn"]["status"].as_str() {
                Some("completed") => Ok(Some(Event::Done)),
                Some("interrupted") => Err(Fault::Cancelled),
                Some("failed") => Err(error(&data["turn"]["error"])),
                _ => Err(Fault::Invalid),
            }
        }
        "item/agentMessage/delta" | "turn/completed" => Err(Fault::Invalid),
        "item/started" | "item/completed"
            if !matches!(
                data["item"]["type"].as_str(),
                Some("agentMessage" | "userMessage" | "reasoning")
            ) =>
        {
            Err(Fault::Restricted)
        }
        "error" => Err(error(&data["error"])),
        _ => Ok(None),
    }
}

pub(in crate::adapters) struct Codex<'a, F> {
    processes: &'a Processes,
    probe: Probe,
    wire: Option<Connection>,
    thread: String,
    turn: String,
    push: F,
    account: Option<String>,
    latest: Vec<QuotaItem>,
}

impl<'a, F: Fn(Option<String>, Vec<QuotaItem>) + Send> Codex<'a, F> {
    pub(in crate::adapters) fn new(processes: &'a Processes, probe: Probe, push: F) -> Self {
        Self {
            processes,
            probe,
            wire: None,
            thread: String::new(),
            turn: String::new(),
            push,
            account: None,
            latest: vec![],
        }
    }
}

impl<F: Fn(Option<String>, Vec<QuotaItem>) + Send> Driver for Codex<'_, F> {
    async fn open(&mut self) -> Result<Access, Fault> {
        if self.probe.version.is_empty() {
            crate::adapters::bridge::prepare(self.processes, &mut self.probe, true).await?;
        }
        if self.probe.runtime != Runtime::Codex || !crate::adapters::certified(&self.probe) {
            return Err(Fault::Restricted);
        }
        let wire = self
            .wire
            .insert(self.processes.spawn(&self.probe, Runtime::Codex).await?);
        let mut report = Report::default();
        protocol::initialize(Runtime::Codex, wire, &mut report, true).await?;
        self.account = report.account_ref;
        wire.send(start()).await?;
        self.thread = isolated(&protocol::reply(wire, 4).await?, &self.probe.version)?;
        Ok(Access {
            account_ref: self.account.clone(),
            isolated: true,
        })
    }
    async fn submit(&mut self, history: &[Exchange], text: &str) -> Result<(), Fault> {
        let wire = self.wire.as_mut().ok_or(Fault::Disconnected)?;
        wire.send(prompt(&self.thread, history, text)).await?;
        let response = protocol::reply(wire, 5).await?;
        self.turn = identifier(&response["turn"]["id"])?;
        Ok(())
    }
    async fn next(&mut self) -> Result<Event, Fault> {
        let wire = self.wire.as_mut().ok_or(Fault::Disconnected)?;
        loop {
            let packet = wire.recv().await?;
            if let Some(e) = event(&packet, &self.thread, &self.turn)? {
                return Ok(e);
            }
            if packet["method"] == "account/rateLimits/updated"
                && overlay(&mut self.latest, rows(&packet["params"]))
            {
                (self.push)(self.account.clone(), self.latest.clone());
            }
        }
    }
    async fn interrupt(&mut self) {
        if let Some(wire) = self.wire.as_mut().filter(|_| !self.turn.is_empty()) {
            let _=wire.send(json!({"id":6,"method":"turn/interrupt","params":{"threadId":self.thread,"turnId":self.turn}})).await;
        }
    }
    async fn close(&mut self) {
        if let Some(mut wire) = self.wire.take() {
            wire.close().await
        }
    }
}

#[cfg(test)]
mod tests;
