//! Anonymous projection of one opted-in source. Replays contain no opportunities.
use super::{Kind, Signal, Stages};
use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Done,
    Failed,
    Thinking,
    Busy,
    Waiting,
}

impl Phase {
    fn active(self) -> bool {
        self >= Self::Thinking
    }
}

impl Kind {
    fn phase(self) -> Option<Phase> {
        Some(match self {
            Self::Begin | Self::Thinking => Phase::Thinking,
            Self::Waiting => Phase::Waiting,
            Self::Done => Phase::Done,
            Self::Failed => Phase::Failed,
            Self::End => return None,
            _ => Phase::Busy,
        })
    }
}

#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize)]
struct Counts {
    thinking: usize,
    busy: usize,
    waiting: usize,
    done: usize,
    failed: usize,
}

#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize)]
struct Results {
    done: u64,
    failed: u64,
}

#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize)]
struct Snapshot {
    counts: Counts,
    active: usize,
    tier: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    phase: Option<Phase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<Kind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    updated: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expires: Option<u64>,
    results: Results,
}

#[derive(Clone, Debug, Serialize)]
struct Edge {
    stage: Phase,
    proof: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Update {
    version: u64,
    snapshot: Snapshot,
    phases: Vec<Edge>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pulse: Option<Phase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result_at: Option<u64>,
    closed: bool,
}

pub struct Board {
    stages: Stages,
    version: u64,
    snapshot: Snapshot,
    now: u64,
}

impl Board {
    pub fn new(opened: u64) -> Self {
        Self {
            stages: Stages::new(opened),
            version: 1,
            snapshot: Snapshot::default(),
            now: opened,
        }
    }

    pub fn claim(&mut self, kind: &str, proof: &str, now: u64) -> Option<bool> {
        self.stages.claim(kind, proof, now.max(self.now))
    }

    pub fn deadline(&self) -> Option<u64> {
        self.snapshot.expires
    }

    pub fn current(&self) -> Update {
        Update {
            version: self.version,
            snapshot: self.snapshot.clone(),
            phases: vec![],
            pulse: None,
            result_at: None,
            closed: false,
        }
    }

    pub fn closed(&self) -> Update {
        Update {
            version: self.version + 1,
            snapshot: Snapshot::default(),
            closed: true,
            ..self.current()
        }
    }

