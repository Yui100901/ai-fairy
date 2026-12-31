//! Read-only inputs to *existing* social opportunities. Neither a rule nor a
//! large score can add an action to the allowed set or start a second draw.
use super::Action;
use crate::{
    bonds::Attitude,
    psychology::{state::Mind, Snapshot},
};
use serde_json::Value;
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

fn interpolate(points: &Value, input: f64) -> f64 {
    let mut iter = list(points).filter_map(|v| Some((v[0].as_f64()?, v[1].as_f64()?)));
    let Some((mut x, mut y)) = iter.next() else {
        return 0.;
    };
    if input <= x {
        return y;
    }
    for (u, v) in iter {
        if input <= u {
            return y + (input - x) * (v - y) / (u - x);
        }
        (x, y) = (u, v);
    }
    y
}
pub(super) fn matches(rule: &Value, read: impl Fn(&str) -> Option<f64>) -> bool {
    let pass = |term: &Value| {
        let Some(v) = term["field"].as_str().and_then(&read) else {
            return term["missing"] == "ignore";
        };
        term["gte"].as_f64().is_none_or(|min| v >= min)
            && term["lte"].as_f64().is_none_or(|max| v <= max)
    };
    list(&rule["all"]).all(pass) && (rule.get("any").is_none() || list(&rule["any"]).any(pass))
}

pub fn trait_value(snapshot: &Snapshot, key: &str) -> f64 {
    snapshot.local["traits"][key]
        .as_f64()
        .or_else(|| snapshot.module.as_ref()?.get("traits")?.get(key)?.as_f64())
        .unwrap_or(50.)
}

pub fn setting(snapshot: &Snapshot, key: &str, base: f64) -> f64 {
    let record = &snapshot.local["overrides"][key];
    let value = snapshot
        .module
        .as_ref()
        .and_then(|m| m["behavior"][key].as_f64())
        .unwrap_or(base);
    match record["mode"].as_str() {
        Some("off") => 0.,
        Some("relative") => value * record["value"].as_f64().unwrap_or(1.),
        Some("fixed") => record["value"].as_f64().unwrap_or(value),
        _ => value,
    }
}

#[derive(Default)]
pub struct Growth {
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
        let recipe = config.module.as_ref().unwrap_or(&Value::Null);
        let get = |key: &str| {
            let offset = if list(&config.local["locked"]).any(|trait_id| trait_id == key) {
                0.
            } else {
                growth
                    .offsets
                    .get(key)
                    .copied()
                    .unwrap_or(0.)
                    .clamp(-15., 15.)
            };
            (trait_value(config, key) + offset).clamp(0., 100.)
        };
        let feeling = |key: &str| {
            let response = &recipe["response"][key];
            let baseline = response["baseline"].as_f64().unwrap_or(0.);
            let Some(state) = mind else { return baseline };
            let half = response["halfLifeMs"].as_f64().unwrap_or(match key {
                "fear" => 15000.,
                "surprise" => 3000.,
                "anger" => 90000.,
                "sadness" => 180000.,
                "jealousy" => 120000.,
                "curiosity" | "embarrassment" => 45000.,
                "joy" => 60000.,
                _ => 90000.,
            });
            let before = state.emotion.get(key).copied().unwrap_or(baseline);
            baseline
                + (before - baseline) * 2_f64.powf(-(now.saturating_sub(state.at) as f64) / half)
        };
        let read = |field: &str| {
            let (name, key) = field.split_once('.')?;
            match (name, key) {
                ("traits", _) => Some(get(key)),
                ("emotion", _) => Some(feeling(key)),
                ("needs", _) => mind?.needs.get(key).copied(),
                ("relationship", "familiarity") => familiarity.map(f64::from),
                ("relationship", "trust") => attitude?.trust,
                ("relationship", "fear") => attitude?.fear,
                ("relationship", "affection") => attitude?.affection,
                ("relationship", "rivalry") => attitude?.rivalry,
                ("relationship", "dependence") => attitude?.dependence,
                ("relationship", "resentment") => attitude?.resentment,
                ("memory", "habit") => growth.habit,
                ("memory", "cooperation" | "threat") => attitude?
                    .experiences
                    .iter()
                    .filter(|row| {
                        row.kind
                            == if key == "cooperation" {
                                "social.cooperation.completed"
                            } else {
                                "social.retreat.completed"
                            }
                    })
                    .map(|row| row.salience * 100.)
                    .reduce(f64::max),
                _ => None,
            }
        };
        let courage = get("courage");
        let tension = (feeling("fear") + attitude.and_then(|d| d.fear).unwrap_or(0.)).min(100.);
        let trusted = attitude.and_then(|d| d.trust).unwrap_or(0.);
        let play = read("needs.play").unwrap_or(0.);
        let rest = read("needs.rest").unwrap_or(0.);
        let temperature = setting(config, "temperature", 1.).clamp(0.05, 10.);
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
                    Some(interpolate(&term["points"], read(term["field"].as_str()?)?))
                })
                .sum();
            let base = rule["fixedWeight"].as_f64().unwrap_or_else(|| {
                rule["weight"].as_f64().unwrap_or_default()
                    * rule["preference"].as_f64().unwrap_or(1.)
                    * (delta / temperature).clamp(-40., 40.).exp()
            });
            let pass = matches(rule, read) && total > 0.;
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
            invite: setting(config, "invite", get("extraversion") * 0.015).clamp(0., 1.5),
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
