//! Detached, deterministic rehearsals. Only synthetic actors and a validated
//! draft enter. The same Host, touch rounds, memory, witness and settlement
//! functions as desktop life run without a database or a desktop coordinator.
use super::{
    state::{initial, project, resolve, Activity, Host, Mind, MindEvent},
    touch::Touch,
    Snapshot,
};
use crate::{
    actions::builtin,
    bonds::{Bond, Clock, Event, Policy, Simulation},
    social::{memory::recall, observer::Witness, Action, Member, Rect, Settlement, Temperament},
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

const INVALID: &str = "请检查试算版本、角色、事件及数值范围";
const LIMIT: &str = "试算数据过大，请缩短时间轴或减少候选";
const CANCELLED: &str = "已取消试算";
const DAY: u64 = 86_400_000;
const MAX_STEPS: usize = 64;
const MAX_OUTPUT: usize = 2 * 1024 * 1024;

// No waiting queue or retained result. A cancelled worker still counts until
// it exits, including unwinding. No computation happens under this lock.
static ACTIVE: Mutex<BTreeMap<String, Arc<AtomicBool>>> = Mutex::new(BTreeMap::new());
pub struct Job {
    id: String,
    stop: Arc<AtomicBool>,
}
impl Job {
    pub fn reserve(id: String) -> Result<Self, String> {
        if id.is_empty()
            || id.len() > 64
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(INVALID.into());
        }
        let mut active = ACTIVE.lock().map_err(|_| INVALID)?;
        if active.len() >= 2 || active.contains_key(&id) {
            return Err("试算任务已满，请稍后重试".into());
        }
        let stop = Arc::new(AtomicBool::new(false));
        active.insert(id.clone(), stop.clone());
        Ok(Self { id, stop })
    }
    pub fn run(self, request: Value) -> Result<Value, String> {
        self.run_with_checkpoint(request, || {})
    }

    fn run_with_checkpoint(self, request: Value, checkpoint: impl Fn()) -> Result<Value, String> {
        let mut result = run(request, || {
            checkpoint();
            self.stop.load(Ordering::Relaxed)
        })?;
        result["jobId"] = json!(self.id);
        Ok(result)
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            active.remove(&self.id);
        }
    }
}
pub fn cancel(id: &str) {
    if let Ok(active) = ACTIVE.lock() {
        if let Some(flag) = active.get(id) {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

mod contract;
mod handoff;
use contract::*;
use handoff::Feedback;

struct Participant {
    snapshot: Snapshot,
    module: Value,
    host: Host,
    touch: Touch,
    seed: u32,
    touch_index: u64,
    feedback: Feedback,
    actions: Option<Vec<String>>,
    idle: super::idle::IdleUse,
}
impl Participant {
    fn mind(&self, who: Actor, now: u64) -> Mind {
        project(
            self.host.current(who.id()).expect("isolated actor"),
            &self.module,
            now,
            Activity::Awake,
        )
    }
    fn apply_traits(&mut self, who: Actor, traits: &Value) -> Result<(), String> {
        if let Some(fields) = traits.as_object() {
            for (key, value) in fields {
                self.snapshot.local["traits"][key] = value.clone();
            }
            self.module = resolve(&self.snapshot, &Value::Null)["module"].take();
            self.host.restore_numeric(
                who.id(),
                &self.module,
                &json!({"traits":self.module["traits"]}),
            )?;
        }
        Ok(())
    }
}

#[derive(Default)]
struct Lab {
    cast: BTreeMap<Actor, Participant>,
    pairs: BTreeMap<(Actor, Actor), Bond>,
    growth: Simulation,
    draw: Option<f64>,
    now: u64,
}
fn pair(a: Actor, b: Actor) -> (Actor, Actor) {
    (a.min(b), a.max(b))
}
impl Lab {
    fn new(request: &Request, contrast: Option<&Contrast>) -> Self {
        let mut lab = Self {
            draw: request.script.draw,
            ..Self::default()
        };
        let script = &request.script;
        let value = |key: &str| contrast.filter(|c| c.field == key).map(|c| c.value);
        let mut snapshot = Snapshot {
            enabled: true,
            revision: script.revision,
            module: Some(request.config.clone()),
            local: if request.local.is_null() {
                json!({"growth":"enabled"})
            } else {
                request.local.clone()
            },
            problem: None,
        };
        if let Some(ms) = value("halfLifeMs") {
            snapshot.module.as_mut().unwrap()["response"]["fear"]["halfLifeMs"] = json!(ms)
        }
        if let Some(growth) = value("growth") {
            snapshot.local["growth"] = json!(if growth == 1 { "enabled" } else { "off" })
        }
        let base = resolve(&snapshot, &request.offsets);
        for &id in &ACTORS[..script.size] {
            let empty = Start::default();
            let input = script.initial.get(&id).unwrap_or(&empty);
            let mut profile = snapshot.clone();
            if let Some(enabled) = input.comfort {
                profile.local["programs"]["comfort-in-place"]["enabled"] = json!(enabled);
            }
            let mut mind = initial(id.id(), &base["module"], script.revision, 0);
            if id == Actor::A {
                mind.restore_numeric(&base["module"], &request.copy);
            }
            mind.restore_numeric(&base["module"],&json!({
                "traits":{"courage":value("courage").or(input.courage.map(u32::from)),"sensitivity":input.sensitivity,"friendliness":input.friendliness},
                "emotion":{"fear":input.fear},"needs":{"rest":input.rest},"mood":{"arousal":input.arousal}
            }));
            profile.local["traits"] = json!(mind.traits);
            let module = resolve(&profile, &Value::Null)["module"].take();
            let seed = id.seed(script.seed);
            lab.cast.insert(
                id,
                Participant {
                    snapshot: profile,
                    module,
                    host: Host::simulation(mind, seed),
                    touch: Touch::default(),
                    seed,
                    touch_index: 0,
                    feedback: Feedback::default(),
                    actions: input.actions.clone(),
                    idle: Default::default(),
                },
            );
            for &other in &ACTORS[..script.size] {
                if other == id {
                    continue;
                }
                if let Some(trust) =
                    value("trust").or(input.trust.get(&other).copied().map(u32::from))
                {
                    lab.pairs.entry(pair(id, other)).or_default().seed_trust(
                        id.id(),
                        other.id(),
                        f64::from(trust),
                    )
                }
            }
        }
        lab
    }
    fn view(&self, frame: Option<Value>) -> Value {
        let mut cast = json!({});
        for (&id, actor) in &self.cast {
            let mind = actor.mind(id, self.now);
            let mut state = json!(mind);
            let fields = state.as_object_mut().unwrap();
            fields.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "traits"
                        | "emotion"
                        | "needs"
                        | "mood"
                        | "active"
                        | "urgent"
                        | "origins"
                        | "at"
                        | "recent"
                )
            });
            fields.insert(
                "needReadings".into(),
                actor.host.need_readings(&mind, &actor.module),
            );
            if let Some(events) = fields.get_mut("recent").and_then(Value::as_array_mut) {
                if events.len() > 1 {
                    events.drain(..events.len() - 1);
                }
            }
            let mut trust = json!({});
            for &other in self.cast.keys() {
                if let Some(n) = self.trust(id, other) {
                    trust[other.id()] = json!(n)
                }
            }
            cast[id.id()] =
                json!({"state":state,"trust":trust,"development":self.growth.view(id.id())});
        }
        json!({"at":self.now,"cast":cast,"frame":frame})
    }
    fn trust(&self, owner: Actor, peer: Actor) -> Option<f64> {
        self.pairs
            .get(&pair(owner, peer))?
            .direction(owner.id(), peer.id(), self.now as i64)?
            .trust
    }

    fn observation(&self, who: Actor, peer: Actor, index: u64) -> Option<Value> {
        let guest = &self.cast[&who];
        let (&helper, profile) = self
            .cast
            .iter()
            .find(|(id, _)| **id != who && **id != peer)?;
        let member = |id: Actor| Member {
            id: id.id().into(),
            label: id.id().into(),
            screen: "sandbox".into(),
            scale: 1.,
            sampled_at: self.now,
            initiate: true,
            respond: true,
            body: Rect {
                width: 1.,
                height: 1.,
                ..Default::default()
            },
            ..Default::default()
        };
        let result = Witness {
            helper: &member(helper),
            guest: &member(who),
            helper_profile: &profile.snapshot,
            guest_profile: &guest.snapshot,
            trust_to_helper: self.trust(who, helper),
            distance_factor: 1.,
            relationship_factor: 1.,
        }
        .observe(
            self.now,
            &Settlement {
                interaction: index,
                segment: 0,
                action: Action::Retreat,
                ids: [peer.id().into(), who.id().into()],
            },
        );
        Some(match result {
            Ok(offer) => {
                json!({"reason":"eligible","program":"comfort-in-place","rule":offer.rule})
            }
            Err(reason) => json!({"reason":reason}),
        })
    }

    fn settle(&mut self, step: &Step, index: u64, frame: &mut Value) -> Result<(), String> {
        let (peer, who) = (step.peer, step.who);
        let ids = [peer.id(), who.id()];
        let event = match step.kind.as_str() {
            "social.retreat.completed" => Event::Retreat,
            "social.comfort.completed" => Event::Comfort,
            _ => Event::Paper,
        };
        let policies = [peer, who].map(|id| Some(Policy::from_snapshot(&self.cast[&id].snapshot)));
        let clock = Clock {
            seconds: (self.now / 1000) as i64,
            day: 1 + (self.now / DAY) as i64,
        };
        let receipt = (1, index, u8::from(step.kind == "social.relay.completed"));
        self.growth.settle(clock, ids, receipt, event, &policies);
        self.pairs
            .entry(pair(peer, who))
            .or_default()
            .update_attitudes(clock, ids, receipt, event, policies);
        if event == Event::Retreat {
            frame["observation"] = json!(self.observation(who, peer, index));
        }
        if let Some(trust) = self.trust(who, peer) {
            frame["afterTrust"] = json!(trust)
        }
        frame["growth"] = self.growth.view(who.id())["offsets"].take();
        for id in [peer, who] {
            let row = self.cast.get_mut(&id).unwrap();
            let growth = self.growth.view(id.id());
            if growth["offsets"].as_object().is_some_and(|o| !o.is_empty()) {
                row.module = resolve(&row.snapshot, &growth["offsets"])["module"].take();
                row.host.restore_numeric(
                    id.id(),
                    &row.module,
                    &json!({"traits":row.module["traits"]}),
                )?;
            }
        }
        Ok(())
    }

    fn process(&mut self, item: &Step, index: u64, position: Option<u64>) -> Result<Value, String> {
        self.now += item.wait_ms;
        let now = self.now;
        let (id, peer) = (item.who, item.peer);
        let who = id.id();
        let kind = item.kind.as_str();
        let mut frame = json!({"at":now,"item":item,"status":"waiting"});
        let has_peer = self.cast.contains_key(&peer);
        let row = self.cast.get_mut(&id).unwrap();
        let mut options = options(position, row.actions.as_deref());
        if let Some(fixed) = self.draw {
            options["seedRandom"] = json!(fixed);
        }
        match item.outcome {
            Outcome::Busy => options["blocked"] = json!("busy"),
            Outcome::Missing => options["targets"] = json!([]),
            Outcome::Refuse => options["blocked"] = json!("refuse"),
            _ => {}
        }
        if item.patch.as_object().is_some_and(|p| !p.is_empty()) {
            row.apply_traits(id, &item.patch["traits"])?;
            row.host.restore_numeric(who, &row.module, &item.patch)?;
        }
        if let Some(trust) = item.trust {
            options["relationship"]["trust"] = json!(trust)
        }
        if row.transition(item, now, &mut frame, &mut options)? {
            return Ok(frame);
        }
        match kind {
            "sim.wait" => return Ok(frame),
            "sim.reminder" => {
                frame["status"] = json!("mandatory");
                return Ok(frame);
            }
            "sim.costume" => {
                row.touch.clear();
                frame["status"] = json!("costume");
                return Ok(frame);
            }
            _ => {}
        }
        let social = kind.starts_with("social.");
        let confirmed = social && kind.ends_with(".completed");
        if social && (id == peer || !has_peer) {
            frame["status"] = json!("role");
            return Ok(frame);
        }
        if item.outcome == Outcome::Refuse || confirmed && item.outcome != Outcome::Complete {
            frame["status"] = json!(item.outcome);
            return Ok(frame);
        }
        let idle = if kind == "pet.idle" {
            match row
                .idle
                .check(&row.snapshot.local["idlePolicy"], (now / 1000) as i64)
            {
                Ok(permit) => permit,
                Err(reason) => {
                    frame["status"] = json!(reason);
                    return Ok(frame);
                }
            }
        } else {
            None
        };
        let mut event = MindEvent::new(who, kind, &format!("trial-{index}"), now);

        if social || item.targeted {
            event.subject = Some(peer.id().into());
        }
        if social {
            event.role = Some("responder".into());
            let attitude = self
                .pairs
                .get(&pair(id, peer))
                .and_then(|bond| bond.direction(who, peer.id(), now as i64));
            if let Some(attitude) = &attitude {
                options["relationship"] = json!(attitude);
                if let Some(trust) = item.trust {
                    options["relationship"]["trust"] = json!(trust)
                }
                if let Some(trust) = attitude.trust {
                    frame["beforeTrust"] = json!(trust);
                }
            }
            let memory = recall(
                &row.snapshot,
                row.host.current(who),
                peer.id(),
                attitude.as_ref(),
                now,
                now as i64,
            );
            let habit = self.growth.habit(who, peer.id(), now as i64);
            options["memory"] =
                json!({"cooperation":memory.cooperation,"threat":memory.threat,"habit":habit});
            frame["experience"] = options["memory"].clone();
        }
        if matches!(kind, "touch.poke.confirmed" | "touch.soothe.confirmed") && !item.targeted {
            let mind = json!(row.mind(id, now));
            let round = row.touch.feed(
                now,
                kind,
                &mind,
                &row.module,
                &row.snapshot,
                Temperament::Calm,
                || {
                    let draw = super::state::trial_draw(row.seed ^ 0xa511e9b3, row.touch_index);
                    row.touch_index += 1;
                    draw
                },
            );
            if let Some(round) = round {
                event.session_id = Some(format!("round-{}", round["round"]));
                options["intensity"] = round["intensity"].clone();
                frame["touch"] = round;
            } else {
                frame["status"] = json!("inactive");
                return Ok(frame);
            }
        }
        if kind == "lift.shake.confirmed"
            && row.module["intents"]
                .as_array()
                .is_some_and(|all| all.iter().any(|i| i["on"] == kind))
        {
            event.session_id = Some(format!("lift-{index}"));
            event.root_id = Some(event.event_id.clone());
            options["blocked"] = json!("feedback-only");
            row.feedback.pending = Some(event.clone());
        }
        let revision = row.snapshot.revision;
        let result = row
            .host
            .report(&event, &row.module, revision, now, &options)?;
        let decision = &result["decision"];
        frame["status"] = decision["reason"].clone();
        if !decision["chosen"].is_null() {
            let interrupted = matches!(item.outcome, Outcome::Interrupt | Outcome::WorkTakeover);
            execute(
                &mut row.host,
                &row.module,
                revision,
                who,
                now,
                decision,
                interrupted,
            )?;
            if let Some(usage) = idle {
                row.idle = usage;
            }
            frame["status"] = if interrupted {
                json!(item.outcome)
            } else {
                json!("completed")
            };
        }
        if confirmed && result["trace"]["reason"] == "perceived" {
            self.settle(item, index, &mut frame)?;
            frame["status"] = json!("completed")
        }
        frame["detail"] = result;
        Ok(frame)
    }
}

