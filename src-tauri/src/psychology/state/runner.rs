//! Serial commit boundary around the pure evaluator. Host callers supply
//! validated facts, catalog capabilities and monotonic time, never a new Mind.
use super::*;

pub(super) struct Ticket {
    id: String,
    event: MindEvent,
    version: u64,
    revision: u64,
    catalog: u64,
    visual: Value,
    expires: u64,
    chosen: Value,
    duration: u64,
}
impl Ticket {
    fn accepts(&self, revision: u64, now: u64, options: &Value) -> bool {
        self.revision == revision
            && self.expires > now
            && self.catalog == options["catalogRevision"].as_u64().unwrap_or(0)
            && self.visual == options["visualRevision"]
            && options["role"]
                .as_str()
                .is_none_or(|r| self.event.role.as_deref() == Some(r))
            && options["sessionId"]
                .as_str()
                .is_none_or(|r| self.event.session_id.as_deref() == Some(r))
            && options["segment"]
                .as_u64()
                .is_none_or(|n| self.chosen["target"]["segment"].as_u64() == Some(n))
            && options.get("actual").is_none_or(|a| {
                ["sourceId", "actionId"]
                    .iter()
                    .all(|k| a[*k] == self.chosen["target"][*k])
            })
    }
}

/// Stateless 32-bit integer mixer shared with seeded replay. The index is
/// advanced only when the selector actually needs a random draw.
pub fn trial_draw(seed: u32, index: u64) -> f64 {
    let mut x = seed.wrapping_add((index as u32).wrapping_add(1).wrapping_mul(0x9e3779b9));
    x = (x ^ (x >> 16)).wrapping_mul(0x21f0aaad);
    x = (x ^ (x >> 15)).wrapping_mul(0x735a2d97);
    f64::from(x ^ (x >> 15)) / 4294967296.
}

impl Run {
    pub(super) fn mode(&self, at: u64) -> Activity {
        self.transitions.iter().rev().find(|r| r.at <= at).map_or(
            if self.transitions.len() == 128 {
                Activity::Offline
            } else {
                Activity::Awake
            },
            |r| r.activity,
        )
    }

    pub(super) fn advance(&self, s: &mut Mind, module: &Value, now: u64) {
        if now <= s.at {
            return;
        }
        let mut activity = self.mode(s.at);
        for change in &self.transitions {
            if change.at <= s.at || change.at > now {
                continue;
            }
            life::advance(s, module, change.at, activity);
            activity = change.activity;
        }
        life::advance(s, module, now, activity);
    }

    pub(super) fn write(&mut self, s: Mind) {
        while self.transitions.get(1).is_some_and(|r| r.at <= s.at) {
            self.transitions.pop_front();
        }
        if self
            .playing
            .as_ref()
            .is_some_and(|ticket| ticket.expires <= s.at)
        {
            self.playing = None;
        }
        self.state = Some(s);
    }

    pub(super) fn invalidate_at(&mut self, at: u64) {
        for trace in &mut self.traces {
            trace.voice = None;
        }
        self.deferred = None;
        self.pending = None;
        self.playing = None;
        if let Some(s) = &mut self.state {
            // Keep the elapsed part of a painted nap until the next
            // advance. Reopening or a second revocation cannot extend it.
            s.rest_until = s.rest_until.min(at);
            for row in &mut s.history {
                if row.status == "playing" {
                    row.status = "cancelled".into()
                }
            }
            for row in &mut s.seen {
                row.lease = None
            }
        }
    }
}

impl Host {
    pub fn simulation(initial: Mind, seed: u32) -> Self {
        let owner = initial.owner.clone();
        let run = Run {
            seed: Some(seed),
            simulation: true,
            state: Some(initial),
            ..Run::default()
        };
        Self {
            runs: BTreeMap::from([(owner, run)]),
            next_ticket: 0,
        }
    }

