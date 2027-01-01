//! One delivery attempt per reading. A ticket names both the actual target
//! window and the profile revision. Never accept an id asserted by a renderer.
use super::{
    ledger::{Level, Prepared, Status},
    model::{Event, Rules},
};
use crate::{
    adapters::quota::Snapshot,
    core::{PetId, QuotaOwner},
};
use std::collections::{BTreeMap, BTreeSet};
pub(super) const HOUSE: &str = "main";

#[derive(Default)]
pub(super) struct Facts {
    pub house: bool,
    pub windows: BTreeMap<PetId, String>,
    pub blocked: BTreeSet<PetId>,
    pub busy: bool,
}
impl Facts {
    pub fn target(&self, id: PetId) -> Option<&str> {
        if self.busy || self.blocked.contains(&id) {
            None
        } else if self.house {
            Some(HOUSE)
        } else {
            self.windows.get(&id).map(String::as_str)
        }
    }
}
#[derive(Clone)]
pub(super) struct Ticket {
    pub number: u64,
    pub id: PetId,
    pub revision: u64,
    pub label: String,
    pub until: u64,
}
impl Ticket {
    pub fn live(&self, now: u64, facts: &Facts) -> bool {
        self.until > now && facts.target(self.id) == Some(self.label.as_str())
    }
    pub fn show(&self, p: &Prepared, s: &Snapshot, r: &Rules, now: u64) -> Event {
        let item = &s.items[p.index];
        let plan = r.plan(self.id);
        let expires = p.expires.min(now + 4500);
        let voice_until = expires.min(s.observed_at + 6000);
        let main = self.label == HOUSE;
        Event::Show {
            resource: None,
            ticket: self.number,
            id: self.id,
            revision: self.revision,
            level: p.level,
            motion: plan.motion(p.level),
            percent: if item.unit == "percent" {
                item.remaining
            } else {
                None
            },
            item: main.then(|| item.clone()),
            expires,
            voice_until: (main && plan.voice && voice_until > now).then_some(voice_until),
        }
    }
}

pub(super) struct Delivery {
    pub event: Prepared,
    pub ticket: Option<Ticket>,
    pub status: Status,
    queue: Vec<(PetId, u64)>,
    cursor: usize,
    retry: Option<u64>,
    tray: bool,
}

impl Delivery {
    pub fn new(event: Prepared, order: &[PetId], roster: &[QuotaOwner], facts: &Facts) -> Self {
        let queue = order
            .iter()
            .filter(|id| facts.house || facts.windows.contains_key(id))
            .filter_map(|id| {
                roster
                    .iter()
                    .find(|p| p.id == *id)
                    .map(|p| (*id, p.revision))
            })
            .collect();
        let status = Status {
            level: event.level,
            by: None,
            silent: false,
            waiting: true,
            skipped: vec![],
        };
        Self {
            event,
            ticket: None,
            status,
            queue,
            cursor: 0,
            retry: None,
            tray: !facts.house,
        }
    }
    pub fn silent(&self, rules: &Rules, facts: &Facts) -> bool {
        self.event.level == Level::Restored
            && (facts.busy
                || self
                    .queue
                    .first()
                    .is_none_or(|(id, _)| rules.plan(*id).silent))
    }
    pub fn valid(&self, now: u64, facts: &Facts) -> bool {
        self.tray != facts.house && !facts.busy && now < self.event.expires
    }
    pub fn decline(&mut self) {
        if let Some(t) = self.ticket.take() {
            self.skip(t.id)
        }
    }
    fn skip(&mut self, id: PetId) {
        if !self.status.skipped.contains(&id) {
            self.status.skipped.push(id)
        }
    }
    pub fn advance(
        &mut self,
        now: u64,
        facts: &Facts,
        rules: &Rules,
        serial: &mut u64,
        mut send: impl FnMut(&str, Event) -> bool,
    ) -> bool {
        if !self.valid(now, facts) {
            return false;
        }
        if self.ticket.as_ref().is_some_and(|t| t.live(now, facts)) {
            return true;
        }
        self.decline();
        if self.retry.is_some_and(|at| now < at) {
            return true;
        }
        while let Some(&(id, revision)) = self.queue.get(self.cursor) {
            self.cursor += 1;
            if let Some(label) = facts.target(id) {
                *serial += 1;
                if (self.event.level != Level::Restored || !rules.plan(id).silent)
                    && send(
                        label,
                        Event::Offer {
                            monitor: false,
                            ticket: *serial,
                            id,
                            revision,
                        },
                    )
                {
                    self.ticket = Some(Ticket {
                        number: *serial,
                        id,
                        revision,
                        label: label.into(),
                        until: self.event.expires.min(now + 900),
                    });
                    return true;
                }
            }
            self.skip(id);
        }
        if self.retry.is_none() && !self.queue.is_empty() && now + 2000 < self.event.expires {
            self.retry = Some(now + 2000);
            self.cursor = 0;
            return true;
        }
        false
    }
    pub fn matches(&self, label: &str, n: u64, now: u64, facts: &Facts) -> bool {
        self.valid(now, facts)
            && self
                .ticket
                .as_ref()
                .is_some_and(|t| t.number == n && t.label == label && t.live(now, facts))
    }
}