// A caller can only narrow the built-in capability snapshot. An absent
// filter means all legal atoms and an explicit empty list means none.
fn valid_actions(ids: &[String]) -> bool {
    let catalog = options(None, None);
    let known = catalog["targets"].as_array().expect("rule actions");
    ids.len() <= known.len()
        && ids
            .iter()
            .enumerate()
            .all(|(i, id)| !ids[..i].contains(id) && known.iter().any(|t| t["actionId"] == *id))
}

fn options(index: Option<u64>, actions: Option<&[String]>) -> Value {
    // Detached actors use the bundled single-body rule catalog only. A
    // fabricated builtin id is just as unavailable as a missing custom pack.
    let lib = builtin();
    let targets = lib
        .atoms
        .iter()
        .filter(|atom| {
            atom.entries.iter().any(|e| e == "rule")
                && atom.required_slots.unwrap_or(1) == 1
                && atom.capabilities.iter().all(|k| k == "body")
                && atom.id.starts_with("core:")
                && actions.is_none_or(|ids| ids.contains(&atom.id))
        })
        .map(|atom| json!({"sourceId":lib.id,"actionId":atom.id,"major":lib.major}))
        .collect::<Vec<_>>();
    json!({"simulation":true,"catalogRevision":lib.revision,"visualRevision":1,"randomIndex":index,"targets":targets})
}

