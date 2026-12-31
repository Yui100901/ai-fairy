//! Time projection and need accounting. No timer, randomness, host or I/O.
use super::*;

const MINUTE: f64 = 60_000.;
const DAY: u64 = 86_400_000;
const NEEDS: [&str; 7] = [
    "rest",
    "play",
    "social",
    "attention",
    "exploration",
    "safety",
    "food",
];

/// At most one confirmed presentation. Each of the seven needs can have
/// one starting deficit. Preserve these across intermediate events so the
/// settlement trace explains the whole interval, independent of reads.
#[derive(Clone, Debug, Default)]
pub(super) struct Recovery {
    pub(super) until: u64,
    pub(super) starts: BTreeMap<&'static str, f64>,
}

impl Mind {
    fn recovering(&self, key: &str) -> bool {
        self.recovery.until > self.at && self.recovery.starts.contains_key(key)
    }
}

pub fn initial(owner: &str, module: &Value, revision: u64, now: u64) -> Mind {
    let mut s = Mind {
        owner: owner.into(),
        revision,
        at: now,
        version: 0,
        sequence: 0,
        paused: false,
        traits: effective::traits(module, &Value::Null, &Value::Null),
        emotion: BTreeMap::new(),
        active: Vec::new(),
        origins: Vec::new(),
        mood: Mood {
            valence: 0.,
            arousal: 20.,
        },
        needs: BTreeMap::new(),
        urgent: Vec::new(),
        need_usage: Vec::new(),
        recovery: Recovery::default(),
        recent: Vec::new(),
        seen: Vec::new(),
        history: Vec::new(),
    };
    affect::relax(&mut s, module, 0.);
    advance_needs(&mut s, module, 0., Activity::Awake);
    s
}

impl Mind {
    /// Overlay sandbox numeric controls on an isolated state. Never import a
    /// history, owner, event, ticket or RNG from a UI snapshot.
    pub fn restore_numeric(&mut self, module: &Value, snapshot: &Value) {
        for (name, values) in [("traits", &mut self.traits), ("needs", &mut self.needs)] {
            for (k, v) in values.iter_mut() {
                if let Some(x) = snapshot[name][k].as_f64() {
                    *v = x.clamp(0., 100.)
                }
            }
        }
        let mood = &snapshot["mood"];
        self.mood.valence = number(&mood["valence"], self.mood.valence).clamp(-100., 100.);
        self.mood.arousal = number(&mood["arousal"], self.mood.arousal).clamp(0., 100.);
        affect::restore(self, module, &snapshot["emotion"]);
        advance_needs(self, module, 0., Activity::Awake);
    }
}

pub fn project(state: &Mind, module: &Value, now: u64, activity: Activity) -> Mind {
    let mut next = state.clone();
    advance(&mut next, module, now, activity);
    next
}
pub(super) fn advance(s: &mut Mind, module: &Value, now: u64, activity: Activity) {
    if now <= s.at {
        return;
    }
    let elapsed = (now - s.at) as f64;
    affect::relax(s, module, elapsed);
    // Split the interval exactly once at expiry or revocation. A painted
    // nap overlapping a sleep transition is still a single sleep interval.
    let covered = now.min(s.recovery.until).saturating_sub(s.at);
    if covered > 0 {
        let effective = mode(s, activity);
        advance_needs(s, module, covered as f64, effective);
    }
    if now >= s.recovery.until {
        s.recovery = Recovery::default();
    }
    let remaining = now - s.at - covered;
    if remaining > 0 {
        advance_needs(s, module, remaining as f64, activity);
    }
    s.seen.retain(|v| v.until > now);
    s.recent.retain(|v| v.expires > now);
    s.history.retain(|v| v.until > now || v.expires > now);
    for row in &mut s.history {
        if row.status == "playing" && row.expires <= now {
            row.status = "cancelled".into()
        }
    }
    s.at = now;
}

