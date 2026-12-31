//! The signed source ledger is authoritative. Public intensity is a projection,
//! never the delta written back to a source after clipping.
use super::*;
use std::f64::consts::LN_2;

const MAX_SOURCES: usize = 32;
const MAX_PER_SIGN: f64 = 200.;
const EPSILON: f64 = 1e-6;
// name, default half-life (ms), valence and arousal coupling
const EMOTIONS: [(&str, f64, f64, f64); 10] = [
    ("joy", 60_000., 0.22, 0.1),
    ("sadness", 180_000., -0.14, -0.06),
    ("anger", 90_000., -0.14, 0.15),
    ("fear", 15_000., -0.14, 0.15),
    ("surprise", 3_000., 0., 0.15),
    ("curiosity", 45_000., 0.08, 0.09),
    ("affection", 90_000., 0.12, -0.04),
    ("jealousy", 120_000., -0.04, 0.06),
    ("embarrassment", 45_000., -0.05, 0.04),
    ("boredom", 90_000., -0.07, -0.1),
];

fn update_active(s: &mut Mind, module: &Value) {
    s.active = EMOTIONS
        .iter()
        .filter_map(|&(key, ..)| {
            let rule = &module["response"][key];
            let enter = number(&rule["enter"], 50.);
            let active = if s.active.iter().any(|k| k == key) {
                s.emotion[key] > number(&rule["exit"], enter.min(30.))
            } else {
                s.emotion[key] >= enter
            };
            active.then(|| key.into())
        })
        .collect();
}

fn total(s: &Mind, key: &str) -> f64 {
    s.origins.iter().filter_map(|r| r.effects.get(key)).sum()
}

// Convolve only the visible departure from baseline. The initial plateau
// ends when the signed sum decays across the boundary. Then integrate the
// exponential tail exactly, including the equal-rate limit.
fn driver(offset: f64, baseline: f64, rate: f64, mood_rate: f64, ms: f64) -> f64 {
    let edge = offset.clamp(-baseline, 100. - baseline);
    if edge == 0. {
        return 0.;
    }
    let plateau = ((offset / edge).ln() / rate).min(ms);
    let tail = ms - plateau;
    let slow = (-mood_rate * tail).exp();
    let constant = -(-mood_rate * plateau).exp_m1() * slow;
    let kernel = if (mood_rate - rate).abs() < 1e-12 {
        tail * mood_rate * slow
    } else {
        mood_rate * ((-rate * tail).exp() - slow) / (mood_rate - rate)
    };
    edge * (constant + kernel)
}

pub(super) fn relax(s: &mut Mind, module: &Value, ms: f64) {
    let mood_rate = LN_2 / number(&module["mood"]["halfLifeMs"], 300_000.).max(1.);
    let slow = (-mood_rate * ms).exp();
    let mut valence = s.mood.valence * slow;
    let mut arousal = (s.mood.arousal - 20.) * slow + 20.;
    for (key, default, v, a) in EMOTIONS {
        let rule = &module["response"][key];
        let baseline = number(&rule["baseline"], 0.).clamp(0., 100.);
        let rate = LN_2 / number(&rule["halfLifeMs"], default).max(1.);
        let input = driver(total(s, key), baseline, rate, mood_rate, ms);
        valence += v * input;
        arousal += a * input;
        let decay = (-ms * rate).exp();
        for row in &mut s.origins {
            if let Some(amount) = row.effects.get_mut(key) {
                *amount *= decay;
                if amount.abs() < EPSILON {
                    row.effects.remove(key);
                }
            }
        }
        s.emotion
            .insert(key.into(), (baseline + total(s, key)).clamp(0., 100.));
    }
    s.origins.retain(|row| !row.effects.is_empty());
    s.mood = Mood {
        valence: valence.clamp(-100., 100.),
        arousal: arousal.clamp(0., 100.),
    };
    update_active(s, module);
}

