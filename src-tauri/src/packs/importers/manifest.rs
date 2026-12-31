//! JSON shared by the native manifest and the external adapters. Parsing into
//! serde_json::Value directly would silently discard repeated object keys.
use super::{
    super::decode::{bytes, MAX_JSON},
    child, PackSpec,
};
use serde::{
    de::{self, MapAccess, SeqAccess, Visitor},
    Deserialize, Deserializer,
};
use serde_json::{Map, Value};
use std::{fmt, path::Path};

struct Unique(Value);

impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        d.deserialize_any(Json).map(Self)
    }
}

struct Json;

impl<'de> Visitor<'de> for Json {
    type Value = Value;

    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("JSON with unique object keys")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut input: A) -> Result<Value, A::Error> {
        let mut map = Map::new();
        while let Some(key) = input.next_key::<String>()? {
            if map.contains_key(&key) {
                return Err(de::Error::custom("重复的 JSON 字段"));
            }
            map.insert(key, input.next_value::<Unique>()?.0);
        }
        Ok(Value::Object(map))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut input: A) -> Result<Value, A::Error> {
        let mut values = Vec::new();
        while let Some(Unique(value)) = input.next_element()? {
            values.push(value);
        }
        Ok(Value::Array(values))
    }

    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
    fn visit_bool<E>(self, v: bool) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_str<E>(self, v: &str) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_u64<E>(self, v: u64) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_i64<E>(self, v: i64) -> Result<Value, E> {
        Ok(v.into())
    }
    fn visit_f64<E>(self, v: f64) -> Result<Value, E> {
        Ok(v.into())
    }
}

pub(in crate::packs) fn safe(value: &Value, crosspet: bool) -> bool {
    match value {
        Value::Object(items) => items.iter().all(|(k, v)| {
            let key = k.trim().to_ascii_lowercase();
            // Legacy CrossPet declarations never enter the IR. The adapter
            // imports a fixed list of pose filenames, never custom commands.
            let ignored = crosspet && matches!(key.as_str(), "script" | "scripts");
            (ignored
                || !matches!(
                    key.as_str(),
                    "script"
                        | "scripts"
                        | "plugin"
                        | "plugins"
                        | "command"
                        | "exec"
                        | "onload"
                        | "html"
                ))
                && safe(v, crosspet)
        }),
        Value::Array(items) => items.iter().all(|v| safe(v, crosspet)),
        Value::String(s) => {
            let s = s.trim().to_ascii_lowercase();
            let compact = s.chars().filter(|c| !c.is_control()).collect::<String>();
            !compact.contains("://")
                && !compact.starts_with("//")
                && !compact.starts_with("\\\\")
                && ![
                    "javascript:",
                    "vbscript:",
                    "data:",
                    "file:",
                    "http:",
                    "https:",
                    "<script",
                ]
                .iter()
                .any(|p| compact.contains(p))
        }
        _ => true,
    }
}

pub(in crate::packs) fn unique_json(data: &[u8]) -> Option<Value> {
    serde_json::from_slice::<Unique>(data)
        .ok()
        .map(|v| v.0)
        .filter(Value::is_object)
}

pub(in crate::packs) fn metadata(root: &Path, file: &str) -> Result<Value, String> {
    let limit = if file == "psychology.json" {
        128 * 1024
    } else {
        MAX_JSON
    };
    let data = bytes(&child(root, file)?, limit)?;
    let value = unique_json(&data)
        .ok_or_else(|| format!("{file} 不是有效的角色清单，请检查 JSON 格式和重复字段。"))?;
    if !safe(&value, file == "character.json") {
        return Err("请移除配置中的脚本、插件或远程链接。".into());
    }
    Ok(value)
}

pub(super) fn text(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(96)
        .collect()
}

pub(super) fn info(pack: &mut PackSpec, data: &Value) {
    if let Some(name) = data["name"].as_str().map(text).filter(|s| !s.is_empty()) {
        pack.display_name = name;
    }
    let credits = ["author", "license", "attribution"]
        .map(|key| data[key].as_str().map(text).unwrap_or_default());
    let labels: Vec<_> = credits
        .iter()
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .collect();
    if !labels.is_empty() {
        pack.attribution = labels.join(" · ");
        pack.credits = Some(credits);
    }
}
