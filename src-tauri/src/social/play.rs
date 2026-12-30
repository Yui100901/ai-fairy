//! A single reservation covers both roles. A receipt only applies to its
//! opening, profile revision, interaction and segment. No playback or reward
//! is inferred from elapsed time alone.
use super::{proximity::FRESH, Ack, Action, Affinity, Member};
use crate::timeline::Barrier;
use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cue {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay: Option<super::Relay>,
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
    pub relay: Option<super::Relay>,
    pub spotted: bool,
    owners: [Member; 2],
    reserved: u64,
    pub barrier: Barrier,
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
            relay: None,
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
            barrier: Barrier::new(2),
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
            relay: self.relay,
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
        if let Some(relay) = self.relay {
            return relay.response.allowed(a, b, bond).then_some([a, b]);
        }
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
        let started = self.barrier.confirm(now, role, ack, self.scene.duration);
        self.scene.start = self.barrier.start;
        started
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
