//! Import the checked subset of binary glTF. No URI resolution or plug-ins.
//! The renderer receives the exact inspected bytes and only public metadata.
use super::{Declaration, ModelType, View};
use crate::packs::importers::unique_json;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

mod buffers;
mod content;
pub(in crate::packs) mod rights;
#[cfg(test)]
mod tests;
mod vrm;

pub(in crate::packs) const MAX_FILE: u64 = 64 * 1024 * 1024;
const INVALID: &str = "GLB 文件头、块长度或版本无效";
const REF: &str = "模型索引或引用无效";
const BUDGET: &str = "模型预计展开超过 256 MiB";
const UNSUPPORTED: &str = "模型扩展暂不支持，请先在本地展开或转换模型";
type Check<T> = Result<T, &'static str>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(in crate::packs) struct Clip {
    pub name: String,
    pub duration: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::packs) struct Details {
    pub asset_id: u16,
    #[serde(rename = "type")]
    pub kind: ModelType,
    pub clips: BTreeMap<String, u8>,
    pub view: View,
    pub animations: Vec<Clip>,
    pub expressions: Vec<String>,
    pub title: String,
    pub authors: Vec<String>,
    pub license: String,
    pub version: String,
}

fn number(v: &Value) -> Check<usize> {
    v.as_u64().and_then(|n| n.try_into().ok()).ok_or(REF)
}

fn get<'a, T>(items: &'a [T], v: &Value) -> Check<&'a T> {
    items.get(number(v)?).ok_or(REF)
}

fn optional(v: &Value, key: &str, default: usize) -> Check<usize> {
    v.get(key).map(number).unwrap_or(Ok(default))
}

fn list<'a>(obj: &'a Value, key: &str) -> Check<&'a [Value]> {
    match obj.get(key) {
        None => Ok(&[]),
        Some(Value::Array(items)) => Ok(items),
        _ => Err(REF),
    }
}

fn word(bytes: &[u8]) -> usize {
    u32::from_le_bytes(bytes[..4].try_into().unwrap()) as usize
}

fn chunk<'a>(input: &mut &'a [u8], tag: &[u8; 4]) -> Check<&'a [u8]> {
    if input.len() < 8 || &input[4..8] != tag {
        return Err(INVALID);
    }
    let len = word(input);
    if len == 0 || !len.is_multiple_of(4) || len > input.len() - 8 {
        return Err(INVALID);
    }
    let (chunk, rest) = input[8..].split_at(len);
    *input = rest;
    Ok(chunk)
}

fn parse(bytes: &[u8]) -> Check<(Value, &[u8])> {
    if bytes.len() as u64 > MAX_FILE {
        return Err("模型文件超过 64 MiB");
    }
    if bytes.len() < 12
        || &bytes[..4] != b"glTF"
        || word(&bytes[4..]) != 2
        || word(&bytes[8..]) != bytes.len()
    {
        return Err(INVALID);
    }
    let mut chunks = &bytes[12..];
    let header = chunk(&mut chunks, b"JSON")?;
    let bin = chunk(&mut chunks, b"BIN\0")?;
    if !chunks.is_empty() || header.len() > 4 * 1024 * 1024 {
        return Err("仅支持 JSON 不超过 4 MiB 的单缓冲区 GLB");
    }
    let doc = unique_json(header).ok_or("GLB JSON 无效或字段重复")?;
    if doc["asset"]["version"] != "2.0"
        || doc["asset"].get("minVersion").is_some_and(|v| v != "2.0")
    {
        return Err("仅支持 glTF 2.0");
    }
    let [buffer] = list(&doc, "buffers")? else {
        return Err("仅支持单个内嵌缓冲区");
    };
    let n = number(&buffer["byteLength"])?;
    if n > bin.len() || bin.len() - n > 3 || bin[n..].iter().any(|b| *b != 0) {
        return Err("GLB 二进制缓冲区长度不符");
    }
    Ok((doc, &bin[..n]))
}

const EXTENSIONS: &[&str] = &[
    "KHR_materials_unlit",
    "KHR_texture_transform",
    "VRMC_vrm",
    "VRMC_materials_mtoon",
    "VRMC_springBone",
    "VRMC_node_constraint",
];