fn rate(s: &Mind, key: &str, rule: &Value, activity: Activity) -> f64 {
    if s.paused || activity == Activity::Offline || rule["enabled"] == false {
        return 0.;
    }
    if activity == Activity::Sleep {
        return if key == "rest" {
            -number(&rule["recoveryPerMinute"], 0.)
        } else {
            0.
        };
    }
    if s.recovering(key) {
        return -number(&rule["recoveryPerMinute"], 0.);
    }
    let factor = match key {
        "social" => s.traits["extraversion"],
        "attention" => s.traits["attachment"],
        _ => 50.,
    };
    number(&rule["perMinute"], 0.) * (0.5 + factor / 100.)
}

fn advance_needs(s: &mut Mind, module: &Value, ms: f64, activity: Activity) {
    let mut urgent = Vec::new();
    for key in NEEDS {
        let rule = &module["needs"][key];
        if !rule.is_object() || rule["enabled"] == false {
            s.needs.remove(key);
            continue;
        }
        let initial = s
            .needs
            .get(key)
            .copied()
            .unwrap_or_else(|| number(&rule["initial"], 0.));
        let v = (initial + ms / MINUTE * rate(s, key, rule, activity)).clamp(0., 100.);
        s.needs.insert(key.into(), v);
        let (active, threshold) = boundary(s, key, rule);
        if v > threshold || (!active && v == threshold) {
            urgent.push(key.into())
        }
    }
    s.urgent = urgent;
}

fn mode(s: &Mind, activity: Activity) -> Activity {
    if s.paused || activity == Activity::Offline {
        Activity::Offline
    } else if s.recovering("rest") {
        Activity::Sleep
    } else {
        activity
    }
}

fn boundary(s: &Mind, key: &str, rule: &Value) -> (bool, f64) {
    let urgent = s.urgent.iter().any(|name| name == key);
    let threshold = if urgent {
        number(&rule["exit"], 35.)
    } else {
        number(&rule["enter"], 70.)
    };
    (urgent, threshold)
}

pub fn next_threshold_ms(s: &Mind, module: &Value, key: &str, activity: Activity) -> Option<u64> {
    let v = *s.needs.get(key)?;
    let rule = &module["needs"][key];
    let speed = rate(s, key, rule, mode(s, activity));
    let (urgent, threshold) = boundary(s, key, rule);
    if (urgent && speed >= 0.) || (!urgent && speed <= 0.) {
        return None;
    }
    let ms = ((threshold - v) * MINUTE / speed).ceil();
    // A temporary pose is only confirmed up to its ticket deadline. A
    // separately reported sleep interval is independent of that deadline.
    if !ms.is_finite()
        || ms > MAX_SAFE as f64
        || (activity == Activity::Awake
            && s.recovering(key)
            && ms > (s.recovery.until - s.at) as f64)
    {
        return None;
    }
    Some(ms as u64)
}

impl Host {
    /// Diagnostics for an already projected view. No new wakeup, mutation,
    /// partner history or callback into a window is needed.
    pub fn need_readings(&self, s: &Mind, module: &Value) -> Value {
        let activity = self
            .runs
            .get(&s.owner)
            .map_or(Activity::Awake, |r| r.mode(s.at));
        let effective = mode(s, activity);
        let mut readings = json!({});
        for key in s.needs.keys() {
            let rule = &module["needs"][key];
            if !rule.is_object() || rule["enabled"] == false {
                continue;
            }
            let (urgent, threshold) = boundary(s, key, rule);
            readings[key] = json!({
                "activity": effective, "perMinute": rate(s, key, rule, effective),
                "edge": if urgent {"exit"} else {"enter"}, "threshold": threshold,
                "etaMs": next_threshold_ms(s, module, key, activity),
                "blocked": quota(s, key, rule).err()
            });
        }
        readings
    }
}