fn execute(
    host: &mut Host,
    module: &Value,
    revision: u64,
    who: &str,
    now: u64,
    decision: &Value,
    interrupted: bool,
) -> Result<(), String> {
    let id = decision["decisionId"].as_str().ok_or(INVALID)?;
    let options = json!({"catalogRevision":builtin().revision,"visualRevision":1,"actual":decision["chosen"]["target"]});
    host.ack(who, module, revision, now, id, "playing", &options)?;
    host.ack(
        who,
        module,
        revision,
        now,
        id,
        if interrupted {
            "cancelled"
        } else {
            "completed"
        },
        &options,
    )?;
    Ok(())
}

fn batch(lab: &Lab, b: &Batch, cancelled: &impl Fn() -> bool) -> Result<Value, String> {
    let row = &lab.cast[&b.actor];
    let who = b.actor.id();
    let initial = row.mind(b.actor, lab.now);
    let mut host = Host::simulation(initial.clone(), row.seed);
    let mut rows: BTreeMap<String, (f64, u32)> = BTreeMap::new();
    let (mut eligible, mut selected, mut started, mut completed) = (0, 0, 0, 0);
    let mut opts = options(None, row.actions.as_deref());
    let mut idle = row.idle;
    for i in 0..b.total {
        if cancelled() {
            return Err(CANCELLED.into());
        }
        if !b.continuous && i != 0 {
            idle = row.idle;
            host = Host::simulation(initial.clone(), row.seed)
        }
        let at = lab.now
            + if b.continuous {
                u64::from(i + 1) * 60_000
            } else {
                0
            };
        if !b.continuous {
            opts["randomIndex"] = json!(i);
        }
        let Ok(permit) = idle.check(&row.snapshot.local["idlePolicy"], (at / 1000) as i64) else {
            continue;
        };
        let event = MindEvent::new(who, "pet.idle", &format!("sample-{i}"), at);
        let result = host.report(&event, &row.module, row.snapshot.revision, at, &opts)?;
        let d = &result["decision"];
        let candidates = d["candidates"].as_array().ok_or(INVALID)?;
        if !candidates.is_empty() {
            eligible += 1;
        }
        for candidate in candidates {
            let key = candidate["intentId"].as_str().ok_or(INVALID)?;
            let entry = rows.entry(key.to_owned()).or_default();
            entry.0 += candidate["probability"].as_f64().unwrap_or_default() / f64::from(b.total);
        }
        if let Some(key) = d["chosen"]["intentId"].as_str() {
            rows.entry(key.to_owned()).or_default().1 += 1;
            selected += 1;
            let ticket = d["decisionId"].as_str().ok_or(INVALID)?;
            let ack = json!({"catalogRevision":builtin().revision,"visualRevision":1,"actual":d["chosen"]["target"]});
            if host
                .ack(
                    who,
                    &row.module,
                    row.snapshot.revision,
                    at,
                    ticket,
                    "playing",
                    &ack,
                )
                .is_ok()
            {
                started += 1;
                if let Some(usage) = permit {
                    idle = usage;
                }
                if host
                    .ack(
                        who,
                        &row.module,
                        row.snapshot.revision,
                        at,
                        ticket,
                        "completed",
                        &ack,
                    )
                    .is_ok()
                {
                    completed += 1;
                }
            }
        }
    }
    let rows = rows
        .into_iter()
        .map(|(key, (expected, actual))| json!([key,{"expected":expected,"actual":actual}]))
        .collect::<Vec<_>>();
    Ok(
        json!({"counts":{"total":b.total,"eligible":eligible,"quiet":b.total-selected,"selected":selected,
        "started":started,"completed":completed,"interrupted":started-completed},"rows":rows}),
    )
}

