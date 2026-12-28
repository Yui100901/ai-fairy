use super::{
    decode::{bytes, child, frame, not_link, Sheet, MAX_JSON},
    Kind, Pending, Region,
};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashSet, path::Path};

pub(super) fn metadata(root: &Path, file: &str) -> Result<Value, String> {
    let data = bytes(&child(root, file)?, MAX_JSON)?;
    serde_json::from_slice::<Value>(&data)
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| format!("{file} 不是有效的角色清单"))
}

fn optional(dir: &Path, file: &str) -> Result<bool, String> {
    match dir.join(file).symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("无法检查角色目录".into()),
        Ok(_) => Ok(true),
    }
}

fn text(input: &str) -> String {
    input
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(96)
        .collect()
}

pub(super) fn info(pack: &mut Pending, data: &Value) {
    if let Some(name) = data["name"].as_str().map(text).filter(|s| !s.is_empty()) {
        pack.info.display_name = name;
    }
    let labels: Vec<_> = ["author", "license", "attribution"]
        .into_iter()
        .filter_map(|key| data[key].as_str().map(text))
        .filter(|s| !s.is_empty())
        .collect();
    if !labels.is_empty() {
        pack.info.attribution = labels.join(" · ");
    }
}

fn crosspet(root: &Path, pack: &mut Pending) -> Result<(), String> {
    info(pack, &metadata(root, "character.json")?);
    // CrossPet's software bindings, text, scripts and custom paths are ignored.
    for (pose, file) in [
        ("idle", "idle.webp"),
        ("happy", "happy.webp"),
        ("done", "done.webp"),
        ("empty", "empty.webp"),
        ("low", "low.webp"),
        ("restored", "reset.webp"),
        ("tired", "tired.webp"),
        ("sleep", "sleeping.webp"),
        ("listening", "listening.webp"),
        ("thinking", "thinking.webp"),
        ("talking", "talking.webp"),
        ("touched", "surprised.webp"),
        ("dragging", "dragged.webp"),
        ("playing", "hum.webp"),
    ] {
        if optional(root, file)? {
            let png = frame(&child(root, file)?).map_err(|e| format!("{file} · {e}"))?;
            pack.frames.insert(pose.into(), png);
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Animation {
    id: String,
    #[serde(default)]
    category: String,
    sources: Sources,
    spritesheet: Sheet,
}

#[derive(Deserialize)]
struct Sources {
    webp: String,
}

fn pose(data: &Value, entry: &Animation) -> Option<&'static str> {
    let id = entry.id.as_str();
    let movement = &data["movement"];
    if data["idleAnimationId"].as_str() == Some(id) {
        return Some("idle");
    }
    if movement["dragAnimationId"].as_str() == Some(id) {
        return Some("dragging");
    }
    if movement["leftAnimationId"].as_str() == Some(id)
        || movement["rightAnimationId"].as_str() == Some(id)
    {
        return Some("moving");
    }
    if data["idleAnimationId"].is_null()
        && (id == "idle" || entry.category == "待机" || id.starts_with("待机"))
    {
        return Some("idle");
    }
    [
        ("happy", &["happy", "开心", "庆祝", "雀跃"][..]),
        ("done", &["done", "完成"]),
        ("empty", &["empty", "袋空", "分文不剩", "用尽"]),
        ("restored", &["restored", "恢复"]),
        ("low", &["low", "额度不足"]),
        ("tired", &["tired", "哈欠", "袋空", "疲惫", "分文不剩"]),
        ("sleep", &["sleep", "小憩", "沉眠", "打盹"]),
        ("listening", &["listening", "聆听", "戴耳机"]),
        ("thinking", &["thinking", "思考"]),
        ("talking", &["talking", "碎碎念", "说话"]),
        ("touched", &["touched", "触摸", "摸头", "点击回应"]),
        ("dragging", &["dragging", "拖拽"]),
        ("moving", &["moving", "奔跑", "转向"]),
        ("playing", &["playing", "玩耍", "玩具"]),
    ]
    .into_iter()
    .find_map(|(name, terms)| {
        terms
            .iter()
            .any(|s| id.contains(s) || entry.category == *s)
            .then_some(name)
    })
}

fn regions(data: &Value) -> Result<Vec<Region>, String> {
    let mut output = Vec::new();
    for item in data["regions"].as_array().into_iter().flatten() {
        if item["enabled"] == false || !matches!(item["id"].as_str(), Some("head" | "body")) {
            continue;
        }
        let region: Region =
            serde_json::from_value(item.clone()).map_err(|_| "角色热区格式无效")?;
        if !region.valid() {
            return Err("角色热区超出画布边界".into());
        }
        if !output.iter().any(|r: &Region| r.id == region.id) {
            output.push(region);
        }
    }
    Ok(output)
}

fn aboutme(root: &Path, pack: &mut Pending) -> Result<(), String> {
    let data = metadata(root, "manifest.json")?;
    info(pack, &data);
    pack.info.regions = regions(&data)?;
    let mut names = HashSet::new();
    let mut duplicate = false;
    let mut extras = Vec::new();
    if optional(root, "actions.json")? {
        extras.push(metadata(root, "actions.json")?);
    }
    for source in std::iter::once(&data).chain(extras.iter()) {
        let actions = source["animations"]
            .as_array()
            .ok_or("动作清单缺少 animations")?;
        if actions.len() > 512 {
            return Err("单个角色清单最多支持 512 个动作".into());
        }
        for action in actions {
            let entry: Animation = serde_json::from_value(action.clone())
                .map_err(|_| "动作缺少描述、WebP 路径或帧参数")?;
            if entry.id.is_empty() || entry.id.len() > 256 {
                return Err("动作编号无效".into());
            }
            let file = child(root, &entry.sources.webp)
                .and_then(|file| entry.spritesheet.preflight().map(|_| file))
                .map_err(|error| format!("{} · {error}", text(&entry.id)))?;
            if !names.insert(entry.id.clone()) {
                duplicate = true;
                continue;
            }
            let Some(name) = pose(&data, &entry) else {
                continue;
            };
            if pack.frames.contains_key(name) {
                continue;
            }
            super::motion::import(pack, name, &file, &entry.spritesheet)
                .map_err(|error| format!("{} · {error}", text(&entry.id)))?;
        }
    }
    if duplicate {
        pack.info
            .warnings
            .push("动作编号重复，已优先采用初始清单。".into());
    }
    Ok(())
}

pub fn load(kind: Kind, path: &Path, pack: &mut Pending) -> Result<(), String> {
    let meta = not_link(path)?;
    if let Some(name) = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(text)
        .filter(|s| !s.is_empty())
    {
        pack.info.display_name = name;
    }
    match kind {
        Kind::Image => {
            pack.frames.insert("idle".into(), frame(path)?);
        }
        Kind::Folder if !meta.is_dir() => return Err("请选择角色目录".into()),
        Kind::Folder if optional(path, "character.json")? => crosspet(path, pack)?,
        Kind::Folder if optional(path, "manifest.json")? => aboutme(path, pack)?,
        Kind::Folder if optional(path, "pets.json")? => {
            let data = metadata(path, "pets.json")?;
            let entries = data["pets"].as_array().ok_or("无效的角色索引")?;
            let [only] = entries.as_slice() else {
                return Err("请选择其中一个包含 manifest.json 的角色子目录。".into());
            };
            let file = child(path, only["manifest"].as_str().ok_or("缺少角色清单路径")?)?;
            if file.file_name().and_then(|s| s.to_str()) != Some("manifest.json") {
                return Err("角色清单名称必须为 manifest.json".into());
            }
            aboutme(file.parent().ok_or("角色目录无效")?, pack)?;
        }
        Kind::Folder | Kind::Dsh => return super::dsh::load(path, pack),
    }
    if !pack.frames.contains_key("idle") {
        return Err("角色缺少待机姿态。".into());
    }
    Ok(())
}