    pub fn apply(&mut self, batch: Vec<Signal>, now: u64) -> Option<Update> {
        // Never resurrect expired work after a wall-clock rollback.
        self.now = self.now.max(now);
        let now = self.now;
        let rows = self.stages.observe(batch, now);
        let mut snapshot = Snapshot {
            results: self.snapshot.results.clone(),
            updated: self.snapshot.updated,
            ..Default::default()
        };
        let mut pulse = None;
        let mut phases = vec![];
        let mut fresh = vec![];
        for row in rows {
            let Signal { at, kind, .. } = row.signal;
            snapshot.updated = snapshot.updated.max(Some(at));
            let correction = row.previous.filter(|p| p.at == at && p.kind.terminal());
            if let Some(previous) = correction {
                if previous.kind == Kind::Done {
                    snapshot.results.done -= 1;
                }
            }
            match kind {
                Kind::Done => snapshot.results.done += 1,
                Kind::Failed => snapshot.results.failed += 1,
                _ => {}
            }
            let Some(stage) = kind.phase() else { continue };
            if stage.active() {
                if at.saturating_add(3000) > now {
                    pulse = Some(stage);
                }
            } else if correction.is_none() && at.saturating_add(4500) > now {
                fresh.push(row.signal);
            }
            if let Some(proof) = row.proof {
                phases.push(Edge { stage, proof });
            }
        }
        let mut newest = None;
        for task in self.stages.tasks.values() {
            let Signal { at, kind, .. } = task.current;
            let Some(stage) = kind.phase() else { continue };
            let until = at.saturating_add(if stage.active() { 60_000 } else { 4500 });
            if until <= now {
                continue;
            }
            snapshot.phase = snapshot.phase.max(Some(stage));
            snapshot.expires = Some(snapshot.expires.map_or(until, |old| old.min(until)));
            match stage {
                Phase::Busy => {
                    snapshot.counts.busy += 1;
                    newest = newest.max(Some((at, kind)));
                }
                Phase::Thinking => snapshot.counts.thinking += 1,
                Phase::Waiting => snapshot.counts.waiting += 1,
                Phase::Done => snapshot.counts.done += 1,
                Phase::Failed => snapshot.counts.failed += 1,
            }
        }
        let counts = &snapshot.counts;
        snapshot.active = counts.thinking + counts.busy + counts.waiting;
        snapshot.tier = snapshot.active.min(3);
        if snapshot.phase == Some(Phase::Busy) {
            snapshot.detail = newest.map(|(_, k)| k).filter(|&k| k != Kind::Busy);
        }
        if snapshot.active > 0 {
            pulse = None;
        }
        // A result which lost to an active task can never invite on unmask.
        let result_at = fresh
            .into_iter()
            .filter(|s| {
                s.kind.phase() == snapshot.phase
                    && self
                        .stages
                        .tasks
                        .get(&s.task)
                        .is_some_and(|t| t.current == *s)
            })
            .map(|s| s.at)
            .max();
        if snapshot == self.snapshot && phases.is_empty() && pulse.is_none() && result_at.is_none()
        {
            return None;
        }
        self.snapshot = snapshot;
        self.version += 1;
        Some(Update {
            phases,
            result_at,
            pulse,
            ..self.current()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Kind::*;

    fn signal(task: u16, at: u64, kind: Kind) -> Signal {
        Signal { task, at, kind }
    }

    #[test]
    fn bounded_tasks_expire_without_more_input_and_never_reappear_on_rollback() {
        let mut b = Board::new(100);
        assert!(b
            .apply(vec![signal(0, 100, Busy), signal(10_000, 100, Busy)], 100)
            .is_none());
        let batch = (1..=64).map(|n| signal(n, 100, Testing)).collect();
        let first = b.apply(batch, 100).unwrap();
        assert_eq!((first.snapshot.active, first.snapshot.tier), (64, 3));
        assert_eq!(first.snapshot.detail, Some(Testing));
        assert!(b.apply(vec![signal(65, 101, Waiting)], 101).is_none());
        assert_eq!(b.deadline(), Some(60100));
        assert!(b.apply(vec![], 60099).is_none());
        assert_eq!(b.apply(vec![], 60100).unwrap().snapshot.active, 0);
        assert!(b.apply(vec![signal(1, 100, Busy)], 101).is_none());
        assert!(b.deadline().is_none());
        assert_eq!(
            b.apply(vec![signal(65, 60100, Busy)], 60100)
                .unwrap()
                .snapshot
                .active,
            1
        );
    }

    #[test]
    fn independent_terminal_deadlines_corrections_and_replay_do_not_reinvite() {
        let mut b = Board::new(10);
        let batch = vec![signal(1, 10, Busy), signal(2, 59000, Done)];
        let first = b.apply(batch, 59000).unwrap();
        assert_eq!(first.snapshot.phase, Some(Phase::Busy));
        assert_eq!(first.result_at, None);
        let unmasked = b.apply(vec![], 60010).unwrap();
        assert_eq!(unmasked.snapshot.phase, Some(Phase::Done));
        assert_eq!(unmasked.result_at, None);
        let corrected = b.apply(vec![signal(2, 59000, Failed)], 60010).unwrap();
        assert_eq!(corrected.snapshot.results, Results { done: 0, failed: 1 });
        assert_eq!(corrected.result_at, None);
        assert!(corrected.phases.is_empty());
        assert_eq!(b.apply(vec![], 63500).unwrap().snapshot.phase, None);
        assert!(b.apply(vec![signal(2, 63000, Busy)], 63500).is_none());
        let latest = b.apply(vec![signal(3, 63500, Done)], 63500).unwrap();
        assert_eq!(latest.result_at, Some(63500));
        assert_eq!(latest.version, b.current().version);
        assert!(b.current().phases.is_empty() && b.current().result_at.is_none());
        assert!(b.apply(vec![signal(3, 63500, Done)], 63500).is_none());
    }

    #[test]
    fn short_work_preempts_even_when_only_idle_remains_and_proofs_are_single_use() {
        let mut b = Board::new(10);
        let update = b
            .apply(vec![signal(9134, 70, End), signal(9134, 10, Begin)], 70)
            .unwrap();
        assert_eq!(update.pulse, Some(Phase::Thinking));
        assert_eq!(update.snapshot.phase, None);
        let json = serde_json::to_string(&update).unwrap();
        for key in [
            "9134", "task", "code", "account", "path", "runtime", "lease",
        ] {
            assert!(!json.contains(key));
        }
        assert_eq!(update.phases.len(), 1);
        let proof = &update.phases[0].proof;
        assert_eq!(b.claim("work.started", proof, 70), Some(false));
        assert_eq!(b.claim("work.started", proof, 70), None);
        assert_eq!(b.current().pulse, None);
        let next = b
            .apply(vec![signal(9134, 75, Begin), signal(9134, 135, Done)], 135)
            .unwrap();
        assert_eq!(next.pulse, Some(Phase::Thinking));
        assert_eq!(next.result_at, Some(135));
        assert_eq!(next.phases.len(), 2);
    }
}
