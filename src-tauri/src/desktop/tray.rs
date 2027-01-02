use super::{recall, show_all, PetId, Profiles};
use tauri::{
    async_runtime::{self, Mutex},
    menu::{CheckMenuItem, Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager,
};

fn is_left_click(event: &TrayIconEvent) -> bool {
    matches!(
        event,
        TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        }
    )
}

fn menu(
    app: &AppHandle,
    pets: &[(PetId, String)],
    quiet: &CheckMenuItem<tauri::Wry>,
) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, title: &str| MenuItem::with_id(app, id, title, true, None::<&str>);
    let open = item("fairy-open", "打开精灵小屋与设置")?;
    let summon = item("fairy-summon", "召唤全部精灵")?;
    let reset = item("fairy-reset", "找回桌面精灵")?;
    let hide = item("fairy-hide", "收起全部精灵")?;
    let quit = item("fairy-quit", "完全退出")?;
    let menu = Menu::with_items(app, &[&open, &summon, &reset, &hide])?;
    for (index, (id, name)) in pets.iter().enumerate() {
        let title = format!("{} · {}", index + 1, name.replace('&', "&&"));
        for (verb, caption) in [("show", "召唤"), ("hide", "收起")] {
            menu.append(&item(
                &format!("fairy-{verb}-{}", id.as_str()),
                &format!("{caption} {title}"),
            )?)?;
        }
    }
    menu.append(quiet)?;
    menu.append(&item("life-pause", "暂停桌面互动 30 分钟")?)?;
    menu.append(&item("life-resume", "恢复桌面互动")?)?;
    menu.append(&item("life-home", "结束互动并归位")?)?;
    menu.append(&quit)?;
    Ok(menu)
}

// Rebuild only menu contents. The check item's state and the single event
// handler on the existing tray survive renames, creation and reordering.
pub(super) fn refresh(app: &AppHandle, pets: &[(PetId, String)]) -> tauri::Result<()> {
    let (Some(tray), Some(quiet)) = (
        app.tray_by_id("fairy"),
        app.try_state::<CheckMenuItem<tauri::Wry>>(),
    ) else {
        return Ok(());
    };
    tray.set_menu(Some(menu(app, pets, &quiet)?))
}

pub(super) fn install(app: &AppHandle) -> tauri::Result<()> {
    let Some(icon) = app.default_window_icon() else {
        return Ok(());
    };
    let quiet = CheckMenuItem::with_id(app, "fairy-quiet", "本次勿扰", true, false, None::<&str>)?;
    let menu = menu(app, &app.state::<Profiles>().desktop_pets(), &quiet)?;
    TrayIconBuilder::with_id("fairy")
        .icon(icon.clone())
        .tooltip("AI Fairy · AI精灵")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if !is_left_click(&event) {
                return;
            }
            let app = tray.app_handle().clone();
            async_runtime::spawn(async move {
                let changes = app.state::<Mutex<()>>();
                let _guard = changes.lock().await;
                crate::follow::activate(&app);
            });
        })
        .on_menu_event(|app, event| {
            let app = app.clone();
            // WebView2 window creation must run outside the menu event handler.
            async_runtime::spawn(async move {
                let changes = app.state::<Mutex<()>>();
                let _guard = changes.lock().await;
                match event.id().as_ref() {
                    "fairy-open" => crate::follow::activate(&app),
                    action @ ("life-pause" | "life-resume" | "life-home") => {
                        super::life::tray(&app, action)
                    }
                    "fairy-quiet" => crate::follow::change_quiet(&app, None),
                    "fairy-summon" | "fairy-hide" => {
                        let visible = event.id().as_ref() == "fairy-summon";
                        let _ = show_all(&app, visible);
                    }
                    "fairy-reset" => {
                        let _ = recall(&app);
                    }
                    "fairy-quit" => super::quit(&app),
                    id => {
                        if let Some((key, visible)) = id
                            .strip_prefix("fairy-show-")
                            .map(|key| (key, true))
                            .or_else(|| id.strip_prefix("fairy-hide-").map(|key| (key, false)))
                        {
                            if super::apply_visibility(&app, key, visible).is_ok() {
                                crate::follow::manual(&app, key, visible);
                            }
                        }
                    }
                }
            });
        })
        .build(app)?;
    app.manage(quiet);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::is_left_click;
    use tauri::{
        tray::{MouseButton, MouseButtonState, TrayIconEvent, TrayIconId},
        PhysicalPosition, PhysicalSize, Rect,
    };

    fn click(button: MouseButton, button_state: MouseButtonState) -> TrayIconEvent {
        TrayIconEvent::Click {
            id: TrayIconId::new("fairy"),
            position: PhysicalPosition::new(0.0, 0.0),
            rect: Rect {
                position: PhysicalPosition::new(0, 0).into(),
                size: PhysicalSize::new(16, 16).into(),
            },
            button,
            button_state,
        }
    }

    #[test]
    fn left_click_up_opens_house_while_right_click_keeps_menu() {
        assert!(is_left_click(&click(
            MouseButton::Left,
            MouseButtonState::Up
        )));
        assert!(!is_left_click(&click(
            MouseButton::Left,
            MouseButtonState::Down
        )));
        assert!(!is_left_click(&click(
            MouseButton::Right,
            MouseButtonState::Up
        )));
    }
}
