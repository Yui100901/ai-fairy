//! Read-only inputs to *existing* social opportunities. Neither a rule nor a
//! large score can add an action to the allowed set or start a second draw.
use super::Action;
use crate::{
    bonds::Attitude,
    psychology::{
        state::{self, Activity, Mind},
        Snapshot,
    },
};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

pub struct Motivation {
    pub invite: f64,
    pub courage: f64,
    pub version: u64,
    scores: HashMap<Action, f64>,
    interest: f64,
    patience: f64,
    playful: f64,
    defensive: f64,
}

fn list(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

#[derive(Default)]
pub struct Growth {
    pub recall: super::memory::Recall,
    pub offsets: BTreeMap<String, f64>,
    pub habit: Option<f64>,
}

impl Motivation {
    pub fn new(
        config: &Snapshot,
        mind: Option<&Mind>,
        attitude: Option<&Attitude>,
        familiarity: Option<u8>,
        now: u64,
        growth: Growth,
    ) -> Self {
        // Use the same trait bounds and signed source projection as a
        // single-owner appraisal. A saturated public value cannot be decayed
        // directly: some of the partner's contribution would disappear.
        let resolved = state::resolve(config, &json!(growth.offsets));
        let recipe = &resolved["module"];
        let projected = match mind {
            Some(s) => state::project(s, recipe, now, Activity::Awake),
            None => state::initial("", recipe, config.revision, now),
        };
        let get = |key: &str| recipe["traits"][key].as_f64().unwrap_or(50.);
        let read = |field: &str| {
            let (name, key) = field.split_once('.')?;
            match (name, key) {
                ("traits", _) => recipe["traits"][key].as_f64(),
                ("relationship", "familiarity") => familiarity.map(f64::from),
                ("relationship", "trust") => attitude?.trust,
                ("relationship", "fear") => attitude?.fear,
                ("relationship", "affection") => attitude?.affection,
                ("relationship", "rivalry") => attitude?.rivalry,
                ("relationship", "dependence") => attitude?.dependence,
                ("relationship", "resentment") => attitude?.resentment,
                ("memory", "habit") => growth.habit,
                ("memory", "cooperation") => growth.recall.cooperation,
                ("memory", "threat") => growth.recall.threat,
                _ => state::field(&projected, &Value::Null, field),
            }
        };
        let courage = get("courage");
        let tension =
            (projected.emotion["fear"] + attitude.and_then(|d| d.fear).unwrap_or(0.)).min(100.);
        let trusted = attitude.and_then(|d| d.trust).unwrap_or(0.);
        let play = read("needs.play").unwrap_or(0.);
        let rest = read("needs.rest").unwrap_or(0.);
        let temperature = recipe["behavior"]["temperature"]
            .as_f64()
            .unwrap_or(1.)
            .clamp(0.05, 10.);
        let mut scores = HashMap::<Action, (f64, f64)>::new();
        // Only exact host program references are considered. Referencing an
        // actual character's idle atom cannot earn a social role.
        for rule in list(&recipe["intents"]).filter(|r| r["on"] == "social.encounter") {
            let Some(expr) = list(&recipe["expressions"]).find(|e| e["id"] == rule["expression"])
            else {
                continue;
            };
            let priority = rule["priority"].as_f64().unwrap_or_default();
            let mut variants = Vec::<(Action, f64)>::new();
            for variant in list(&expr["variants"])
                .filter(|v| v["sourceId"] == "builtin" && v["slots"].as_u64().unwrap_or(2) == 2)
            {
                let Some(name) = variant["actionId"]
                    .as_str()
                    .and_then(|s| s.strip_prefix("social:"))
                else {
                    continue;
                };
                let Ok(action) = serde_json::from_value::<Action>(Value::String(name.into()))
                else {
                    continue;
                };
                if !variants.iter().any(|(id, _)| *id == action) {
                    let counterpart = if action == Action::Watch {
                        "observer"
                    } else {
                        "responder"
                    };
                    let roles = &variant["roles"];
                    let correct = roles.is_null()
                        || (roles.as_array().is_some_and(|r| r.len() == 2)
                            && roles[0] == "initiator"
                            && roles[1] == counterpart);
                    let weight = if correct {
                        variant["weight"].as_f64().unwrap_or_default()
                    } else {
                        0.
                    };
                    variants.push((action, weight));
                }
            }
            let total: f64 = variants.iter().map(|v| v.1).sum();
            let delta: f64 = list(&rule["score"])
                .filter_map(|term| {
                    Some(state::interpolate(term, read(term["field"].as_str()?), 0.))
                })
                .sum();
            let base = rule["fixedWeight"].as_f64().unwrap_or_else(|| {
                rule["weight"].as_f64().unwrap_or_default()
                    * rule["preference"].as_f64().unwrap_or(1.)
                    * (delta / temperature).clamp(-40., 40.).exp()
            });
            let pass = state::matches_with(rule, read) && total > 0.;
            for (action, weight) in variants {
                let score = if pass { base * weight / total } else { 0. };
                let entry = scores.entry(action).or_insert((f64::NEG_INFINITY, 0.));
                if score > 0. && priority > entry.0 {
                    *entry = (priority, 0.)
                }
                if priority == entry.0 {
                    entry.1 += score;
                }
            }
        }
        Self {
            invite: recipe["behavior"]["invite"].as_f64().unwrap_or(0.),
            courage,
            version: mind.map_or(0, |m| m.version),
            interest: (0.3 + get("activity") * 0.01 + play * 0.008 + trusted * 0.02
                - tension * 0.012)
                .clamp(0.05, 5.),
            patience: 0.35 + rest * 0.015 + (100. - get("activity")) * 0.012,
            playful: 0.3 + get("mischief") * 0.014,
            defensive: 0.25 + tension * 0.015 + (100. - courage) * 0.0075,
            scores: scores
                .into_iter()
                .map(|(k, (_, value))| (k, value))
                .collect(),
        }
    }

    pub(super) fn weight(&self, action: Action) -> f64 {
        self.scores.get(&action).copied().unwrap_or(match action {
            Action::Paper | Action::Mimic | Action::Chase | Action::Carry | Action::Fly => {
                self.interest
            }
            Action::Rest => self.patience,
            Action::Tease | Action::Snack | Action::Counter => self.playful,
            Action::Retreat | Action::Threat => self.defensive,
            _ => 1.,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::psychology::state::{Host, MindEvent};
    #[test]
    fn partner_scores_read_the_same_saturated_decay_as_the_native_mind() {
        let module = json!({"traits":{"courage":95},"appraisal":[
            {"id":"start","on":"social.threat.started","effects":[{"field":"emotion.fear","delta":80}]},
            {"id":"ball","on":"social.ball.near","effects":[{"field":"emotion.fear","delta":50}]}
        ],"intents":[{"id":"watch","on":"social.encounter","expression":"paper","weight":1,
            "all":[{"field":"emotion.fear","gte":60}],
            "score":[{"field":"emotion.fear","points":[[0,0],[100,1]]}]
        }],"expressions":[{"id":"paper","variants":[{"sourceId":"builtin","actionId":"social:paper","weight":1}]}]});
        let mut config = Snapshot {
            enabled: true,
            module: Some(module.clone()),
            revision: 1,
            ..Snapshot::default()
        };
        let mut host = Host::default();
        for (subject, kind) in [("a", "social.threat.started"), ("c", "social.ball.near")] {
            let mut e = MindEvent::new("b", kind, subject, 0);
            e.subject = Some(subject.into());
            host.report(&e, &module, 1, 0, &Value::Null).unwrap();
        }
        let current = host.current("b");
        let growth = || Growth {
            offsets: BTreeMap::from([("courage".into(), 15.)]),
            ..Default::default()
        };
        let after = Motivation::new(&config, current, None, None, 15_000, growth());
        assert!((after.weight(Action::Paper) - 0.65_f64.exp()).abs() < 1e-8);
        assert_eq!(after.courage, 100.);
        assert_eq!(current.unwrap().emotion["fear"], 100.);
        config.local = json!({"locked":["courage"],"overrides":{"invite":{"mode":"off"}}});
        let late = Motivation::new(&config, current, None, None, 30_000, growth());
        assert_eq!(late.weight(Action::Paper), 0.);
        assert_eq!(late.courage, 95.);
        assert_eq!(late.invite, 0.);
    }
}
