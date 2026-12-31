//! Per-original presentation budgets, gesture rounds, and single-use movement
//! grants. No window owns the clock, the PRNG, or an alternate baseline policy.
use super::{random, Preferences};
use ai_fairy::psychology::{
    state::MindEvent,
    touch::{fixed, Touch},
    Snapshot,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) fn draw() -> f64 {
    ((random() >> 11) as f64) / 9_007_199_254_740_992.
}

#[derive(Default)]
pub(super) struct Single {
    scenes: BTreeMap<String, Scenes>,
    openings: BTreeMap<String, Opening>,
}

#[derive(Default)]
struct Opening {
    touch: Touch,
    lift: Option<Lift>,
    watch: Option<(u64, u64)>,
    quiet_until: u64,
    grant: Option<(&'static str, u64)>,
    avoid_after: u64,
}

#[derive(Default)]
struct Lift {
    key: String,
    shaken: bool,
    held: bool,
    released: bool,
    pending: Option<MindEvent>,
    dedicated: Option<String>,
    expressed: bool,
}

const INVALID_GESTURE: &str = "握持轮次或交接凭据已失效";

// The random handle is the original start fact's ID. Only the host converts
// it into a session key. Touch rounds, social sessions and watches use
// separate namespaces and may never be supplied as a lift.
pub(super) fn session(
    kind: &str,
    event_id: &str,
    handle: Option<&str>,
    watch: Option<u64>,
) -> Result<Option<String>, String> {
    if let Some(id) = watch {
        let expected = format!("watch-{id}");
        return if kind == "touch.soothe.confirmed" && handle == Some(expected.as_str()) {
            Ok(Some(expected))
        } else {
            Err(INVALID_GESTURE.into())
        };
    }
    if !kind.starts_with("lift.") && !(kind == "pet.land" && handle.is_some()) {
        return if handle.is_none() {
            Ok(None)
        } else {
            Err(INVALID_GESTURE.into())
        };
    }
    let key = handle.ok_or(INVALID_GESTURE)?;
    let valid = match key.len() {
        32 => key.bytes().all(|b| b.is_ascii_hexdigit()),
        36 => key.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        }),
        _ => false,
    };
    if !valid || kind == "lift.start" && event_id != key {
        return Err(INVALID_GESTURE.into());
    }
    Ok(Some(format!("lift-{key}")))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Watch {
    request_ms: u64,
    sulk_ms: u64,
}

impl Single {
    pub(super) fn frame_gap(&mut self, id: &str) {
        if let Some(state) = self.openings.get_mut(id) {
            state.grant = None;
            state.watch = None;
        }
    }

    // A hidden original loses gesture ownership, but keeps its opening,
    // touch serial, shared idle clock and already committed cooldowns.
    pub(super) fn offline(&mut self, id: &str) {
        self.frame_gap(id);
        if let Some(state) = self.openings.get_mut(id) {
            state.touch.clear();
            state.lift = None;
        }
    }

    pub(super) fn retire(&mut self, id: &str) {
        self.openings.remove(id);
        self.scenes.remove(id);
    }

    /// Invoked after event deduplication under the same owner lock as report.
    /// A real landing consumes the chance before checking assets or scoring.
    pub(super) fn stage(
        &mut self,
        event: &MindEvent,
        module: &Value,
    ) -> Result<Option<(MindEvent, bool)>, String> {
        let state = self.openings.entry(event.owner.clone()).or_default();
        let kind = event.kind.as_str();
        if kind.starts_with("work.") || kind.starts_with("chat.") {
            state.lift = None;
        }
        if kind == "pet.idle"
            && state
                .lift
                .as_ref()
                .and_then(|l| l.pending.as_ref())
                .is_some_and(|e| event.at < e.expires.min(e.at + 5_000))
        {
            return Err("等待落地交接".into());
        }
        if !kind.starts_with("lift.") && (kind != "pet.land" || event.session_id.is_none()) {
            return Ok(None);
        }
        let key = event.session_id.as_deref().ok_or(INVALID_GESTURE)?;
        if kind == "lift.start" {
            state.lift = Some(Lift {
                key: key.into(),
                ..Default::default()
            });
            return Ok(None);
        }
        let lift = state
            .lift
            .as_mut()
            .filter(|l| l.key == key)
            .ok_or(INVALID_GESTURE)?;
        match kind {
            "lift.shake.confirmed" if !lift.shaken && !lift.released => {
                lift.shaken = true;
                if module["intents"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|i| i["on"] == kind)
                {
                    lift.pending = Some(event.clone());
                }
            }
            "lift.held" if !lift.held && !lift.released => lift.held = true,
            "lift.release.gentle" if !lift.released => lift.released = true,
            "pet.land" => {
                let handoff = lift.pending.take().map(|e| (e, lift.expressed));
                state.lift = None;
                return Ok(handoff);
            }
            _ => return Err(INVALID_GESTURE.into()),
        }
        Ok(None)
    }

