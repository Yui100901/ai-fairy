//! Runs in the serial reminder owner. The bounded sampler callback cannot
//! block an OS probe. Dropped batches invalidate partial runs.
use super::*;
use crate::{
    core::QuotaOwner,
    metrics::{Hub, Permissions},
    reminders::{
        dispatch::{Facts, Ticket, HOUSE},
        model::Event,
        owner::{emit, Windows},
        Message, Sender,
    },
};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Copy)]
pub(in crate::reminders) struct Routing<'a> {
    pub windows: &'a Windows,
    pub facts: &'a Facts,
}

#[derive(Default)]
pub(in crate::reminders) struct Engine {
    generation: u64,
    watch: Option<u32>,
    active: Vec<(usize, u64)>,
    grants: Option<Permissions>,
    queue: Vec<Round>,
    publish: bool,
}

struct Round {
    candidates: Vec<usize>,
    cursor: usize,
    until: u64,
    ticket: Option<Ticket>,
    shown: bool,
    mirror: Option<String>,
}

fn local_minute(now: u64) -> Option<u16> {
    let db = rusqlite::Connection::open_in_memory().ok()?;
    db.query_row(
        "SELECT (unixepoch(?1,'unixepoch','localtime') / 60) % 1440",
        [now / 1000],
        |row| row.get(0),
    )
    .ok()
}
fn quiet(row: &Row, now: u64) -> Option<&'static str> {
    row.suppressed(row.rule.quiet.as_ref().and_then(|_| local_minute(now)))
}

impl Round {
    fn clear(&self, w: &Windows) {
        if let Some(t) = self.ticket.as_ref().filter(|_| self.shown) {
            for label in [Some(&t.label), self.mirror.as_ref()].into_iter().flatten() {
                emit(
                    w,
                    label,
                    Event::Clear {
                        ticket: t.number,
                        id: t.id,
                    },
                );
            }
        }
    }
    fn current(&self) -> usize {
        self.candidates[self.cursor - 1]
    }
}

impl Engine {
    pub fn stop(&mut self, hub: &Hub, windows: &Windows) {
        if let Some(watch) = self.watch.take() {
            hub.stop_rules(watch)
        }
        for round in self.queue.drain(..) {
            round.clear(windows)
        }
        self.active.clear();
        self.grants = None;
        self.publish = true;
    }

    pub fn sync(
        &mut self,
        hub: &Hub,
        tx: &Sender,
        route: Routing<'_>,
        book: &mut Book,
        roster: &[QuotaOwner],
        serial: &mut u64,
    ) {
        let Routing { windows: w, facts } = route;
        let mut active = vec![];
        for (i, r) in book.0.iter_mut().enumerate() {
            let pet = roster.iter().find(|p| p.id == r.id && p.enabled);
            let reason = if !r.rule.enabled {
                "已停用"
            } else if let Some(p) = pet.filter(|_| facts.house || facts.windows.contains_key(&r.id))
            {
                active.push((i, p.revision));
                continue;
            } else {
                "目标已离场或停用"
            };
            if r.live.reason != reason {
                r.interrupt(reason);
                self.publish = true;
            }
        }
        let grants = hub.grants();
        if self.active == active && self.grants.as_ref() == Some(&grants) {
            return;
        }
        self.stop(hub, w);
        self.active = active;
        self.grants = Some(grants.clone());
        if self.active.is_empty() {
            return;
        }
        let mut scopes = BTreeSet::new();
        for &(i, _) in &self.active {
            let row = &mut book.0[i];
            row.interrupt(if grants.permits(row.metric, &row.rule.scope) {
                "等待读数"
            } else {
                "未授权或设备已更换"
            });
            scopes.insert((row.metric, row.rule.scope.clone()));
        }
        *serial += 1;
        self.generation = *serial;
        let (generation, sender) = (self.generation, tx.clone());
        let missed = AtomicBool::new(false);
        let callback = move |batch| {
            let gap = missed.swap(false, Ordering::AcqRel);
            if sender
                .try_send(Message::Metrics(generation, gap, batch))
                .is_err()
            {
                missed.store(true, Ordering::Release);
            }
            !sender.is_closed()
        };
        self.watch = hub.watch_rules(scopes, Box::new(callback)).ok();
        if self.watch.is_none() {
            for &(i, _) in &self.active {
                book.0[i].interrupt("订阅失败")
            }
        }
    }

    pub fn read(
        &mut self,
        w: &Windows,
        book: &mut Book,
        generation: u64,
        gap: bool,
        readings: &[Reading],
        now: u64,
    ) -> bool {
        if self.watch.is_none() || generation != self.generation {
            return false;
        }
        if gap {
            for &(i, _) in &self.active {
                book.0[i].interrupt("采样中断")
            }
            for round in self.queue.drain(..) {
                round.clear(w)
            }
            self.publish = true;
        }
        let mut changed = false;
        for reading in readings {
            let mut candidates = [Vec::new(), Vec::new()];
            for &(i, _) in &self.active {
                let row = &mut book.0[i];
                if row.metric != reading.metric
                    || !self
                        .grants
                        .as_ref()
                        .is_some_and(|g| g.permits(row.metric, &row.rule.scope))
                {
                    continue;
                }
                let old = row.live.reason;
                if row.sample(reading, now) {
                    changed = true;
                    if let Some(reason) = quiet(row, now) {
                        row.live.reason = reason;
                    } else {
                        candidates[usize::from(row.high)].push(i);
                    }
                }
                self.publish |= old != row.live.reason;
            }
            self.queue.retain(|round| {
                let row = &book.0[round.candidates[0]];
                if row.metric != reading.metric {
                    return true;
                }
                if row.live.last.is_none()
                    || !round.shown
                        && round.candidates.iter().any(|&i| {
                            let current = &book.0[i];
                            current.live.value.is_none_or(|v| {
                                if current.high {
                                    v < current.rule.high
                                } else {
                                    v > current.rule.low
                                }
                            })
                        })
                {
                    round.clear(w);
                    return false;
                }
                true
            });
            for group in candidates.into_iter().filter(|c| !c.is_empty()) {
                self.queue.push(Round {
                    candidates: group,
                    cursor: 0,
                    until: reading.expires_at.min(now + 4500),
                    ticket: None,
                    shown: false,
                    mirror: None,
                });
            }
        }
        changed
    }

