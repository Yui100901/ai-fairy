//! Reservations have two phases. Before the shared motion ticket is issued,
//! a decline lets the original release try its unchanged solo route. Afterwards
//! only terminal receipts for that exact ticket can finish the release.
use super::runtime::gravity::Finish;
use super::{motion, random, runtime::affinity, travel::fresh, Config, Life, State};
use ai_fairy::social::{Affinity, Member, Mode, Response, Temperament};
use motion::{
    relay::{Intent, Proposal},
    toss::{Flight, Launch},
};
use std::time::Duration;
use tauri::{ipc::Channel, AppHandle, Manager};
use tokio::sync::oneshot;

pub(super) struct Reservation {
    pub id: u64,
    pub proposal: Proposal,
    channel: Channel<Flight>,
    issued: bool,
    result: oneshot::Sender<Option<Finish>>,
}

impl Reservation {
    pub fn issue(&mut self, ticket: &motion::Receipt) -> bool {
        self.issued = true;
        ticket
            .flight
            .clone()
            .is_some_and(|f| self.channel.send(f).is_ok())
    }

    pub fn resolve(self, success: bool) {
        let finish = if !success {
            Finish::Cancelled
        } else if self.proposal.cue.response.attached() {
            Finish::Caught
        } else {
            Finish::Landed
        };
        let _ = self.result.send(self.issued.then_some(finish));
    }
}

fn response(
    config: &Config,
    a: &Member,
    b: &Member,
    bond: Affinity,
    falling: bool,
) -> Option<Response> {
    let p = config.prefs(&a.id);
    let q = config.prefs(&b.id);
    if config.mode == Mode::Off
        || config.reduced
        || !p.gravity
        || !p.move_allowed
        || !q.move_allowed
        || p.fixed
        || q.fixed
        || p.paused
        || q.paused
        || !p.initiate
        || !q.respond
        || !Response::Startle.allowed(a, b, bond)
        || !(if falling {
            p.rescue && q.rescue
        } else {
            p.catch && q.catch
        })
    {
        return None;
    }
    let contact = p.contact && q.contact && a.contact && b.contact;
    if falling {
        if contact
            && p.lift
            && q.lift
            && config.memory
            && config.experimental
            && Response::Rescue.allowed(a, b, bond)
        {
            return Some(Response::Rescue);
        }
    } else if contact && b.temperament != Temperament::Shy {
        return Some(if p.return_throw && q.return_throw {
            Response::Return
        } else {
            Response::Catch
        });
    }
    Some(avoid(b))
}

fn avoid(peer: &Member) -> Response {
    if peer.temperament == Temperament::Shy {
        Response::Dodge
    } else {
        Response::Startle
    }
}

struct Candidate {
    peer: Member,
    bond: Affinity,
    intent: Intent,
}

impl State {
    fn candidates(&self, a: &Member, launch: Launch, now: u64) -> Vec<Candidate> {
        if self.engine.scene().is_some()
            || self.moving.is_some()
            || self.relay.is_some()
            || self.config.mode == Mode::Off
            || !a.mobile
        {
            return Vec::new();
        }
        let book = self.book.as_ref();
        let clock = book.and_then(|b| b.clock().ok());
        self.samples
            .values()
            .filter(|b| {
                a.id != b.id
                    && !b.busy
                    && !self.night.reserved(&b.id)
                    && fresh(now, b.sampled_at)
                    && a.screen == b.screen
                    && a.scale == b.scale
                    && b.mobile
            })
            .filter_map(|peer| {
                let bond = affinity(book, clock, self.config.memory, &a.id, &peer.id);
                let mut response =
                    response(&self.config, a, peer, bond, launch.velocity == [0., 0.])?;
                let anchor = |m: &Member| {
                    self.anchors
                        .get(&m.id)
                        .filter(|p| p.stable() && fresh(now, p.sampled_at))
                        .map(|p| p.point)
                };
                let anchors = anchor(a).zip(anchor(peer)).map(|(a, b)| [a, b]);
                if response.attached() && anchors.is_none() {
                    response = avoid(peer);
                }
                Some(Candidate {
                    peer: peer.clone(),
                    bond,
                    intent: Intent {
                        launch,
                        response,
                        anchors,
                    },
                })
            })
            .collect()
    }