    // Called once for a native Watch first-frame receipt, never for an offer
    // or a mounted canvas. A fresh call cannot prolong the same performance.
    pub(super) fn watch(&mut self, id: &str, interaction: u64, now: u64) -> Option<Watch> {
        let state = self.openings.entry(id.into()).or_default();
        if state.quiet_until > now || state.watch.is_some_and(|w| w.0 == interaction) {
            return None;
        }
        state.quiet_until = now + 180_000;
        state.watch = Some((interaction, now + 6_000));
        Some(Watch {
            request_ms: 2_400,
            sulk_ms: 3_600,
        })
    }

    pub(super) fn claim_move(&mut self, id: &str, key: &str, now: u64) -> bool {
        self.openings
            .get_mut(id)
            .and_then(|o| o.grant.take())
            .is_some_and(|(kind, expires)| key == kind && now < expires)
    }
}

fn avoidance(key: &str, effective: &Value, mind: &Value, snapshot: &Snapshot) -> f64 {
    if !snapshot.enabled {
        return if key == "flee" { 0.2 } else { 0.25 };
    }
    let chance = effective["settings"][key]["value"]
        .as_f64()
        .unwrap_or_default();
    if chance <= 0. || fixed(snapshot, key) {
        return chance;
    }
    let get = |section: &str, k: &str| mind[section][k].as_f64().unwrap_or_default();
    let tension = get("traits", "sensitivity") - get("traits", "courage")
        + get("emotion", "fear")
        + get("mood", "arousal")
        - 20.;
    (chance * (1. + tension / 200.).clamp(0.5, 1.5)).min(1.)
}

// Split a native touch result before it becomes a presentation proposal.
// Neither the floating window nor its fact payload can supply these metrics.
pub(super) fn take_round(response: &mut Value, options: &mut Value) -> Option<u64> {
    let touch = response.get_mut("touch")?.as_object_mut()?;
    let anger = touch.remove("anger")?;
    let locked = touch.remove("locked")?;
    options["intensity"] = touch.remove("intensity")?;
    if options["tracking"] == true {
        options["touch"] = json!({"count":touch["count"],"quick":touch["quick"],
            "anger":anger,"locked":locked});
    }
    touch["round"].as_u64()
}

#[allow(clippy::too_many_arguments)]
pub(super) fn react(
    single: &mut Single,
    owner: &str,
    kind: &str,
    now: u64,
    effective: &Value,
    mind: &Value,
    detail: &Value,
    snapshot: &Snapshot,
    prefs: &Preferences,
) -> Value {
    if prefs.paused {
        return Value::Null;
    }
    let state = single.openings.entry(owner.into()).or_default();
    match kind {
        "touch.poke.confirmed" | "touch.soothe.confirmed" | "pet.head" => {
            if kind != "touch.poke.confirmed" {
                if let Some(id) = detail["watchId"].as_u64() {
                    if prefs.affection
                        && state
                            .watch
                            .is_some_and(|(expected, until)| expected == id && now < until)
                    {
                        state.watch = None;
                        state.quiet_until = now + 300_000;
                        return json!({"soothed":true});
                    }
                    // A late watcher receipt must never soothe a newer poke round.
                    return Value::Null;
                }
                if prefs.affection && state.watch.is_some_and(|(_, until)| now < until) {
                    return Value::Null;
                }
            }
            if !prefs.touch_mood {
                state.touch.clear();
                return Value::Null;
            }
            if let Some(touch) = state.touch.feed(
                now,
                kind,
                mind,
                &effective["module"],
                snapshot,
                prefs.temperament,
                draw,
            ) {
                return json!({"touch":touch});
            }
        }
        "attention.near" | "attention.drag" => {
            if !prefs.move_allowed || prefs.fixed || now < state.avoid_after {
                return Value::Null;
            }
            let (key, enabled, cooldown, expiry) = if kind == "attention.near" {
                ("flee", prefs.flee, 25_000, 3_000)
            } else {
                ("escape", prefs.escape, 30_000, 30_000)
            };
            if enabled && draw() < avoidance(key, effective, mind, snapshot) {
                state.grant = Some((key, now + expiry));
                state.avoid_after = now + cooldown;
                return json!({"avoid":true});
            }
        }
        _ => {}
    }
    Value::Null
}

