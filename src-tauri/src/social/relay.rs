//! A user release borrows the ordinary two-role reservation, limits, ready
//! barrier and settlement serial. It never queues a paper relay to a third pet.
use super::{play::Play, Action, Affinity, Engine, Member, Mode};
use serde::Serialize;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Response {
    Catch,
    Return,
    Rescue,
    Dodge,
    Startle,
}

impl Response {
    pub fn attached(self) -> bool {
        matches!(self, Self::Catch | Self::Return | Self::Rescue)
    }

    // Credit uses existing partner categories. A startle or dodge is never
    // cooperative. The choreography still uses the specific response.
    fn credit(self) -> Action {
        match self {
            Self::Catch | Self::Return => Action::Paper,
            Self::Rescue => Action::Carry,
            _ => Action::Greet,
        }
    }

    pub fn allowed(self, a: &Member, b: &Member, bond: Affinity) -> bool {
        !bond.paused
            && !bond.avoiding
            && !a.reduced
            && !b.reduced
            && a.mobile
            && b.mobile
            && a.initiate
            && b.respond
            && a.id != b.id
            && a.label != b.label
            && a.screen == b.screen
            && a.scale == b.scale
            && match self {
                Self::Rescue => Action::Carry.allowed(b, a, bond),
                Self::Catch | Self::Return => a.contact && b.contact,
                _ => true,
            }
    }
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Relay {
    pub response: Response,
    pub meet: u64,
    pub release: u64,
    pub duration: u64,
}

impl Engine {
    pub fn reserve_relay(
        &mut self,
        now: u64,
        mode: Mode,
        [a, b]: [&Member; 2],
        bond: Affinity,
        relay: Relay,
    ) -> Option<u64> {
        let limits = mode.limits()?;
        let action = relay.response.credit();
        if self.active.is_some()
            || a.busy
            || b.busy
            || !a.fresh(now)
            || !b.fresh(now)
            || !relay.response.allowed(a, b, bond)
            || !(600..=4500).contains(&relay.duration)
            || relay.meet >= relay.release
            || relay.release > relay.duration
            || !self.history.available(now, limits)
            || !self.history.eligible(now, limits, a, b, false)
            || !self
                .history
                .can_repeat_pair(now, limits, &a.id, &b.id, action)
        {
            return None;
        }
        self.serial = self.serial.checked_add(1)?;
        let mut p = Play::reserve(now, self.serial, 0, action, [a, b]);
        p.scene.duration = relay.duration;
        p.relay = Some(relay);
        self.active = Some(p);
        Some(self.serial)
    }
}
