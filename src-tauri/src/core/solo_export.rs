use super::main_only;
use ai_fairy::solo::archive::TemplateInfo;
use tauri::WebviewWindow;

#[tauri::command]
pub async fn solo_template(window: WebviewWindow) -> Result<TemplateInfo, String> {
    main_only(window.label())?;
    #[cfg(all(windows, feature = "embed-solo"))]
    {
        tauri::async_runtime::spawn_blocking(|| ai_fairy::solo::windows::bundled().info())
            .await
            .map_err(|_| "无法检查单宠运行时")?
            .map_err(String::from)
    }
    #[cfg(not(all(windows, feature = "embed-solo")))]
    Err("当前小屋构建未附带此平台的独立运行时。".into())
}
