//! Freeze the checked role mapping for exactly one reservation. Catalog
//! changes invalidate both tracks, including a late acknowledgement.
use super::{State, MAIN};
use crate::packs::Packs;
use ai_fairy::social::{
    program::{Assignment, Track},
    Ack, Action, Member, Scene,
};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

pub(super) struct Performance {
    key: (u64, u8),
    revision: Option<u64>,
    tracks: [Option<Track>; 2],
    shown: [bool; 2],
    received: [bool; 2],
}

impl State {
    fn program_log(&mut self, app: &AppHandle, now: u64, scene: &Scene, reason: &str) {
        for (role, id) in scene.ids.iter().enumerate() {
            if !self
                .psychology
                .as_ref()
                .and_then(|p| p.active(id))
                .is_some_and(|p| p.local["tracking"] == true)
            {
                continue;
            }
            let version = self.minds.current(id).map_or(0, |m| m.version);
            let track = self
                .performance
                .as_ref()
                .and_then(|p| p.tracks[role].as_ref());
            let mut rows = vec![json!({"id":scene.action,"reason":"host"})];
            if let Some(t) = track {
                rows.push(json!({"id":t.action_id,"reason":t.program,"metrics":{"slot":t.slot,"substitute":u8::from(t.substituted)}}))
            }
            if self.minds.trace(id,now,json!({
                "traceId":format!("pair-{}-{}-{}",self.book.as_ref().map_or(0,|b|b.launch()),self.observers.root(scene.interaction).unwrap_or(scene.interaction),scene.segment),
                "at":now,"kind":"social.encounter","source":"social","before":version,"after":version,"reason":reason,
                "stage":if reason=="reserved"{"execution"}else{"settlement"},"rows":rows,
            })){let _=app.emit_to(MAIN,"psychology-state-changed",());}
        }
    }

    pub(super) fn prepare_program(&mut self, app: &AppHandle, now: u64) {
        let Some(scene) = self.engine.scene().cloned() else {
            self.performance = None;
            return;
        };
        if self
            .performance
            .as_ref()
            .is_some_and(|p| p.key == (scene.interaction, scene.segment))
        {
            return;
        }
        self.performance = None;
        if scene.start.is_some() || self.relay.is_some() {
            return;
        }
        let mut performance = Performance {
            key: (scene.interaction, scene.segment),
            revision: None,
            tracks: [None, None],
            shown: [false; 2],
            received: [false; 2],
        };
        let comfort = self.observers.root(scene.interaction).is_some();
        for (role, id) in scene.ids.iter().enumerate() {
            let Some(snapshot) = self.psychology.as_ref().and_then(|p| p.active(id)) else {
                continue;
            };
            let programs = &snapshot.local["programs"];
            let program = match scene.action {
                Action::Greet if comfort => "comfort-in-place",
                Action::Greet => "greet",
                Action::Paper if programs["relay"]["enabled"] == true => "relay",
                Action::Paper => "paper",
                _ => continue,
            };
            let mut binding = &programs[program];
            // The helper's explicit assignment declares the full pair. A
            // guest's own assignment supersedes it, including an opt-out.
            if comfort && role == 1 && binding.is_null() {
                if let Some(helper) = self
                    .psychology
                    .as_ref()
                    .and_then(|p| p.active(&scene.ids[0]))
                {
                    binding = &helper.local["programs"][program];
                }
            }
            if binding["enabled"] != true {
                if comfort {
                    self.program_log(app, now, &scene, "unavailable");
                    self.engine.cancel(id);
                    return;
                }
                continue;
            }
            let checked = (|| {
                let selected: Assignment =
                    serde_json::from_value(binding.clone()).map_err(|_| "invalid")?;
                let packs = app.state::<Packs>();
                if !packs.current_catalog(selected.catalog_revision) {
                    return Err("revision");
                }
                let lib = packs
                    .action_library(&selected.source_id)
                    .map_err(|_| "removed")?;
                let segment = if program == "relay" { scene.segment } else { 0 };
                let track = selected.track(
                    program,
                    &lib,
                    selected.catalog_revision,
                    segment,
                    role as u8,
                )?;
                performance.revision = Some(selected.catalog_revision);
                performance.tracks[role] = Some(track);
                Ok(())
            })();
            if let Err(reason) = checked {
                self.program_log(app, now, &scene, reason);
                self.engine.cancel(id);
                return;
            }
        }
        if comfort && performance.tracks.iter().any(Option::is_none) {
            self.program_log(app, now, &scene, "unavailable");
            self.engine.cancel(&scene.ids[0]);
            return;
        }
        self.performance = Some(performance);
        self.program_log(app, now, &scene, "reserved");
    }

    pub(super) fn checked_ack(
        &mut self,
        app: &AppHandle,
        now: u64,
        m: &Member,
        receipt: Option<(u64, u8, Ack)>,
        frame: Option<(u64, u8, u64)>,
    ) -> Option<(u64, u8, Ack)> {
        let scene = self.engine.scene()?;
        let Some(p) = self
            .performance
            .as_mut()
            .filter(|p| p.key == (scene.interaction, scene.segment))
        else {
            return receipt;
        };
        if p.revision
            .is_some_and(|r| !app.state::<Packs>().current_catalog(r))
        {
            let scene = scene.clone();
            self.program_log(app, now, &scene, "revision");
            self.engine.cancel(&scene.ids[0]);
            self.performance = None;
            return None;
        }
        let cue = self.engine.cue(m)?;
        let role = usize::from(cue.role);
        let Some(track) = &p.tracks[role] else {
            return receipt;
        };
        if let (Some(start), Some((id, leg, stamp))) = (cue.start, frame) {
            if (id, leg) == p.key
                && super::travel::fresh(now, stamp)
                && stamp >= start
                && stamp - start < cue.duration
            {
                p.shown[role] = true;
                p.received[role] |= track.handoff_at(stamp - start, cue.duration);
            }
        }
        receipt.map(|(id, leg, ack)| {
            let requires_handoff = cue.action == Action::Paper && role == 1;
            let missing = !p.shown[role] || (requires_handoff && !p.received[role]);
            (
                id,
                leg,
                if ack == Ack::Done && missing {
                    Ack::Refuse
                } else {
                    ack
                },
            )
        })
    }

    pub(super) fn finish_program(
        &mut self,
        app: &AppHandle,
        now: u64,
        prior: Option<Scene>,
        completed: bool,
    ) {
        if let Some(scene) = prior {
            if self
                .engine
                .scene()
                .is_none_or(|s| (s.interaction, s.segment) != (scene.interaction, scene.segment))
            {
                self.program_log(
                    app,
                    now,
                    &scene,
                    if completed { "completed" } else { "cancelled" },
                );
                self.performance = None;
            }
        }
        self.prepare_program(app, now)
    }
    pub(super) fn track_for(&self, member: &Member) -> Option<Track> {
        let cue = self.engine.cue(member)?;
        let p = self
            .performance
            .as_ref()
            .filter(|p| p.key == (cue.interaction, cue.segment))?;
        p.tracks[usize::from(cue.role)].clone()
    }
}