    pub(super) fn relay_valid(
        &self,
        a: &Member,
        b: &Member,
        bond: Affinity,
        plan: &Proposal,
        now: u64,
    ) -> bool {
        let Some(r) = self.relay.as_ref() else {
            return false;
        };
        if a.busy
            || b.busy
            || self.engine.scene().is_none_or(|s| s.interaction != r.id)
            || !plan.cue.response.allowed(a, b, bond)
        {
            return false;
        }
        if let Some(anchors) = plan.anchors {
            let falling = plan.cue.response == Response::Rescue;
            if response(&self.config, a, b, bond, falling) != Some(plan.cue.response) {
                return false;
            }
            for (member, (x, y)) in [a, b].into_iter().zip(anchors) {
                if !aligned(self.anchors.get(&member.id), now, (x, y)) {
                    return false;
                }
            }
        }
        true
    }
}

fn aligned(anchor: Option<&super::travel::Anchor>, now: u64, (x, y): (f64, f64)) -> bool {
    anchor.is_some_and(|a| {
        a.stable() && fresh(now, a.sampled_at) && (a.point.0 - x).hypot(a.point.1 - y) <= 8.
    })
}

fn rank(cost: u64, peer: &Member, bond: Affinity, seed: u64) -> (u64, u64) {
    let style = match peer.temperament {
        Temperament::Brave => 50,
        Temperament::Playful => 35,
        _ => 0,
    };
    let tie = peer
        .id
        .bytes()
        .fold(seed, |n, b| n.rotate_left(9) ^ u64::from(b));
    (
        cost.saturating_sub(u64::from(bond.score) * 12 + style + u64::from(peer.capacity) * 5),
        tie,
    )
}

pub(super) struct Pending {
    id: u64,
    receiver: oneshot::Receiver<Option<Finish>>,
}

pub(super) fn reserve(
    app: &AppHandle,
    actor: &Member,
    launch: Launch,
    channel: Channel<Flight>,
) -> Option<Pending> {
    let state = app.state::<Life>();
    let candidates = {
        let s = state.lock().unwrap();
        s.candidates(actor, launch, s.origin.elapsed().as_millis() as u64)
    };
    let seed = random();
    // No Life lock while querying native windows. A single winning proposal
    // is installed under the enclosing desktop gate, never one per candidate.
    let (proposal, candidate) = candidates
        .into_iter()
        .filter_map(|c| {
            let labels = [actor.label.as_str(), c.peer.label.as_str()];
            let plan = motion::predict(app, labels, c.intent).or_else(|| {
                if c.intent.response == Response::Startle {
                    return None;
                }
                motion::predict(
                    app,
                    labels,
                    Intent {
                        response: Response::Startle,
                        ..c.intent
                    },
                )
            })?;
            Some((plan, c))
        })
        .min_by_key(|(plan, c)| rank(plan.cost, &c.peer, c.bond, seed))?;
    let mut s = state.lock().unwrap();
    let now = s.origin.elapsed().as_millis() as u64;
    let mode = s.config.mode;
    let mut released = actor.clone();
    released.busy = false; // the initiating grip just surrendered its native lock
    let id = s.engine.reserve_relay(
        now,
        mode,
        [&released, &candidate.peer],
        candidate.bond,
        proposal.cue,
    )?;
    s.samples.insert(released.id.clone(), released);
    let (result, receiver) = oneshot::channel();
    s.relay = Some(Reservation {
        id,
        proposal,
        channel,
        issued: false,
        result,
    });
    Some(Pending { id, receiver })
}

