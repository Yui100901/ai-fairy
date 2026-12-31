//! Per-original, memory-only state for the TS appraisal engine. A read has no
//! side effects. Native code owns identity, the clock, revisions and receipts.
use super::{schema::SCHEMA, Snapshot};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

const EXPIRED: &str = "心理事件已过期、重复或不属于当前原件";
const INVALID: &str = "心理状态不符合协议";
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
fn unit(n: f64) -> bool {
    (0.0..=100.0).contains(&n)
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
    let expected = match kind {
        "pet.idle" => "clock",
        "pet.summon" | "pet.arrive" => "house",
        _ if kind.starts_with("social.") => "social",
        _ if kind.starts_with("work.") || kind.starts_with("chat.") => "work",
        _ if kind.starts_with("attention.") => "attention",
        _ => "window",
    };
    source == expected
}

#[derive(Debug, Deserialize)]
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
    member: Option<u8>,
    revision: Option<u64>,
    sequence: Option<u64>,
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
                    || seen
                        .iter()
                        .any(|r| r.kind == self.kind && r.root_id == self.root())
                {
                    return Err(EXPIRED.into());
                }
                if seen.len() >= 128 {
                    return Err("心理事件暂存已满".into());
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
    key: String,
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
    origins: Vec<Origin>,
    recent: Vec<Recent>,
    seen: Vec<Seen>,
    history: Vec<History>,
    paused: bool,
    sequence: u64,
}

fn known(map: &BTreeMap<String, f64>, domain: &Value) -> bool {
    map.iter().all(|(k, v)| domain.get(k).is_some() && unit(*v))
}

impl Mind {
    fn valid(&self, now: u64) -> bool {
        let traits = &SCHEMA["$defs"]["traits"]["properties"];
        let emotions = &SCHEMA["properties"]["response"]["properties"];
        let needs = &SCHEMA["properties"]["needs"]["properties"];
        instant(self.at, now)
            && self.version <= MAX_SAFE
            && self.sequence <= MAX_SAFE
            && self.traits.len() == 8
            && known(&self.traits, traits)
            && self.emotion.len() == 10
            && known(&self.emotion, emotions)
            && known(&self.needs, needs)
            && self.active.len() <= 10
            && self.active.iter().all(|k| self.emotion.contains_key(k))
            && self.urgent.len() <= 7
            && self.urgent.iter().all(|k| self.needs.contains_key(k))
            && (-100.0..=100.0).contains(&self.mood.valence)
            && unit(self.mood.arousal)
            && self.need_usage.len() <= 7
            && self.need_usage.iter().all(|r| {
                needs.get(&r.need).is_some()
                    && r.count <= 1000
                    && r.day <= MAX_SAFE
                    && r.until <= now + 86_400_000
            })
            && self.origins.len() <= 32
            && self.origins.iter().all(|o| {
                o.key.len() <= 90
                    && (code(&o.key) || event_id(&o.key))
                    && known(&o.effects, emotions)
            })
            && self.seen.len() <= 128
            && self.recent.len() <= 32
            && self.history.len() <= 64
            && serde_json::to_vec(self).is_ok_and(|b| b.len() <= 131072)
    }