use crate::{
    core::{PetId, Profiles},
    packs::Packs,
};
pub(super) use ai_fairy::psychology::scene::SceneIndex;
use ai_fairy::psychology::scene::Scenes;
use tauri::{AppHandle, Manager};

pub(super) fn load(app: &AppHandle, id: &str) -> Result<SceneIndex, String> {
    let mut scene = base_index(app, id)?;
    if let Some(pack) = scene.profile["pack"].as_str() {
        let local =
            app.state::<Profiles>()
                .current_design(PetId::parse(id)?, pack, Some(scene.visual))?;
        if let Some(index) = app.state::<Packs>().part_index(pack, local.as_ref()) {
            scene.profile["interactions"] = index;
        }
    }
    Ok(scene)
}

// A studio trial shares the installed media and catalogue, but must never
// layer a draft on top of the owner's previously saved overrides.
pub(super) fn base_index(app: &AppHandle, id: &str) -> Result<SceneIndex, String> {
    let mut profile = app.state::<Profiles>().scene_profile(PetId::parse(id)?)?;
    profile["alone"] = json!(app.state::<super::super::Registry>().all().len() <= 1);
    let packs = app.state::<Packs>();
    let preset = profile["pack"]
        .as_str()
        .map(|p| packs.behavior(p))
        .transpose()?
        .flatten();
    let lines = profile["library"]
        .as_str()
        .and_then(|k| packs.scene_lines(k).ok())
        .unwrap_or_default();
    let (revision, rules, targets) = packs.scene_assets(
        id,
        profile["look"].as_str().ok_or("形象失效")?,
        &profile["model"],
    )?;
    Ok(SceneIndex {
        visual: profile["visual"].as_u64().ok_or("版本失效")?,
        revision,
        profile,
        preset: json!(preset),
        lines,
        rules,
        targets,
    })
}

pub(super) fn catalog(index: &SceneIndex) -> Value {
    index.targets.clone()
}

impl Single {
    pub(super) fn install(
        &mut self,
        owner: &str,
        index: SceneIndex,
        effective: &Value,
        now: u64,
    ) -> u64 {
        self.scenes
            .entry(owner.into())
            .or_default()
            .install(index, effective, now)
    }
    pub(super) fn prepare(
        &mut self,
        owner: &str,
        kind: &str,
        now: u64,
        detail: &Value,
        module: &mut Value,
    ) -> Result<bool, String> {
        self.scenes
            .get_mut(owner)
            .ok_or("场景未加载")?
            .prepare(kind, now, detail, module)
    }
    pub(super) fn scene(
        &mut self,
        owner: &str,
        kind: &str,
        now: u64,
        detail: &Value,
        plan: &mut Value,
    ) {
        if let Some(scene) = self.scenes.get_mut(owner) {
            scene.scene(kind, now, detail, plan, draw);
            if kind == "pet.interaction" && detail["stage"] == "shake" {
                if let Some(lift) = self.openings.get_mut(owner).and_then(|o| o.lift.as_mut()) {
                    lift.dedicated = plan["decisionId"].as_str().map(String::from);
                }
            }
        }
    }
    pub(super) fn receipt(
        &mut self,
        owner: &str,
        decision_id: &str,
        stage: &str,
        now: u64,
    ) -> bool {
        let native = self
            .scenes
            .get_mut(owner)
            .is_some_and(|scene| scene.receipt(decision_id, stage, now));
        if native && stage == "playing" {
            if let Some(lift) = self.openings.get_mut(owner).and_then(|o| o.lift.as_mut()) {
                if lift.dedicated.as_deref() == Some(decision_id) {
                    lift.expressed = true;
                }
            }
        }
        native
    }

