//! Read-only simulation of a voice rule. Only a frozen expression crosses
//! the bridge. No provider address, transcript or identity is involved.
use super::main_only;
use ai_fairy::psychology::{
    state::{initial, matches, Mind},
    validate,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use tauri::WebviewWindow;

pub(super) fn freeze(variant: &Value, mind: &Mind) -> Value {
    let intensity = mind.emotion.values().copied().fold(0_f64, f64::max);
    let context = json!({"intensity":intensity});
    let mut chosen = json!({"mode":"follow"});
    let rule = variant["voice"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|rule| matches(mind, &context, rule));
    if let Some(tag) = variant.get("lineTag") {
        chosen["lineTag"] = tag.clone()
    }
    if let Some(rule) = rule {
        for name in ["mode", "speed", "pitch", "style", "lineTag"] {
            if let Some(value) = rule.get(name) {
                chosen[name] = value.clone()
            }
        }
    }
    chosen
}

fn preview(module: &Value, index: usize, fields: BTreeMap<String, f64>) -> Result<Value, String> {
    if fields.len() > 18 || !validate(module).is_empty() {
        return Err("请检查语气配方".into());
    }
    let variant = module["expressions"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|row| row["variants"].as_array().into_iter().flatten())
        .nth(index)
        .ok_or("没有此表达")?;
    let mut mind = initial("preview", module, 0, 0);
    for (field, value) in fields {
        if !(0.0..=100.0).contains(&value) {
            return Err("参数超出范围".into());
        }
        let (domain, key) = field.split_once('.').ok_or("需要有效字段")?;
        let table = match domain {
            "traits" => &mut mind.traits,
            "emotion" => &mut mind.emotion,
            _ => return Err("无法调整此字段".into()),
        };
        *table.get_mut(key).ok_or("未知字段")? = value;
    }
    Ok(
        json!({"frozen":freeze(variant,&mind),"intensity":mind.emotion.values().copied().fold(0_f64,f64::max)}),
    )
}

#[tauri::command]
pub(crate) async fn preview_voice_expression(
    window: WebviewWindow,
    module: Value,
    index: usize,
    fields: BTreeMap<String, f64>,
) -> Result<Value, String> {
    main_only(&window)?;
    preview(&module, index, fields)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_frozen_parameters_leave_an_isolated_voice_preview() {
        let recipe: Value = serde_json::from_str(include_str!(
            "../../../../schemas/psychology/expressive-voice.json"
        ))
        .unwrap();
        let mut fields = BTreeMap::new();
        let selected = preview(&recipe, 0, fields.clone()).unwrap();
        assert_eq!(selected["frozen"]["lineTag"], "happy-bright");
        assert!(selected["frozen"].get("all").is_none());
        fields.insert("traits.extraversion".to_owned(), 20.);
        assert_eq!(
            preview(&recipe, 0, fields.clone()).unwrap()["frozen"]["style"],
            "calm"
        );
        fields.insert("emotion.joy".to_owned(), 10.);
        assert_eq!(
            preview(&recipe, 0, fields.clone()).unwrap()["frozen"]["mode"],
            "off"
        );
        fields.insert("emotion.joy".to_owned(), 30.);
        assert_eq!(
            preview(&recipe, 0, fields.clone()).unwrap()["frozen"]["mode"],
            "follow"
        );
        fields.insert("relationship.trust".to_owned(), 100.);
        assert!(preview(&recipe, 0, fields).is_err());
        assert_eq!(preview(&recipe, 0, BTreeMap::new()).unwrap(), selected);
    }
}