fn differs(left: &Value, right: &Value) -> bool {
    let (a, b) = (&left["frame"], &right["frame"]);
    let id = a["item"]["who"].as_str().unwrap_or("A");
    left["cast"][id]["state"]["emotion"] != right["cast"][id]["state"]["emotion"]
        || ["touch", "status", "growth", "afterTrust", "observation"]
            .iter()
            .any(|&k| a[k] != b[k])
        || a["detail"]["decision"]["candidates"] != b["detail"]["decision"]["candidates"]
}

fn run(input: Value, cancelled: impl Fn() -> bool) -> Result<Value, String> {
    if cancelled() {
        return Err(CANCELLED.into());
    }
    if serde_json::to_vec(&input).map_err(|_| INVALID)?.len() > 256 * 1024 {
        return Err(LIMIT.into());
    }
    if let Some(id) = input["gesture"].as_str() {
        if input.as_object().is_none_or(|obj| obj.len() != 1) {
            return Err(INVALID.into());
        }
        return gesture(id, &cancelled);
    }
    let request: Request = serde_json::from_value(input).map_err(|_| INVALID)?;
    request.check()?;
    let mut left = Lab::new(&request, None);
    let mut right = request
        .contrast
        .as_ref()
        .map(|c| Lab::new(&request, Some(c)));
    let mut base = json!({});
    for (&id, row) in &left.cast {
        let mind = row.mind(id, 0);
        base[id.id()] = json!({"traits":mind.traits,"emotion":mind.emotion,"needs":mind.needs,"mood":json!(mind)["mood"]});
    }
    let mut output = json!({"revision":request.script.revision,"base":base});
    let mut pages = Vec::new();
    let mut bytes = 0;
    for cursor in 0..=request.until {
        if cancelled() {
            return Err(CANCELLED.into());
        }
        let mut page = json!({});
        let mut advance = |lab: &mut Lab, key: &str| -> Result<(), String> {
            let frame = if cursor == 0 {
                None
            } else {
                // Only the comparison side can borrow an index. The baseline
                // consumes its native stream only on a real draw.
                let position = if key == "right" {
                    page["left"]["frame"]["detail"]["decision"]["randomIndex"].as_u64()
                } else {
                    None
                };
                Some(lab.process(&request.script.steps[cursor - 1], cursor as u64, position)?)
            };
            if request.batch.is_none() && (!request.single || cursor == request.until) {
                page[key] = lab.view(frame);
            }
            Ok(())
        };
        advance(&mut left, "left")?;
        if let Some(other) = right.as_mut() {
            advance(other, "right")?;
            if cursor > 0
                && output["difference"].is_null()
                && differs(&page["left"], &page["right"])
            {
                output["difference"] = json!(cursor - 1);
            }
        }
        if !page["left"].is_null() {
            bytes += serde_json::to_vec(&page).map_err(|_| INVALID)?.len();
            if bytes > MAX_OUTPUT {
                return Err(LIMIT.into());
            }
            pages.push(page);
        }
    }
    output["pages"] = Value::Array(pages);
    if let Some(b) = &request.batch {
        output["stats"] = batch(&left, b, &cancelled)?
    }
    if cancelled() {
        return Err(CANCELLED.into());
    }
    Ok(output)
}

