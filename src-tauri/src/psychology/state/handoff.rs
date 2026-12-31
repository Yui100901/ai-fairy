//! One short-lived chance to express an already appraised shake after the
//! physical release. Never create an idle opportunity or reapply the stimulus.
use super::*;

pub(super) struct Deferred {
    event: MindEvent,
    catalog: Value,
    visual: Value,
}

impl Run {
    // A valid cancellation for an older lift can arrive after the next
    // shake. Only the matching lease owns the deferred response.
    pub(super) fn cancel_feedback(&mut self, event: &MindEvent) {
        if self
            .deferred
            .as_ref()
            .is_some_and(|d| d.event.event_id == event.event_id && d.event.source == event.source)
        {
            self.deferred = None;
        }
    }

    pub(super) fn defer_feedback(&mut self, event: &MindEvent, module: &Value, options: &Value) {
        if matches!(
            event.kind.as_str(),
            "lift.start" | "lift.shake.confirmed" | "work.started" | "work.running"
        ) {
            self.deferred = None;
        }
        if event.kind == "lift.shake.confirmed"
            && matches!(event.phase.as_str(), "instant" | "start")
            && options["blocked"] == "feedback-only"
            && list(&module["intents"])
                .iter()
                .any(|intent| intent["on"] == event.kind)
        {
            self.deferred = Some(Deferred {
                event: event.clone(),
                catalog: options["catalogRevision"].clone(),
                visual: options["visualRevision"].clone(),
            });
        }
    }
}

