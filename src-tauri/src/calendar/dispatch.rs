//! Only the native worker can create a reservation. Both members of a bond
//! must accept the same ticket before the presenter can commit it.
use super::{
    clock::{occurrence, Occurrence, Zone},
    data::{Diary, Entry, Missed, Plan},
    Error,
};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

pub(crate) struct Permission {
    pub first: Option<i64>,
    pub paused: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Actor {
    pub label: String,
    pub revision: u64,
}

pub(super) trait Sources {
    fn access(&self, p: &Entry) -> Option<Permission>;
    fn actor(&self, id: &str) -> Option<Actor>;
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Offer {
    pub ticket: u64,
    pub revision: u64,
    pub id: String,
    pub actors: Vec<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_until: Option<i64>,
}

#[derive(Clone, Serialize)]
pub(crate) struct Probe {
    pub ticket: u64,
    pub revision: u64,
}

#[derive(Debug)]
pub(super) struct Pending {
    pub ticket: u64,
    pub revision: u64,
    pub index: usize,
    pub item: Occurrence,
    pub actors: Vec<Actor>,
    pub waiting: BTreeSet<String>,
    pub deadline: i64,
}

impl Pending {
    pub fn new(
        book: &Diary,
        index: usize,
        item: Occurrence,
        actors: Vec<Actor>,
        now: i64,
        solo: bool,
        ticket: u64,
    ) -> Self {
        let waiting = if solo {
            BTreeSet::new()
        } else {
            actors.iter().map(|a| a.label.clone()).collect()
        };
        Self {
            ticket,
            revision: book.revision,
            index,
            item,
            actors,
            waiting,
            deadline: now + if solo { 5000 } else { 900 },
        }
    }
    pub fn vote(&mut self, owner: &str, ticket: u64, now: i64) -> Result<bool, Error> {
        if self.ticket != ticket || now >= self.deadline || !self.waiting.remove(owner) {
            return Err(Error::Changed);
        }
        if self.waiting.is_empty() {
            self.deadline = now + 5000
        }
        Ok(self.waiting.is_empty())
    }
    pub fn offer(&self, book: &Diary) -> Offer {
        let plan = &book.plans[self.index];
        Offer {
            voice_until: plan
                .entry
                .rest
                .as_ref()
                .filter(|r| r.voice)
                .map(|_| expires(plan, &self.item).min(self.deadline + 1000)),
            ticket: self.ticket,
            revision: self.revision,
            id: book.plans[self.index].entry.id.clone(),
            actors: self.actors.iter().map(|a| a.revision).collect(),
        }
    }
    pub fn valid(&self, book: &Diary, sources: &dyn Sources, now: i64, zone: &Zone<'_>) -> bool {
        if book.revision != self.revision
            || !self.waiting.is_empty()
            || now >= self.deadline
            || now < self.item.at
        {
            return false;
        }
        let Some(p) = book.plans.get(self.index) else {
            return false;
        };
        let Some(access) = sources.access(&p.entry) else {
            return false;
        };
        p.entry.enabled
            && !access.paused
            && now < expires(p, &self.item)
            && occurrence(p, now, false, access.first, zone).as_ref() == Some(&self.item)
            && cast(&p.entry, sources).as_ref() == Some(&self.actors)
    }
}

pub(super) fn cast(p: &Entry, sources: &dyn Sources) -> Option<Vec<Actor>> {
    p.cast().map(|id| sources.actor(id)).collect()
}
fn expires(p: &Plan, item: &Occurrence) -> i64 {
    let end = item.at + i64::from(p.entry.window) * 60_000;
    item.until.unwrap_or(end).min(end)
}

impl Diary {
    pub(super) fn snapshot(&self, sources: &dyn Sources, now: i64, zone: &Zone<'_>) -> Self {
        let mut view = self.clone();
        for p in view.plans.iter_mut().filter(|p| p.entry.enabled) {
            let Some(access) = sources.access(&p.entry) else {
                continue;
            };
            p.waiting = Some(
                occurrence(p, now, false, access.first, zone)
                    .is_some_and(|item| now < expires(p, &item)),
            );
            p.next_at = occurrence(p, now, true, access.first, zone).map(|item| item.at);
        }
        view
    }
    pub(super) fn record(&mut self, index: usize, item: &Occurrence, delivered: bool, now: i64) {
        let p = &mut self.plans[index];
        p.through = Some(item.stamp.clone());
        p.delivered = Some(delivered);
        if delivered {
            self.cooldown = Some(now + 15_000)
        } else if p.entry.digest && self.missed.as_ref().is_none_or(|m| item.at > m.at) {
            self.missed = Some(Missed {
                id: p.entry.id.clone(),
                at: item.at,
            });
        }
    }
    pub(super) fn schedule(
        &self,
        sources: &dyn Sources,
        now: i64,
        zone: &Zone<'_>,
        deferred: &BTreeMap<usize, i64>,
    ) -> Agenda {
        let mut agenda = Agenda {
            due: Vec::new(),
            misses: Vec::new(),
            wake: None,
        };
        let cooldown = self
            .cooldown
            .filter(|&end| now >= end - 15_000 && now < end);
        for (index, p) in self
            .plans
            .iter()
            .enumerate()
            .filter(|(_, p)| p.entry.enabled)
        {
            // Recheck the local UTC offset after clock changes/resume.
            agenda.before(now + 60_000);
            let Some(access) = sources.access(&p.entry) else {
                continue;
            };
            if let Some(item) = occurrence(p, now, false, access.first, zone) {
                let end = expires(p, &item);
                if now >= end {
                    agenda.misses.push((index, item));
                } else {
                    agenda.before(end);
                    if access.paused {
                        agenda.before(now + 5000)
                    } else if let Some(at) =
                        cooldown.or_else(|| deferred.get(&index).copied().filter(|at| *at > now))
                    {
                        agenda.before(at)
                    } else {
                        agenda.due.push((index, item))
                    }
                }
            }
            if let Some(item) = occurrence(p, now, true, access.first, zone) {
                agenda.before(item.at)
            }
        }
        agenda
            .due
            .sort_by_key(|(_, item)| std::cmp::Reverse(item.at));
        agenda
    }
}

pub(super) struct Agenda {
    pub due: Vec<(usize, Occurrence)>,
    pub misses: Vec<(usize, Occurrence)>,
    pub wake: Option<i64>,
}
impl Agenda {
    fn before(&mut self, at: i64) {
        self.wake = Some(self.wake.unwrap_or(at).min(at))
    }
}
