//! Demeanor and permitted, directed history are sampled under the existing
//! life coordinator lock. No extra social loop or desktop timer is involved.
use super::{State, MAIN};
use ai_fairy::{
    bonds::{Book, Clock},
    psychology::{state::Host, Store},
    social::{motivation::Growth, signal::Signal, Action, Cue, Motivation, Settlement},
};
use serde_json::json;
use tauri::{AppHandle, Emitter};

pub(super) struct Context<'a> {
    pub memory: bool,
    pub book: Option<&'a Book>,
    pub clock: Option<Clock>,
    pub profiles: Option<&'a Store>,
    pub minds: &'a Host,
}
impl Context<'_> {
    pub fn read(&self, now: u64, id: &str, subject: &str) -> Option<Motivation> {
        let snapshot = self.profiles?.active(id)?;
        let mut growth = Growth::default();
        let mut attitude = None;
        let mut score = None;
        if let (true, Some(book), Some(clock)) = (self.memory, self.book, self.clock) {
            let pair = book.get(id, subject);
            if pair.is_some_and(|p| p.paused) {
                return None;
            }
            let time = clock.seconds.saturating_mul(1000);
            attitude = pair.and_then(|p| p.direction(id, subject, time));
            score = pair.map(|p| p.score);
            growth.recall = ai_fairy::social::memory::recall(
                snapshot,
                self.minds.current(id),
                subject,
                attitude.as_ref(),
                now,
                time,
            );
            let mode = &snapshot.local["growth"];
            if mode == "enabled" {
                growth.offsets = book.development(id).offsets
            }
            if mode == "enabled" || mode == "habits" {
                growth.habit = Some(book.habit(id, subject, time))
            }
        }
        let view =
            self.minds
                .projected(id, snapshot.module.as_ref()?, now, snapshot.revision, false);
        Some(Motivation::new(
            snapshot,
            view.state.as_ref(),
            attitude.as_ref(),
            score,
            now,
            growth,
        ))
    }
}

impl State {
    pub(super) fn social_trace(&mut self, app: &AppHandle, now: u64, prior: Option<u64>) {
        if let Some((ids, reason)) = self.engine.last_decline() {
            for id in ids {
                if !self
                    .psychology
                    .as_ref()
                    .and_then(|store| store.active(id))
                    .is_some_and(|s| s.local["tracking"] == true)
                {
                    continue;
                }
                let v = self.minds.current(id).map_or(0, |m| m.version);
                if self.minds.trace(id,now,json!({
                    "traceId":format!("encounter-{now}"),"at":now,"kind":"social.encounter","source":"social",
                    "before":v,"after":v,"stage":"decision","reason":reason
                })){let _=app.emit_to(MAIN,"psychology-state-changed",());}
            }
            return;
        }
        let Some(d) = self
            .engine
            .last_decision()
            .filter(|d| Some(d.seed) != prior)
        else {
            return;
        };
        let Some(input) = &d.inputs else { return };
        for (role, id) in d.ids.iter().enumerate() {
            if !self
                .psychology
                .as_ref()
                .and_then(|p| p.active(id))
                .is_some_and(|s| s.local["tracking"] == true)
            {
                continue;
            }
            let version = input.versions[role].unwrap_or(0);
            let rows=input.candidates.iter().map(|&(action,offer,accept,joint)|json!({
                "id":action,"reason":if joint==0{"rejected"}else if Some(action)==d.action{"selected"}else{"alternative"},
                "metrics":{"offer":offer,"accept":accept,"joint":joint}
            })).collect::<Vec<_>>();
            let logged=self.minds.trace(id,now,json!({
                "traceId":format!("encounter-{now}"),"at":now,"kind":"social.encounter","source":"social",
                "before":version,"after":version,"stage":"decision","reason":if d.action.is_some(){"selected"}else{"quiet"},
                "metrics":{"role":role,"invite":input.invite,"chance":input.chance/100.},"rows":rows
            }));
            if logged {
                let _ = app.emit_to(MAIN, "psychology-state-changed", ());
            }
        }
    }

    pub(super) fn social_frame(&mut self, now: u64, cue: &Cue) {
        let Some(scene) = self.engine.scene() else {
            return;
        };
        if cue.relay.is_some() {
            return;
        }
        let ids = scene.ids.clone();
        let role = usize::from(cue.role);
        let kind = match (cue.action, role) {
            (Action::Watch, 1) if self.config.prefs(&ids[role]).affection => "social.watch.started",
            (Action::Paper, 1) => "social.ball.near",
            (action, 1) if action.warning() => "social.threat.started",
            _ => "social.encounter",
        };
        self.social_signal(now, &ids, role, cue.interaction, cue.segment, kind);
    }

    pub(super) fn social_result(&mut self, now: u64, result: &Settlement) {
        let kind = match result.action {
            Action::Greet if self.observers.root(result.interaction).is_some() => {
                "social.comfort.completed"
            }
            Action::Retreat => "social.retreat.completed",
            Action::Paper if result.segment > 0 => "social.relay.completed",
            action if action.cooperative() => "social.cooperation.completed",
            _ => return,
        };
        for role in 0..2 {
            if result.action != Action::Retreat || role == 1 {
                self.social_signal(
                    now,
                    &result.ids,
                    role,
                    result.interaction,
                    result.segment,
                    kind,
                );
            }
        }
    }
    fn social_signal(
        &mut self,
        now: u64,
        ids: &[String; 2],
        role: usize,
        interaction: u64,
        segment: u8,
        kind: &'static str,
    ) {
        let (owner, other) = (&ids[role], &ids[1 - role]);
        let Some(profile) = self.psychology.as_ref().and_then(|p| p.active(owner)) else {
            return;
        };
        let mut habit = None;
        let mut experiences = vec![];
        let mut relationship = std::collections::BTreeMap::new();
        if let Some(pair) = self
            .book
            .as_ref()
            .and_then(|b| b.get(owner, other))
            .filter(|p| self.config.memory && !p.paused)
        {
            if matches!(profile.local["growth"].as_str(), Some("habits" | "enabled")) {
                habit = self
                    .book
                    .as_ref()
                    .map(|b| b.habit(owner, other, super::unix().saturating_mul(1000)));
            }
            relationship.insert("familiarity", f64::from(pair.score));
            if let Some(d) = self.direction(owner, other, super::unix().saturating_mul(1000)) {
                experiences = d.experiences;
                for (key, value) in [
                    ("affection", d.affection),
                    ("trust", d.trust),
                    ("fear", d.fear),
                    ("dependence", d.dependence),
                    ("rivalry", d.rivalry),
                    ("resentment", d.resentment),
                ] {
                    if let Some(v) = value {
                        relationship.insert(key, v);
                    }
                }
            }
        }
        let launch = self.book.as_ref().map_or(0, Book::launch);
        let root = self.observers.root(interaction).unwrap_or(interaction);
        let root_id = format!("pair-{launch}-{root}-{segment}");
        self.signals.offer(
            now,
            owner,
            other,
            Signal {
                event_id: format!("{root_id}-{kind}"),
                root_id,
                kind,
                relationship,
                experiences,
                habit,
                subject: self.config.memory.then(|| other.clone()),
                role: ["initiator", "responder"][role],
                session_id: match kind {
                    "social.watch.started" => Some(format!("watch-{interaction}")),
                    "social.threat.started"
                    | "social.retreat.completed"
                    | "social.comfort.completed" => Some(format!("warning-{root}")),
                    _ => None,
                },
            },
        );
    }
}
