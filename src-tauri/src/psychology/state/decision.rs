//! Select an intent and an available expression with a single draw.
//! Equivalent targets merge only inside one intent. Input order breaks ties.
use super::*;

struct Group {
    priority: i64,
    nominal: f64,
    log_weight: f64,
    rows: Vec<Value>,
}

fn target(module: &Value, intent: &Value, v: &Value, options: &Value) -> Result<Value, String> {
    if number(&v["weight"], 0.) <= 0. {
        return Err("variant-weight".into());
    }
    let intensity = number(&options["intensity"], 0.);
    if intensity < number(&v["intensityMin"], 0.) || intensity > number(&v["intensityMax"], 100.) {
        return Err("intensity".into());
    }
    let source = &v["sourceId"];
    let action = &v["actionId"];
    let dep = list(&module["dependencies"])
        .iter()
        .find(|item| item["sourceId"] == *source);
    if dep.map_or(source != "builtin", |d| {
        !list(&d["actions"]).contains(action)
    }) {
        return Err("undeclared-action".into());
    }
    let item = match options["targets"].as_array() {
        Some(entries) => entries
            .iter()
            .find(|row| {
                row["sourceId"] == *source
                    && row["actionId"] == *action
                    && (row["intentId"].is_null() || row["intentId"] == intent["id"])
            })
            .ok_or("unavailable")?,
        None if source == "builtin" => v,
        None => return Err("unavailable".into()),
    };
    if let Some(reason) = item["blocked"].as_str() {
        return Err(reason.into());
    }
    if number(&item["major"], 1.) != dep.map_or(1., |d| number(&d["major"], 1.)) {
        return Err("dependency-version".into());
    }
    if v["slots"].as_u64().unwrap_or(1) > 1
        || action.as_str().is_some_and(|k| k.starts_with("social:"))
    {
        // A role declaration alone cannot create a social reservation.
        if item["reserved"] != true {
            return Err("reservation".into());
        }
        if item["roles"] != v["roles"] {
            return Err("roles".into());
        }
    }
    let target = if item["actual"].is_object() {
        &item["actual"]
    } else {
        item
    };
    if !target["sourceId"].is_string() || !target["actionId"].is_string() {
        return Err("unavailable".into());
    }
    if (target["sourceId"] != *source || target["actionId"] != *action)
        && v["allowFallback"] != true
    {
        return Err("fallback-denied".into());
    }
    let mut result = json!({"sourceId":target["sourceId"],"actionId":target["actionId"]});
    for key in ["roles", "chain", "scripted", "segment", "lineId", "clipId"] {
        if let Some(value) = target.get(key).or_else(|| item.get(key)) {
            result[key] = value.clone()
        }
    }
    Ok(result)
}

fn group(
    s: &Mind,
    module: &Value,
    intent: &Value,
    options: &Value,
    temp: f64,
    excluded: &mut Vec<Value>,
) -> Option<Group> {
    let id = intent["id"].as_str()?;
    let reject = |reason: &str| json!({"intentId":id,"reason":reason});
    if let Some(reason) = options["blockedIntents"][id].as_str() {
        excluded.push(reject(reason));
        return None;
    }
    if let Some(row) = s
        .history
        .iter()
        .rev()
        .find(|r| r.intent_id == id && r.until > s.at)
    {
        let mut entry = reject("cooldown");
        entry["remainingMs"] = json!(row.until - s.at);
        excluded.push(entry);
        return None;
    }
    if !matches(s, options, intent) {
        excluded.push(reject("condition"));
        return None;
    }
    let weight = number(&intent["weight"], 0.);
    let preference = number(&intent["preference"], 1.);
    let fixed = intent["fixedWeight"].as_f64();
    let nominal = fixed.unwrap_or(weight * preference);
    if nominal <= 0. || !nominal.is_finite() {
        excluded.push(reject("weight"));
        return None;
    }
    let mut contributions = Vec::new();
    for term in list(&intent["score"]) {
        let input = term["field"]
            .as_str()
            .and_then(|key| field(s, options, key));
        contributions
            .push(json!({"field":term["field"],"input":input,"score":interpolate(term,input,0.)}));
    }
    if let Some(latest) = s.history.last().filter(|row| row.intent_id == id) {
        let (key, score) = if latest.status == "playing" {
            ("inertia", number(&intent["inertia"], 0.))
        } else {
            ("repeat", -number(&intent["repeatPenalty"], 0.))
        };
        contributions.push(json!({"field":key,"score":score}));
    }
    life::demand(s, module, id, &mut contributions);
    let utility = if fixed.is_some() {
        0.
    } else {
        contributions
            .iter()
            .filter_map(|row| row["score"].as_f64())
            .sum()
    };
    let priority = intent["priority"].as_i64().unwrap_or(0);
    let mut rows = Vec::new();
    let mut seen = BTreeSet::new();
    let Some(expression) = list(&module["expressions"])
        .iter()
        .find(|e| e["id"] == intent["expression"])
    else {
        excluded.push(reject("no-expression"));
        return None;
    };
    for v in list(&expression["variants"]) {
        let target = target(module, intent, v, options).and_then(|t| {
            let key = (&t["sourceId"], &t["actionId"], &t["roles"]);
            if seen.insert(serde_json::to_string(&key).expect("action key")) {
                Ok(t)
            } else {
                Err("duplicate".into())
            }
        });
        match target {
            Ok(t) => rows.push(
                json!({"intentId":id,"variant":v,"target":t,"baseWeight":weight,
                "preference":preference,"contributions":contributions,"utility":utility,
                "priority":priority,"cooldownMs":intent["cooldownMs"].as_u64().unwrap_or(0)}),
            ),
            Err(reason) => excluded.push(json!({"intentId":id,"reason":reason,"variant":v})),
        }
    }
    if rows.is_empty() {
        excluded.push(reject("no-expression"));
        return None;
    }
    let log_weight = nominal.ln() + (utility / temp).clamp(-1e100, 1e100);
    Some(Group {
        rows,
        priority,
        nominal,
        log_weight,
    })
}

