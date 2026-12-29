//! A single reservation covers both roles. A receipt only applies to its
//! opening, profile revision, interaction and segment. No playback or reward
//! is inferred from elapsed time alone.
use super::{proximity::FRESH, Ack, Action, Affinity, Member};
use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    pub spotted: bool,
    pub interaction: u64,
    pub segment: u8,
    pub action: Action,
    pub role: u8,
    pub start: Option<u64>,
    pub duration: u64,
}

#[derive(Clone, Debug)]
pub struct Scene {
    pub interaction: u64,
    pub segment: u8,
    pub action: Action,
    pub ids: [String; 2],
    pub start: Option<u64>,
    pub duration: u64,
}

#[derive(Clone, Debug)]
pub struct Settlement {
    pub interaction: u64,
    pub segment: u8,
    pub action: Action,
    pub ids: [String; 2],
}

pub(super) struct Play {
    pub scene: Scene,
    pub spotted: bool,
    owners: [Member; 2],
    reserved: u64,
    ready: [bool; 2],
    pub done: [bool; 2],
}

impl Play {
    pub fn reserve(
        now: u64,
        interaction: u64,
        segment: u8,
        action: Action,
        owners: [&Member; 2],
    ) -> Self {
        Self {
            spotted: false,
            scene: Scene {
                interaction,
                segment,
                action,
                ids: owners.map(|m| m.id.clone()),
                start: None,
                duration: action.duration(),
            },
            owners: owners.map(Clone::clone),
            reserved: now,
            ready: [false; 2],
            done: [false; 2],
        }
    }

    // A role can become busy immediately before declining. Its ownership
    // must still be verified, but only live idle roles may perform.
    pub fn role(&self, m: &Member) -> Option<usize> {
        self.owners.iter().position(|o| {
            o.id == m.id
                && o.label == m.label
                && o.screen == m.screen
                && o.revision == m.revision
                && o.scale == m.scale
        })
    }

    pub fn cue(&self, m: &Member) -> Option<Cue> {
        if m.busy {
            return None;
        }
        let role = self.role(m)?;
        let s = &self.scene;
        Some(Cue {
            spotted: self.spotted,
            interaction: s.interaction,
            segment: s.segment,
            action: s.action,
            role: role as u8,
            start: s.start,
            duration: s.duration,
        })
    }

    pub fn live(&self, now: u64) -> bool {
        let elapsed = now.saturating_sub(self.scene.start.unwrap_or(self.reserved));
        now >= self.reserved
            && elapsed
                <= FRESH
                    + if self.scene.start.is_some() {
                        self.scene.duration
                    } else {
                        0
                    }
    }

    pub fn validate<'a>(
        &self,
        now: u64,
        members: &'a [Member],
        bond: Affinity,
    ) -> Option<[&'a Member; 2]> {
        if !self.live(now) || bond.paused || bond.avoiding {
            return None;
        }
        let lookup = |i| {
            members
                .iter()
                .find(|m| !m.busy && self.role(m) == Some(i) && m.fresh(now))
        };
        let (a, b) = (lookup(0)?, lookup(1)?);
        let permitted = a.initiate && b.respond
            || (self.scene.action == Action::Watch && b.initiate && a.respond);
        let travelling = self.scene.start.is_some() && self.scene.action.moves();
        if !permitted
            || !self.scene.action.allowed(a, b, bond)
            || (!travelling && a.body.gap(b.body) > a.thresholds(b).1)
        {
            return None;
        }
        Some([a, b])
    }

    /// True only on the transition from waiting to performing.
    pub fn confirm(&mut self, now: u64, role: usize, ack: Ack) -> bool {
        match (self.scene.start, ack) {
            (None, Ack::Ready) => {
                self.ready[role] = true;
                if self.ready == [true, true] {
                    self.scene.start = Some(now);
                    return true;
                }
            }
            (Some(start), Ack::Done) if now.saturating_sub(start) >= self.scene.duration => {
                self.done[role] = true
            }
            _ => (),
        }
        false
    }

    pub fn settlement(&self) -> Settlement {
        let s = &self.scene;
        Settlement {
            interaction: s.interaction,
            segment: s.segment,
            action: s.action,
            ids: s.ids.clone(),
        }
    }
}
