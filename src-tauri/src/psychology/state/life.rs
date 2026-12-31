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
        rest_until: 0,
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
    // A painted rest pose may overlap a real nap. Treat that overlap as
    // one sleep interval, never charge awake time or restore twice.
    if activity == Activity::Awake && s.rest_until > s.at {
        let end = now.min(s.rest_until);
        advance_needs(s, module, (end - s.at) as f64, Activity::Sleep);
        if end < now {
            advance_needs(s, module, (now - end) as f64, activity);
        }
    } else {
        advance_needs(s, module, elapsed, activity);
    }
    if now >= s.rest_until {
        s.rest_until = 0;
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
        let active = s.urgent.iter().any(|name| name == key);
        if if active {
            v > number(&rule["exit"], 35.)
        } else {
            v >= number(&rule["enter"], 70.)
        } {
            urgent.push(key.into())
        }
    }
    s.urgent = urgent;
}

pub fn next_threshold_ms(s: &Mind, module: &Value, key: &str, activity: Activity) -> Option<u64> {
    let v = *s.needs.get(key)?;
    let rule = &module["needs"][key];
    let speed = rate(s, key, rule, activity);
    let threshold = match s.urgent.iter().any(|name| name == key) {
        true if speed < 0. => number(&rule["exit"], 35.),
        false if speed > 0. => number(&rule["enter"], 70.),
        _ => return None,
    };
    Some(((threshold - v) * MINUTE / speed).ceil() as u64)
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

/// A rest intent may use a custom atom or sequence. A generic fallback
/// cannot establish rest merely because the requested variant meant rest.
pub(super) fn resting(s: &Mind, module: &Value, chosen: &Value) -> bool {
    let rule = &module["needs"]["rest"];
    let target = &chosen["target"];
    let variant = &chosen["variant"];
    s.needs.contains_key("rest")
        && list(&rule["intents"]).contains(&chosen["intentId"])
        && quota(s, "rest", rule).is_ok()
        && !(target["sourceId"] == "builtin" && target["actionId"] == "core:idle")
        && ((target["sourceId"] == variant["sourceId"]
            && target["actionId"] == variant["actionId"])
            || (target["sourceId"] == "builtin" && target["actionId"] == "core:sleep"))
}

pub(super) fn recover(s: &mut Mind, module: &Value, intent: &str) {
    for key in NEEDS {
        let Some(mut value) = s.needs.get(key).copied() else {
            continue;
        };
        let rule = &module["needs"][key];
        if list(&rule["intents"]).iter().any(|v| v == intent) {
            if key == "rest" && s.rest_until <= s.at {
                continue;
            }
            let Ok(count) = quota(s, key, rule) else {
                continue;
            };
            s.need_usage.retain(|u| u.need != key);
            s.need_usage.push(Usage {
                need: key.into(),
                day: s.at / DAY,
                count: count + 1,
                until: s
                    .at
                    .saturating_add(rule["cooldownMs"].as_u64().unwrap_or(0)),
            });
            // Continuous recovery comes exclusively from actual sleep intervals.
            if number(&rule["recoveryPerMinute"], 0.) == 0. {
                value -= number(&rule["recovery"], 0.)
            }
        } else {
            value += number(&rule["cost"], 0.)
        }
        s.needs.insert(key.into(), value.clamp(0., 100.));
    }
    advance_needs(s, module, 0., Activity::Awake);
}
