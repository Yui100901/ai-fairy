//! Project only public resource codes and score terms. Never serialize an
//! expression, provider, partner, line, asset path or ticket into a trace.
use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Resource {
    source_id: String,
    action_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    roles: Vec<String>,
}

impl Resource {
    fn project(v: &Value) -> Option<Self> {
        let item = Self {
            source_id: v["sourceId"].as_str()?.into(),
            action_id: v["actionId"].as_str()?.into(),
            roles: list(&v["roles"])
                .iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect(),
        };
        item.valid().then_some(item)
    }

    fn valid(&self) -> bool {
        code(&self.source_id)
            && code(&self.action_id)
            && self.roles.len() <= 3
            && self
                .roles
                .iter()
                .all(|r| matches!(r.as_str(), "initiator" | "responder" | "observer" | "relay"))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Term {
    field: String,
    score: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked: Option<String>,
}

impl TraceRow {
    pub(super) fn valid(&self) -> bool {
        code(&self.id)
            && code(&self.reason)
            && valid_metrics(&self.metrics)
            && self.requested.as_ref().is_none_or(Resource::valid)
            && self.actual.as_ref().is_none_or(Resource::valid)
            && self.terms.len() <= 24
            && self.terms.iter().all(|t| {
                code(&t.field) && t.score.is_finite() && t.blocked.as_deref().is_none_or(code)
            })
    }
}

pub(super) fn action(row: &Value, reason: &str) -> Value {
    let variant = &row["variant"];
    let target = &row["target"];
    let mut item = json!({"id":row["intentId"],"reason":reason,"metrics":{},
        "requested":Resource::project(variant),"actual":Resource::project(target)});
    if target.is_object() {
        item["metrics"]["fallback"] = json!(u8::from(
            variant["actionId"] != target["actionId"] || variant["sourceId"] != target["sourceId"]
        ));
    }
    item
}

pub(super) fn need(key: &str, reason: &str, before: f64, after: f64) -> Value {
    json!({"id":format!("needs.{key}"),"reason":reason,"metrics":{
        "before":before,"after":after,"delta":after-before}})
}

fn candidate(row: &Value, module: &Value, chosen: bool) -> Value {
    let mut item = action(row, row["reason"].as_str().unwrap_or("candidate"));
    let metrics = &mut item["metrics"];
    for key in [
        "baseWeight",
        "preference",
        "utility",
        "conditional",
        "probability",
        "priority",
        "cooldownMs",
        "remainingMs",
    ] {
        if row[key].is_number() {
            metrics[key] = row[key].clone()
        }
    }
    if let Some(intent) = list(&module["intents"])
        .iter()
        .find(|r| r["id"] == row["intentId"])
    {
        if intent["fixedWeight"].is_number() {
            metrics["fixedWeight"] = intent["fixedWeight"].clone()
        }
        if intent["priority"].is_number() {
            metrics["priority"] = intent["priority"].clone()
        }
    }
    if row["variant"]["weight"].is_number() {
        metrics["variantWeight"] = row["variant"]["weight"].clone();
    }
    if chosen {
        metrics["chosen"] = json!(1);
    }
    let terms: Vec<_> = list(&row["contributions"])
        .iter()
        .take(24)
        .map(|t| json!({"field":t["field"],"score":t["score"],"blocked":t["blocked"]}))
        .collect();
    item["terms"] = Value::Array(terms);
    item
}

// Reserve space for the header and the winning variant. Keep the original
// order for display and make truncation visible instead of dropping a trace.
pub(super) fn rows(
    record: &mut Value,
    total: usize,
    entries: impl Iterator<Item = (usize, Value)>,
) {
    let mut remaining = 15 * 1024;
    let mut kept = Vec::new();
    for (index, value) in entries.take(64) {
        let Ok(row) = serde_json::from_value::<TraceRow>(value) else {
            continue;
        };
        if !row.valid() {
            continue;
        }
        let Ok(bytes) = serde_json::to_vec(&row) else {
            continue;
        };
        if bytes.len() + 1 > remaining {
            break;
        }
        remaining -= bytes.len() + 1;
        kept.push((index, row));
    }
    kept.sort_unstable_by_key(|(index, _)| *index);
    if kept.len() < total {
        record["metrics"]["omitted"] = json!(total - kept.len());
    }
    record["rows"] = json!(kept.into_iter().map(|(_, r)| r).collect::<Vec<_>>());
}

pub(super) fn decision(record: &mut Value, choice: &Value, module: &Value) {
    let pool = list(&choice["candidates"]);
    let excluded = list(&choice["excluded"]);
    let selected = choice
        .get("chosen")
        .and_then(|chosen| pool.iter().position(|r| r == chosen));
    let winner = selected
        .into_iter()
        .map(|i| (i, candidate(&pool[i], module, true)));
    let others = pool
        .iter()
        .chain(excluded)
        .enumerate()
        .filter(|(i, _)| Some(*i) != selected)
        .map(|(i, r)| (i, candidate(r, module, false)));
    rows(record, pool.len() + excluded.len(), winner.chain(others));
}
