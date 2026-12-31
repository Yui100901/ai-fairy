//! Grant one anonymous phase fact for each real transition seen by the native
//! work inbox. No files, paths, subscriber codes or external IDs are exposed
//! to the psychology engine. Synthetic boards do not receive grants.
mod aggregate;
pub use aggregate::{Board, Update};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicU64, Ordering},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    Begin,
    Thinking,
    Busy,
    Testing,
    Compacting,
    Workspace,
    Assisting,
    Waiting,
    End,
    Done,
    Failed,
}
impl Kind {
    fn stage(self) -> Option<&'static str> {
        Some(match self {
            Kind::Begin | Kind::Thinking => "work.started",
            Kind::Busy | Kind::Testing | Kind::Compacting | Kind::Workspace | Kind::Assisting => {
                "work.running"
            }
            Kind::Waiting => "work.waiting",
            Kind::Done => "work.completed",
            Kind::Failed => "work.failed",
            Kind::End => return None,
        })
    }
    fn terminal(self) -> bool {
        matches!(self, Kind::End | Kind::Done | Kind::Failed)
    }
    fn rank(self) -> u8 {
        match self {
            Kind::Waiting => 3,
            Kind::Begin | Kind::Thinking => 1,
            Kind::End | Kind::Done | Kind::Failed => 0,
            _ => 2,
        }
    }
}
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Signal {
    pub task: u16,
    pub at: u64,
    pub kind: Kind,
}
// Private to this module. IPC exposes only the aggregate and opaque grants.
struct Observed {
    signal: Signal,
    proof: Option<String>,
    previous: Option<Signal>,
}

struct Task {
    current: Signal,
    serial: u64,
    sequence: u64,
    claimed: u64,
}
struct Grant {
    signal: Signal,
    serial: u64,
    sequence: u64,
}

struct Stages {
    opened: u64,
    tasks: BTreeMap<u16, Task>,
    grants: BTreeMap<String, Grant>,
}
impl Stages {
    pub fn new(opened: u64) -> Self {
        Self {
            opened,
            tasks: BTreeMap::new(),
            grants: BTreeMap::new(),
        }
    }
    fn prune(&mut self, now: u64) {
        self.tasks
            .retain(|_, task| task.current.at.saturating_add(60_000) > now);
        self.grants
            .retain(|_, grant| grant.signal.at.saturating_add(3_000) > now);
    }
    fn observe(&mut self, mut batch: Vec<Signal>, now: u64) -> Vec<Observed> {
        static NEXT_TASK: AtomicU64 = AtomicU64::new(1);
        self.prune(now);
        batch.truncate(64);
        batch.sort_by_key(|s| (s.at, s.task, s.kind));
        // Collapse ties within a poll before emitting. A later correction in
        // another poll can change the visible result but earns no new edge.
        let mut rows = vec![];
        for (i, &signal) in batch.iter().enumerate() {
            if batch
                .get(i + 1)
                .is_some_and(|next| next.at == signal.at && next.task == signal.task)
            {
                continue;
            }
            if !(1..=9999).contains(&signal.task)
                || signal.at < self.opened
                || signal.at > now
                || signal.at.saturating_add(60_000) <= now
            {
                continue;
            }
            let previous = self.tasks.get(&signal.task).map(|t| t.current);
            if previous.is_some_and(|p| {
                (p.at, p.kind) >= (signal.at, signal.kind)
                    || p.kind.terminal() && p.at < signal.at && signal.kind != Kind::Begin
            }) {
                continue;
            }
            if previous.is_none() && self.tasks.len() >= 64 {
                continue;
            }
            if previous.is_none_or(|p| p.kind.terminal() && signal.kind == Kind::Begin) {
                self.tasks.insert(
                    signal.task,
                    Task {
                        current: signal,
                        serial: NEXT_TASK.fetch_add(1, Ordering::Relaxed),
                        sequence: 0,
                        claimed: 0,
                    },
                );
            }
            let task = self.tasks.get_mut(&signal.task).unwrap();
            task.current = signal;
            let mut proof = None;
            if signal.kind.stage().is_some()
                && signal.at.saturating_add(3000) > now
                && previous
                    .is_none_or(|p| p.at != signal.at && p.kind.stage() != signal.kind.stage())
                && self.grants.len() < 192
            {
                task.sequence += 1;
                let id = format!("work-{}-{}", task.serial, task.sequence);
                self.grants.insert(
                    id.clone(),
                    Grant {
                        signal,
                        serial: task.serial,
                        sequence: task.sequence,
                    },
                );
                proof = Some(id);
            }
            rows.push(Observed {
                signal,
                proof,
                previous,
            });
        }
        rows
    }