pub(super) fn restore(s: &mut Mind, module: &Value, emotion: &Value) {
    for (key, ..) in EMOTIONS {
        let Some(value) = emotion[key].as_f64() else {
            continue;
        };
        for origin in &mut s.origins {
            origin.effects.remove(key);
        }
        let amount = value.clamp(0., 100.) - number(&module["response"][key]["baseline"], 0.);
        if amount.abs() >= EPSILON {
            record(s, "self", 0, key, amount);
        }
    }
    relax(s, module, 0.);
}

fn record(s: &mut Mind, source: &str, slot: u64, key: &str, value: f64) {
    let idx = s.origins.iter().position(|r| r.key == source);
    if value.abs() < EPSILON {
        if let Some(i) = idx {
            s.origins[i].effects.remove(key);
        }
    } else if let Some(i) = idx {
        s.origins[i].effects.insert(key.into(), value);
    } else {
        s.origins.push(Origin {
            key: source.into(),
            slot,
            effects: BTreeMap::from([(key.into(), value)]),
        });
    }
}

struct Stimulus {
    source: String,
    soothe: bool,
    repeated: usize,
}

impl Stimulus {
    fn new(s: &Mind, event: &MindEvent) -> Self {
        let source = match (&event.session_id, &event.subject) {
            (Some(id), _) => format!("s:{id}"),
            (_, Some(id)) => format!("p:{id}"),
            _ => "self".into(),
        };
        let soothe = matches!(
            event.kind.as_str(),
            "touch.soothe.confirmed" | "social.comfort.completed" | "lift.release.gentle"
        );
        let repeated = if soothe {
            0
        } else {
            s.recent
                .iter()
                .filter(|r| {
                    r.kind == event.kind
                        && r.subject == event.subject
                        && s.at.saturating_sub(r.at) < 2000
                })
                .count()
        };
        Self {
            source,
            soothe,
            repeated,
        }
    }

    fn apply(&self, s: &mut Mind, rule: &Value, key: &str, requested: f64) -> Value {
        let before = s.emotion[key];
        let cap = number(&rule["maxDelta"], 100.).clamp(0., 100.);
        let delta = (requested / (1 + self.repeated) as f64).clamp(-cap, cap);
        let row = s.origins.iter().find(|r| r.key == self.source);
        let slot = row.map_or(s.sequence + 1, |r| r.slot);
        let previous = row.and_then(|r| r.effects.get(key)).copied().unwrap_or(0.);
        let mut reason = if delta != requested { "rate-limit" } else { "" };
        let mut remaining = previous + delta;
        if self.soothe && delta < 0. {
            remaining = previous + delta.max(-previous.max(0.));
            if previous <= 0. {
                reason = "no-source"
            } else if -delta > previous {
                reason = "source-exhausted"
            }
        }
        let mut pos = 0.;
        let mut neg = 0.;
        let mut count = 0;
        for other in s.origins.iter().filter(|r| r.key != self.source) {
            if let Some(value) = other.effects.get(key) {
                count += 1;
                pos += value.max(0.);
                neg += value.min(0.);
            }
        }
        if count >= MAX_SOURCES && remaining != 0. {
            remaining = 0.;
            reason = "source-limit";
        }
        let bounded = remaining.clamp((-MAX_PER_SIGN - neg).min(0.), (MAX_PER_SIGN - pos).max(0.));
        if bounded != remaining {
            reason = "aggregate-limit"
        }
        let remaining = if bounded.abs() < EPSILON { 0. } else { bounded };
        record(s, &self.source, slot, key, remaining);
        let raw = number(&rule["baseline"], 0.) + total(s, key);
        let after = raw.clamp(0., 100.);
        s.emotion.insert(key.into(), after);
        json!({"key":key,"before":before,"after":after,"source":slot,"previous":previous,
            "requested":requested,"applied":remaining-previous,"remaining":remaining,
            "raw":raw,"clipped":raw-after,"limited":reason})
    }
}

