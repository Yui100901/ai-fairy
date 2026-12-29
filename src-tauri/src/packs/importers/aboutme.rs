use super::{info, metadata, optional, text, Media, PackSpec, Region, Sheet, Source};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashSet, path::Path};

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

pub(super) fn load(root: &Path, pack: &mut PackSpec, data: Value) -> Result<(), String> {
    info(pack, &data);
    pack.regions = regions(&data)?;
    let mut media = Media::new(root);
    let mut names = HashSet::new();
    let mut duplicate = false;
    let mut skipped = 0;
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
            let file = media
                .image(&entry.sources.webp)
                .and_then(|file| entry.spritesheet.preflight().map(|_| file))
                .map_err(|error| format!("{} · {error}", text(&entry.id)))?;
            if !names.insert(entry.id.clone()) {
                duplicate = true;
                continue;
            }
            // Standard poses keep their original semantics. A specific role
            // is also reachable by its exact name, never via a category.
            let standard = pose(&data, &entry);
            let role = super::super::duet::aboutme(&entry.id);
            if standard.is_none() && role.is_none() {
                skipped += 1;
                continue;
            }
            // Distinct animations may describe the same pose. Keep the source
            // order and let normalization coalesce identical frames.
            let asset = format!("pose-{}", pack.assets.len());
            pack.assets.insert(
                asset.clone(),
                Source::Sheet {
                    src: file,
                    sheet: entry.spritesheet,
                    audio: None,
                },
            );
            for name in standard.into_iter().chain(role) {
                pack.actions
                    .entry(name.into())
                    .or_default()
                    .push(asset.clone());
            }
        }
    }
    if skipped > 0 {
        pack.warnings.push(format!(
            "有 {skipped} 个动画无法匹配标准或双宠动作，已跳过。"
        ));
    }
    if duplicate {
        pack.warnings
            .push("动作编号重复，已优先采用初始清单。".into());
    }
    Ok(())
}