    pub(super) fn part_effect(
        &mut self,
        owner: &str,
        ticket: &str,
    ) -> Option<ai_fairy::psychology::scene::PartEffect> {
        self.scenes.get_mut(owner)?.take_part_effect(ticket)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HANDLE: &str = "674d2f00-f14b-4821-944b-1ade36273b30";
    const NEXT: &str = "00112233445566778899aabbccddeeff";

    fn fact(kind: &str, raw: &str, at: u64) -> MindEvent {
        let id = if kind == "lift.start" { raw } else { kind };
        let mut e = MindEvent::new("fox", kind, id, at);
        e.session_id = session(kind, id, Some(raw), None).unwrap();
        e
    }

    #[test]
    fn physical_handoff_requires_one_confirmed_shake_for_the_current_hold() {
        let m = json!({"intents":[{"on":"lift.shake.confirmed"}]});
        let mut s = Single::default();
        let start = fact("lift.start", HANDLE, 0);
        let shake = fact("lift.shake.confirmed", HANDLE, 400);
        let land = fact("pet.land", HANDLE, 2400);
        assert!(s.stage(&shake, &m).is_err());
        assert!(s.stage(&land, &m).is_err());
        s.stage(&start, &m).unwrap();
        s.stage(&shake, &m).unwrap();
        for i in 0..20 {
            assert!(s
                .stage(&fact("lift.shake.confirmed", HANDLE, 500 + i), &m)
                .is_err());
        }
        assert!(s.stage(&fact("pet.land", NEXT, 1700), &m).is_err());
        let release = fact("lift.release.gentle", HANDLE, 1800);
        assert!(s.stage(&release, &m).unwrap().is_none());
        assert!(s.stage(&release, &m).is_err());
        let idle = MindEvent::new("fox", "pet.idle", "idle", 2400);
        assert!(s.stage(&idle, &m).is_err());
        assert_eq!(s.stage(&land, &m).unwrap(), Some((shake.clone(), false)));
        assert!(s.stage(&land, &m).is_err());

        // The original idle-only recipe never reserves a second expression.
        for e in [&start, &shake, &land] {
            assert!(s.stage(e, &Value::Null).unwrap().is_none());
        }
        for takeover in [
            fact("lift.start", NEXT, 700),
            MindEvent::new("fox", "work.started", "work", 900),
        ] {
            s.stage(&start, &m).unwrap();
            s.stage(&shake, &m).unwrap();
            s.stage(&takeover, &m).unwrap();
            assert!(s.stage(&land, &m).is_err());
        }
        s.stage(&start, &m).unwrap();
        s.stage(&shake, &m).unwrap();
        s.retire("fox");
        assert!(s.stage(&land, &m).is_err());
    }

    #[test]
    fn session_namespaces_are_not_interchangeable() {
        assert!(session("lift.shake.confirmed", "e", None, None).is_err());
        assert!(session("lift.start", NEXT, Some(HANDLE), None).is_err());
        assert!(session("lift.held", "e", Some("watch-5"), None).is_err());
        assert!(session("pet.land", "e", Some("lift-madeup"), None).is_err());
        assert!(session("pet.idle", "e", Some(HANDLE), None).is_err());
        assert!(session("touch.soothe.confirmed", "e", Some("watch-4"), Some(5)).is_err());
        assert!(session("touch.poke.confirmed", "e", Some("watch-5"), Some(5)).is_err());
        assert_eq!(
            session("touch.soothe.confirmed", "e", Some("watch-5"), Some(5)).unwrap(),
            Some("watch-5".into())
        );
    }

    #[test]
    fn native_pokes_trace_the_actual_seventh_threshold_without_leaking_it_to_the_pet() {
        let module = json!({"behavior":{"patience":7,"anger":0.85}});
        let policy = json!({"module":module});
        let snapshot = Snapshot {
            enabled: true,
            module: Some(module.clone()),
            ..Default::default()
        };
        let prefs = Preferences {
            touch_mood: true,
            ..Default::default()
        };
        let mut single = Single::default();
        let mut host = ai_fairy::psychology::state::Host::default();
        let kind = "touch.poke.confirmed";
        for n in 1..=8 {
            let now = n * 100;
            let mut event = MindEvent::new("fox", kind, &format!("poke-{n}"), now);
            let mut options = json!({"tracking":n<=7,"blocked":"feedback-only"});
            let mut response = react(
                &mut single,
                "fox",
                kind,
                now,
                &policy,
                &Value::Null,
                &Value::Null,
                &snapshot,
                &prefs,
            );
            let round = take_round(&mut response, &mut options).unwrap();
            event.session_id = Some(format!("round-{round}"));
            assert_eq!(response["touch"]["count"], n);
            for private in ["intensity", "anger", "locked"] {
                assert!(response["touch"].get(private).is_none());
            }
            assert_eq!(options["intensity"], n * 12);
            assert_eq!(options.get("touch").is_some(), n <= 7);
            host.report(&event, &module, 1, now, &options).unwrap();
        }
        let traces = json!(host.view("fox", 800, 1, true).traces);
        let rounds: Vec<_> = traces
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["stage"] == "event")
            .collect();
        assert_eq!(rounds.len(), 7);
        assert_eq!(rounds[5]["rows"][0]["reason"], "touch-round");
        assert_eq!(rounds[6]["traceId"], "poke-7");
        let row = &rounds[6]["rows"][0];
        assert_eq!(row["reason"], "locked");
        assert_eq!(row["metrics"]["count"], 7.0);
        assert_eq!(row["metrics"]["anger"], 0.85);
        assert_eq!(row["metrics"]["locked"], 1.0);
    }

