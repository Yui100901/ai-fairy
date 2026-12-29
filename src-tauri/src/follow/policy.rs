//! Pure lifecycle policy. Desired visibility is distinct from an actually
//! visible window so full-screen interruptions never erase a manual choice.
use super::{presence::Sample, Binding, Presence};
use crate::core::Mode;
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

const GRACE: Duration = Duration::from_secs(15);

#[derive(Default)]
struct Pet {
    source: Option<(Mode, &'static str)>,
    running: Option<bool>,
    depart: Option<Instant>,
    desired: bool,
    summoned: bool,
    visible: bool,
}

impl Pet {
    fn bind(&mut self, mode: Mode, source: &'static str) {
        if self.source == Some((mode, source)) {
            return;
        }
        if self
            .source
            .is_some_and(|(prior, _)| prior == mode && mode != Mode::Follow)
        {
            // Changing only the watched app has no effect outside Follow.
            self.source = Some((mode, source));
            return;
        }
        self.source = Some((mode, source));
        self.running = None;
        self.depart = None;
        // A manual summon belongs to the user, even when the trigger changes.
        self.desired = mode == Mode::Resident || self.summoned;
    }

    fn observe(&mut self, running: Option<bool>, restarted: bool, now: Instant, busy: bool) {
        let Some(running) = running else { return };
        if running && (self.running != Some(true) || restarted) {
            self.desired = true;
            self.depart = None;
        } else if !running && self.running == Some(true) && self.desired && !self.summoned {
            self.depart = Some(now + GRACE);
        }
        self.running = Some(running);
        if !busy && self.depart.is_some_and(|deadline| now >= deadline) {
            self.desired = false;
            self.depart = None;
        }
    }
}

#[derive(Default)]
pub(super) struct Policy {
    pets: BTreeMap<String, Pet>,
    hide_all: bool,
    previous: Sample,
}

impl Policy {
    pub(super) fn bind(&mut self, bindings: &[Binding]) {
        let mut remaining = std::mem::take(&mut self.pets);
        for &(id, mode, source) in bindings {
            let (key, mut state) = remaining
                .remove_entry(id.as_str())
                .unwrap_or_else(|| (id.as_str().to_owned(), Pet::default()));
            state.bind(mode, source.as_str());
            self.pets.insert(key, state);
        }
    }

    pub(super) fn manual(&mut self, id: &str, visible: bool) {
        if visible && self.hide_all {
            self.hide_all = false;
            // A single explicit summon must not accidentally reveal all pets.
            for pet in self.pets.values_mut() {
                pet.desired = false;
                pet.summoned = false;
            }
        }
        if let Some(pet) = self.pets.get_mut(id) {
            pet.desired = visible;
            pet.summoned = visible;
            pet.visible = visible;
            pet.depart = None;
            // A hide before the first sample must not be undone by that sample.
            if !visible && pet.running.is_none() {
                pet.running = Some(true);
            }
        }
    }

    pub(super) fn tray_all(&mut self, visible: bool) {
        self.hide_all = !visible;
        for pet in self.pets.values_mut() {
            pet.desired = visible;
            if !visible {
                pet.summoned = false;
            }
            pet.visible = visible;
            pet.depart = None;
        }
    }

    pub(super) fn applied(&mut self, id: &str, visible: bool) {
        if let Some(pet) = self.pets.get_mut(id) {
            pet.visible = visible;
        }
    }

    // Wake on the exact departure deadline even when the previous sample
    // occurred a few milliseconds later than the regular polling cadence.
    // An expired deadline blocked by a busy session waits for a normal poll.
    pub(super) fn next_departure(&self, now: Instant) -> Option<Instant> {
        self.pets
            .values()
            .filter_map(|p| p.depart)
            .filter(|&deadline| deadline > now)
            .min()
    }

    pub(super) fn changes(
        &mut self,
        sample: Option<Sample>,
        fullscreen: bool,
        now: Instant,
        busy: impl Fn(&str) -> bool,
    ) -> (Presence, Vec<(String, bool)>) {
        let running = sample.as_ref().map(Sample::presence).unwrap_or_default();
        let mut changes = Vec::new();
        for (id, pet) in &mut self.pets {
            if let Some((Mode::Follow, source)) = pet.source {
                let restarted = sample
                    .as_ref()
                    .is_some_and(|next| next.restarted(&self.previous, source));
                pet.observe(running.get(source).copied(), restarted, now, busy(id));
            }
            let show = pet.desired && !fullscreen && !self.hide_all;
            if show != pet.visible {
                changes.push((id.clone(), show));
            }
        }
        // Failed scans carry no evidence of a stop or restart.
        if let Some(next) = sample {
            self.previous = next;
        }
        (running, changes)
    }
}