    pub fn restore_numeric(
        &mut self,
        id: &str,
        module: &Value,
        snapshot: &Value,
    ) -> Result<(), String> {
        let run = self
            .runs
            .get_mut(id)
            .filter(|r| r.simulation)
            .ok_or("forbidden")?;
        let s = run.state.as_mut().ok_or("owner")?;
        s.restore_numeric(module, snapshot);
        Ok(())
    }

    /// Cancel tickets at the native clock boundary, including if the next
    /// read is after reopening and there has been no further stimulus.
    pub fn invalidate(&mut self, id: &str, at: u64) {
        if let Some(run) = self.runs.get_mut(id) {
            run.invalidate_at(at)
        }
    }

    /// Include originals with a dormant or closed window. Revocation
    /// still applies to their retained in-process state.
    pub fn initialized_owners(&self) -> Vec<String> {
        self.runs
            .iter()
            .filter(|(_, r)| !r.simulation && r.state.is_some())
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// Apply a newly authorized trait vector exactly at the change of
    /// permission or settlement. The previous rates apply only up to now.
    pub fn refresh_traits(
        &mut self,
        id: &str,
        snapshot: &Snapshot,
        offsets: &Value,
        now: u64,
    ) -> bool {
        let Some(module) = snapshot
            .module
            .as_ref()
            .filter(|_| snapshot.enabled && snapshot.problem.is_none())
        else {
            return false;
        };
        let Some(run) = self.runs.get_mut(id).filter(|r| !r.simulation) else {
            return false;
        };
        let Some(s) = run
            .state
            .as_ref()
            .filter(|s| s.revision == snapshot.revision && s.at <= now && now <= MAX_SAFE)
        else {
            return false;
        };
        let traits = effective::traits(module, &snapshot.local, offsets);
        if s.traits == traits {
            return false;
        }
        let mut next = s.clone();
        run.advance(&mut next, module, now);
        next.traits = traits;
        next.version += 1;
        // A tentative decision used the old inputs. A confirmed presentation
        // retains its history and the right to finish under the usual checks.
        run.pending = None;
        run.write(next);
        true
    }

    pub fn projected(
        &self,
        id: &str,
        module: &Value,
        now: u64,
        revision: u64,
        tracking: bool,
    ) -> View {
        let mut view = self.view(id, now, revision, tracking);
        if let Some(run) = self.runs.get(id) {
            if let Some(s) = &mut view.state {
                run.advance(s, module, now)
            }
        }
        if view.state.is_none() {
            view.state = Some(initial(id, module, revision, now))
        }
        view
    }

    fn checked(
        &self,
        event: &MindEvent,
        module: &Value,
        revision: u64,
        now: u64,
        options: &Value,
    ) -> Result<(Mind, bool), String> {
        let id = event.owner.as_str();
        if id.is_empty()
            || event.member.unwrap_or_default() != 0
            || options["owner"].as_str().is_some_and(|owner| owner != id)
        {
            return Err("owner".into());
        }
        if options["permitted"] == false || !source_allowed(&event.kind, &event.source) {
            return Err("forbidden".into());
        }
        if options["expectedRole"]
            .as_str()
            .is_some_and(|role| event.role.as_deref() != Some(role))
        {
            return Err("role".into());
        }
        let empty = Run::default();
        let run = self.runs.get(id).unwrap_or(&empty);
        let mut state = run
            .state
            .clone()
            .unwrap_or_else(|| initial(id, module, revision, event.at));
        if state.revision != revision
            || event.revision.is_some_and(|r| r != revision)
            || options["expectedVersion"]
                .as_u64()
                .is_some_and(|v| v != state.version)
        {
            return Err("revision".into());
        }
        if state.paused
            || run.mode(now) == Activity::Offline
            || run.mode(event.at) == Activity::Offline
        {
            return Err("paused".into());
        }
        if now > MAX_SAFE || now < state.at || !event.valid(id, now, revision, state.sequence + 1) {
            return Err(EXPIRED.into());
        }
        let stimulate = event.register(&mut state.seen, now, now)?;
        Ok((state, stimulate))
    }

    /// Preflight before advancing an external gesture recognizer. The host
    /// must keep the same serial lane until report commits the checked fact.
    pub fn check_event(
        &self,
        event: &MindEvent,
        module: &Value,
        revision: u64,
        now: u64,
        options: &Value,
    ) -> Result<bool, String> {
        self.checked(event, module, revision, now, options)
            .map(|(_, stimulate)| stimulate)
    }

    pub fn report(
        &mut self,
        event: &MindEvent,
        module: &Value,
        revision: u64,
        now: u64,
        options: &Value,
    ) -> Result<Value, String> {
        let (mut state, stimulate) = self.checked(event, module, revision, now, options)?;
        let id = event.owner.as_str();
        let empty = Run::default();
        let run = self.runs.get(id).unwrap_or(&empty);
        let before = state.version;
        let mut trace = json!({"traceId":event.root(),"before":before,"after":before,"reason":event.phase,"rules":[],"effects":[],"changes":[]});
        if !stimulate {
            state.sequence += 1;
            let run = self.runs.entry(id.into()).or_default();
            if event.phase == "cancel" {
                run.cancel_feedback(event);
            }
            run.write(state);
            return Ok(json!({"kind":event.kind,"version":before,"trace":trace,"decision":null}));
        }
        run.advance(&mut state, module, event.at);
        if !run.simulation {
            // Authorized growth can update effective traits without changing
            // the recipe revision. Advance the old interval before applying it.
            state.traits = effective::traits(module, &Value::Null, &Value::Null);
        }
        affect::appraise(&mut state, module, event, options, &mut trace);
        state.sequence += 1;
        state.version += 1;
        if state.recent.len() == 32 {
            state.recent.remove(0);
        }
        state.recent.push(Recent {
            root_id: event.root().into(),
            kind: event.kind.clone(),
            subject: event.subject.clone(),
            role: event.role.clone(),
            at: state.at,
            expires: state.at + 600_000,
            salience: 1.,
            result: if event.kind.ends_with(".completed") {
                "completed".into()
            } else {
                "perceived".into()
            },
        });
        run.advance(&mut state, module, now);
        trace["reason"] = json!("perceived");
        trace["after"] = json!(state.version);

        let choice = self.offer(&state, module, event, options)?;
        let run = self.runs.entry(id.into()).or_default();
        run.defer_feedback(event, module, options);
        let version = state.version;
        run.write(state);
        if options["tracking"] == true {
            self.record_event(event, now, &trace, &choice, module, options)
        }
        Ok(json!({"kind":event.kind,"version":version,"trace":trace,"decision":choice}))
    }

    pub(super) fn offer(
        &mut self,
        state: &Mind,
        module: &Value,
        event: &MindEvent,
        options: &Value,
    ) -> Result<Value, String> {
        let id = event.owner.as_str();
        let now = state.at;
        let revision = state.revision;
        let empty = Run::default();
        let run = self.runs.get(id).unwrap_or(&empty);
        let mut seed = run.seed;
        let index = if run.simulation {
            options["randomIndex"].as_u64().unwrap_or(run.index)
        } else {
            run.index
        };
        let mut choice = decision::decide(state, module, event, options, index, || {
            if let Some(x) = options["seedRandom"].as_f64() {
                return Ok(x);
            }
            let value = match seed {
                Some(value) => value,
                None => {
                    let value = getrandom::u32().map_err(|_| "random")?;
                    seed = Some(value);
                    value
                }
            };
            Ok(trial_draw(value, index))
        })?;
        let run = self.runs.entry(id.into()).or_default();
        run.seed = seed;
        if choice.get("draw").is_some() {
            run.index = index.saturating_add(1)
        }
        run.pending = None;
        if let Some(chosen) = choice.get("chosen").cloned() {
            self.next_ticket = self.next_ticket.wrapping_add(1);
            let ticket_id = format!("d:{}:{}:{}", self.next_ticket, revision, state.version);
            choice["decisionId"] = json!(ticket_id);
            run.pending = Some(Ticket {
                id: ticket_id,
                event: event.clone(),
                version: state.version,
                revision,
                catalog: options["catalogRevision"].as_u64().unwrap_or(0),
                visual: options["visualRevision"].clone(),
                expires: event.expires.min(now + 3000),
                chosen,
                duration: options["durationMs"]
                    .as_u64()
                    .unwrap_or(60_000)
                    .clamp(1, 3_600_000),
            });
        }
        Ok(choice)
    }

    /// The host has already checked the caller's window and actual resource.
    /// Recheck the opaque ticket and all revisions before mutating anything.
    #[allow(clippy::too_many_arguments)]
    pub fn ack(
        &mut self,
        id: &str,
        module: &Value,
        revision: u64,
        now: u64,
        decision_id: &str,
        stage: &str,
        options: &Value,
    ) -> Result<u64, String> {
        let run = self.runs.get_mut(id).ok_or("owner")?;
        let mut state = run.state.clone().ok_or("owner")?;
        if now < state.at || now > MAX_SAFE || state.paused || run.mode(now) == Activity::Offline {
            return Err(EXPIRED.into());
        }
        let pending = run.pending.as_ref().is_some_and(|t| t.id == decision_id);
        let ticket = if pending { &run.pending } else { &run.playing };
        let ticket = ticket
            .as_ref()
            .filter(|t| t.id == decision_id)
            .ok_or(EXPIRED)?;
        if state.revision != revision || !ticket.accepts(revision, now, options) {
            return Err(EXPIRED.into());
        }
        let event = ticket.event.clone();
        let permitted = options["permitted"] != false;
        let before = state.version;
        let tracking = options["tracking"] == true;
        let mut rows = Vec::new();
        if tracking {
            let mut action = diagnostics::action(&ticket.chosen, "painted");
            if pending && stage != "playing" {
                // The resolved target was only proposed. There was no paint.
                action["actual"] = Value::Null;
                action["metrics"] = json!({});
                action["reason"] = json!("not-started");
            } else if !pending && (stage != "completed" || !permitted) {
                action["reason"] = json!("interrupted");
            }
            rows.push(action);
        }
        let rest = state.needs.get("rest").copied();
        let resting = state.rest_until > state.at;
        run.advance(&mut state, module, now);
        if tracking && resting && !pending {
            if let (Some(previous), Some(&current)) = (rest, state.needs.get("rest")) {
                if current < previous {
                    rows.push(diagnostics::need(
                        "rest",
                        "interval-recovery",
                        previous,
                        current,
                    ));
                }
            }
        }
        let status = match (pending, stage) {
            (true, "playing") if permitted && ticket.version == state.version => {
                let mut ticket = run.pending.take().expect("matched ticket");
                ticket.expires = now
                    + options["durationMs"]
                        .as_u64()
                        .unwrap_or(ticket.duration)
                        .clamp(1, 3_600_000);
                for r in &mut state.history {
                    if r.status == "playing" {
                        r.status = "cancelled".into()
                    }
                }
                if state.history.len() == 64 {
                    state.history.remove(0);
                }
                state.history.push(History {
                    decision_id: ticket.id.clone(),
                    intent_id: ticket.chosen["intentId"]
                        .as_str()
                        .unwrap_or_default()
                        .into(),
                    at: now,
                    until: now.saturating_add(ticket.chosen["cooldownMs"].as_u64().unwrap_or(0)),
                    expires: ticket.expires,
                    status: stage.into(),
                });
                state.rest_until = if life::resting(&state, module, &ticket.chosen) {
                    ticket.expires
                } else {
                    0
                };
                run.playing = Some(ticket);
                "playing"
            }
            (true, "cancelled" | "failed") => {
                run.pending = None;
                "cancelled"
            }
            (false, "completed" | "cancelled" | "failed") => {
                let row = state
                    .history
                    .iter_mut()
                    .find(|r| {
                        r.decision_id == decision_id && r.status == "playing" && r.expires > now
                    })
                    .ok_or(EXPIRED)?;
                let status = if stage == "completed" && permitted {
                    "completed"
                } else {
                    "cancelled"
                };
                row.status = status.into();
                let intent = row.intent_id.clone();
                if status == "completed" {
                    life::recover(&mut state, module, &intent, |key, reason, from, to| {
                        if tracking {
                            rows.push(diagnostics::need(key, reason, from, to));
                        }
                    });
                    if tracking && rows.len() == 1 {
                        rows[0]["reason"] = json!("no-recovery");
                    }
                }
                state.rest_until = 0;
                run.playing = None;
                status
            }
            _ => return Err("stage".into()),
        };
        state.version += 1;
        run.write(state);
        if tracking {
            let recorded = self.trace(id,now,json!({"traceId":event.root(),"kind":event.kind,"source":event.source,
                "at":now,"before":before,"after":before+1,"stage":if status=="playing"{"execution"}else{"settlement"},
                "reason":status,"rows":rows}));
            if recorded && status == "playing" && options["voiceReceipt"] == true {
                if let Some(trace) = self.runs.get_mut(id).and_then(|r| r.traces.back_mut()) {
                    trace.voice = Some(voice::VoicePermit {
                        decision: decision_id.into(),
                        started: false,
                    });
                }
            }
        }
        Ok(before + 1)
    }

    pub(super) fn record_event(
        &mut self,
        event: &MindEvent,
        now: u64,
        trace: &Value,
        choice: &Value,
        module: &Value,
        options: &Value,
    ) {
        let touch = &options["touch"];
        let mut rows = Vec::new();
        if event.kind.starts_with("touch.") && touch.is_object() {
            let locked = touch["locked"] == true;
            rows.push(
                json!({"id":"touch","reason":if locked {"locked"} else {"touch-round"},
                "metrics":{"count":touch["count"],"quick":touch["quick"],"anger":touch["anger"],
                    "locked":u8::from(locked)}}),
            );
        }
        for change in list(&trace["changes"]) {
            let metrics: BTreeMap<_, _> = [
                "source",
                "before",
                "requested",
                "applied",
                "remaining",
                "raw",
                "clipped",
                "after",
            ]
            .into_iter()
            .filter_map(|k| Some((k, change[k].as_f64()?)))
            .collect();
            let reason = change["limited"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("applied");
            rows.push(json!({"id":change["key"],"reason":reason,"metrics":metrics}));
        }
        for hit in list(&trace["rules"]) {
            rows.push(json!({"id":hit["id"],"reason":hit["result"]}));
        }
        let mut record = json!({"traceId":event.root(),"kind":event.kind,"source":event.source,"at":now,
            "before":trace["before"],"after":trace["after"],"stage":"event","reason":"perceived","metrics":{}});
        if trace["reason"] == "perceived" {
            diagnostics::rows(&mut record, rows.len(), rows.into_iter().enumerate());
            self.trace(&event.owner, now, record.clone());
        }
        record["stage"] = json!("decision");
        record["reason"] = choice["reason"].clone();
        record["metrics"] = json!({"chance":choice["chance"],"quiet":choice["quiet"],
            "temperature":choice["temperature"],"randomIndex":choice["randomIndex"]});
        diagnostics::decision(&mut record, choice, module);
        if let Some(x) = choice.get("draw") {
            record["metrics"]["draw"] = x.clone()
        }
        self.trace(&event.owner, now, record);
    }
}
