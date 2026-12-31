//! Desktop encounters use one monotonic clock and original pet identities.
//! The caller supplies trusted native geometry; no window handles, profile
//! files, chat transcripts or audio services are available in this module.
mod library;
pub mod memory;
pub mod motivation;
pub mod observer;
pub use motivation::Motivation;
mod play;
pub mod program;
mod proximity;
mod relay;
pub use relay::{Relay, Response};
mod selection;
pub mod signal;
#[cfg(test)]
mod tests;

use play::Play;
use selection::{History, Random};
use serde::{Deserialize, Serialize};

pub use play::{Cue, Scene, Settlement};
pub use proximity::{Member, Opportunity, Proximity, Reason, Rect, Temperament};
pub use selection::Decision;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Off,
    Quiet,
    Daily,
    Lively,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Greet,
    Snack,
    Mimic,
    Rest,
    Welcome,
    Watch,
    Paper,
    Snuggle,
    Chase,
    Threat,
    Retreat,
    Counter,
    Tease,
    Fly,
    Carry,
}

impl Action {
    pub fn cooperative(self) -> bool {
        matches!(
            self,
            Self::Mimic | Self::Paper | Self::Snuggle | Self::Chase | Self::Fly | Self::Carry
        )
    }

    pub fn warning(self) -> bool {
        matches!(
            self,
            Self::Threat | Self::Retreat | Self::Counter | Self::Tease
        )
    }

    /// Native movement must finish before this scene can be settled.
    pub fn moves(self) -> bool {
        matches!(
            self,
            Self::Snuggle | Self::Chase | Self::Retreat | Self::Counter | Self::Fly | Self::Carry
        )
    }

