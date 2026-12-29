//! Native exchange. Every edge starts at the declaring file, never at a
//! profile, URL or guessed adjacent module. Modules cannot include modules.
use super::{child, info, metadata, native, valid_name, PackSpec};
use crate::packs::{avatar, lines, Behavior, Persona};
use serde_json::Value;
use std::{collections::BTreeSet, path::Path};

const MODULES: [&str; 4] = ["appearance", "lines", "persona", "behavior"];

fn root_fields(data: &Value) -> Result<(), String> {
    if data["format"] != "ai-fairy" {
        return Err("manifest.json · format 须为 ai-fairy".into());
    }
    if data["schemaVersion"].as_u64() != Some(2) {
        return Err("manifest.json · schemaVersion 须为整数 2".into());
    }
    if data.get("name").is_none() {
        return Err("manifest.json · name 缺少角色名称".into());
    }
    for (key, item) in data.as_object().ok_or("manifest.json 须为对象")? {
        let max = match key.as_str() {
            "name" | "author" | "license" | "attribution" => 96,
            "description" => 500,
            "format" | "schemaVersion" => continue,
            field if MODULES.contains(&field) => continue,
            _ => return Err(format!("manifest.json · {key} 未声明的字段")),
        };
        let valid = item.as_str().is_some_and(|s| {
            valid_name(s)
                && s.chars().count() <= max
                && !s
                    .chars()
                    .any(|c| c.is_control() && !(key == "description" && c == '\n'))
        });
        if !valid {
            return Err(format!("manifest.json · {key} 须为 1 至 {max} 个有效字符"));
        }
    }
    Ok(())
}

pub(super) fn load(root: &Path, data: Value, pack: &mut PackSpec) -> Result<(), String> {
    root_fields(&data)?;
    info(pack, &data);
    pack.description = data["description"].as_str().map(str::to_owned);
    let mut used = 0;
    let mut seen = BTreeSet::from(["manifest.json".to_owned()]);
    for key in MODULES {
        if key != "appearance" && data.get(key).is_none() {
            continue;
        }
        let file = data[key]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.ends_with(".json"))
            .ok_or_else(|| format!("manifest.json · {key} 请填写模块的相对 JSON 文件路径"))?;
        if !seen.insert(file.to_lowercase()) {
            return Err(format!("manifest.json · {key} 重复或循环引用 {file}"));
        }
        let mut parse = || -> Result<(), String> {
            let path = child(root, file)?;
            let dir = path.parent().ok_or("无法定位模块")?;
            let mut module = metadata(root, file)?;
            match key {
                "appearance" => {
                    if !native::only(
                        &module,
                        &[
                            "assets",
                            "actions",
                            "regions",
                            "poster",
                            "model",
                            "preferred",
                        ],
                    ) {
                        return Err("appearance 含未声明的字段".into());
                    }
                    // Never install a mixed package as plain 2D before binary
                    // validation, storage and authorized playback are available.
                    if let Some(model) = avatar::declaration(dir, &module)?.1 {
                        let bytes = crate::packs::decode::bytes(
                            &child(dir, &model.src)?,
                            avatar::glb::MAX_FILE,
                        )?;
                        avatar::glb::inspect(&bytes, &model).map_err(|e| format!("model · {e}"))?;
                        return Err("model · 当前版本尚未接通模型导入。".into());
                    }
                    pack.appearance_file = format!("{file} · appearance");
                    used = native::appearance(dir, &mut module, pack)?;
                }
                "lines" => {
                    pack.lines_file = file.into();
                    pack.lines = Some(lines::Source::from_value(dir, module, used)?);
                }
                "persona" => {
                    let persona: Persona = serde_json::from_value(module)
                        .map_err(|_| "persona 只接受公开的文本字段")?;
                    persona.validate()?;
                    pack.persona = Some(persona);
                }
                "behavior" => {
                    if module["events"]
                        .as_object()
                        .is_some_and(|events| events.is_empty())
                    {
                        return Err("behavior.events 不能是空对象".into());
                    }
                    let behavior: Behavior = serde_json::from_value(module)
                        .map_err(|_| "behavior 包含未知字段或规则类型错误")?;
                    if behavior == Behavior::default() {
                        return Err("behavior 需要至少一项有效预设".into());
                    }
                    behavior.check_lines(pack.lines.as_ref().map(|l| &l.book))?;
                    pack.behavior = Some(behavior);
                }
                _ => unreachable!(),
            }
            Ok(())
        };
        parse().map_err(|e| format!("manifest.json · {key} → {file} · {e}"))?;
    }
    Ok(())
}