fn check_data(v: &Value) -> Check<()> {
    match v {
        Value::Object(obj) => {
            for (key, value) in obj {
                if matches!(
                    key.to_ascii_lowercase().as_str(),
                    "uri"
                        | "url"
                        | "script"
                        | "scripts"
                        | "exec"
                        | "command"
                        | "plugin"
                        | "onload"
                        | "html"
                        | "__proto__"
                ) {
                    return Err("模型包含外部资源、脚本或不支持的字段");
                }
                if key == "extensions" {
                    let ext = value.as_object().ok_or(UNSUPPORTED)?;
                    if ext.contains_key("VRM") {
                        return Err("暂不支持 VRM 0.x，请转换为 VRM 1.0");
                    }
                    if ext.keys().any(|s| !EXTENSIONS.contains(&s.as_str())) {
                        return Err(UNSUPPORTED);
                    }
                }
                check_data(value)?;
            }
        }
        Value::Array(items) => {
            for item in items {
                check_data(item)?;
            }
        }
        Value::String(s)
            if s.len() > 4096
                || s.to_ascii_lowercase().contains("javascript:")
                || s.to_ascii_lowercase().contains("<script") =>
        {
            return Err("模型文本过长或包含脚本")
        }
        _ => {}
    }
    Ok(())
}

/// Names are local to one installed binary. Keep the original names rather
/// than Three's generated aliases, which may silently disambiguate duplicates.
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(in crate::packs) struct Joints {
    pub nodes: BTreeSet<String>,
    pub bones: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub indices: BTreeSet<usize>,
}

fn joints(doc: &Value, scene: &Value) -> Check<Joints> {
    let all = list(doc, "nodes")?;
    let mut pending = list(scene, "nodes")?.to_vec();
    let mut visible = BTreeSet::new();
    let mut nodes = BTreeSet::new();
    let mut duplicates = BTreeSet::new();
    while let Some(index) = pending.pop() {
        if !visible.insert(number(&index)?) {
            continue;
        }
        let node = get(all, &index)?;
        if let Some(name) = node["name"].as_str().filter(|s| {
            !s.is_empty() && s.chars().count() <= 96 && !s.chars().any(char::is_control)
        }) {
            if !nodes.insert(name.to_owned()) {
                duplicates.insert(name.to_owned());
            }
        }
        pending.extend_from_slice(list(node, "children")?);
    }
    nodes.retain(|name| !duplicates.contains(name));
    let mut bones = BTreeSet::new();
    if let Some(entries) = doc["extensions"]["VRMC_vrm"]["humanoid"]["humanBones"].as_object() {
        for (name, value) in entries {
            if name.len() <= 96 && visible.contains(&number(&value["node"])?) {
                bones.insert(name.clone());
            }
        }
    }
    Ok(Joints {
        nodes,
        bones,
        indices: visible,
    })
}

#[cfg(test)]
fn inspect<'a>(bytes: &'a [u8], model: &Declaration) -> Check<(Details, Option<&'a [u8]>)> {
    let (info, thumbnail, _) = inspect_model(bytes, model)?;
    Ok((info, thumbnail))
}

pub(in crate::packs) fn inspect_model<'a>(
    bytes: &'a [u8],
    model: &Declaration,
) -> Check<(Details, Option<&'a [u8]>, Joints)> {
    let (doc, bin) = parse(bytes)?;
    check_data(&doc)?;
    for ext in list(&doc, "extensionsRequired")? {
        if !EXTENSIONS.contains(&ext.as_str().ok_or(UNSUPPORTED)?) {
            return Err(UNSUPPORTED);
        }
    }
    let vrm = doc["extensions"].get("VRMC_vrm");
    if vrm.is_some() != (model.kind == ModelType::Vrm) {
        return Err("VRM 扩展与模型类型不符，不能将 VRM 作为普通 GLB 导入");
    }
    let mut buffers = buffers::Buffers::read(&doc, bin)?;
    let scene = content::scene(&doc, &buffers.accessors)?;
    let animations = content::animations(&doc, &buffers.accessors, &mut buffers.budget)?;
    if model
        .clips
        .values()
        .any(|&n| n as usize >= animations.len())
    {
        return Err("model.clips 引用不存在的动画片段");
    }
    let asset = &doc["asset"];
    let extras = &asset["extras"];
    let mut info = Details {
        kind: model.kind,
        asset_id: 0,
        view: model.view.clone(),
        clips: model.clips.clone(),
        animations,
        title: extras["title"]
            .as_str()
            .or_else(|| scene["name"].as_str())
            .unwrap_or_default()
            .into(),
        authors: extras["author"]
            .as_str()
            .into_iter()
            .map(String::from)
            .collect(),
        license: extras["license"]
            .as_str()
            .or_else(|| asset["copyright"].as_str())
            .unwrap_or_default()
            .into(),
        expressions: vec![],
        version: "2.0".into(),
    };
    let thumbnail = match vrm {
        Some(ext) => vrm::inspect(&doc, ext, &mut info, &buffers.images)?,
        None => None,
    };
    Ok((info, thumbnail, joints(&doc, scene)?))
}
