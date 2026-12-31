//! Window-independent coordinator. All times are supplied by the same host clock.
mod plan;
pub mod preview;
use crate::actions::{condition, Condition};
use crate::social::Ack;
pub use plan::{inspect, Actor, Choice, Cue, Error, Part, Plan};
use std::collections::{BTreeMap, BTreeSet};

const GRACE: u64 = 3_000;

/// Shared with legacy two-role encounters. There is only one start edge.
pub(crate) struct Barrier {
    pub start: Option<u64>,
    ready: Vec<bool>,
    done: Vec<bool>,
}
impl Barrier {
    pub fn new(n: usize) -> Self {
        Self {
            start: None,
            ready: vec![false; n],
            done: vec![false; n],
        }
    }
    pub fn any_done(&self) -> bool {
        self.done.contains(&true)
    }
    pub fn complete(&self) -> bool {
        !self.done.contains(&false)
    }
    pub fn confirm(&mut self, now: u64, role: usize, ack: Ack, duration: u64) -> bool {
        match (self.start, ack) {
            (None, Ack::Ready) => {
                self.ready[role] = true;
                if !self.ready.contains(&false) {
                    self.start = Some(now);
                    return true;
                }
            }
            (Some(start), Ack::Done) if now.saturating_sub(start) >= duration => {
                self.done[role] = true
            }
            _ => (),
        }
        false
    }
}

