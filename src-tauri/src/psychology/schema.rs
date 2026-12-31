//! Closed vocabulary used by scripts/psychology-schema.mjs. Only the bundled
//! schema is traversed. No user-defined schema, regular expression or URI.
use super::{Problem, Problems};
use serde_json::Value;
use std::sync::LazyLock;

pub(super) static SCHEMA: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../docs/psychology.schema.json"))
        .expect("built-in psychology schema")
});

fn pattern_ok(value: &str, pattern: &str) -> bool {
    fn action_part(s: &str) -> bool {
        s.len() <= 32
            && s.as_bytes().first().is_some_and(u8::is_ascii_lowercase)
            && s.bytes()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || b"_-".contains(&c))
    }
    if matches!(value, "__proto__" | "prototype" | "constructor") {
        return false;
    }
    match pattern {
        "^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$" => {
            value.len() <= 64
                && value
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                && value
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
        }
        "^[a-z][a-z0-9_-]{0,31}:[a-z][a-z0-9_-]{0,31}$" => value
            .split_once(':')
            .is_some_and(|(a, b)| action_part(a) && action_part(b)),
        _ => false,
    }
}

fn length(n: usize, min: &Value, max: &Value) -> bool {
    min.as_u64().is_none_or(|lo| lo <= n as u64) && max.as_u64().is_none_or(|hi| n as u64 <= hi)
}

pub(super) fn scalar_valid(schema: &Value, value: &Value) -> bool {
    if let Some(expected) = schema.get("const") {
        return expected == value || expected.is_number() && expected.as_f64() == value.as_f64();
    }
    if schema["enum"]
        .as_array()
        .is_some_and(|v| !v.contains(value))
    {
        return false;
    }
    match schema["type"].as_str() {
        Some("string") => value.as_str().is_some_and(|s| {
            length(
                s.chars().count(),
                &schema["minLength"],
                &schema["maxLength"],
            ) && schema["pattern"].as_str().is_none_or(|p| pattern_ok(s, p))
        }),
        Some(kind @ ("number" | "integer")) => value.as_f64().is_some_and(|n| {
            n.is_finite()
                && (kind == "number" || n.fract() == 0.)
                && schema["minimum"].as_f64().is_none_or(|min| n >= min)
                && schema["maximum"].as_f64().is_none_or(|max| n <= max)
        }),
        Some("boolean") => value.is_boolean(),
        _ => false,
    }
}

pub(super) fn check(
    schema: &Value,
    value: &Value,
    path: &str,
    rule: Option<&str>,
    faults: &mut Problems,
) {
    if faults.full() {
        return;
    }
    // Generated references always target a concrete, non-recursive definition.
    let schema = if let Some(key) = schema["$ref"]
        .as_str()
        .and_then(|s| s.strip_prefix("#/$defs/"))
    {
        &SCHEMA["$defs"][key]
    } else {
        schema
    };
    match schema["type"].as_str() {
        Some("object") => {
            let Some(obj) = value.as_object() else {
                return faults.add(Problem::new(path, rule, "请填写对象"));
            };
            let rule = value["id"].as_str().filter(|id| id.len() <= 64).or(rule);
            for required in schema["required"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if !obj.contains_key(required) {
                    faults.add(Problem::new(
                        &format!("{path}.{required}"),
                        rule,
                        "请补全必填字段",
                    ));
                }
            }
            for (key, item) in obj {
                if faults.full() {
                    break;
                }
                let sub = format!("{path}.{key}");
                if let Some(child) = schema["properties"].get(key) {
                    check(child, item, &sub, rule, faults)
                } else if schema["additionalProperties"] == false {
                    faults.add(Problem::new(&sub, rule, "请移除未登记字段"))
                }
            }
        }
        Some("array") => {
            let Some(items) = value.as_array() else {
                return faults.add(Problem::new(path, rule, "请填写数组"));
            };
            if !length(items.len(), &schema["minItems"], &schema["maxItems"]) {
                return faults.add(Problem::new(path, rule, "请调整数组条数"));
            }
            for (i, item) in items.iter().enumerate() {
                if faults.full() {
                    break;
                }
                check(
                    &schema["items"],
                    item,
                    &format!("{path}[{i}]"),
                    rule,
                    faults,
                );
            }
        }
        _ if !scalar_valid(schema, value) => {
            let detail = match (schema.get("minimum"), schema.get("maximum")) {
                (Some(lo), Some(hi)) => format!("请按字段单位填写 {lo} 到 {hi} 范围内的数值"),
                _ => "请核对取值类型、版本或允许的编号".to_owned(),
            };
            faults.add(Problem::new(path, rule, &detail))
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_generated_validation_keyword_is_implemented() {
        fn visit(v: &Value) {
            for (key, value) in v.as_object().unwrap() {
                match key.as_str() {
                    "properties" | "$defs" => value.as_object().unwrap().values().for_each(visit),
                    "items" => visit(value),
                    "$ref" => assert!(SCHEMA
                        .pointer(value.as_str().unwrap().strip_prefix('#').unwrap())
                        .is_some()),
                    "pattern" => assert!(
                        pattern_ok("example", value.as_str().unwrap())
                            || pattern_ok("core:idle", value.as_str().unwrap())
                    ),
                    "additionalProperties" => assert_eq!(value, false),
                    "type" | "enum" | "const" | "minimum" | "maximum" | "minLength"
                    | "maxLength" | "maxItems" | "minItems" | "required" | "title" | "$schema" => {}
                    _ => panic!("unsupported psychology schema keyword {key}"),
                }
            }
        }
        visit(&SCHEMA);
    }
}
