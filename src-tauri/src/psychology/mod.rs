//! Data-only, versioned psychology recipes. The public document and local
//! instance settings use different roots of the same embedded schema.
pub mod idle;
pub mod replay;
pub mod scene;
mod schema;
pub mod state;
mod storage;
pub mod touch;
pub use storage::{IdleWrite, Library, Preset, Snapshot, Store};

use schema::{check, SCHEMA};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeSet;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    pub message: String,
}

impl Problem {
    fn new(path: &str, rule_id: Option<&str>, message: &str) -> Self {
        Self {
            path: path.into(),
            rule_id: rule_id.map(str::to_owned),
            message: message.into(),
        }
    }
}

#[derive(Default)]
struct Problems(Vec<Problem>);
impl Problems {
    fn full(&self) -> bool {
        self.0.len() >= 32
    }
    fn add(&mut self, p: Problem) {
        if !self.full() {
            self.0.push(p)
        }
    }
}

fn structure(value: &Value, root: &Value, max_bytes: usize) -> Problems {
    let mut problems = Problems::default();
    if serde_json::to_vec(value).is_ok_and(|bytes| bytes.len() <= max_bytes) {
        check(root, value, "$", None, &mut problems);
    } else {
        problems.add(Problem::new("$", None, "配置超出容量限制"));
    }
    problems
}

pub fn validate_local(local: &Value) -> Vec<Problem> {
    let mut faults = structure(local, &SCHEMA["$defs"]["local"], 65536);
    if !faults.0.is_empty() {
        return faults.0;
    }
    let mut locked = BTreeSet::new();
    if entries(&local["locked"]).any(|v| !locked.insert(v.as_str())) {
        faults.add(Problem::new("$.locked", None, "请勿重复锁定同一性格维度"));
    }
    if let Some(overrides) = local["overrides"].as_object() {
        for (key, v) in overrides {
            let valid = match v["mode"].as_str() {
                Some("off") => v.get("value").is_none(),
                Some("fixed") => schema::scalar_valid(
                    &SCHEMA["properties"]["behavior"]["properties"][key],
                    &v["value"],
                ),
                Some("relative") => v["value"].as_f64().is_some_and(|n| n <= 4.),
                _ => false,
            };
            if !valid {
                faults.add(Problem::new(
                    &format!("$.overrides.{key}"),
                    None,
                    "请检查覆盖模式与范围，关闭时移除数值",
                ));
            }
        }
    }
    faults.0
}

fn entries(v: &Value) -> impl Iterator<Item = &Value> {
    v.as_array().into_iter().flatten()
}

fn reversed(v: &Value, min: &str, max: &str) -> bool {
    v[min]
        .as_f64()
        .zip(v[max].as_f64())
        .is_some_and(|(a, b)| a > b)
}

fn semantic(item: &Value, path: &str, parent: Option<&str>, faults: &mut Problems) {
    if faults.full() {
        return;
    }
    if let Some(items) = item.as_array() {
        let mut ids = BTreeSet::new();
        let field = if path == "$.dependencies" {
            "sourceId"
        } else {
            "id"
        };
        for (i, v) in items.iter().enumerate() {
            let sub = format!("{path}[{i}]");
            if let Some(id) = v[field].as_str() {
                if !ids.insert(id) {
                    faults.add(Problem::new(&sub, Some(id), "请使用唯一编号"));
                }
            }
            semantic(v, &sub, parent, faults)
        }
    }
    let Some(map) = item.as_object() else { return };
    let rule = item["id"].as_str().or(parent);
    let mut fail = |msg| faults.add(Problem::new(path, rule, msg));
    if item["points"].as_array().is_some_and(|p| {
        p.windows(2)
            .any(|ab| ab[0][0].as_f64() >= ab[1][0].as_f64())
    }) {
        fail("曲线横坐标须严格递增");
    }
    if map.contains_key("field") && !map.contains_key("points") && !map.contains_key("delta") {
        if (!map.contains_key("gte") && !map.contains_key("lte")) || reversed(item, "gte", "lte") {
            fail("请填写有效的比较范围");
        }
        if path.contains(".offer.") && item["field"] == "self.relationship.toHelper.trust" {
            fail("旁观者不能读取回应者的关系");
        }
    }
    if reversed(item, "exit", "enter") {
        fail("退出阈值不能高于进入阈值")
    }
    if reversed(item, "intensityMin", "intensityMax") {
        fail("请检查强度范围")
    }
    for (key, v) in map {
        if v.is_object() || v.is_array() {
            semantic(v, &format!("{path}.{key}"), rule, faults);
        }
    }
}

pub fn validate(module: &Value) -> Vec<Problem> {
    let mut faults = structure(module, &SCHEMA, 131072);
    if !faults.0.is_empty() {
        return faults.0;
    }
    semantic(module, "$", None, &mut faults);
    // A reference is always typed and points down the finite chain
    // need -> intent -> expression -> external action. No free graph edges.
    let ids = |section: &str| {
        entries(&module[section])
            .filter_map(|x| x["id"].as_str())
            .collect::<BTreeSet<_>>()
    };
    let expressions = ids("expressions");
    let intents = ids("intents");
    for (i, intent) in entries(&module["intents"]).enumerate() {
        if !expressions.contains(intent["expression"].as_str().unwrap_or_default()) {
            faults.add(Problem::new(
                &format!("$.intents[{i}].expression"),
                intent["id"].as_str(),
                "请选择已定义的表达",
            ));
        }
    }
    if let Some(needs) = module["needs"].as_object() {
        for (key, v) in needs {
            if entries(&v["intents"]).any(|id| !intents.contains(id.as_str().unwrap_or_default())) {
                faults.add(Problem::new(
                    &format!("$.needs.{key}.intents"),
                    None,
                    "请选择已定义的意图",
                ));
            }
        }
    }
    faults.0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_shared_structural_and_semantic_vectors() {
        let vectors: Value = serde_json::from_str(include_str!(
            "../../../tests/fixtures/psychology-validation.json"
        ))
        .unwrap();
        for case in entries(&vectors) {
            let input = &case["input"];
            let issues = if case["scope"] == "local" {
                validate_local(input)
            } else {
                validate(input)
            };
            assert_eq!(
                issues.first().map(|p| p.path.as_str()),
                case["path"].as_str(),
                "{case}: {issues:?}"
            );
        }
    }
}
