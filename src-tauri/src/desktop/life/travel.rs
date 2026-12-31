//! Native motion grants. A window can submit a sample, never a route,
//! absolute desktop position, other window's label or a movement ticket.
use super::{motion::Kind, runtime::affinity, unix, Config, Life, Profiles, State};
use crate::desktop::Registry;
use ai_fairy::social::{Action, Affinity, Member, Mode, Scene};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const FRESH_MS: u64 = 1_200;
type Point = (f64, f64);

#[derive(Clone, Copy)]
pub(super) struct Anchor {
    pub point: Point,
    baseline: Point,
    since: u64,
    pub(super) sampled_at: u64,
}

impl Anchor {
    // Two distinct observations. During attachment the relative drift check
    // owns jitter tolerance. A missing point always removes this record.
    pub fn observe(old: Option<Self>, point: Point, now: u64, attached: bool) -> Self {
        if let Some(previous) = old {
            let distance = (point.0 - previous.baseline.0).hypot(point.1 - previous.baseline.1);
            if fresh(now, previous.sampled_at) && (attached || distance <= 8.) {
                return Self {
                    point,
                    sampled_at: now,
                    ..previous
                };
            }
        }
        Self {
            point,
            baseline: point,
            since: now,
            sampled_at: now,
        }
    }

    pub fn stable(&self) -> bool {
        self.point.0.is_finite()
            && self.point.1.is_finite()
            && self.sampled_at.saturating_sub(self.since) >= 70
    }
}

pub(super) fn fresh(now: u64, stamp: u64) -> bool {
    now.checked_sub(stamp).is_some_and(|age| age <= FRESH_MS)
}

#[derive(Clone)]
pub(in crate::desktop) struct Opening {
    id: String,
    label: String,
    pub(in crate::desktop) revision: u64,
    screen: String,
    scale: f64,
}

impl From<&Member> for Opening {
    fn from(member: &Member) -> Self {
        Self {
            id: member.id.clone(),
            label: member.label.clone(),
            revision: member.revision,
            screen: member.screen.clone(),
            scale: member.scale,
        }
    }
}

impl Opening {
    pub(in crate::desktop) fn current(&self, app: &AppHandle, label: &str) -> bool {
        self.label == label
            && app.state::<Registry>().owner(label).is_some_and(|id| {
                id.as_str() == self.id
                    && app
                        .state::<Profiles>()
                        .social_identity(id)
                        .is_some_and(|(revision, _, single)| single && revision == self.revision)
            })
    }

