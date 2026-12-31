//! Validate detached actors, fixture revisions and per-actor overrides
//! before creating any simulation state.
use super::super::{schema::SCHEMA, validate, validate_local};
use super::{builtin, BTreeMap, Value, DAY, INVALID, MAX_STEPS};
use serde::{Deserialize, Serialize};
#[derive(Debug, Clone, Copy, PartialEq, Eq, Ord, PartialOrd, Serialize, Deserialize)]
pub(super) enum Actor {
    A,
    B,
    C,
}
pub(super) const ACTORS: [Actor; 3] = [Actor::A, Actor::B, Actor::C];
impl Actor {
    pub(super) fn id(self) -> &'static str {
        ["A", "B", "C"][self as usize]
    }
    pub(super) fn seed(self, seed: u32) -> u32 {
        seed.wrapping_add((self as u32).wrapping_mul(0x85ebca6b))
    }
}
#[derive(Clone, Copy, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Outcome {
    #[default]
    Complete,
    Missing,
    Busy,
    Refuse,
    Interrupt,
    WorkTakeover,
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Start {
    pub(super) comfort: Option<bool>,
    pub(super) actions: Option<Vec<String>>,
    pub(super) courage: Option<u8>,
    pub(super) sensitivity: Option<u8>,
    pub(super) friendliness: Option<u8>,
    pub(super) fear: Option<u8>,
    pub(super) rest: Option<u8>,
    pub(super) arousal: Option<u8>,
    #[serde(default)]
    pub(super) trust: BTreeMap<Actor, u8>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Step {
    pub(super) kind: String,
    pub(super) wait_ms: u64,
    pub(super) who: Actor,
    pub(super) peer: Actor,
    pub(super) outcome: Outcome,
    #[serde(default, skip_serializing)]
    pub(super) patch: Value,
    #[serde(skip_serializing)]
    pub(super) trust: Option<u8>,
    #[serde(default)]
    pub(super) targeted: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Scenario {
    pub(super) version: u32,
    pub(super) revision: u64,
    pub(super) catalog_revision: u64,
    pub(super) seed: u32,
    pub(super) draw: Option<f64>,
    pub(super) fixture: Option<String>,
    pub(super) size: usize,
    pub(super) initial: BTreeMap<Actor, Start>,
    pub(super) steps: Vec<Step>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Contrast {
    pub(super) field: String,
    pub(super) value: u32,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Batch {
    pub(super) actor: Actor,
    pub(super) total: u32,
    pub(super) continuous: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    pub(super) config: Value,
    #[serde(default)]
    pub(super) local: Value,
    #[serde(default)]
    pub(super) offsets: Value,
    pub(super) script: Scenario,
    pub(super) until: usize,
    #[serde(default)]
    pub(super) copy: Value,
    #[serde(default)]
    pub(super) single: bool,
    pub(super) contrast: Option<Contrast>,
    pub(super) batch: Option<Batch>,
}

fn valid_map(row: &Value, keys: &Value, min: f64, max: f64) -> bool {
    row.is_null()
        || row.as_object().is_some_and(|fields| {
            fields.iter().all(|(k, v)| {
                keys.get(k).is_some() && v.as_f64().is_some_and(|n| (min..=max).contains(&n))
            })
        })
}
fn valid_numbers(row: &Value) -> bool {
    row.is_null()
        || row.as_object().is_some_and(|fields| {
            fields.iter().all(|(k, v)| match k.as_str() {
                "traits" => valid_map(v, &SCHEMA["$defs"]["traits"]["properties"], 0., 100.),
                "emotion" => {
                    valid_map(v, &SCHEMA["properties"]["response"]["properties"], 0., 100.)
                }
                "needs" => valid_map(v, &SCHEMA["properties"]["needs"]["properties"], 0., 100.),
                "mood" => v.as_object().is_some_and(|m| {
                    m.iter().all(|(k, v)| match k.as_str() {
                        "valence" => v.as_f64().is_some_and(|n| (-100. ..=100.).contains(&n)),
                        "arousal" => v.as_f64().is_some_and(|n| (0. ..=100.).contains(&n)),
                        _ => false,
                    })
                }),
                _ => false,
            })
        })
}
impl Request {
    pub(super) fn check(&self) -> Result<(), String> {
        let s = &self.script;
        let kinds = SCHEMA["$defs"]["appraisal"]["properties"]["on"]["enum"]
            .as_array()
            .unwrap();
        if s.version != 2
            || s.catalog_revision != builtin().revision
            || s.revision != self.config["revision"].as_u64().unwrap_or_default()
            || !(1..=3).contains(&s.size)
            || s.seed > i32::MAX as u32
            || s.draw.is_some_and(|v| !(0. ..1.).contains(&v))
            || s.fixture
                .as_deref()
                .is_some_and(|f| f != "slow-warmup-feedback" || self.config["id"] != f)
            || s.steps.len() > MAX_STEPS
            || self.until > s.steps.len()
            || self.single && (self.batch.is_some() || self.contrast.is_some() || self.until == 0)
            || self.batch.as_ref().is_some_and(|b| {
                !matches!(b.total, 1 | 100) || b.actor as usize >= s.size || self.contrast.is_some()
            })
            || self
                .contrast
                .as_ref()
                .is_some_and(|c| match c.field.as_str() {
                    "courage" | "trust" => c.value > 100,
                    "growth" => c.value > 1,
                    "halfLifeMs" => !(100..=3_600_000).contains(&c.value),
                    _ => true,
                })
            || !valid_numbers(&self.copy)
            || !valid_map(
                &self.offsets,
                &SCHEMA["$defs"]["traits"]["properties"],
                -15.,
                15.,
            )
            || s.initial.values().any(|v| {
                if v.actions
                    .as_ref()
                    .is_some_and(|ids| !super::valid_actions(ids))
                {
                    return true;
                }
                [
                    v.courage,
                    v.sensitivity,
                    v.friendliness,
                    v.fear,
                    v.rest,
                    v.arousal,
                ]
                .into_iter()
                .flatten()
                .chain(v.trust.values().copied())
                .any(|n| n > 100)
            })
            || s.steps.iter().any(|item| {
                item.who as usize >= s.size
                    || item.wait_ms > DAY
                    || !valid_numbers(&item.patch)
                    || item.trust.is_some_and(|n| n > 100)
                    || !self.single && (item.trust.is_some() || !item.patch.is_null())
                    || item.targeted
                        && (item.kind != "touch.soothe.confirmed"
                            || item.peer == item.who
                            || item.peer as usize >= s.size)
                    || !kinds.iter().any(|k| k == &item.kind)
                        && !matches!(
                            item.kind.as_str(),
                            "sim.wait"
                                | "sim.costume"
                                | "sim.reminder"
                                | "sim.handoff"
                                | "sim.finish"
                                | "sim.handled"
                        )
            })
            || !self.local.is_null()
                && (!validate_local(&self.local).is_empty()
                    || self.local.as_object().is_none_or(|obj| {
                        obj.keys().any(|k| {
                            !matches!(
                                k.as_str(),
                                "growth" | "traits" | "overrides" | "locked" | "idlePolicy"
                            )
                        })
                    }))
        {
            return Err(INVALID.into());
        }
        if let Some(err) = validate(&self.config).first() {
            return Err(format!("{} {}", err.path, err.message));
        }
        Ok(())
    }
}
