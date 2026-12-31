//! Resolve numeric policy once, with the same provenance for previews and live use.
use super::*;

pub(super) fn traits(module: &Value, local: &Value, offsets: &Value) -> BTreeMap<String, f64> {
    SCHEMA["$defs"]["traits"]["properties"]
        .as_object()
        .expect("bundled traits")
        .keys()
        .map(|key| {
            let offset = if list(&local["locked"]).iter().any(|v| v == key) {
                0.
            } else {
                number(&offsets[key], 0.).clamp(-15., 15.)
            };
            let base = number(&local["traits"][key], number(&module["traits"][key], 50.));
            (key.clone(), (base + offset).clamp(0., 100.))
        })
        .collect()
}

pub fn resolve(snapshot: &Snapshot, offsets: &Value) -> Value {
    let Some(mut module) = snapshot
        .module
        .clone()
        .filter(|_| snapshot.enabled && snapshot.problem.is_none())
    else {
        return Value::Null;
    };
    let local = &snapshot.local;
    let t = traits(&module, local, offsets);
    let defaults = [
        (
            "idleRate",
            0.5 + (t["activity"] * 0.8 + t["extraversion"] * 0.2) / 100.,
        ),
        ("chance", 0.25 + 0.007 * t["activity"]),
        ("temperature", 1.),
        ("patience", (21. - t["sensitivity"] * 0.16).round()),
        (
            "anger",
            (t["sensitivity"] + 100. - t["friendliness"]) / 200.,
        ),
        ("cling", t["attachment"] / 100.),
        ("calmMs", 20000. + t["sensitivity"] * 800.),
        ("comfort", 1. + (t["sensitivity"] * 0.03).round()),
        ("flee", 1. - t["courage"] / 100.),
        ("escape", (1. - t["attachment"] / 100.) * 0.6),
        ("invite", t["extraversion"] * 0.015),
    ];
    let mut settings = json!({});
    let mut behavior = json!({});
    for (key, base) in defaults {
        let mut steps = vec![json!({"source":"性格曲线","value":base})];
        let mut value = base;
        if let Some(template) = module["behavior"][key].as_f64() {
            value = template;
            steps.push(json!({"source":"模板","value":value}));
        }
        let local = &local["overrides"][key];
        let off = local["mode"] == "off";
        let step = match local["mode"].as_str() {
            Some("off") => Some(("本只 · 关闭", 0.)),
            Some("fixed") => Some(("本只 · 固定", number(&local["value"], value))),
            Some("relative") => Some(("本只 · 相对", number(&local["value"], 1.) * value)),
            _ => None,
        };
        if let Some((source, v)) = step {
            value = v;
            steps.push(json!({"source":source,"value":value}));
        }
        let limits = &SCHEMA["properties"]["behavior"]["properties"][key];
        let mut bounded = if off {
            0.
        } else {
            value.clamp(
                number(&limits["minimum"], 0.),
                number(&limits["maximum"], 100.),
            )
        };
        if limits["type"] == "integer" {
            bounded = bounded.round()
        }
        if bounded != value {
            steps.push(json!({"source":"范围修正","value":bounded}));
        }
        let output = if limits["type"] == "integer" {
            json!(bounded as u64)
        } else {
            json!(bounded)
        };
        let unit = match key {
            "patience" | "comfort" => "count",
            "calmMs" => "ms",
            "temperature" => "temperature",
            "idleRate" | "invite" => "multiplier",
            _ => "probability",
        };
        settings[key] = json!({"off":off,"steps":steps,"value":output,"unit":unit});
        behavior[key] = output;
    }
    module["traits"] = json!(t);
    module["behavior"] = behavior;
    json!({"module":module,"settings":settings})
}

// The context is assembled by the host from authorized numeric domains.
// Missing relationship / memory fields are absent, never implicit zero.
pub fn field(s: &Mind, context: &Value, name: &str) -> Option<f64> {
    let (domain, k) = name.split_once('.')?;
    if k.is_empty() || k.contains('.') {
        return None;
    }
    match domain {
        "traits" => s.traits.get(k).copied(),
        "emotion" => s.emotion.get(k).copied(),
        "needs" => s.needs.get(k).copied(),
        "mood" if k == "valence" => Some(s.mood.valence),
        "mood" if k == "arousal" => Some(s.mood.arousal),
        "relationship" | "memory" => context[domain][k].as_f64(),
        "cue" if k == "intensity" => context[k].as_f64(),
        _ => None,
    }
}
pub fn matches(s: &Mind, context: &Value, rule: &Value) -> bool {
    matches_with(rule, |name| field(s, context, name))
}

pub(crate) fn matches_with(rule: &Value, read: impl Fn(&str) -> Option<f64>) -> bool {
    let check = |term: &Value| {
        let Some(v) = term["field"].as_str().and_then(&read) else {
            return term["missing"] == "ignore";
        };
        term["gte"].as_f64().is_none_or(|min| v >= min)
            && term["lte"].as_f64().is_none_or(|max| v <= max)
    };
    list(&rule["all"]).iter().all(check)
        && (rule["any"].is_null() || list(&rule["any"]).iter().any(check))
}
pub fn interpolate(curve: &Value, input: Option<f64>, neutral: f64) -> f64 {
    let mut points = list(&curve["points"])
        .iter()
        .filter_map(|p| Some((p[0].as_f64()?, p[1].as_f64()?)));
    let (Some(v), Some((mut x, mut y))) = (input, points.next()) else {
        return neutral;
    };
    if v <= x {
        return y;
    }
    for (nx, ny) in points {
        if v <= nx {
            return y + (v - x) * (ny - y) / (nx - x);
        }
        (x, y) = (nx, ny);
    }
    y
}

/// Preserve the published trait order and advance the generator on locked
/// traits too. Locking one axis must not reroll every following axis.
pub fn roll(mut seed: u32, locked: &Value, current: &Value) -> Value {
    let mut next = json!({});
    for name in [
        "extraversion",
        "courage",
        "curiosity",
        "friendliness",
        "activity",
        "sensitivity",
        "attachment",
        "mischief",
    ] {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        next[name] = if list(locked).iter().any(|v| v == name) {
            current.get(name).cloned().unwrap_or(json!(50))
        } else {
            json!((u64::from(seed) * 101) >> 32)
        };
    }
    next
}

pub fn suggest(previous: &str, presets: &[Preset]) -> Option<Preset> {
    let id = match previous {
        "playful" | "shy" | "brave" => previous,
        _ => "calm",
    };
    presets
        .iter()
        .find(|p| p.module["id"] == id)
        .or_else(|| presets.first())
        .cloned()
}

pub fn apply_template(previous: &Snapshot, preset: &Preset, keep_traits: bool) -> Snapshot {
    let mut next = previous.clone();
    next.module = Some(preset.module.clone());
    next.local["sourceName"] = json!(preset.name);
    if !keep_traits {
        let mut locked = json!({});
        for name in list(&previous.local["locked"])
            .iter()
            .filter_map(Value::as_str)
        {
            locked[name] = previous.local["traits"]
                .get(name)
                .or_else(|| previous.module.as_ref()?.get("traits")?.get(name))
                .cloned()
                .unwrap_or(json!(50));
        }
        next.local["traits"] = locked;
    }
    next
}
