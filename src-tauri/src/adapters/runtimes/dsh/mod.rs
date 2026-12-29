//! One sdk-preset process per operation. The upstream SDK has no balance
//! method and no per-prompt cancellation. See docs/dsh.md for the overlay,
//! opt-in account plugin and owned-process shutdown contract.
mod chat;
#[cfg(test)]
mod tests;
mod wallet;

use crate::adapters::{
    bridge, certified, transport::Connection, Check, Checked, Fault, Login, Probe, Processes,
    QuotaItem, Report, Runtime,
};
use ai_fairy::session::{Access, Driver, Event, Exchange};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs::File, future::Future, io::Write, time::Duration};

const PROVIDER: &str = "deepseek-account";
const MODEL: &str = "deepseek-v4-flash";

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::adapters) struct Capabilities {
    chat_preset: bool,
    tools_disabled: bool,
    web_disabled: bool,
    account_provider: bool,
    balance_plugin: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Presence {
    Unknown,
    SignedOut,
    CredentialStored,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Hello {
    version: u32,
    capabilities: Capabilities,
    login: Presence,
    balance: Option<wallet::Balance>,
}

impl Hello {
    fn permits(&self) -> Result<(), Fault> {
        let caps = &self.capabilities;
        if !caps.account_provider {
            return Err(Fault::Unsupported);
        }
        if matches!(self.login, Presence::SignedOut) {
            return Err(Fault::SignedOut);
        }
        if !matches!(self.login, Presence::CredentialStored)
            || !caps.chat_preset
            || !caps.tools_disabled
            || !caps.web_disabled
        {
            return Err(Fault::Restricted);
        }
        Ok(())
    }
}

pub(in crate::adapters) fn supported(help: &[u8]) -> Result<(), Fault> {
    let help = std::str::from_utf8(help).map_err(|_| Fault::Invalid)?;
    for flag in ["--profile", "--patch"] {
        if !help
            .lines()
            .any(|s| s.split_whitespace().next() == Some(flag))
        {
            return Err(Fault::Unsupported);
        }
    }
    Ok(())
}

// The two files contain only compiled-in code and configuration. They are
// created in this operation's empty TempDir, never in a DSH/user profile.
fn stage(probe: &Probe) -> Result<(), Fault> {
    if probe.runtime != Runtime::Dsh {
        return Err(Fault::Unsupported);
    }
    for (name, data) in [
        ("ai-fairy.patch.yml", include_str!("profile.yml")),
        ("ai-fairy-guard.mjs", include_str!("guard.mjs")),
    ] {
        File::create_new(probe.cwd.path().join(name))
            .and_then(|mut f| f.write_all(data.as_bytes()))
            .map_err(|_| Fault::Failed)?;
    }
    Ok(())
}

trait Wire {
    fn send(&mut self, msg: Value) -> impl Future<Output = Result<(), Fault>> + Send;
    fn read(&mut self) -> impl Future<Output = Result<Value, Fault>> + Send;
}

impl Wire for Connection {
    async fn send(&mut self, msg: Value) -> Result<(), Fault> {
        Connection::send(self, msg).await
    }
    async fn read(&mut self) -> Result<Value, Fault> {
        self.recv().await
    }
}

async fn frame(wire: &mut impl Wire) -> Result<Value, Fault> {
    let msg = wire.read().await?;
    if msg["jsonrpc"] != "2.0" {
        return Err(Fault::Invalid);
    }
    if let Some(method) = msg.get("method") {
        if !method.is_string() || msg.get("result").is_some() || msg.get("error").is_some() {
            return Err(Fault::Invalid);
        }
        if let Some(id) = msg.get("id") {
            if !id.is_string() && !id.is_i64() {
                return Err(Fault::Invalid);
            }
            let result = match method.as_str() {
                Some("approval/request") => json!({"outcome":"rejected"}),
                Some("user-question/ask") => json!({"cancelled":true}),
                _ => return Err(Fault::Restricted),
            };
            let _ = wire
                .send(json!({"jsonrpc":"2.0","id":id,"result":result}))
                .await;
            return Err(Fault::Restricted);
        }
    } else if let Some(error) = msg.get("error") {
        if msg.get("result").is_some() || !msg["id"].is_u64() {
            return Err(Fault::Invalid);
        }
        return Err(match error["code"].as_i64() {
            Some(-32601) => Fault::Unsupported,
            Some(401) => Fault::SignedOut,
            Some(403) => Fault::Restricted,
            Some(429) => Fault::Quota,
            Some(_) => crate::adapters::protocol::failure(error.to_string().as_bytes()).into(),
            None => Fault::Invalid,
        });
    } else if !msg["id"].is_u64() || !msg["result"].is_object() {
        return Err(Fault::Invalid);
    }
    Ok(msg)
}

async fn handshake(wire: &mut impl Wire, balance: bool) -> Result<Hello, Fault> {
    wire.send(
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "cwd":".","provider":PROVIDER,"model":MODEL,"approvalRequests":true,
            "capabilities":{"userQuestions":true}
        }}),
    )
    .await?;
    // The guard's fixed notification may arrive before or after initialize.
    let mut initialized = false;
    let mut hello = None;
    for _ in 0..2 {
        let mut msg = frame(wire).await?;
        if msg["id"] == 1 && !initialized {
            let server = &msg["result"]["serverInfo"];
            if server["name"] != "deepseek-harness-sdk-runtime" || server["version"] != "0.0.1" {
                return Err(Fault::Unsupported);
            }
            initialized = true;
        } else if msg["method"] == "ai-fairy.capabilities" && hello.is_none() {
            let params = msg["params"].take();
            if params["failed"] == true {
                return Err(Fault::Failed);
            }
            let data: Hello = serde_json::from_value(params).map_err(|_| Fault::Invalid)?;
            if data.version != 1 || (!balance && data.balance.is_some()) {
                return Err(Fault::Invalid);
            }
            hello = Some(data);
        } else {
            return Err(Fault::Invalid);
        }
    }
    hello.ok_or(Fault::Invalid)
}