fn quota(s: &Mind, key: &str, rule: &Value) -> Result<u64, &'static str> {
    let mut count = 0;
    if let Some(usage) = s.need_usage.iter().find(|r| r.need == key) {
        if s.at < usage.until {
            return Err("cooldown");
        }
        if usage.day >= s.at / DAY {
            count = usage.count
        }
    }
    if count >= rule["dailyLimit"].as_u64().unwrap_or(u64::MAX) {
        Err("daily-limit")
    } else {
        Ok(count)
    }
}

pub(super) fn demand(s: &Mind, module: &Value, intent: &str, contributions: &mut Vec<Value>) {
    for key in &s.urgent {
        let rule = &module["needs"][key];
        if !list(&rule["intents"]).iter().any(|v| v == intent) {
            continue;
        }
        let blocked = quota(s, key, rule).err();
        let score = if blocked.is_some() {
            0.
        } else {
            s.needs[key] / 100.
        };
        contributions
            .push(json!({"field":format!("demand.{key}"),"score":score,"blocked":blocked}));
    }
}

/// Resolve eligible needs only at confirmed paint. An idle fallback
/// cannot earn time. Only an actual nap may substitute for a rest pose.
pub(super) fn begin_recovery(s: &Mind, module: &Value, chosen: &Value, until: u64) -> Recovery {
    let target = &chosen["target"];
    let variant = &chosen["variant"];
    let builtin = target["sourceId"] == "builtin";
    let exact =
        target["sourceId"] == variant["sourceId"] && target["actionId"] == variant["actionId"];
    let mut result = Recovery::default();
    if builtin && target["actionId"] == "core:idle" {
        return result;
    }
    for key in NEEDS {
        let Some(&value) = s.needs.get(key) else {
            continue;
        };
        let rule = &module["needs"][key];
        if key != "rest" && number(&rule["recoveryPerMinute"], 0.) <= 0. {
            continue;
        }
        if !(exact || (key == "rest" && builtin && target["actionId"] == "core:sleep")) {
            continue;
        }
        if list(&rule["intents"]).contains(&chosen["intentId"]) && quota(s, key, rule).is_ok() {
            result.starts.insert(key, value);
            result.until = until;
        }
    }
    result
}

pub(super) fn recover(
    s: &mut Mind,
    module: &Value,
    intent: &str,
    mut observe: impl FnMut(&str, &str, f64, f64),
) {
    for key in NEEDS {
        let Some(mut value) = s.needs.get(key).copied() else {
            continue;
        };
        let rule = &module["needs"][key];
        let before = value;
        let benefit = list(&rule["intents"]).iter().any(|v| v == intent);
        let continuous = number(&rule["recoveryPerMinute"], 0.) != 0.;
        if benefit {
            let count = match quota(s, key, rule) {
                Ok(count) => count,
                Err(reason) => {
                    observe(key, reason, before, value);
                    continue;
                }
            };
            if (continuous || key == "rest") && !s.recovering(key) {
                let reason = if key == "rest" {
                    "not-resting"
                } else {
                    "not-recovering"
                };
                observe(key, reason, before, value);
                continue;
            }
            s.need_usage.retain(|u| u.need != key);
            s.need_usage.push(Usage {
                need: key.into(),
                day: s.at / DAY,
                count: count + 1,
                until: s
                    .at
                    .saturating_add(rule["cooldownMs"].as_u64().unwrap_or(0)),
            });
            // Continuous recovery was already applied over the painted interval.
            if !continuous {
                value -= number(&rule["recovery"], 0.)
            }
        } else {
            value += number(&rule["cost"], 0.)
        }
        value = value.clamp(0., 100.);
        s.needs.insert(key.into(), value);
        if benefit || before != value {
            let reason = if !benefit {
                "cost"
            } else if continuous {
                "interval-only"
            } else if before == value {
                "no-change"
            } else {
                "recovered"
            };
            observe(key, reason, before, value);
        }
    }
    advance_needs(s, module, 0., Activity::Awake);
}
