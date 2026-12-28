use super::{notify_main, recall, show_pet, MAIN, PETS};
use tauri::{
    async_runtime::{self, Mutex},
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager,
};

pub(super) fn install(app: &AppHandle) -> tauri::Result<()> {
    let Some(icon) = app.default_window_icon() else {
        return Ok(());
    };
    let item = |id: &str, title: &str| MenuItem::with_id(app, id, title, true, None::<&str>);
    let open = item("fairy-open", "打开精灵小屋")?;
    let summon = item("fairy-summon", "召唤全部精灵")?;
    let reset = item("fairy-reset", "找回桌面精灵")?;
    let hide = item("fairy-hide", "收起全部精灵")?;
    let quit = item("fairy-quit", "完全退出")?;
    let menu = Menu::with_items(app, &[&open, &summon, &reset, &hide, &quit])?;
    TrayIconBuilder::with_id("fairy")
        .icon(icon.clone())
        .tooltip("AI Fairy · AI精灵")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| {
            let app = app.clone();
            // WebView2 window creation must run outside the menu event handler.
            async_runtime::spawn(async move {
                let changes = app.state::<Mutex<()>>();
                let _guard = changes.lock().await;
                match event.id().as_ref() {
                    "fairy-open" => {
                        if let Some(main) = app.get_webview_window(MAIN) {
                            let _ = main.unminimize();
                            let _ = main.show();
                            let _ = main.set_focus();
                        }
                    }
                    "fairy-summon" | "fairy-hide" => {
                        let visible = event.id().as_ref() == "fairy-summon";
                        let mut failed = Vec::new();
                        for (slot, pet) in PETS.iter().enumerate() {
                            if show_pet(&app, slot, pet, visible).is_err() {
                                failed.push(pet.id);
                            }
                        }
                        crate::follow::tray_all(&app, visible, &failed);
                        notify_main(&app);
                    }
                    "fairy-reset" => {
                        let _ = recall(&app);
                    }
                    "fairy-quit" => super::quit(&app),
                    _ => {}
                }
            });
        })
        .build(app)?;
    Ok(())
}
