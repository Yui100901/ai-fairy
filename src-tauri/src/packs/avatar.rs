//! Data-only declarations for the optional v2 model. Paths belong to the
//! import phase and must never be serialized into a playback plan.
pub(super) mod glb;
pub(super) mod install;
use super::{decode, valid_action};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, path::Path};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum ModelType {
    Glb,
    Vrm,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub(crate) enum Preferred {
    #[serde(rename = "2d")]
    Flat,
    #[serde(rename = "3d")]
    Model,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct View {
    pub yaw: f64,
    pub zoom: f64,
    pub x: f64,
    pub y: f64,
}

impl Default for View {
    fn default() -> Self {
        Self {
            yaw: 0.0,
            zoom: 1.0,
            x: 0.0,
            y: 0.0,
        }
    }
}

impl View {
    pub fn valid(&self) -> bool {
        (-180.0..=180.0).contains(&self.yaw)
            && (0.25..=3.0).contains(&self.zoom)
            && (-1.0..=1.0).contains(&self.x)
            && (-1.0..=1.0).contains(&self.y)
    }
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Declaration {
    #[serde(rename = "type")]
    pub kind: ModelType,
    pub src: String,
    #[serde(default)]
    pub clips: BTreeMap<String, u8>,
    #[serde(default)]
    pub view: View,
}

pub(super) fn declaration(
    dir: &Path,
    module: &Value,
) -> Result<(Option<Preferred>, Option<Declaration>), String> {
    let preferred = module
        .get("preferred")
        .map(|v| serde_json::from_value(v.clone()).map_err(|_| "preferred 只接受 2d 或 3d"))
        .transpose()?;
    if module.get("assets").is_some() != module.get("actions").is_some() {
        return Err("独立二维形象需要同时声明 assets 和 actions".into());
    }
    let Some(model) = module.get("model") else {
        return Ok((preferred, None));
    };
    let spec: Declaration = serde_json::from_value(model.clone())
        .map_err(|_| "model 字段无效，仅支持 glb、vrm 和数据参数")?;
    if !spec.view.valid() {
        return Err("model.view 朝向、缩放或偏移超出范围".into());
    }
    if spec
        .clips
        .iter()
        .any(|(name, &index)| !valid_action(name) || index >= 128)
    {
        return Err("model.clips 需将标准动作映射到 0 至 127 的动画序号".into());
    }
    let path = decode::child(dir, &spec.src).map_err(|e| format!("model.src · {e}"))?;
    let ext = match spec.kind {
        ModelType::Glb => "glb",
        ModelType::Vrm => "vrm",
    };
    if !path
        .extension()
        .is_some_and(|v| v.eq_ignore_ascii_case(ext))
        || !decode::not_link(&path)?.is_file()
    {
        return Err(format!("model.src 应为 .{ext} 文件"));
    }
    Ok((preferred, Some(spec)))
}

// The absence of a key inherits the author. A saved null suppresses that
// specific binding without suppressing the existing fallback chain.
pub(crate) type ClipOverrides = BTreeMap<String, Option<u8>>;

pub(crate) fn validate_clip_keys(clips: &ClipOverrides) -> Result<(), String> {
    if clips
        .iter()
        .any(|(name, index)| !valid_action(name) || index.is_some_and(|id| id >= 128))
    {
        return Err("三维动作名称或动画编号无效。".into());
    }
    Ok(())
}

impl super::Packs {
    pub(crate) fn check_model_settings(
        &self,
        id: &str,
        mode: Option<Preferred>,
        clips: &ClipOverrides,
    ) -> Result<(), String> {
        validate_clip_keys(clips)?;
        let pack = self.installed(id)?;
        let model = pack.model.ok_or("所选形象不含三维模型，请清除模型设置。")?;
        // A cover is only a fallback, never a selectable 2D appearance.
        if mode.is_some() && pack.actions.is_empty() {
            return Err("仅同时包含二维形象和三维模型的角色包可选择显示模式。".into());
        }
        if clips
            .values()
            .flatten()
            .any(|index| usize::from(*index) >= model.details.animations.len())
        {
            return Err("三维动画片段已失效，请在工作台重新映射或恢复默认。".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    #[test]
    fn model_is_independent_of_2d_assets_and_posters() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fs::create_dir(dir.join("models")).unwrap();
        fs::write(dir.join("models/body.GLB"), []).unwrap();
        fs::write(dir.join("head.vrm"), []).unwrap();
        let glb = json!({"type":"glb","src":"models/body.GLB","clips":{"touched":127,"idle":0},"view":{"yaw":-180,"x":1}});
        let (preferred, model) =
            declaration(dir, &json!({"model":glb,"poster":"cover.png"})).unwrap();
        assert!(preferred.is_none());
        let model = model.unwrap();
        assert_eq!(model.view.zoom, 1.0);
        assert_eq!(model.view.x, 1.0);
        assert_eq!(model.clips["idle"], 0);
        let vrm = json!({"type":"vrm","src":"head.vrm"});
        let (preferred, model) = declaration(dir, &json!({"model":vrm,"preferred":"3d","assets":{"a":{"type":"image","src":"a.png"}},"actions":{"idle":["a"]}})).unwrap();
        assert_eq!(preferred, Some(Preferred::Model));
        let model = model.unwrap();
        assert_eq!(model.kind, ModelType::Vrm);
        assert!(model.clips.is_empty());
        assert_eq!(model.view, View::default());
    }

    #[test]
    fn rejects_unknown_extra_or_invalid_model_declarations() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        fs::write(dir.join("body.glb"), []).unwrap();
        let valid = json!({"type":"glb","src":"body.glb"});
        for module in [
            json!({"model":null}),
            json!({"model":valid,"assets":{}}),
            json!({"model":valid,"actions":{}}),
            json!({"preferred":null}),
            json!({"preferred":"webgl"}),
            json!({"model":[valid]}),
        ] {
            assert!(declaration(dir, &module).is_err(), "{module}");
        }
        for (field, invalid) in [
            ("type", json!("fbx")),
            ("type", json!("vrm")),
            ("plugin", json!("bad")),
            ("src", json!("../body.glb")),
            ("src", json!("https://x/body.glb")),
            ("src", json!("C:/body.glb")),
            ("src", json!("missing.glb")),
            ("clips", json!({"idle":128})),
            ("clips", json!({"unknown":0})),
            ("clips", json!({"touched":1.5})),
            ("clips", Value::Null),
            ("view", json!({"yaw":181})),
            ("view", json!({"zoom":0})),
            ("view", json!({"y":-1.1})),
            ("view", json!({"script":"bad"})),
            ("view", Value::Null),
        ] {
            let mut model = valid.clone();
            model[field] = invalid;
            assert!(
                declaration(dir, &json!({"model":model})).is_err(),
                "{model}"
            );
        }
    }
}