pub(super) fn appraise(
    s: &mut Mind,
    module: &Value,
    event: &MindEvent,
    context: &Value,
    trace: &mut Value,
) {
    let mut rules: Vec<_> = list(&module["appraisal"])
        .iter()
        .filter(|r| r["on"] == event.kind)
        .collect();
    rules.sort_by_key(|r| std::cmp::Reverse(r["priority"].as_i64().unwrap_or(0)));
    let mut groups = BTreeSet::new();
    let mut deltas = BTreeMap::new();
    let mut hits = Vec::new();
    let mut effects = Vec::new();
    // No mutation while evaluating conditions and factors. Even lower-priority
    // rules must see exactly the same pre-stimulus snapshot.
    for rule in rules {
        let result = if !matches(s, context, rule) {
            "condition"
        } else if rule["group"].as_str().is_some_and(|g| !groups.insert(g)) {
            "exclusive"
        } else {
            "matched"
        };
        hits.push(json!({"id":rule["id"],"result":result}));
        if result != "matched" {
            continue;
        }
        for effect in list(&rule["effects"]) {
            let Some(key) = effect["field"]
                .as_str()
                .and_then(|v| v.strip_prefix("emotion."))
            else {
                continue;
            };
            if !s.emotion.contains_key(key) {
                continue;
            }
            let mut delta = number(&effect["delta"], 0.);
            let mut factors = Vec::new();
            for curve in list(&effect["multiply"]) {
                let input = curve["field"].as_str().and_then(|k| field(s, context, k));
                let factor = interpolate(curve, input, 1.);
                factors.push(json!({"field":curve["field"],"input":input,"factor":factor}));
                delta *= factor;
            }
            *deltas.entry(key).or_insert(0.) += delta;
            effects.push(
                json!({"id":rule["id"],"field":effect["field"],"delta":delta,"factors":factors}),
            );
        }
    }
    let stimulus = Stimulus::new(s, event);
    trace["rules"] = Value::Array(hits);
    trace["effects"] = Value::Array(effects);
    trace["changes"] = Value::Array(
        deltas
            .into_iter()
            .map(|(k, v)| stimulus.apply(s, &module["response"][k], k, v))
            .collect(),
    );
    s.origins.retain(|row| !row.effects.is_empty());
    update_active(s, module);
}

impl Host {
    /// The host has already processed the input. Commit just the confirmed
    /// preference with the existing signed source caps and decay. No second
    /// event, memory entry, intent draw or history credit is created.
    pub fn part_started(
        &mut self,
        owner: &str,
        module: &Value,
        revision: u64,
        now: u64,
        effect: crate::psychology::scene::PartEffect,
    ) -> bool {
        if module.is_null() || now > MAX_SAFE {
            return false;
        }
        let run = self.runs.entry(owner.into()).or_default();
        if run.simulation || run.mode(now) == Activity::Offline {
            return false;
        }
        let mut state = run
            .state
            .clone()
            .unwrap_or_else(|| initial(owner, module, revision, now));
        let key = effect.emotion.as_str();
        if state.paused
            || state.revision != revision
            || now < state.at
            || !state.emotion.contains_key(key)
        {
            return false;
        }
        run.advance(&mut state, module, now);
        run.part_starts.retain(|at| now.saturating_sub(*at) < 2_000);
        let stimulus = Stimulus {
            source: "self".into(),
            soothe: false,
            repeated: run.part_starts.len(),
        };
        let sensitivity = state
            .traits
            .get("sensitivity")
            .copied()
            .unwrap_or(50.)
            .clamp(0., 100.);
        let amount = 4. + sensitivity * 0.08;
        stimulus.apply(&mut state, &module["response"][key], key, amount);
        state.origins.retain(|row| !row.effects.is_empty());
        update_active(&mut state, module);
        if run.part_starts.len() == 32 {
            run.part_starts.pop_front();
        }
        run.part_starts.push_back(now);
        state.version += 1;
        run.write(state);
        true
    }
}