    #[test]
    fn stale_watch_never_soothes_an_old_or_new_touch_round() {
        let mut s = Single::default();
        let prefs = Preferences {
            touch_mood: true,
            affection: true,
            ..Default::default()
        };
        let push = |s: &mut Single, kind, now, detail: &Value| {
            react(
                s,
                "fox",
                kind,
                now,
                &Value::Null,
                &Value::Null,
                detail,
                &Snapshot::default(),
                &prefs,
            )
        };
        let poke = "touch.poke.confirmed";
        let soothe = "touch.soothe.confirmed";
        for now in 1..=4 {
            assert_eq!(push(&mut s, poke, now, &Value::Null)["touch"]["count"], now);
        }
        assert!(s.watch("fox", 5, 500).is_some());
        assert!(s.watch("fox", 5, 510).is_none());
        assert!(s.watch("other", 5, 510).is_some());
        assert!(push(&mut s, soothe, 600, &json!({"watchId":4})).is_null());
        assert!(push(&mut s, soothe, 610, &Value::Null).is_null());
        assert_eq!(
            push(&mut s, soothe, 620, &json!({"watchId":5})),
            json!({"soothed":true})
        );
        assert!(push(&mut s, soothe, 630, &json!({"watchId":5})).is_null());
        assert_eq!(push(&mut s, poke, 640, &Value::Null)["touch"]["count"], 5);
        assert!(s.watch("fox", 6, 300_619).is_none());
        assert!(s.watch("fox", 6, 300_620).is_some());
    }

    #[test]
    fn movement_grant_obeys_permissions_and_cooldown_before_single_consumption() {
        let mut s = Single::default();
        let prefs = Preferences {
            move_allowed: true,
            escape: true,
            flee: true,
            ..Default::default()
        };
        let snapshot = Snapshot {
            enabled: true,
            local: json!({"overrides":{"flee":{"mode":"fixed"},"escape":{"mode":"fixed"}}}),
            ..Default::default()
        };
        let policy = json!({"settings":{"flee":{"value":1.},"escape":{"value":1.}}});
        let push = |s: &mut Single, kind, now, prefs: &Preferences| {
            react(
                s,
                "fox",
                kind,
                now,
                &policy,
                &Value::Null,
                &Value::Null,
                &snapshot,
                prefs,
            )
        };
        let flee = "attention.near";
        let escape = "attention.drag";
        assert!(push(
            &mut s,
            flee,
            0,
            &Preferences {
                fixed: true,
                ..prefs.clone()
            }
        )
        .is_null());
        assert!(push(
            &mut s,
            flee,
            0,
            &Preferences {
                move_allowed: false,
                ..prefs.clone()
            }
        )
        .is_null());
        assert_eq!(push(&mut s, flee, 0, &prefs)["avoid"], true);
        assert!(s.claim_move("fox", "flee", 1));
        assert!(!s.claim_move("fox", "flee", 2));
        assert!(push(&mut s, flee, 24_999, &prefs).is_null());
        assert_eq!(push(&mut s, escape, 25_000, &prefs)["avoid"], true);
        assert!(push(&mut s, escape, 54_999, &prefs).is_null());
        assert!(!s.claim_move("fox", "escape", 55_000));
        assert_eq!(push(&mut s, escape, 55_000, &prefs)["avoid"], true);
    }
}
