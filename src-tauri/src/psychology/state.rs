//! Per-original, memory-only state for the shared appraisal engine. A read has no
//! side effects. Native code owns identity, the clock, revisions and receipts.
use super::{schema::SCHEMA, Preset, Snapshot};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

mod affect;
mod decision;
mod diagnostics;
mod effective;
mod handoff;
mod life;
mod runner;
mod voice;
pub(crate) use effective::matches_with;
pub mod sentiment;
pub use effective::{apply_template, field, interpolate, matches, resolve, roll, suggest};
pub use life::{initial, next_threshold_ms, project};
pub use runner::trial_draw;
use runner::Ticket;
pub use voice::VoiceReport;

fn number(v: &Value, d: f64) -> f64 {
    v.as_f64().unwrap_or(d)
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

const EXPIRED: &str = "expired";
const MAX_SAFE: u64 = 9_007_199_254_740_991;

fn code(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && !s.contains("..")
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b":._-".contains(&c))
}
fn event_id(s: &str) -> bool {
    s.len() <= 80
        && (code(s)
            || s.split_once('/')
                .is_some_and(|(k, n)| code(k) && n.parse::<u64>().is_ok()))
}
fn instant(t: u64, now: u64) -> bool {
    t <= now && t <= MAX_SAFE
}
fn source_allowed(kind: &str, source: &str) -> bool {
    let kinds = &SCHEMA["$defs"]["appraisal"]["properties"]["on"]["enum"];
    if !kinds
        .as_array()
        .is_some_and(|values| values.iter().any(|k| k == kind))
    {
        return false;
    }
    if source == "house" {
        return matches!(
            kind,
            "pet.summon" | "pet.arrive" | "pet.idle" | "pet.head" | "pet.play" | "pet.land"
        );
    }
    source == source_for(kind)
}
fn source_for(kind: &str) -> &'static str {
    match kind {
        "pet.idle" => "clock",
        "pet.summon" | "pet.arrive" => "house",
        _ if kind.starts_with("social.") => "social",
        _ if kind.starts_with("work.") || kind.starts_with("chat.") => "work",
        _ if kind.starts_with("attention.") => "attention",
        _ => "window",
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MindEvent {
    pub owner: String,
    pub kind: String,
    pub source: String,
    pub event_id: String,
    pub root_id: Option<String>,
    pub session_id: Option<String>,
    pub role: Option<String>,
    pub subject: Option<String>,
    pub phase: String,
    pub at: u64,
    pub expires: u64,
    pub member: Option<u8>,
    pub revision: Option<u64>,
    pub sequence: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Seen {
    id: String,
    source: String,
    root_id: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_id: Option<String>,
    at: u64,
    until: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    lease: Option<u64>,
}

impl MindEvent {
    pub fn new(owner: &str, kind: &str, event_id: &str, at: u64) -> Self {
        Self {
            owner: owner.into(),
            kind: kind.into(),
            event_id: event_id.into(),
            source: source_for(kind).into(),
            root_id: None,
            session_id: None,
            role: None,
            subject: None,
            phase: "instant".into(),
            at,
            expires: at.saturating_add(3000),
            member: None,
            revision: None,
            sequence: None,
        }
    }
    fn root(&self) -> &str {
        self.root_id.as_deref().unwrap_or(&self.event_id)
    }
    fn valid(&self, owner: &str, now: u64, revision: u64, seq: u64) -> bool {
        self.owner == owner
            && self.member.unwrap_or_default() == 0
            && source_allowed(&self.kind, &self.source)
            && self.revision.is_none_or(|r| r == revision)
            && self.sequence.is_none_or(|s| s == seq)
            && event_id(&self.event_id)
            && event_id(self.root())
            && self.session_id.as_deref().is_none_or(event_id)
            && self.subject.as_deref().is_none_or(code)
            && self
                .role
                .as_deref()
                .is_none_or(|r| matches!(r, "initiator" | "responder" | "observer"))
            && instant(self.at, now)
            && self.expires > now
            && self.expires - self.at
                <= if self.phase == "instant" {
                    3000
                } else {
                    60_000
                }
    }

    // Renewals modify only the lease, never the emotion vector, RNG version
    // or original opportunity. Use the engine's timestamp, not IPC latency.
    fn register(&self, seen: &mut Vec<Seen>, at: u64, now: u64) -> Result<bool, String> {
        seen.retain(|r| r.until > at);
        let current = seen
            .iter_mut()
            .find(|r| r.id == self.event_id && r.source == self.source);
        let until = at.saturating_add(60_000);
        match self.phase.as_str() {
            "start" | "instant" => {
                if current.is_some()
                    || seen.iter().any(|r| {
                        r.kind == self.kind
                            && (r.root_id == self.root()
                                || (self.kind == "lift.shake.confirmed"
                                    && self.session_id.is_some()
                                    && self.session_id == r.session_id))
                    })
                {
                    return Err("duplicate".into());
                }
                if seen.len() >= 128 {
                    return Err("overflow".into());
                }
                seen.push(Seen {
                    id: self.event_id.clone(),
                    source: self.source.clone(),
                    root_id: self.root().into(),
                    kind: self.kind.clone(),
                    subject: self.subject.clone(),
                    session_id: self.session_id.clone(),
                    role: self.role.clone(),
                    at: self.at,
                    until,
                    lease: (self.phase == "start").then_some(self.expires),
                });
                Ok(true)
            }
            "renew" | "end" | "cancel" => {
                let previous = current.ok_or(EXPIRED)?;
                let lease = previous.lease.ok_or(EXPIRED)?;
                if lease <= now
                    || previous.kind != self.kind
                    || previous.root_id != self.root()
                    || previous.subject != self.subject
                    || previous.role != self.role
                    || previous.session_id != self.session_id
                    || previous.at > self.at
                    || (self.phase == "renew" && lease >= self.expires)
                {
                    return Err(EXPIRED.into());
                }
                previous.at = self.at;
                previous.until = until;
                previous.lease = (self.phase == "renew").then_some(self.expires);
                Ok(false)
            }
            _ => Err(EXPIRED.into()),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Recent {
    root_id: String,
    kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    role: Option<String>,
    result: String,
    at: u64,
    expires: u64,
    salience: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct History {
    decision_id: String,
    intent_id: String,
    at: u64,
    until: u64,
    expires: u64,
    status: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Origin {
    #[serde(skip)]
    key: String,
    #[serde(default, rename = "key")]
    slot: u64,
    effects: BTreeMap<String, f64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Usage {
    need: String,
    until: u64,
    day: u64,
    count: u64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Mood {
    valence: f64,
    arousal: f64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Mind {
    owner: String,
    revision: u64,
    pub version: u64,
    pub at: u64,
    pub traits: BTreeMap<String, f64>,
    pub emotion: BTreeMap<String, f64>,
    active: Vec<String>,
    mood: Mood,
    pub needs: BTreeMap<String, f64>,
    urgent: Vec<String>,
    need_usage: Vec<Usage>,
    // Only a confirmed ticket can cover the interval after `at`.
    // Never accept or export in-flight credit through a snapshot.
    #[serde(skip)]
    recovery: life::Recovery,
    origins: Vec<Origin>,
    recent: Vec<Recent>,
    seen: Vec<Seen>,
    history: Vec<History>,
    paused: bool,
    sequence: u64,
}

impl Mind {
    /// Engine hysteresis, projected at the same instant as the contact.
    pub fn active_emotions(&self) -> &[String] {
        &self.active
    }

    /// Native-only inputs to a gesture response. This excludes all links to
    /// partners, recent events, active receipts and private history.
    pub fn feedback(&self) -> Value {
        json!({"traits":self.traits,"emotion":self.emotion,"needs":self.needs,"mood":self.mood})
    }
    // The coordinator grants access only for an enabled and unpaused
    // direction. Never expose unrelated session or actor records.
    pub(crate) fn events_for<'a>(
        &'a self,
        subject: &'a str,
    ) -> impl Iterator<Item = crate::bonds::Experience> + 'a {
        self.recent
            .iter()
            .filter(move |row| row.subject.as_deref() == Some(subject))
            .map(|row| crate::bonds::Experience {
                root_id: row.root_id.clone(),
                kind: row.kind.clone(),
                subject: row.subject.clone(),
                role: row.role.clone().unwrap_or_default(),
                result: row.result.clone(),
                at: row.at as i64,
                expires: row.expires as i64,
                salience: row.salience,
            })
    }

    // Only a recent, still visible category may be shared. No object,
    // identifier, role or activity text ever leaves this read.
    pub fn visible_event(&self, now: u64) -> Option<&'static str> {
        let last = self.recent.last()?;
        if now < last.at || now - last.at > 3000 || now >= last.expires {
            return None;
        }
        Some(match last.kind.as_str() {
            "pet.head" | "touch.soothe.confirmed" => "刚被摸头",
            "pet.play" | "social.ball.near" => "正在玩耍",
            "lift.start" | "lift.held" => "正被提起",
            "lift.shake.confirmed" => "刚被晃动",
            "lift.release.gentle" | "pet.land" => "刚落地",
            "touch.poke.confirmed" => "刚被逗弄",
            _ => return None,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct TraceRow {
    id: String,
    reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    requested: Option<diagnostics::Resource>,
    #[serde(skip_serializing_if = "Option::is_none")]
    actual: Option<diagnostics::Resource>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    terms: Vec<diagnostics::Term>,
    #[serde(default)]
    metrics: BTreeMap<String, f64>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Trace {
    trace_id: String,
    at: u64,
    kind: String,
    source: String,
    before: u64,
    after: u64,
    reason: String,
    stage: String,
    #[serde(default)]
    metrics: BTreeMap<String, f64>,
    #[serde(default)]
    rows: Vec<TraceRow>,
    #[serde(skip)]
    voice: Option<voice::VoicePermit>,
}

fn valid_metrics(values: &BTreeMap<String, f64>) -> bool {
    values.len() <= 32 && values.iter().all(|(k, v)| code(k) && v.is_finite())
}
impl Trace {
    fn valid(&self, now: u64) -> bool {
        event_id(&self.trace_id)
            && code(&self.reason)
            && instant(self.at, now)
            && self.before <= MAX_SAFE
            && self.after <= MAX_SAFE
            && source_allowed(&self.kind, &self.source)
            && matches!(
                self.stage.as_str(),
                "event" | "decision" | "execution" | "settlement"
            )
            && valid_metrics(&self.metrics)
            && self.rows.len() <= 64
            && self.rows.iter().all(TraceRow::valid)
            && serde_json::to_vec(self).is_ok_and(|b| b.len() <= 16384)
    }
}

// Activity is reported on transitions only. Keep original timestamps from
// the host clock and never infer sleep from a chosen but unpainted action.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Activity {
    Awake,
    Sleep,
    Offline,
}

#[derive(Clone, Debug, Serialize)]
pub struct Transition {
    at: u64,
    activity: Activity,
}

#[derive(Default)]
pub struct Run {
    seed: Option<u32>,
    index: u64,
    simulation: bool,
    pending: Option<Ticket>,
    deferred: Option<handoff::Deferred>,
    playing: Option<Ticket>,
    transitions: VecDeque<Transition>,
    part_starts: VecDeque<u64>,
    state: Option<Mind>,
    traces: VecDeque<Trace>,
}

impl Run {
    fn forget_where(&mut self, at: u64, erase: impl Fn(&str) -> bool) {
        let Some(s) = self.state.as_mut() else { return };
        let n = s.recent.len() + s.seen.len() + s.origins.len();
        s.recent
            .retain(|r| !r.subject.as_deref().is_some_and(&erase));
        s.seen.retain(|r| !r.subject.as_deref().is_some_and(&erase));
        // Erase the partner link, retaining an anonymous transient effect
        // until natural decay. Clearing memory must not rewrite intensity.
        let mut detached = false;
        for origin in &mut s.origins {
            if origin.key.strip_prefix("p:").is_some_and(&erase) {
                origin.key.clear();
                detached = true;
            }
        }
        if detached || n != s.recent.len() + s.seen.len() + s.origins.len() {
            s.version += 1;
            self.traces.clear();
            self.invalidate_at(at);
        }
    }
}

#[derive(Serialize)]
pub struct View {
    pub now: u64,
    pub revision: u64,
    pub version: u64,
    pub state: Option<Mind>,
    pub traces: VecDeque<Trace>,
    pub transitions: VecDeque<Transition>,
}

#[derive(Default)]
pub struct Host {
    runs: BTreeMap<String, Run>,
    next_ticket: u64,
}

impl Host {
    pub fn activity(&mut self, id: &str, at: u64, activity: Activity) {
        if activity == Activity::Offline && !self.runs.contains_key(id) {
            return;
        }
        let run = self.runs.entry(id.to_owned()).or_default();
        if run
            .transitions
            .back()
            .is_some_and(|last| last.at > at || last.activity == activity)
        {
            return;
        }
        if activity == Activity::Offline {
            run.invalidate_at(at);
        }
        let changes = &mut run.transitions;
        if let Some(last) = changes.back_mut() {
            if last.at == at {
                last.activity = activity;
                return;
            }
        }
        // When the producer is disconnected for a long time, discard the
        // oldest interval rather than charging its duration to another mode.
        if changes.len() == 128 {
            changes.pop_front();
        }
        changes.push_back(Transition { at, activity });
    }
    pub fn view(&self, id: &str, now: u64, revision: u64, tracking: bool) -> View {
        let run = self.runs.get(id);
        let state = run
            .and_then(|r| r.state.as_ref())
            .filter(|s| s.revision == revision);
        let traces = if tracking {
            run.map(|r| r.traces.clone()).unwrap_or_default()
        } else {
            VecDeque::new()
        };
        View {
            now,
            revision,
            version: state.map_or(0, |s| s.version),
            state: state.cloned(),
            transitions: run.map(|r| r.transitions.clone()).unwrap_or_default(),
            traces,
        }
    }
    pub fn forget_pair(&mut self, a: &str, b: &str, at: u64) {
        for (owner, peer) in [(a, b), (b, a)] {
            if let Some(run) = self.runs.get_mut(owner) {
                run.forget_where(at, |id| id == peer);
            }
        }
    }
    pub fn clear_partners(&mut self, at: u64) {
        for run in self.runs.values_mut() {
            run.forget_where(at, |_| true);
        }
    }
    pub fn retain(&mut self, ids: &BTreeSet<String>, at: u64) {
        for run in self.runs.values_mut() {
            run.forget_where(at, |id| !ids.contains(id));
        }
        self.runs.retain(|id, _| ids.contains(id));
    }
    pub fn clear_traces(&mut self, id: &str) {
        if let Some(run) = self.runs.get_mut(id) {
            run.traces.clear();
        }
    }
    pub fn trace(&mut self, id: &str, now: u64, trace: Value) -> bool {
        let Ok(trace) = serde_json::from_value::<Trace>(trace) else {
            return false;
        };
        if !trace.valid(now) {
            return false;
        }
        let traces = &mut self.runs.entry(id.to_owned()).or_default().traces;
        if traces.len() == 100 {
            traces.pop_front();
        }
        traces.push_back(trace);
        true
    }
    pub fn configure(&mut self, id: &str, old: &Snapshot, next: &Snapshot, at: u64) -> bool {
        let mut previous = old.local.clone();
        let mut local = next.local.clone();
        if let Some(obj) = previous.as_object_mut() {
            obj.remove("tracking");
        }
        if let Some(obj) = local.as_object_mut() {
            obj.remove("tracking");
        }
        if old.enabled && next.enabled && old.module == next.module && previous == local {
            if old.revision != next.revision {
                self.invalidate(id, at);
            }
            if let Some(state) = self.runs.get_mut(id).and_then(|r| r.state.as_mut()) {
                state.revision = next.revision;
            }
            if next.local["tracking"] != true {
                self.clear_traces(id)
            }
            return false;
        }
        self.runs.remove(id);
        old.enabled || next.enabled
    }
    pub fn current(&self, id: &str) -> Option<&Mind> {
        self.runs.get(id)?.state.as_ref()
    }
}

#[cfg(test)]
mod tests;