    fn valid_receipt(&self, old: &Mind) -> bool {
        if self.sequence != old.sequence || self.at < old.at || self.version != old.version + 1 {
            return false;
        }
        let mut history: Vec<_> = old
            .history
            .iter()
            .filter(|r| r.until > self.at || r.expires > self.at)
            .cloned()
            .collect();
        if let Some(row) = self.history.last().filter(|row| {
            row.status == "playing"
                && row.at == self.at
                && !old
                    .history
                    .iter()
                    .any(|prior| prior.decision_id == row.decision_id)
        }) {
            if !code(&row.intent_id)
                || row.expires <= self.at
                || row.expires > self.at + 3_600_000
                || row.until < self.at
                || row.until > self.at + 86_400_000
                || old
                    .recent
                    .last()
                    .is_none_or(|r| row.decision_id != format!("{}:{}", r.root_id, old.version))
            {
                return false;
            }
            if history.len() >= 64 {
                history.remove(0);
            }
            history.push(row.clone());
        } else {
            let Some((prev, new)) = history
                .iter_mut()
                .zip(&self.history)
                .find(|(a, b)| a.status != b.status)
            else {
                return false;
            };
            if prev.status != "playing"
                || prev.expires <= self.at
                || !matches!(new.status.as_str(), "completed" | "cancelled")
            {
                return false;
            }
            prev.status.clone_from(&new.status);
        }
        history == self.history
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct TraceRow {
    id: String,
    reason: String,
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
}

fn valid_metrics(values: &BTreeMap<String, f64>) -> bool {
    values.len() <= 32 && values.iter().all(|(k, v)| code(k) && v.is_finite())
}
impl Trace {
    fn valid(&self, now: u64) -> bool {
        code(&self.trace_id)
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
            && self
                .rows
                .iter()
                .all(|row| code(&row.id) && code(&row.reason) && valid_metrics(&row.metrics))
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
    transitions: VecDeque<Transition>,
    state: Option<Mind>,
    traces: VecDeque<Trace>,
}

impl Run {
    fn forget_where(&mut self, erase: impl Fn(&str) -> bool) {
        let Some(s) = self.state.as_mut() else { return };
        let n = s.recent.len() + s.seen.len() + s.origins.len();
        s.recent
            .retain(|r| !r.subject.as_deref().is_some_and(&erase));
        s.seen.retain(|r| !r.subject.as_deref().is_some_and(&erase));
        s.origins
            .retain(|r| !r.key.strip_prefix("p:").is_some_and(&erase));
        if n != s.recent.len() + s.seen.len() + s.origins.len() {
            s.version += 1;
            self.traces.clear();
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
pub struct Host(BTreeMap<String, Run>);

impl Host {
    pub fn activity(&mut self, id: &str, at: u64, activity: Activity) {
        if activity == Activity::Offline && !self.0.contains_key(id) {
            return;
        }
        let changes = &mut self.0.entry(id.to_owned()).or_default().transitions;
        if let Some(last) = changes.back_mut() {
            if last.at > at || last.activity == activity {
                return;
            }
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
        let run = self.0.get(id);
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
    pub fn forget_pair(&mut self, a: &str, b: &str) {
        for (owner, peer) in [(a, b), (b, a)] {
            if let Some(run) = self.0.get_mut(owner) {
                run.forget_where(|id| id == peer);
            }
        }
    }
    pub fn clear_partners(&mut self) {
        for run in self.0.values_mut() {
            run.forget_where(|_| true);
        }
    }
    pub fn retain(&mut self, ids: &BTreeSet<String>) {
        for run in self.0.values_mut() {
            run.forget_where(|id| !ids.contains(id));
        }
        self.0.retain(|id, _| ids.contains(id));
    }
    pub fn clear_traces(&mut self, id: &str) {
        if let Some(run) = self.0.get_mut(id) {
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
        let traces = &mut self.0.entry(id.to_owned()).or_default().traces;
        if traces.len() == 100 {
            traces.pop_front();
        }
        traces.push_back(trace);
        true
    }
    pub fn configure(&mut self, id: &str, old: &Snapshot, next: &Snapshot) -> bool {
        let mut previous = old.local.clone();
        let mut local = next.local.clone();
        if let Some(obj) = previous.as_object_mut() {
            obj.remove("tracking");
        }
        if let Some(obj) = local.as_object_mut() {
            obj.remove("tracking");
        }
        if old.enabled && next.enabled && old.module == next.module && previous == local {
            if let Some(state) = self.0.get_mut(id).and_then(|r| r.state.as_mut()) {
                state.revision = next.revision;
            }
            if next.local["tracking"] != true {
                self.clear_traces(id)
            }
            return false;
        }
        self.0.remove(id);
        old.enabled || next.enabled
    }
    pub fn current(&self, id: &str) -> Option<&Mind> {
        self.0.get(id)?.state.as_ref()
    }
    pub fn commit(
        &mut self,
        id: &str,
        now: u64,
        revision: u64,
        expected: u64,
        mut state: Mind,
        event: Option<&MindEvent>,
    ) -> Result<u64, String> {
        let previous = self.current(id);
        if previous.map_or(0, |s| s.version) != expected
            || state.owner != id
            || state.revision != revision
            || !state.valid(now)
            || state.paused
            || previous.is_some_and(|old| old.at > state.at || old.revision != revision)
        {
            return Err(INVALID.into());
        }
        let mut seen = previous.map(|s| s.seen.clone()).unwrap_or_default();
        let mut recent = previous.map(|s| s.recent.clone()).unwrap_or_default();
        recent.retain(|item| item.expires > state.at);
        if let Some(e) = event {
            let sequence = previous.map_or(1, |s| s.sequence + 1);
            if state.sequence != sequence || !e.valid(id, now, revision, sequence) {
                return Err(EXPIRED.into());
            }
            let stimulus = e.register(&mut seen, e.at, now)?;
            if !stimulus {
                let mut old = previous.ok_or(EXPIRED)?.clone();
                old.seen = seen;
                old.sequence = sequence;
                state = old;
            } else {
                if state.version != expected + 1 || state.at < e.at {
                    return Err(INVALID.into());
                }
                let at = previous.map_or(e.at, |s| s.at.max(e.at));
                if recent.len() >= 32 {
                    recent.remove(0);
                }
                recent.push(Recent {
                    root_id: e.root().to_owned(),
                    kind: e.kind.clone(),
                    subject: e.subject.clone(),
                    role: e.role.clone(),
                    result: if e.kind.ends_with(".completed") {
                        "completed".into()
                    } else {
                        "perceived".into()
                    },
                    at,
                    expires: at.saturating_add(600_000),
                    salience: 1.,
                });
                state.history = previous
                    .into_iter()
                    .flat_map(|s| s.history.iter())
                    .filter(|r| r.until > state.at || r.expires > state.at)
                    .cloned()
                    .collect();
                state.recent = recent;
                state.seen = seen;
            }
        } else {
            let old = previous.ok_or(EXPIRED)?;
            if !state.valid_receipt(old) {
                return Err(EXPIRED.into());
            }
            state.recent = recent;
            state.seen = seen.into_iter().filter(|s| s.until > state.at).collect();
        }
        let version = state.version;
        let run = self.0.entry(id.to_owned()).or_default();
        while run
            .transitions
            .get(1)
            .is_some_and(|next| next.at <= state.at)
        {
            run.transitions.pop_front();
        }
        run.state = Some(state);
        Ok(version)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn activity_intervals_are_ordered_bounded_and_scoped_to_the_original() {
        let mut host = Host::default();
        host.activity("b", 5, Activity::Offline);
        assert!(host.view("b", 10, 7, false).transitions.is_empty());
        host.activity("a", 2, Activity::Awake);
        host.activity("a", 3, Activity::Sleep);
        host.activity("a", 4, Activity::Sleep);
        host.activity("a", 1, Activity::Offline);
        host.activity("a", 6, Activity::Offline);
        let rows = host.view("a", 9, 7, false).transitions;
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[1].at, 3);
        assert_eq!(rows[2].activity, Activity::Offline);
        for at in 10..300 {
            let mode = if at % 2 == 0 {
                Activity::Awake
            } else {
                Activity::Sleep
            };
            host.activity("a", at, mode);
        }
        assert_eq!(host.view("a", 300, 7, false).transitions.len(), 128);
    }

    fn first() -> (Mind, MindEvent) {
        let state = serde_json::from_value(json!({
            "owner":"a","version":1,"revision":7,"sequence":1,"at":10,
            "traits":{"extraversion":40,"courage":20,"sensitivity":80,"friendliness":70,
                "mischief":50,"curiosity":60,"activity":45,"attachment":60},
            "emotion":{"joy":0,"anger":0,"sadness":0,"fear":50.7,"surprise":0,"curiosity":0,
                "affection":0,"jealousy":0,"embarrassment":0,"boredom":0},
            "mood":{"valence":0,"arousal":20},"active":["fear"],"needs":{},"urgent":[],
            "paused":false,"history":[],"needUsage":[],"origins":[],"recent":[],"seen":[]
        }))
        .unwrap();
        let event = serde_json::from_value(json!({
            "owner":"a","source":"window","kind":"lift.shake.confirmed",
            "eventId":"shake-1","phase":"start","at":10,"expires":2010
        }))
        .unwrap();
        (state, event)
    }

    #[test]
    fn receipt_cannot_double_spend_stimulus_or_presentation() {
        let mut host = Host::default();
        let (state, event) = first();
        host.commit("a", 10, 7, 0, state.clone(), Some(&event))
            .unwrap();
        assert!(host
            .commit("a", 11, 7, 0, state.clone(), Some(&event))
            .is_err());
        let mut next = state.clone();
        next.version = 2;
        next.sequence = 2;
        assert!(host
            .commit("a", 11, 7, 1, next.clone(), Some(&event))
            .is_err());
        next.sequence = 1;
        assert!(host.commit("a", 11, 7, 1, next.clone(), None).is_err());
        next.history.push(History {
            decision_id: "shake-1:1".into(),
            intent_id: "watch".into(),
            at: 10,
            until: 2000,
            expires: 2010,
            status: "playing".into(),
        });
        host.commit("a", 12, 7, 1, next.clone(), None).unwrap();
        next.version = 3;
        next.history[0].status = "completed".into();
        host.commit("a", 13, 7, 2, next.clone(), None).unwrap();
        next.version += 1;
        assert!(host.commit("a", 14, 7, 3, next, None).is_err());
        assert!(host.view("b", 14, 7, true).state.is_none());
        host.retain(&BTreeSet::from(["b".to_owned()]));
        assert!(host.current("a").is_none());
    }

    #[test]
    fn renew_and_cancel_never_change_state_or_reopen_the_lease() {
        let mut host = Host::default();
        let (mut state, mut event) = first();
        host.commit("a", 10, 7, 0, state.clone(), Some(&event))
            .unwrap();
        state.emotion.insert("fear".into(), 0.);
        for i in 1..=21 {
            state.sequence += 1;
            event.phase = if i == 21 {
                "cancel".into()
            } else {
                "renew".into()
            };
            event.at += 1;
            event.expires += 1;
            assert_eq!(
                host.commit("a", event.at, 7, 1, state.clone(), Some(&event))
                    .unwrap(),
                1
            );
        }
        state.sequence += 1;
        assert!(host.commit("a", 50, 7, 1, state, Some(&event)).is_err());
        let result = host.current("a").unwrap();
        assert_eq!(result.emotion["fear"], 50.7);
        assert_eq!(result.recent.len(), 1);
        assert!(result.seen[0].lease.is_none());
    }

    #[test]
    fn invalid_source_clock_revision_and_role_inputs_are_rejected() {
        let mut host = Host::default();
        let (mut state, mut event) = first();
        assert!(host
            .commit("b", 10, 7, 0, state.clone(), Some(&event))
            .is_err());
        assert!(host
            .commit("a", 10, 6, 0, state.clone(), Some(&event))
            .is_err());
        assert!(host
            .commit("a", 9, 7, 0, state.clone(), Some(&event))
            .is_err());
        assert!(host
            .commit("a", 2010, 7, 0, state.clone(), Some(&event))
            .is_err());
        event.member = Some(1);
        assert!(host
            .commit("a", 10, 7, 0, state.clone(), Some(&event))
            .is_err());
        event.member = None;
        event.source = "social".into();
        assert!(host
            .commit("a", 10, 7, 0, state.clone(), Some(&event))
            .is_err());
        event.source = "window".into();
        event.role = Some("invalid".into());
        assert!(host
            .commit("a", 10, 7, 0, state.clone(), Some(&event))
            .is_err());
        event.role = None;
        state.emotion.insert("fear".into(), 101.);
        assert!(host.commit("a", 10, 7, 0, state, Some(&event)).is_err());
        assert!(host.current("a").is_none());
    }

    #[test]
    fn tracing_is_bounded_read_only_and_rejects_free_text() {
        let mut host = Host::default();
        let (state, event) = first();
        host.commit("a", 10, 7, 0, state, Some(&event)).unwrap();
        let original = Snapshot {
            enabled: true,
            revision: 7,
            ..Default::default()
        };
        let tracing = Snapshot {
            revision: 8,
            local: json!({"tracking":true}),
            ..original.clone()
        };
        assert!(!host.configure("a", &original, &tracing));
        let mut trace = json!({"traceId":"shake-1","at":10,"kind":"lift.shake.confirmed",
            "source":"window","before":0,"after":1,"stage":"event","reason":"perceived"});
        for i in 0..101 {
            trace["before"] = json!(i);
            assert!(host.trace("a", 10, trace.clone()));
            assert_eq!(host.view("a", 10 + i, 8, true).version, 1);
        }
        trace["url"] = json!("http://invalid.example");
        assert!(!host.trace("a", 10, trace.clone()));
        trace.as_object_mut().unwrap().remove("url");
        trace["reason"] = json!("a private sentence");
        assert!(!host.trace("a", 10, trace));
        let result = host.view("a", 200, 8, true);
        assert_eq!(result.traces.len(), 100);
        assert_eq!(result.traces.front().unwrap().before, 1);
        assert_eq!(result.state.unwrap().at, 10);
        assert!(!host.configure("a", &tracing, &original));
        assert!(host.view("a", 200, 7, true).traces.is_empty());
        assert!(host.configure("a", &original, &Snapshot::default()));
        assert!(host.current("a").is_none());
    }
}
