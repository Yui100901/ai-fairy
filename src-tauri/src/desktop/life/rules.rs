use serde_json::Value;
use tauri::WebviewWindow;

#[tauri::command]
pub(crate) fn preview_action_rules(
    window: WebviewWindow,
    rules: Vec<Value>,
    input: Value,
) -> Result<Value, String> {
    super::main_only(&window)?;
    if rules.len() > ai_fairy::actions::MAX_RULES
        || serde_json::to_vec(&(&rules, &input))
            .map_err(|_| "无效草稿")?
            .len()
            > 262144
    {
        return Err("规则超过上限".into());
    }
    Ok(ai_fairy::psychology::scene::rule_pool(&rules, &input))
}