impl Pending {
    pub(super) async fn wait(self, app: &AppHandle) -> Option<Finish> {
        if let Ok(result) = tokio::time::timeout(Duration::from_millis(7000), self.receiver).await {
            // Settings, hiding or a replacement opening drop the sender.
            return result.unwrap_or(Some(Finish::Cancelled));
        }
        let state = app.state::<Life>();
        let mut s = state.lock().unwrap();
        if s.relay.as_ref().is_some_and(|r| r.id == self.id) {
            s.engine.clear();
            s.relay = None;
            if let Some(ticket) = s.moving.take() {
                ticket.cancel();
            }
        }
        Some(Finish::Cancelled)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::life::Preferences;

    #[test]
    fn both_consents_contact_and_flight_capacity_are_independent() {
        let prefs = Preferences {
            initiate: true,
            respond: true,
            gravity: true,
            move_allowed: true,
            contact: true,
            lift: true,
            rescue: true,
            catch: true,
            ..Default::default()
        };
        let mut config = Config {
            mode: Mode::Daily,
            memory: true,
            experimental: true,
            pets: [("a".into(), prefs.clone()), ("b".into(), prefs)].into(),
            ..Default::default()
        };
        let a = Member {
            id: "a".into(),
            label: "one".into(),
            scale: 1.,
            screen: "s".into(),
            mobile: true,
            initiate: true,
            respond: true,
            contact: true,
            mass: 2,
            ..Default::default()
        };
        let mut b = Member {
            id: "b".into(),
            label: "two".into(),
            flies: true,
            capacity: 2,
            ..a.clone()
        };
        let bond = Affinity {
            score: 3,
            ..Default::default()
        };
        assert_eq!(
            response(&config, &a, &b, bond, false),
            Some(Response::Catch)
        );
        config.pets.get_mut("a").unwrap().return_throw = true;
        assert_eq!(
            response(&config, &a, &b, bond, false),
            Some(Response::Catch)
        );
        config.pets.get_mut("b").unwrap().return_throw = true;
        assert_eq!(
            response(&config, &a, &b, bond, false),
            Some(Response::Return)
        );
        assert_eq!(
            response(&config, &a, &b, bond, true),
            Some(Response::Rescue)
        );
        b.capacity = 1;
        assert_eq!(
            response(&config, &a, &b, bond, true),
            Some(Response::Startle)
        );
        b.capacity = 2;
        assert_eq!(
            response(&config, &a, &b, Affinity::default(), true),
            Some(Response::Startle)
        );
        b.temperament = Temperament::Shy;
        b.contact = false;
        assert_eq!(response(&config, &a, &b, bond, true), Some(Response::Dodge));
        config.pets.get_mut("b").unwrap().rescue = false;
        assert!(response(&config, &a, &b, bond, true).is_none());
        b.screen = "other".into();
        assert!(response(&config, &a, &b, bond, false).is_none());
        let c = Member {
            id: "c".into(),
            ..b.clone()
        };
        let first = [&b, &c]
            .into_iter()
            .min_by_key(|m| rank(300, m, bond, 13))
            .unwrap();
        let second = [&c, &b]
            .into_iter()
            .min_by_key(|m| rank(300, m, bond, 13))
            .unwrap();
        assert_eq!(first.id, second.id);
    }

    #[test]
    fn stale_and_drifting_anchors_fail_closed() {
        use crate::desktop::life::travel::Anchor;
        let a = Anchor::observe(None, (45., 55.), 0, false);
        let stable = Anchor::observe(Some(a), (45., 55.), 110, false);
        assert!(aligned(Some(&stable), 115, (45., 55.)));
        assert!(!aligned(Some(&stable), 115, (56., 55.)));
        assert!(!aligned(None, 115, (45., 55.)));
        assert!(!aligned(Some(&stable), 1500, (45., 55.)));
    }
}