    /// Returns whether this is still the visible sustained body phase. A
    /// historical edge can be observed, but cannot replace the newest pose.
    pub fn claim(&mut self, kind: &str, proof: &str, now: u64) -> Option<bool> {
        self.prune(now);
        let grant = self.grants.get(proof)?;
        if grant.signal.kind.stage() != Some(kind) || grant.signal.at > now {
            return None;
        }
        let task = self.tasks.get_mut(&grant.signal.task)?;
        if grant.serial != task.serial
            || grant.sequence <= task.claimed
            || task.current.at == grant.signal.at && task.current.kind != grant.signal.kind
        {
            return None;
        }
        task.claimed = grant.sequence;
        let rank = grant.signal.kind.rank();
        let pose = matches!(rank, 1 | 2)
            && task.sequence == grant.sequence
            && task.current.kind.stage() == Some(kind)
            && self.tasks.values().all(|t| t.current.kind.rank() <= rank);
        self.grants.remove(proof);
        Some(pose)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn signal(task: u16, at: u64, kind: Kind) -> Signal {
        Signal { task, at, kind }
    }
    #[test]
    fn phase_proofs_are_scoped_ordered_and_expire_even_without_a_poll() {
        use Kind::*;
        let mut board = Stages::new(10);
        let first = board.observe(vec![signal(1, 10, Begin)], 10)[0]
            .proof
            .clone()
            .unwrap();
        for t in 11..31 {
            assert!(board.observe(vec![signal(1, t, Thinking)], t)[0]
                .proof
                .is_none());
        }
        assert_eq!(board.claim("work.failed", &first, 31), None);
        assert_eq!(Stages::new(0).claim("work.started", &first, 31), None);
        assert_eq!(board.claim("work.started", &first, 31), Some(true));
        assert_eq!(board.claim("work.started", &first, 31), None);
        let rows = board.observe(vec![signal(2, 31, Begin), signal(1, 32, Busy)], 33);
        assert_eq!(
            board.claim("work.started", rows[0].proof.as_ref().unwrap(), 33),
            Some(false)
        );
        assert_eq!(
            board.claim("work.running", rows[1].proof.as_ref().unwrap(), 33),
            Some(true)
        );
        assert!(board
            .observe(vec![signal(1, 40, Testing), signal(1, 41, Compacting)], 41)
            .iter()
            .all(|r| r.proof.is_none()));
        let rows = board.observe(vec![signal(1, 42, Waiting), signal(1, 43, Failed)], 44);
        assert_eq!(
            board.claim("work.failed", rows[1].proof.as_ref().unwrap(), 44),
            Some(false)
        );
        assert_eq!(
            board.claim("work.waiting", rows[0].proof.as_ref().unwrap(), 44),
            None
        );
        assert!(board
            .observe(vec![signal(1, 41, Waiting), signal(1, 47, Done)], 47)
            .is_empty());
        let begin = board.observe(vec![signal(1, 61, Begin)], 61)[0]
            .proof
            .clone()
            .unwrap();
        let rows = board.observe(vec![signal(1, 63, Done), signal(1, 63, Failed)], 63);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].signal.kind, Failed);
        assert_eq!(board.claim("work.started", &begin, 3061), None);
        assert!(board.observe(vec![signal(1, 70, Begin)], 4000)[0]
            .proof
            .is_none());
    }
}