    /// Shared action requirements used both by selection and by live native motion.
    pub fn allowed(self, a: &Member, b: &Member, bond: Affinity) -> bool {
        // A reduced-motion participant only presents a brief stationary
        // response. Never award cooperation for an animation it did not play.
        if (a.reduced || b.reduced) && !matches!(self, Self::Greet | Self::Welcome | Self::Watch) {
            return false;
        }
        if self.moves() && !(a.mobile && b.mobile) {
            return false;
        }
        if self.warning() && (bond.warned || !a.threat || !b.threat) {
            return false;
        }
        match self {
            Self::Snuggle => bond.score >= 3 && a.contact && b.contact,
            Self::Fly => a.flies && bond.score >= 3,
            Self::Carry => {
                a.flies
                    && !b.flies
                    && bond.score >= 3
                    && a.contact
                    && b.contact
                    && (1..=3).contains(&a.capacity)
                    && b.mass > 0
                    && a.capacity >= b.mass
            }
            Self::Tease => bond.score >= 3,
            Self::Threat | Self::Retreat | Self::Counter => bond.score < 3,
            _ => true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Ack {
    Ready,
    Done,
    Refuse,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Affinity {
    pub score: u8,
    pub paused: bool,
    pub avoiding: bool,
    pub warned: bool,
}

pub struct Engine {
    proximity: Proximity,
    random: Random,
    history: History,
    serial: u64,
    decision: Option<Decision>,
    active: Option<Play>,
    last: Option<u64>,
}

impl Engine {
    pub fn new(seed: u64) -> Self {
        Self {
            proximity: Proximity::default(),
            random: Random(seed),
            history: History::default(),
            serial: 0,
            decision: None,
            active: None,
            last: None,
        }
    }

    pub fn scene(&self) -> Option<&Scene> {
        self.active.as_ref().map(|p| &p.scene)
    }

    pub fn cue(&self, member: &Member) -> Option<Cue> {
        self.active.as_ref()?.cue(member)
    }

    /// Only an authorized local pointer sample can affect the shared ending.
    /// The crossing bit is scoped to this reservation and expires with it.
    pub fn notice_pointer(&mut self, now: u64, member: &Member, x: f64, y: f64) {
        let Some(play) = &mut self.active else { return };
        let Some(start) = play.scene.start else {
            return;
        };
        if play.scene.action != Action::Snack
            || member.busy
            || member.reduced
            || !member.fresh(now)
            || play.role(member).is_none()
            || !(start..start + 2_000).contains(&now)
            || !x.is_finite()
            || !y.is_finite()
        {
            return;
        }
        let body = member.body;
        let distance = body.gap(Rect {
            x,
            y,
            width: 0.,
            height: 0.,
        });
        play.spotted |=
            distance <= (body.width * 0.4).clamp(16. * member.scale, 80. * member.scale);
    }

    pub fn last_decline(&self) -> Option<&([String; 2], &'static str)> {
        self.history.declined.as_ref()
    }
    pub fn last_decision(&self) -> Option<&Decision> {
        self.decision.as_ref()
    }

    /// A confirmed carry has stricter prerequisites than flying alongside.
    /// Only the native preflight may switch it, before any motion is issued.
    /// Reuse both receipts and the budget entry, without bypassing a cooldown.
    pub fn companion_flight(&mut self, mode: Mode) -> bool {
        let (Some(p), Some(limits)) = (self.active.as_mut(), mode.limits()) else {
            return false;
        };
        let scene = &mut p.scene;
        let Some(start) = scene.start else {
            return false;
        };
        if p.relay.is_some()
            || scene.action != Action::Carry
            || p.barrier.any_done()
            || !self.history.can_repeat_pair(
                start,
                limits,
                &scene.ids[0],
                &scene.ids[1],
                Action::Fly,
            )
        {
            return false;
        }
        scene.action = Action::Fly;
        scene.duration = Action::Fly.duration();
        self.history.replace(scene.action);
        true
    }

    /// If native preflight cannot find a safe route, downgrade once before
    /// delivering the first playing cue. The substitute cannot earn credit.
    pub fn fallback(&mut self) -> bool {
        let Some(p) = self.active.as_mut() else {
            return false;
        };
        let scene = &mut p.scene;
        if p.relay.is_some()
            || scene.start.is_none()
            || !scene.action.moves()
            || p.barrier.any_done()
        {
            return false;
        }
        scene.action = if scene.action.warning() {
            Action::Threat
        } else {
            Action::Greet
        };
        scene.duration = scene.action.duration();
        self.history.replace(scene.action);
        true
    }

    pub fn cancel(&mut self, id: &str) {
        if self
            .scene()
            .is_some_and(|s| s.ids.iter().any(|owner| owner == id))
        {
            self.active = None;
        }
    }

    /// Discard pending events, but preserve cooldowns and the sequence number.
    pub fn clear(&mut self) {
        self.active = None;
        self.decision = None;
        self.history.declined = None;
        self.last = None;
        self.proximity = Proximity::default();
    }

    pub fn ack(&mut self, now: u64, member: &Member, interaction: u64, segment: u8, ack: Ack) {
        let Some(p) = self.active.as_mut() else {
            return;
        };
        let Some(role) = p.role(member) else {
            return;
        };
        if p.scene.interaction != interaction || p.scene.segment != segment || !member.fresh(now) {
            return;
        }
        if !p.live(now) {
            self.active = None;
            return;
        }
        if ack == Ack::Refuse {
            self.history.refuse(now, &p.scene.ids[0], &p.scene.ids[1]);
            self.active = None;
        } else if !member.busy && p.confirm(now, role, ack) {
            self.history.start(now, &p.scene);
        }
    }

    pub fn tick(
        &mut self,
        now: u64,
        mode: Mode,
        members: &[Member],
        affinity: impl Fn(&str, &str) -> Affinity,
    ) -> Option<Settlement> {
        self.tick_with(now, mode, members, affinity, |_, _| None)
    }

    /// The owner of the life lock supplies current per-direction information.
    /// No config or persisted state is queried during ordinary rendering.
    pub fn tick_with(
        &mut self,
        now: u64,
        mode: Mode,
        members: &[Member],
        affinity: impl Fn(&str, &str) -> Affinity,
        motivation: impl Fn(&str, &str) -> Option<Motivation>,
    ) -> Option<Settlement> {
        self.history.declined = None;
        let Some(limits) = mode.limits() else {
            self.clear();
            return None;
        };
        if self
            .last
            .is_some_and(|t| now < t || now - t > proximity::FRESH)
        {
            self.clear();
        }
        self.last = Some(now);
        let opportunities = self.proximity.observe(now, members);
        if let Some(p) = self.active.take() {
            let [a, b] = &p.scene.ids;
            let owners = p.validate(now, members, affinity(a, b))?;
            if p.barrier.complete() {
                let result = p.settlement();
                // A and B already completed their segment. Reserve B and C
                // independently, never award A/C or roll back the first pass.
                if p.relay.is_none() && result.action == Action::Paper && result.segment == 0 {
                    if let Some(c) =
                        self.history
                            .receiver(now, limits, owners, members, affinity, &motivation)
                    {
                        self.active = Some(Play::reserve(
                            now,
                            result.interaction,
                            1,
                            Action::Paper,
                            [owners[1], c],
                        ));
                    }
                }
                return Some(result);
            }
            self.active = Some(p);
            return None;
        }
        let first = opportunities.first()?;
        if !self.history.available(now, limits) {
            self.history.declined =
                Some(([first.first.id.clone(), first.second.id.clone()], "budget"));
            return None;
        }
        let decision = self.history.choose(
            now,
            limits,
            opportunities,
            affinity,
            &motivation,
            &mut self.random,
        )?;
        let Decision { action, .. } = self.decision.insert(decision);
        let action = (*action)?;
        // Validate both read versions immediately before the reservation.
        if let Some(input) = self.decision.as_ref()?.inputs.as_ref() {
            for i in 0..2 {
                let ids = &self.decision.as_ref()?.ids;
                if motivation(&ids[i], &ids[1 - i]).map(|v| v.version) != input.versions[i] {
                    return None;
                }
            }
        }
        let [a, b] = self
            .decision
            .as_ref()?
            .ids
            .each_ref()
            .map(|id| members.iter().find(|m| &m.id == id));
        self.serial = self.serial.checked_add(1)?;
        self.active = Some(Play::reserve(now, self.serial, 0, action, [a?, b?]));
        None
    }
}