async fn finish(wire: &mut impl Wire) {
    let _ = wire
        .send(json!({"jsonrpc":"2.0","method":"shutdown","id":4}))
        .await;
}

async fn probe_once(processes: &Processes, probe: &Probe, balance: bool) -> Result<Hello, Fault> {
    stage(probe)?;
    let mut conn = processes.dsh(probe, balance).await?;
    let result = handshake(&mut conn, balance).await;
    finish(&mut conn).await;
    conn.close().await;
    result
}

pub(in crate::adapters) async fn inspect(
    processes: &Processes,
    probe: &Probe,
    help: &[u8],
    report: &mut Report,
) -> Checked<()> {
    supported(help).map_err(Check::from)?;
    let hello = probe_once(processes, probe, false)
        .await
        .map_err(Check::from)?;
    report.transport = Check::Ready;
    // A stored grant is not proof of a valid account. Diagnostics never call
    // getBalance, getProfile or an inference method to find out.
    report.login = if matches!(hello.login, Presence::SignedOut) {
        Login::SignedOut
    } else {
        Login::Unknown
    };
    report.chat = match hello.permits() {
        Err(reason) => reason.into(),
        Ok(()) if certified(probe) => Check::Ready,
        Ok(()) => Check::Unverified,
    };
    report.quota = if !hello.capabilities.balance_plugin {
        Check::Missing
    } else if !hello.capabilities.account_provider {
        Check::Unsupported
    } else if matches!(hello.login, Presence::SignedOut) {
        Check::SignedOut
    } else {
        Check::Untested
    };
    report.dsh = Some(hello.capabilities);
    Ok(())
}

pub(in crate::adapters) async fn quota(
    processes: &Processes,
    probe: &Probe,
) -> Result<(Option<String>, Vec<QuotaItem>), Fault> {
    let result = probe_once(processes, probe, true).await?;
    Ok((None, wallet::items(result)?))
}

pub(in crate::adapters) struct Dsh<'a> {
    processes: &'a Processes,
    probe: Probe,
    chat: Option<chat::Chat<Connection>>,
}

impl<'a> Dsh<'a> {
    pub(in crate::adapters) fn new(processes: &'a Processes, probe: Probe) -> Self {
        Self {
            processes,
            probe,
            chat: None,
        }
    }
}

impl Driver for Dsh<'_> {
    async fn open(&mut self) -> Result<Access, Fault> {
        if self.chat.is_some() {
            return Err(Fault::Busy);
        }
        bridge::prepare(self.processes, &mut self.probe, true).await?;
        stage(&self.probe)?;
        let mut conn = self.processes.dsh(&self.probe, false).await?;
        let hello = handshake(&mut conn, false).await?;
        hello.permits()?;
        self.chat = Some(chat::Chat::new(conn)?);
        Ok(Access {
            account_ref: None,
            isolated: true,
        })
    }

    async fn submit(&mut self, history: &[Exchange], text: &str) -> Result<(), Fault> {
        if !certified(&self.probe) {
            return Err(Fault::Restricted);
        }
        if !history.is_empty() {
            return Err(Fault::Stale);
        }
        self.chat
            .as_mut()
            .ok_or(Fault::Disconnected)?
            .submit(text)
            .await
    }

    async fn next(&mut self) -> Result<Event, Fault> {
        self.chat.as_mut().ok_or(Fault::Disconnected)?.next().await
    }

    async fn interrupt(&mut self) {
        // There is no session/cancel in the SDK. This process owns one turn.
        self.close().await;
    }

    async fn close(&mut self) {
        if let Some(mut chat) = self.chat.take() {
            let _ = tokio::time::timeout(Duration::from_millis(500), finish(&mut chat.wire)).await;
            chat.wire.close().await;
        }
    }
}
