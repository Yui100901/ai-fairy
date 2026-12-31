//! A synthetic lift has a physical release and a distinct playback receipt.
//! Only the event and ticket are retained. Host owns the score, expiration,
//! draw and cooldown, Scenes owns the clock once the body becomes idle again.
use super::{json, resolve, MindEvent, Outcome, Participant, Step, Value, INVALID};
use crate::psychology::scene::{SceneIndex, Scenes};

#[derive(Default)]
pub(super) struct Feedback {
    pub(super) pending: Option<MindEvent>,
    playing: Option<String>,
    handoff_at: Option<u64>,
    idle: Option<Scenes>,
}

impl Participant {
    fn idle_again(&mut self, now: u64) {
        let mut clock = Scenes::default();
        let effective = resolve(&self.snapshot, &Value::Null);
        clock.install(
            SceneIndex {
                visual: 1,
                revision: self.snapshot.revision,
                profile: json!({"seconds":90}),
                ..Default::default()
            },
            &effective,
            now,
        );
        self.feedback.idle = Some(clock);
    }

    pub(super) fn transition(
        &mut self,
        item: &Step,
        now: u64,
        frame: &mut Value,
        options: &mut Value,
    ) -> Result<bool, String> {
        let who = item.who.id();
        let revision = self.snapshot.revision;
        match item.kind.as_str() {
            "lift.start" | "work.started" | "work.running" | "sim.costume" => {
                if self.feedback.pending.is_some() || self.feedback.playing.is_some() {
                    self.host.invalidate(who, now);
                    self.feedback = Feedback::default();
                }
                return Ok(false);
            }
            "pet.idle" => {
                if self.feedback.pending.is_some()
                    || self.feedback.playing.is_some()
                    || self.feedback.handoff_at == Some(now)
                {
                    frame["status"] = json!("feedback-pending");
                } else if self.feedback.idle.as_mut().is_some_and(|clock| {
                    clock
                        .prepare("pet.idle", now, &Value::Null, &mut self.module)
                        .is_err()
                }) {
                    frame["status"] = json!("idle-wait");
                } else {
                    return Ok(false);
                }
            }
            "sim.handoff" | "sim.handled" => {
                let Some(event) = self.feedback.pending.take() else {
                    frame["status"] = json!("no-feedback");
                    return Ok(true);
                };
                self.feedback.handoff_at = Some(now);
                match item.outcome {
                    Outcome::Interrupt | Outcome::WorkTakeover => {
                        options["blocked"] = json!(item.outcome);
                    }
                    _ if item.kind == "sim.handled" => {
                        options["blocked"] = json!("feedback-handled");
                    }
                    _ => {}
                }
                let result = match self
                    .host
                    .handoff(&event, &self.module, revision, now, options)
                {
                    Ok(result) => result,
                    Err(reason) if reason == "expired" => {
                        frame["status"] = json!(reason);
                        return Ok(true);
                    }
                    Err(reason) => return Err(reason),
                };
                let decision = &result["decision"];
                frame["status"] = decision["reason"].clone();
                if let Some(id) = decision["decisionId"].as_str() {
                    options["actual"] = decision["chosen"]["target"].clone();
                    self.host
                        .ack(who, &self.module, revision, now, id, "playing", options)?;
                    self.feedback.playing = Some(id.to_owned());
                    frame["status"] = json!("playing");
                }
                frame["detail"] = result;
            }
            "sim.finish" => {
                let Some(id) = self.feedback.playing.take() else {
                    frame["status"] = json!("no-playback");
                    return Ok(true);
                };
                let stage = if item.outcome == Outcome::Complete {
                    "completed"
                } else {
                    "cancelled"
                };
                match self
                    .host
                    .ack(who, &self.module, revision, now, &id, stage, options)
                {
                    Ok(_) => frame["status"] = json!(stage),
                    Err(reason) if reason == "expired" => frame["status"] = json!(reason),
                    Err(_) => return Err(INVALID.into()),
                }
                self.idle_again(now);
            }
            _ => return Ok(false),
        }
        Ok(true)
    }
}
