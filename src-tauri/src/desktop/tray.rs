use super::{notify_main, recall, show_pet, PETS};
use tauri::{
    async_runtime::{self, Mutex},
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Manager,
};

pub(super) fn install(app: &AppHandle) -> tauri::Result<()> {
    let Some(icon) = app.default_window_icon() else {
        return Ok(());
    };
    let item = |id: &str, title: &str| MenuItem::with_id(app, id, title, true, None::<&str>);
    let open = item("fairy-open", "打开精灵小屋与设置")?;
    let quiet = CheckMenuItem::with_id(app, "fairy-quiet", "本次勿扰", true, false, None::<&str>)?;
    let summon = item("fairy-summon", "召唤全部精灵")?;
    let reset = item("fairy-reset", "找回桌面精灵")?;
    let hide = item("fairy-hide", "收起全部精灵")?;
    let quit = item("fairy-quit", "完全退出")?;
    let menu = Menu::with_items(app, &[&open, &summon, &reset, &hide])?;
    for pet in PETS {
        let title = pet.title.trim_start_matches("AI Fairy · ");
        let single = item(&format!("fairy-hide-{}", pet.id), &format!("收起{title}"))?;
        menu.append(&single)?;
    }
    menu.append(&quiet)?;
    menu.append(&quit)?;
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
                    "fairy-open" => crate::follow::activate(&app),
                    "fairy-quiet" => crate::follow::change_quiet(&app, None),
                    id if id.starts_with("fairy-hide-") => {
                        if let Some(pet) = PETS
                            .iter()
                            .find(|p| Some(p.id) == id.strip_prefix("fairy-hide-"))
                        {
                            if super::apply_visibility(&app, pet.id, false).is_ok() {
                                crate::follow::manual(&app, pet.id, false);
                            }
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
    app.manage(quiet);
    Ok(())
}