    pub fn advance(
        &mut self,
        w: &Windows,
        book: &mut Book,
        facts: &Facts,
        serial: &mut u64,
        now: u64,
    ) -> u64 {
        let mut wake = u64::MAX;
        let mut occupied = BTreeSet::new();
        self.queue.retain_mut(|r| {
            if r.shown {
                if r.ticket.as_ref().is_some_and(|t| t.live(now, facts)) {
                    let t = r.ticket.as_ref().unwrap();
                    occupied.insert(t.id);
                    wake = wake.min(t.until);
                    return true;
                }
                r.clear(w);
                return false;
            }
            if facts.busy || now >= r.until {
                for &i in &r.candidates {
                    book.0[i].live.reason = if facts.busy {
                        "勿扰、录音或忙碌"
                    } else {
                        "签收已过期"
                    };
                }
                self.publish = true;
                return false;
            }
            if let Some(t) = r.ticket.take() {
                if t.live(now, facts) {
                    occupied.insert(t.id);
                    wake = wake.min(t.until);
                    r.ticket = Some(t);
                    return true;
                }
                book.0[r.current()].live.reason = "忙碌或签收超时";
                self.publish = true;
            }
            while r.cursor < r.candidates.len() {
                r.cursor += 1;
                let index = r.current();
                let row = &mut book.0[index];
                let Some(label) = facts.target(row.id).filter(|_| !occupied.contains(&row.id))
                else {
                    row.live.reason = "目标忙碌或已离场";
                    self.publish = true;
                    continue;
                };
                let Some(&(_, revision)) = self.active.iter().find(|(i, _)| *i == index) else {
                    continue;
                };
                *serial += 1;
                let t = Ticket {
                    number: *serial,
                    id: row.id,
                    revision,
                    label: label.into(),
                    until: r.until.min(now + 900),
                };
                if emit(
                    w,
                    label,
                    Event::Offer {
                        monitor: true,
                        ticket: t.number,
                        id: t.id,
                        revision,
                    },
                ) {
                    wake = wake.min(t.until);
                    occupied.insert(row.id);
                    r.ticket = Some(t);
                    return true;
                }
                row.live.reason = "窗口不可用";
                self.publish = true;
            }
            false
        });
        if self.publish {
            emit(w, HOUSE, Event::Monitors { rows: book.views() });
            self.publish = false;
        }
        wake
    }

    pub fn respond(
        &mut self,
        route: Routing<'_>,
        book: &mut Book,
        label: &str,
        n: u64,
        accepted: bool,
        now: u64,
    ) -> bool {
        let Routing { windows: w, facts } = route;
        let Some(round) = self.queue.iter_mut().find(|r| {
            !r.shown
                && r.ticket
                    .as_ref()
                    .is_some_and(|t| t.number == n && t.label == label && t.live(now, facts))
        }) else {
            return false;
        };
        let mut t = round.ticket.take().unwrap();
        let row = &mut book.0[round.current()];
        self.publish = true;
        if !accepted
            || quiet(row, now).is_some()
            || row.live.last.is_none_or(|(_, expiry)| expiry <= now)
        {
            row.live.reason = "窗口拒收、静默或读数过期";
            return false;
        }
        let until = now + 4500;
        let show = |main: bool| Event::Show {
            ticket: n,
            id: t.id,
            revision: t.revision,
            level: row.level(),
            resource: Some(row.text()),
            motion: Some(row.motion()),
            percent: None,
            item: None,
            expires: until,
            voice_until: (main && row.rule.feedback.voice).then_some(until),
        };
        if !emit(w, label, show(label == HOUSE)) {
            row.live.reason = "窗口不可用";
            return false;
        }
        if label == HOUSE {
            if let Some(window) = facts
                .windows
                .get(&t.id)
                .filter(|window| emit(w, window, show(false)))
            {
                round.mirror = Some(window.clone());
            }
        }
        // All matching rules share one speaker. Candidates before the
        // accepted ticket were already skipped or declined. Keep their
        // individual reasons even after the alternate has acknowledged.
        for (position, &i) in round.candidates.iter().enumerate() {
            let row = &mut book.0[i];
            row.by = Some(t.id);
            if i == round.current() {
                row.live.reason = "已送达";
            } else if position >= round.cursor {
                row.live.reason = "同一读数合并播报";
            }
        }
        round.shown = true;
        t.until = until;
        round.ticket = Some(t);
        true
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
