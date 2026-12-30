//! v3 adds exactly two optional JSON modules. Keep the v2 reader strict by
//! extracting just these fields, then passing the original modules through it.
use super::{metadata, v2, PackSpec};
use crate::packs::bindings::ActionPack;
use serde_json::Value;
use std::{collections::BTreeSet, path::Path};

pub(super) fn load(root: &Path, mut data: Value, pack: &mut PackSpec) -> Result<(), String> {
    let mut seen = BTreeSet::from(["manifest.json".to_string()]);
    for key in ["appearance", "lines", "persona", "behavior"] {
        if let Some(file) = data[key].as_str() {
            seen.insert(file.to_lowercase());
        }
    }
    let fields = data.as_object_mut().ok_or("manifest.json 须为对象")?;
    let mut custom = ActionPack::default();
    for key in ["actionLibrary", "actionBindings"] {
        let Some(value) = fields.remove(key) else {
            continue;
        };
        let file = value
            .as_str()
            .filter(|f| f.ends_with(".json"))
            .ok_or_else(|| format!("manifest.json · {key} 需要相对 JSON 路径"))?;
        if !seen.insert(file.to_lowercase()) {
            return Err(format!("manifest.json · {key} 文件引用重复或循环"));
        }
        let module =
            metadata(root, file).map_err(|e| format!("manifest.json · {key} → {file} · {e}"))?;
        if key == "actionLibrary" {
            custom.library =
                Some(serde_json::from_value(module).map_err(|_| "actionLibrary · 动作库结构无效")?);
        } else {
            custom.bindings =
                serde_json::from_value(module).map_err(|_| "actionBindings · 绑定结构无效")?;
        }
    }
    data["schemaVersion"] = 2.into();
    v2::load(root, data, pack)?;
    if custom.library.is_some() || !custom.bindings.is_empty() {
        pack.action_pack = Some(custom);
    }
    Ok(())
}
