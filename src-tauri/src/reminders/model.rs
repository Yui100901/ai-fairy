//! Narrow IPC contracts. Only the provider can produce a Snapshot.
use super::ledger::{Level, Status};
use crate::{
    adapters::quota::{QuotaAdapter, QuotaItem, Snapshot},
    core::{PetId, QuotaOwner},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub(super) const FRESH: u64 = 300_000;
pub(super) const MAX: usize = 1024;
pub(super) fn source(id: &str) -> Option<QuotaAdapter> {
    serde_json::from_value(serde_json::Value::String(id.to_owned())).ok()
}
pub(super) fn name(adapter: QuotaAdapter) -> String {
    serde_json::to_value(adapter)
        .expect("fixed source")
        .as_str()
        .unwrap()
        .to_owned()
}
pub(super) fn action(key: &str) -> bool {
    matches!(
        key,
        "idle"
            | "happy"
            | "tired"
            | "sleep"
            | "listening"
            | "thinking"
            | "talking"
            | "touched"
            | "moving"
            | "dragging"
            | "playing"
            | "low"
            | "empty"
            | "done"
            | "restored"
    )
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Mode {
    Display,
    Bubble,
    #[default]
    Motion,
}

#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Presentation {
    pub(super) mode: Mode,
    #[serde(skip_serializing_if = "Option::is_none")]
    trigger: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery: Option<String>,
    pub(super) silent: bool,
    pub(super) voice: bool,
}
impl Presentation {
    pub(super) fn motion(&self, level: Level) -> Option<String> {
        if self.mode == Mode::Bubble {
            Some("idle".into())
        } else if level == Level::Restored {
            self.recovery.clone()
        } else {
            self.trigger.clone()
        }
    }
    pub(super) fn valid(&self) -> bool {
        [&self.trigger, &self.recovery]
            .into_iter()
            .flatten()
            .all(|a| action(a))
    }
}
#[derive(Clone, Debug, Deserialize, Serialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct Route {
    #[serde(skip_serializing_if = "Option::is_none")]
    primary: Option<PetId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    backup: Option<String>,
}
impl Route {
    fn valid(&self) -> bool {
        self.backup.as_deref().is_none_or(|id| {
            id == "none" || PetId::parse(id).is_ok_and(|p| self.primary != Some(p))
        })
    }
}

#[derive(Clone, Default, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Rules {
    pub(super) revision: u64,
    pub(super) selected: BTreeMap<PetId, String>,
    pub(super) disabled: BTreeSet<String>,
    pub(super) quota: BTreeMap<PetId, Presentation>,
    pub(super) routes: BTreeMap<String, Route>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "camelCase")]
pub(crate) enum Edit {
    Monitor {
        id: PetId,
        metric: crate::metrics::Metric,
        value: Option<Box<super::monitor::Rule>>,
    },
    Present {
        id: PetId,
        value: Presentation,
    },
    Route {
        source: String,
        value: Route,
    },
    Select {
        id: PetId,
        value: String,
    },
    Toggle {
        source: String,
        enabled: bool,
    },
    Limit {
        source: String,
        reading: u64,
        index: usize,
        value: Option<f64>,
    },
    Refresh {
        source: Option<String>,
    },
}

// Imported once on upgrade. An old renderer can only withhold a grant.
#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct Legacy {
    pub(super) hidden: Vec<PetId>,
    pub(super) disabled: Vec<String>,
}

impl Rules {
    pub(super) fn valid(&self) -> bool {
        self.revision < 1 << 53
            && self.selected.len() <= MAX
            && self.quota.len() <= MAX
            && self.disabled.iter().all(|s| source(s).is_some())
            && self
                .selected
                .values()
                .all(|s| s == "off" || (s != "dsh" && source(s).is_some()))
            && self.quota.values().all(Presentation::valid)
            && self
                .routes
                .iter()
                .all(|(k, r)| k != "dsh" && source(k).is_some() && r.valid())
    }