#[derive(Debug, Clone, Copy, PartialOrd, Ord, PartialEq, Eq)]
pub enum Priority {
    Automatic,
    Work,
    Manual,
    Recall,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Ticket {
    pub session: u64,
    pub segment: usize,
    pub round: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Completion {
    pub ticket: Ticket,
    pub ids: Vec<String>,
    pub cooperative: bool,
    pub next: Option<Ticket>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Ignored,
    Waiting,
    Started(u64),
    Cancelled,
    Finished(Completion),
}

pub struct Receipt<'a> {
    pub ticket: Ticket,
    pub id: &'a str,
    pub window: &'a str,
    pub revision: u64,
    pub ack: Ack,
}

struct Run {
    ticket: Ticket,
    plan: Plan,
    barrier: Barrier,
    reserved: u64,
    priority: Priority,
    events: BTreeSet<String>,
    answer: Option<Option<String>>,
}

impl Run {
    fn part(&self) -> &Part {
        &self.plan.parts[self.ticket.segment]
    }
    fn participants(&self) -> impl Iterator<Item = &Actor> {
        self.part()
            .slots
            .iter()
            .map(|&slot| &self.plan.actors[slot])
    }
    fn active(&self, now: u64, live: &[Actor]) -> bool {
        let deadline = self.barrier.start.map_or(self.reserved, |start| {
            start.saturating_add(self.part().segment.duration_ms.into())
        });
        now <= deadline.saturating_add(GRACE)
            && self.participants().all(|a| live.iter().any(|b| a == b))
    }
    fn next(&self, score: impl Fn(&str, &str) -> Option<u8>) -> Option<usize> {
        if let Some(Some(id)) = &self.answer {
            return self.plan.parts.iter().position(|p| p.segment.id == *id);
        }
        let edges = &self.part().segment.next;
        let edge = edges
            .iter()
            .enumerate()
            .find(|(index, t)| {
                let Some(when) = t.when.as_deref() else {
                    return false;
                };
                match condition(when, self.plan.actors.len() as u8) {
                    Some(Condition::Event) => self.events.contains(when),
                    Some(Condition::Chance(percent)) => {
                        let draw = (self.plan.seed as u32
                            ^ (self.ticket.segment * 257 + index) as u32)
                            .wrapping_mul(1_664_525)
                            .wrapping_add(1_013_904_223);
                        draw % 100 < u32::from(percent)
                    }
                    Some(Condition::Bond(a, b, level)) => score(
                        &self.plan.actors[a as usize].id,
                        &self.plan.actors[b as usize].id,
                    )
                    .is_some_and(|value| value >= level),
                    None => false,
                }
            })
            .map(|(_, edge)| edge)
            .or_else(|| edges.iter().find(|t| t.when.is_none()))?;
        self.plan.parts.iter().position(|p| p.segment.id == edge.id)
    }
}

#[derive(Default)]
pub struct Coordinator {
    sequence: u64,
    runs: BTreeMap<u64, Run>,
}

impl Coordinator {
    pub fn current(&self, t: Ticket) -> Option<(&Part, Option<u64>)> {
        let r = self.runs.get(&t.session)?;
        (r.ticket == t).then(|| (r.part(), r.barrier.start))
    }
    /// The caller supplies the full current roster, not only the requested cast.
    pub fn tick(&mut self, now: u64, live: &[Actor]) -> Vec<Ticket> {
        let mut expired = vec![];
        self.runs.retain(|_, r| {
            if r.active(now, live) {
                true
            } else {
                expired.push(r.ticket);
                false
            }
        });
        expired
    }
    fn reserve(&mut self, run: Run, live: &[Actor]) -> Result<Ticket, Error> {
        if !run.active(run.reserved, live) {
            return Err(Error::Unavailable);
        }
        let wanted: BTreeSet<_> = run.participants().map(|a| a.id.as_str()).collect();
        let mut displaced = vec![];
        for (key, other) in &self.runs {
            if other.participants().any(|a| wanted.contains(a.id.as_str())) {
                if other.priority >= run.priority {
                    return Err(Error::Occupied);
                }
                displaced.push(*key);
            }
        }
        for key in displaced {
            self.runs.remove(&key);
        }
        let ticket = run.ticket;
        self.runs.insert(ticket.session, run);
        Ok(ticket)
    }
    pub fn start(
        &mut self,
        plan: Plan,
        revision: u64,
        confirmed: bool,
        priority: Priority,
        now: u64,
        live: &[Actor],
    ) -> Result<Ticket, Error> {
        if revision != plan.revision {
            return Err(Error::Stale);
        }
        if plan.needs_confirmation() && !confirmed {
            return Err(Error::NeedsConfirmation);
        }
        if priority == Priority::Recall {
            return Err(Error::InvalidSelection);
        }
        self.tick(now, live);
        self.sequence = self.sequence.checked_add(1).ok_or(Error::Stale)?;
        let ticket = Ticket {
            session: self.sequence,
            segment: 0,
            round: 1,
        };
        let barrier = Barrier::new(plan.parts[0].slots.len());
        self.reserve(
            Run {
                ticket,
                plan,
                barrier,
                reserved: now,
                priority,
                events: BTreeSet::new(),
                answer: None,
            },
            live,
        )
    }
    pub fn cancel(&mut self, t: Ticket, priority: Priority) -> bool {
        if self
            .runs
            .get(&t.session)
            .is_some_and(|r| r.ticket == t && priority >= r.priority)
        {
            self.runs.remove(&t.session);
            return true;
        }
        false
    }
    /// The window sends only the hit ID. The clock, actor, resolved body and
    /// option all come from the active plan, never from the pointer event.
    pub fn receive(&mut self, t: Ticket, actor: &Actor, hotspot: &str, now: u64) -> bool {
        let Some((part, Some(start))) = self.current(t) else {
            return false;
        };
        let Some(binding) = part
            .segment
            .choice
            .as_ref()
            .and_then(|q| q.receive.as_ref())
        else {
            return false;
        };
        let open = start.saturating_add(binding.at_ms.into());
        if hotspot != binding.hotspot
            || now < open
            || now - open >= u64::from(binding.duration_ms)
            || !part.at((now - start) as u32).any(|cue| {
                cue.step.kind == "body"
                    && cue.step.action.as_ref() == Some(&binding.action)
                    && cue.choice.as_ref().is_some_and(|c| c.chain.len() == 1)
            })
        {
            return false;
        }
        let id = binding.option.clone();
        self.answer(t, actor, Some(&id), now)
    }
    /// An explicit cancellation consumes the choice too. The 3 s grace
    /// period for frame receipts never extends the public input deadline.
    pub fn answer(&mut self, t: Ticket, actor: &Actor, answer: Option<&str>, now: u64) -> bool {
        let Some(r) = self.runs.get_mut(&t.session) else {
            return false;
        };
        let (Some(start), Some(question)) = (r.barrier.start, r.part().segment.choice.as_ref())
        else {
            return false;
        };
        let open = start.saturating_add(question.at_ms.into());
        if r.ticket != t
            || r.answer.is_some()
            || now < open
            || now - open >= u64::from(question.duration_ms)
            || r.plan.actors.get(usize::from(question.slot)) != Some(actor)
        {
            return false;
        }
        let target = if let Some(id) = answer {
            let Some(option) = question.options.iter().find(|option| option.id == id) else {
                return false;
            };
            Some(option.target.clone())
        } else {
            None
        };
        r.answer = Some(target);
        true
    }
    pub fn accepting(&self, t: Ticket) -> bool {
        self.runs
            .get(&t.session)
            .is_some_and(|r| r.ticket == t && r.answer.is_none())
    }
    pub fn reserved(&self, t: Ticket) -> Option<u64> {
        self.runs
            .get(&t.session)
            .filter(|r| r.ticket == t)
            .map(|r| r.reserved)
    }
    pub fn signal(&mut self, t: Ticket, event: &str, now: u64) -> bool {
        let Some(r) = self.runs.get_mut(&t.session) else {
            return false;
        };
        let Some(start) = r.barrier.start else {
            return false;
        };
        let s = &r.plan.parts[r.ticket.segment].segment;
        r.ticket == t
            && now >= start
            && now - start < u64::from(s.duration_ms)
            && condition(event, 3) == Some(Condition::Event)
            && s.next.iter().any(|e| e.when.as_deref() == Some(event))
            && r.events.insert(event.into())
    }
    pub fn ack(&mut self, now: u64, msg: Receipt<'_>, live: &[Actor]) -> Outcome {
        self.ack_with_bonds(now, msg, live, |_, _| None)
    }
    pub fn ack_with_bonds(
        &mut self,
        now: u64,
        msg: Receipt<'_>,
        live: &[Actor],
        score: impl Fn(&str, &str) -> Option<u8>,
    ) -> Outcome {
        let t = msg.ticket;
        let Some(run) = self.runs.get_mut(&t.session) else {
            return Outcome::Ignored;
        };
        if run.ticket != t {
            return Outcome::Ignored;
        }
        let role = run
            .participants()
            .position(|a| a.id == msg.id && a.window == msg.window && a.revision == msg.revision);
        let Some(role) = role else {
            return Outcome::Ignored;
        };
        if now < run.reserved && msg.ack != Ack::Refuse {
            return Outcome::Ignored;
        }
        if msg.ack == Ack::Refuse || !run.active(now, live) {
            self.runs.remove(&t.session);
            return Outcome::Cancelled;
        }
        let duration = run.part().segment.duration_ms;
        if run.barrier.confirm(now, role, msg.ack, duration.into()) {
            return Outcome::Started(now);
        }
        if !run.barrier.complete() {
            return Outcome::Waiting;
        }

        // Remove before reserving the next cast. A rejected relay leg cannot
        // revoke a completed leg or keep its participants occupied.
        let mut run = self.runs.remove(&t.session).expect("active receipt");
        let ids: Vec<_> = run.participants().map(|a| a.id.clone()).collect();
        let cooperative = ids.len() > 1 && !run.plan.broadcast;
        let next = run.next(score).and_then(|segment| {
            let prev = &run.part().segment;
            let gap = run.plan.parts[segment].segment.start_ms - (prev.start_ms + prev.duration_ms);
            run.ticket = Ticket {
                segment,
                round: t.round + 1,
                ..t
            };
            run.reserved = now.saturating_add(gap.into());
            run.events.clear();
            run.answer = None;
            run.barrier = Barrier::new(run.part().slots.len());
            self.reserve(run, live).ok()
        });
        Outcome::Finished(Completion {
            ticket: t,
            ids,
            cooperative,
            next,
        })
    }
}

/// Preview never acquires desktop locks or submits receipts.
#[derive(Default)]
pub struct Preview {
    offset: u32,
    playing_since: Option<u64>,
    pub round: u64,
}
impl Preview {
    pub fn position(&self, now: u64) -> u32 {
        let delta = self
            .playing_since
            .map_or(0, |start| now.saturating_sub(start));
        u64::from(self.offset).saturating_add(delta).min(60_000) as u32
    }
    pub fn pause(&mut self, now: u64) {
        self.offset = self.position(now);
        self.playing_since = None;
    }
    pub fn play(&mut self, now: u64) {
        self.playing_since.get_or_insert(now);
    }
    pub fn seek(&mut self, now: u64, offset: u32) {
        self.offset = offset.min(60_000);
        self.playing_since = self.playing_since.map(|_| now);
    }
    pub fn replay(&mut self, now: u64) {
        self.round += 1;
        self.offset = 0;
        self.playing_since = Some(now);
    }
}

#[cfg(test)]
mod tests;