    fn accepts(&self, member: &Member, config: &Config, now: u64) -> bool {
        let prefs = config.prefs(&member.id);
        !self.id.is_empty()
            && !self.label.is_empty()
            && !self.screen.is_empty()
            && self.scale.is_finite()
            && self.scale > 0.
            && self.id == member.id
            && self.label == member.label
            && self.revision == member.revision
            && self.screen == member.screen
            && self.scale == member.scale
            && fresh(now, member.sampled_at)
            && !member.reduced
            && !config.reduced
            && !prefs.paused
            && !prefs.fixed
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Segment {
    interaction: u64,
    segment: u8,
    start: u64,
    action: Action,
}

impl Segment {
    fn active(scene: &Scene) -> Option<Self> {
        Some(Self {
            interaction: scene.interaction,
            segment: scene.segment,
            start: scene.start?,
            action: scene.action,
        })
    }
}

pub(in crate::desktop) struct Travel {
    openings: Vec<Opening>,
    segment: Option<Segment>,
    bond: Affinity,
    pub(in crate::desktop) kind: Kind,
    pub(in crate::desktop) ms: u64,
}

impl State {
    pub(super) fn engaged(&self, id: &str) -> bool {
        self.engine
            .scene()
            .is_some_and(|s| s.ids.iter().any(|m| m == id))
    }

    // The closed list is the entire route registry. The two anchors are
    // measured in the corresponding windows' logical coordinates.
    pub(super) fn plan(&self, scene: &Scene) -> Option<Travel> {
        let [a, b] = &scene.ids;
        let kind = if let Some(r) = self.relay.as_ref().filter(|r| r.id == scene.interaction) {
            Kind::Relay(Box::new(r.proposal.clone()))
        } else {
            match scene.action {
                Action::Counter | Action::Retreat => Kind::Retreat,
                Action::Snuggle => Kind::Nuzzle,
                Action::Chase => Kind::Chase,
                Action::Fly => Kind::Fly,
                Action::Carry => Kind::Lift {
                    from: self.anchors.get(a)?.point,
                    to: self.anchors.get(b)?.point,
                },
                _ => return None,
            }
        };
        // Resolve relationship state before entering the native render loop.
        // Pair edits cancel the scene, so a 30 Hz frame never queries SQLite.
        let book = self.book.as_ref();
        let bond = affinity(
            book,
            book.and_then(|b| b.clock().ok()),
            self.config.memory,
            a,
            b,
        );
        Some(Travel {
            bond,
            openings: vec![self.samples.get(a)?.into(), self.samples.get(b)?.into()],
            segment: Some(Segment::active(scene)?),
            kind,
            ms: scene.duration,
        })
    }
}

impl Travel {
    pub(super) fn single(member: &Member, kind: Kind) -> Self {
        let ms = if matches!(kind, Kind::Wander { .. }) {
            1800
        } else {
            800
        };
        Self {
            openings: vec![member.into()],
            kind,
            ms,
            segment: None,
            bond: Affinity::default(),
        }
    }

    pub(in crate::desktop) fn labels(&self) -> Vec<&str> {
        let mut labels: Vec<_> = self.openings.iter().map(|w| w.label.as_str()).collect();
        if self.segment.is_some_and(|s| s.action == Action::Counter) {
            labels.reverse();
        }
        labels
    }

    pub(in crate::desktop) fn opening(&self, label: &str) -> Option<Opening> {
        self.openings.iter().find(|w| w.label == label).cloned()
    }

    // Reuse the coordinator's monotonic epoch, including a future start
    // announced to both windows. Planning time never shifts a paired route.
    pub(in crate::desktop) fn start_time(&self, app: &AppHandle) -> Option<Instant> {
        let Some(segment) = self.segment else {
            return Some(Instant::now());
        };
        let origin = app.state::<Life>().lock().ok()?.origin;
        origin.checked_add(Duration::from_millis(segment.start))
    }

    pub(super) fn paired(&self) -> bool {
        self.segment.is_some()
    }

    // No Tauri window operation runs while Life is locked. Every native
    // frame must still belong to the registered opening and profile revision.
    pub(in crate::desktop) fn authorized(
        &self,
        app: &AppHandle,
        screen: &str,
        scale: f64,
        start: bool,
    ) -> bool {
        if (matches!(self.kind, Kind::Perch(_))
            || matches!(self.kind, Kind::Toss(t) if t.silhouette.is_some() || t.quota.is_some()))
            && crate::follow::muted(app)
        {
            return false;
        }
        if self
            .openings
            .iter()
            .any(|w| w.screen != screen || w.scale != scale || !w.current(app, &w.label))
        {
            return false;
        }
        let life = app.state::<Life>();
        let Ok(state) = life.lock() else { return false };
        let now = state.origin.elapsed().as_millis() as u64;
        if state.config.pause_until > unix()
            || self.openings.iter().any(|w| {
                !state
                    .samples
                    .get(&w.id)
                    .is_some_and(|m| w.accepts(m, &state.config, now))
            })
        {
            return false;
        }
        let m = &state.samples[&self.openings[0].id];
        let prefs = state.config.prefs(&m.id);
        let Some(segment) = self.segment else {
            // A running solo move marks its own sample busy. Real controls
            // cancel its exact native ticket before any further movement.
            if state.engaged(&m.id)
                || (start && m.busy && !matches!(self.kind, Kind::Escape | Kind::Toss(_)))
            {
                return false;
            }
            return match self.kind {
                Kind::Wander { .. } => {
                    state.config.mode != Mode::Off && prefs.wander && prefs.move_allowed && m.mobile
                }
                Kind::Flee { .. } => prefs.flee,
                Kind::Escape => prefs.escape,
                Kind::Perch(p) => {
                    prefs.perch
                        && p.allowed(prefs.walk_edge)
                        && (!p.jump || prefs.leap)
                        && (!p.climb || prefs.climb)
                        && !prefs.fixed
                }
                Kind::Toss(toss) => {
                    prefs.gravity
                        && prefs.physics == toss.preset
                        && (toss.silhouette.is_none() || prefs.perch)
                        && (toss.quota.is_none() || prefs.pin_quota)
                }
                _ => false,
            };
        };
        let Some(scene) = state.engine.scene() else {
            return false;
        };
        let peer = &state.samples[&self.openings[1].id];
        if Segment::active(scene) != Some(segment)
            || scene.ids[0] != m.id
            || scene.ids[1] != peer.id
            || scene.duration != self.ms
        {
            return false;
        }
        if let Kind::Relay(proposal) = &self.kind {
            return state.relay_valid(m, peer, self.bond, proposal, now);
        }
        if segment.action == Action::Carry
            && scene.ids.iter().any(|id| {
                !state
                    .anchors
                    .get(id)
                    .is_some_and(|p| p.stable() && fresh(now, p.sampled_at))
            })
        {
            return false;
        }
        if self.bond.score > 0 && state.book.is_none() {
            return false;
        }
        permitted(&state.config, segment.action, m, peer, self.bond)
    }
}

fn permitted(config: &Config, action: Action, a: &Member, b: &Member, bond: Affinity) -> bool {
    let first = config.prefs(&a.id);
    let second = config.prefs(&b.id);
    if config.mode == Mode::Off
        || a.busy
        || b.busy
        || !a.initiate
        || !b.respond
        || !first.move_allowed
        || !second.move_allowed
        || !first.initiate
        || !second.respond
        || bond.avoiding
        || bond.paused
    {
        return false;
    }
    if !action.allowed(a, b, bond) {
        return false;
    }
    let contact = first.contact && second.contact;
    match action {
        Action::Carry => {
            config.memory && contact && config.experimental && first.lift && second.lift
        }
        Action::Fly => config.memory,
        Action::Snuggle => config.memory && contact,
        Action::Chase => true,
        Action::Retreat | Action::Counter => config.memory && first.threat && second.threat,
        _ => false,
    }
}

#[cfg(test)]
mod tests;