pub(super) fn decide(
    s: &Mind,
    module: &Value,
    event: &MindEvent,
    options: &Value,
    index: u64,
    draw: impl FnOnce() -> Result<f64, String>,
) -> Result<Value, String> {
    let temp = number(
        &options["temperature"],
        number(&module["behavior"]["temperature"], 1.),
    );
    let mut decision = json!({"owner":s.owner,"traceId":event.root(),"kind":event.kind,
        "version":s.version,"revision":s.revision,"catalogRevision":options["catalogRevision"].as_u64().unwrap_or(0),
        "at":s.at,"expires":event.expires.min(s.at+3000),"temperature":temp,"randomIndex":index,
        "reason":"empty","chance":0,"quiet":1,"candidates":[],"excluded":[]});
    if let Some(reason) = options["blocked"].as_str().filter(|x| !x.is_empty()) {
        decision["reason"] = json!(reason);
        return Ok(decision);
    }
    if temp <= 0. {
        decision["reason"] = json!("temperature");
        return Ok(decision);
    }
    let mut excluded = Vec::new();
    let pool: Vec<_> = list(&module["intents"])
        .iter()
        .filter(|i| i["on"] == event.kind)
        .filter_map(|i| group(s, module, i, options, temp, &mut excluded))
        .collect();
    let best = pool.iter().map(|g| g.priority).max();
    let (tier, lower): (Vec<_>, Vec<_>) = pool.into_iter().partition(|g| Some(g.priority) == best);
    for row in lower.into_iter().flat_map(|g| g.rows) {
        excluded
            .push(json!({"intentId":row["intentId"],"variant":row["variant"],"reason":"priority"}))
    }
    decision["excluded"] = Value::Array(excluded);
    if tier.is_empty() {
        return Ok(decision);
    }
    let highest = tier
        .iter()
        .map(|g| g.log_weight)
        .fold(f64::NEG_INFINITY, f64::max);
    let total: f64 = tier.iter().map(|g| (g.log_weight - highest).exp()).sum();
    let nominal: f64 = tier.iter().map(|g| g.nominal).sum();
    let inherited = number(&options["inheritedChance"], 1.) * nominal
        / (nominal + number(&options["silentWeight"], 0.).max(0.));
    let chance = if options["upstreamAccepted"] == true {
        1.
    } else {
        number(
            &options["chance"],
            number(&module["behavior"]["chance"], inherited),
        )
        .clamp(0., 1.)
    };
    decision["chance"] = json!(chance);
    decision["quiet"] = json!(1. - chance);
    decision["reason"] = json!("quiet");
    let mut candidates = Vec::new();
    for group in tier {
        let share = (group.log_weight - highest).exp() / total;
        let subtotal: f64 = group
            .rows
            .iter()
            .map(|r| number(&r["variant"]["weight"], 0.))
            .sum();
        for mut row in group.rows {
            let conditional = share * number(&row["variant"]["weight"], 0.) / subtotal;
            row["conditional"] = json!(conditional);
            row["probability"] = json!(chance * conditional);
            candidates.push(row);
        }
    }
    if chance > 0. {
        let x = draw()?;
        if !(0.0..1.0).contains(&x) {
            return Err("invalid-draw".into());
        }
        decision["draw"] = json!(x);
        if x < chance {
            let mut cutoff = 0.;
            // Pick the last positive row only for a final rounding gap.
            let chosen = candidates
                .iter()
                .find(|row| {
                    cutoff += number(&row["probability"], 0.);
                    x < cutoff
                })
                .or_else(|| {
                    candidates
                        .iter()
                        .rfind(|row| number(&row["probability"], 0.) > 0.)
                });
            if let Some(row) = chosen {
                decision["chosen"] = row.clone();
                decision["reason"] = json!("selected");
            }
        }
    }
    decision["candidates"] = Value::Array(candidates);
    Ok(decision)
}