// The artwork editor rehearses legacy gestures with a fixed draw. It never
// sends real gesture samples, role identifiers, or a live touch context.
fn gesture(id: &str, cancelled: &impl Fn() -> bool) -> Result<Value, String> {
    let pokes = match id {
        "slow" => 6,
        "rapid" => 14,
        _ => return Err(INVALID.into()),
    };
    let mut touch = Touch::default();
    let mut rows = vec![];
    let mut at = 0;
    for i in 1..=pokes + 2 {
        if cancelled() {
            return Err(CANCELLED.into());
        }
        let soothe = i > pokes;
        at += if soothe {
            700
        } else if id == "rapid" {
            125
        } else if i == 6 {
            18_000
        } else {
            800
        };
        let kind = if soothe {
            "touch.soothe.confirmed"
        } else {
            "touch.poke.confirmed"
        };
        let next = touch
            .feed(
                at,
                kind,
                &Value::Null,
                &Value::Null,
                &Snapshot::default(),
                Temperament::Calm,
                || 0.25,
            )
            .ok_or(INVALID)?;
        rows.push(json!({"ms":at,"stage":next["mood"].as_str().unwrap_or("idle"),
            "expires":at+next["remainingMs"].as_u64().ok_or(INVALID)?,
            "note":if soothe{format!("安抚 {}",i-pokes)}else{format!("已确认 {} 次 · 连续 {} 次",next["count"],next["quick"])}}))
    }
    rows.push(json!({"ms":rows.last().unwrap()["expires"],"stage":"idle","note":"情绪结束"}));
    Ok(json!({"revision":0,"gesture":rows,"pages":[],"base":{}}))
}

#[cfg(test)]
mod tests;