    pub(super) fn assigned(&self, p: &QuotaOwner, s: &str) -> bool {
        p.enabled
            && !self.disabled.contains(s)
            && (s != "dsh" || p.wallet)
            && self
                .selected
                .get(&p.id)
                .map_or(p.runtime.as_str(), String::as_str)
                == s
    }
    pub(super) fn plan(&self, id: PetId) -> Presentation {
        self.quota.get(&id).cloned().unwrap_or_default()
    }
    pub(super) fn order(&self, roster: &[QuotaOwner], s: &str) -> Vec<PetId> {
        if s == "dsh" {
            return Vec::new();
        }
        let mut candidates: Vec<_> = roster
            .iter()
            .filter(|p| self.assigned(p, s) && p.alerts && self.plan(p.id).mode != Mode::Display)
            .map(|p| p.id)
            .collect();
        let Some(route) = self.routes.get(s) else {
            return candidates;
        };
        let backup = route.backup.as_ref().and_then(|id| PetId::parse(id).ok());
        let primary = route
            .primary
            .or_else(|| candidates.iter().find(|id| Some(**id) != backup).copied());
        if route.backup.is_some() {
            candidates.retain(|id| Some(*id) == primary || Some(*id) == backup);
        }
        candidates.sort_by_key(|id| Some(*id) != primary);
        candidates
    }

    pub(super) fn update(&mut self, edit: Edit, roster: &[QuotaOwner]) -> Result<(), &'static str> {
        let exists = |id| roster.iter().any(|p| p.id == id && p.enabled);
        match edit {
            Edit::Select { id, value } if exists(id) => {
                if value.is_empty() {
                    self.selected.remove(&id);
                } else {
                    self.selected.insert(id, value);
                }
            }
            Edit::Present { id, value } if exists(id) => {
                self.quota.insert(id, value);
            }
            Edit::Route { source, value } => {
                for id in value
                    .primary
                    .into_iter()
                    .chain(value.backup.as_deref().and_then(|s| PetId::parse(s).ok()))
                {
                    if !roster.iter().any(|p| {
                        p.id == id
                            && p.enabled
                            && self
                                .selected
                                .get(&id)
                                .map_or(p.runtime.as_str(), String::as_str)
                                == source
                    }) {
                        return Err("请核对提醒对象与来源");
                    }
                }
                self.routes.insert(source, value);
            }
            Edit::Toggle { source: s, enabled } if source(&s).is_some() => {
                if enabled {
                    self.disabled.remove(&s);
                } else {
                    self.disabled.insert(s);
                }
            }
            _ => return Err("提醒规则已失效"),
        }
        if self.valid() {
            Ok(())
        } else {
            Err("提醒规则无效")
        }
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Event {
    Monitors {
        rows: Vec<super::monitor::View>,
    },
    Rules {
        rules: Rules,
        candidates: Vec<String>,
        active: Vec<String>,
        assigned: BTreeMap<PetId, String>,
        order: BTreeMap<String, Vec<PetId>>,
    },
    View {
        source: String,
        reading: u64,
        busy: bool,
        snapshot: Option<Snapshot>,
        #[serde(skip_serializing_if = "Option::is_none")]
        wallet_revisions: Option<BTreeMap<PetId, u64>>,
        error: Option<ai_fairy::session::Fault>,
        limits: Vec<Option<f64>>,
        status: Option<Status>,
    },
    Account {
        source: String,
        account_ref: Option<String>,
    },
    Offer {
        monitor: bool,
        ticket: u64,
        id: PetId,
        revision: u64,
    },
    Show {
        #[serde(skip_serializing_if = "Option::is_none")]
        resource: Option<String>,
        ticket: u64,
        id: PetId,
        revision: u64,
        level: Level,
        motion: Option<String>,
        percent: Option<f64>,
        item: Option<QuotaItem>,
        expires: u64,
        voice_until: Option<u64>,
    },
    Clear {
        ticket: u64,
        id: PetId,
    },
    Error,
}