impl Host {
    /// The caller verifies the active lift, completed physical release and
    /// availability of the body. Consume this opportunity even on silence.
    pub fn handoff(
        &mut self,
        event: &MindEvent,
        module: &Value,
        revision: u64,
        now: u64,
        options: &Value,
    ) -> Result<Value, String> {
        let run = self.runs.get_mut(&event.owner).ok_or(EXPIRED)?;
        let deferred = run
            .deferred
            .as_ref()
            .filter(|d| d.event == *event)
            .ok_or(EXPIRED)?;
        let mut s = run.state.clone().ok_or(EXPIRED)?;
        if s.revision != revision
            || now < s.at
            || now < event.at
            || now >= event.expires.min(event.at + 5000)
            || deferred.catalog != options["catalogRevision"]
            || deferred.visual != options["visualRevision"]
            || run.mode(now) == Activity::Offline
            || options["permitted"] == false
            || s.paused
        {
            run.deferred = None;
            if options["tracking"] == true {
                self.trace(
                    &event.owner,
                    now,
                    json!({"traceId":event.root(),"kind":event.kind,
                    "source":event.source,"at":now,"before":s.version,"after":s.version,
                    "stage":"decision","reason":"expired"}),
                );
            }
            return Err(EXPIRED.into());
        }
        run.deferred = None;
        run.advance(&mut s, module, now);
        let choice = self.offer(&s, module, event, options)?;
        let version = s.version;
        self.runs
            .get_mut(&event.owner)
            .expect("registered owner")
            .write(s);
        let trace = json!({"traceId":event.root(),"before":version,"after":version,"reason":"handoff","rules":[],"effects":[],"changes":[]});
        if options["tracking"] == true {
            self.record_event(event, now, &trace, &choice, module, options)
        }
        Ok(json!({"kind":event.kind,"version":version,"trace":trace,"decision":choice}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_matching_release_can_draw_without_a_second_stimulus() {
        let m = json!({"appraisal":[{"id":"shake","on":"lift.shake.confirmed","effects":[{"field":"emotion.fear","delta":60}]}],
            "intents":[{"id":"react","on":"lift.shake.confirmed","weight":1,"expression":"watch"}],
            "expressions":[{"id":"watch","variants":[{"sourceId":"builtin","actionId":"core:thinking","weight":1}]}]});
        let mut event = MindEvent::new("a", "lift.shake.confirmed", "shake", 0);
        event.session_id = Some("lift-1".into());
        event.root_id = Some("lift".into());
        let original = json!({"blocked":"feedback-only","catalogRevision":2,"visualRevision":3,"tracking":true});
        for mode in [
            "ready",
            "quiet",
            "missing",
            "expired",
            "switch",
            "regrab",
            "invalidated",
        ] {
            let mut host = Host::simulation(initial("a", &m, 1, 0), 11);
            let result = host.report(&event, &m, 1, 0, &original).unwrap();
            assert!(result["decision"].get("draw").is_none());
            let mut options = json!({"catalogRevision":2,"visualRevision":3,"tracking":true});
            let mut now = 2000;
            match mode {
                "quiet" => options["chance"] = json!(0),
                "missing" => options["targets"] = json!([]),
                "expired" => now = 3000,
                "switch" => options["visualRevision"] = json!(4),
                "regrab" => {
                    host.report(
                        &MindEvent::new("a", "lift.start", "next", 900),
                        &m,
                        1,
                        900,
                        &original,
                    )
                    .unwrap();
                }
                "invalidated" => host.invalidate("a", now),
                _ => {}
            }
            let result = host.handoff(&event, &m, 1, now, &options);
            if matches!(mode, "ready" | "quiet" | "missing") {
                let data = result.unwrap();
                assert_eq!(data["trace"]["traceId"], "lift");
                assert!(list(&data["trace"]["changes"]).is_empty());
                let state = host.current("a").unwrap();
                assert_eq!(state.recent.len(), 1);
                assert_eq!(state.version, 1);
                assert!((state.emotion["fear"] - 60. * 0.5_f64.powf(2. / 15.)).abs() < 1e-8);
                assert_eq!(host.runs["a"].index, u64::from(mode == "ready"));
                if mode == "ready" {
                    let id = data["decision"]["decisionId"].as_str().unwrap();
                    host.ack("a", &m, 1, now, id, "playing", &options).unwrap();
                }
            } else {
                assert!(result.is_err());
                if mode == "expired" {
                    assert_eq!(host.runs["a"].traces.back().unwrap().reason, "expired");
                }
            }
            assert!(host.handoff(&event, &m, 1, now, &options).is_err());
        }
    }

    #[test]
    fn shake_release_and_regular_idle_use_their_own_clocks_and_candidate_curves() {
        let m: Value = serde_json::from_str(include_str!(
            "../../../../schemas/psychology/slow-warmup-feedback.json"
        ))
        .unwrap();
        let mut host = Host::simulation(initial("a", &m, 1, 0), 23);
        let mut e = MindEvent::new("a", "lift.shake.confirmed", "shake", 0);
        e.session_id = Some("lift-1".into());
        e.phase = "start".into();
        let first = host
            .report(&e, &m, 1, 0, &json!({"blocked":"feedback-only"}))
            .unwrap();
        assert!(first["decision"].get("draw").is_none());
        assert!((host.current("a").unwrap().emotion["fear"] - 50.7).abs() < 1e-8);
        let mut duplicate = e.clone();
        duplicate.event_id = "another-window".into();
        assert_eq!(
            host.report(&duplicate, &m, 1, 0, &Value::Null).unwrap_err(),
            "duplicate"
        );
        for i in 1..=20 {
            let mut renew = e.clone();
            renew.at = i;
            renew.expires += i;
            renew.phase = "renew".into();
            host.report(&renew, &m, 1, i, &Value::Null).unwrap();
        }
        for t in 1..=100 {
            assert_eq!(host.projected("a", &m, 20 + t, 1, false).version, 1);
        }
        let options = json!({"chance":1,"seedRandom":0.5});
        let feedback = host.handoff(&e, &m, 1, 2000, &options).unwrap();
        assert!((host.current("a").unwrap().emotion["fear"] - 46.2243).abs() < 0.0001);
        let d = &feedback["decision"];
        assert!((number(&d["candidates"][0]["conditional"], 0.) - 0.6843).abs() < 0.0001);
        assert_eq!(d["chosen"]["intentId"], "after-shake-observe");
        let ticket = d["decisionId"].as_str().unwrap();
        host.ack("a", &m, 1, 2000, ticket, "playing", &options)
            .unwrap();
        host.ack("a", &m, 1, 3000, ticket, "completed", &options)
            .unwrap();
        let idle = MindEvent::new("a", "pet.idle", "idle", 93000);
        let next = host.report(&idle, &m, 1, 93000, &options).unwrap();
        assert!((host.current("a").unwrap().emotion["fear"] - 0.6896).abs() < 0.0001);
        assert_eq!(next["decision"]["chosen"]["intentId"], "play");
        assert!(
            (number(&next["decision"]["candidates"][0]["conditional"], 0.) - 0.1236).abs() < 0.0001
        );
        assert_eq!(host.runs["a"].index, 2);
    }

    #[test]
    fn cancelling_an_earlier_lease_cannot_revoke_the_next_shake() {
        let m: Value = serde_json::from_str(include_str!(
            "../../../../schemas/psychology/slow-warmup-feedback.json"
        ))
        .unwrap();
        let options = json!({"blocked":"feedback-only"});
        let mut old = MindEvent::new("a", "lift.shake.confirmed", "old", 0);
        old.phase = "start".into();
        let current = MindEvent::new("a", "lift.shake.confirmed", "new", 100);
        let mut host = Host::simulation(initial("a", &m, 1, 0), 11);
        host.report(&old, &m, 1, 0, &options).unwrap();
        host.report(&current, &m, 1, 100, &options).unwrap();
        old.phase = "cancel".into();
        old.at = 200;
        host.report(&old, &m, 1, 200, &options).unwrap();
        let response = host
            .handoff(&current, &m, 1, 250, &json!({"chance":1}))
            .unwrap();
        assert_eq!(response["trace"]["traceId"], "new");
        assert_eq!(response["decision"]["reason"], "selected");
        assert_eq!(host.runs["a"].index, 1);
    }
}
