use tauri::{
    async_runtime::Mutex, AppHandle, Emitter, Manager, PhysicalPosition, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
};

const MAIN: &str = "main";
const WIDTH: f64 = 176.0;
const HEIGHT: f64 = 200.0;
const MARGIN: f64 = 24.0;
const GAP: f64 = 12.0;

// Routing and native labels come from the same allowlist. Never accept a URL,
// native window label or filesystem path from a webview.
struct Pet {
    id: &'static str,
    label: &'static str,
    title: &'static str,
}

const PETS: &[Pet] = &[
    Pet {
        id: "codex",
        label: "pet-codex",
        title: "AI Fairy · 小白",
    },
    Pet {
        id: "antigravity",
        label: "pet-antigravity",
        title: "AI Fairy · 星星",
    },
];

fn resolve_pet(caller: &str, pet_id: &str, visible: bool) -> Result<(usize, &'static Pet), String> {
    let (slot, pet) = PETS
        .iter()
        .enumerate()
        .find(|(_, pet)| pet.id == pet_id)
        .ok_or("未知精灵")?;
    if caller != MAIN && (caller != pet.label || visible) {
        return Err("只能从主窗口打开精灵，或由精灵关闭自己".into());
    }
    Ok((slot, pet))
}

// Screen coordinates are physical and may be negative. Only scale the
// offsets inside this monitor, never the virtual desktop's origin.
fn initial_position(
    origin: PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    scale: f64,
    slot: usize,
) -> PhysicalPosition<i32> {
    let right = MARGIN + WIDTH + slot as f64 * (WIDTH + GAP);
    let bottom = MARGIN + HEIGHT;
    let offset =
        |extent: u32, inset: f64| (f64::from(extent) - inset * scale).max(0.0).round() as i32;
    PhysicalPosition::new(
        origin.x.saturating_add(offset(size.width, right)),
        origin.y.saturating_add(offset(size.height, bottom)),
    )
}

fn open_pet(app: &AppHandle, slot: usize, pet: &Pet) -> tauri::Result<()> {
    let monitor = app
        .get_webview_window(MAIN)
        .and_then(|main| main.current_monitor().ok().flatten());
    let url = WebviewUrl::App(format!("/?pet={}", pet.id).into());
    let window = WebviewWindowBuilder::new(app, pet.label, url)
        .title(pet.title)
        .inner_size(WIDTH, HEIGHT)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .accept_first_mouse(true)
        .focused(false)
        .focusable(false)
        .visible(false)
        .build()?;
    if let Some(monitor) = monitor {
        let area = monitor.work_area();
        let position = initial_position(area.position, area.size, monitor.scale_factor(), slot);
        // Wayland compositors can decline explicit positioning. Keep the
        // window usable at the compositor's location in that case.
        let _ = window.set_position(position);
    }
    if let Err(error) = window.show() {
        let _ = window.destroy();
        return Err(error);
    }
    Ok(())
}

fn notify_main(app: &AppHandle) {
    // A closed workbench has no listeners. Window changes remain committed.
    let _ = app.emit_to(MAIN, "pets-changed", ());
}

// WebView2 cannot create another WebView inside a synchronous IPC handler.
// Serialize open/close operations so rapid clicks cannot create duplicates.
#[tauri::command]
pub async fn set_pet_visible(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
    pet_id: String,
    visible: bool,
) -> Result<(), String> {
    let (slot, pet) = resolve_pet(window.label(), &pet_id, visible)?;
    let _guard = changes.lock().await;
    let app = window.app_handle();
    match (app.get_webview_window(pet.label), visible) {
        (None, true) => open_pet(app, slot, pet).map_err(|error| error.to_string())?,
        (Some(pet_window), false) => {
            // Release the WebView and its animation loop. Destruction also
            // covers native closes and notifies the workbench below.
            pet_window.destroy().map_err(|error| error.to_string())?;
            return Ok(());
        }
        _ => return Ok(()),
    }
    notify_main(app);
    Ok(())
}

#[tauri::command]
pub async fn list_visible_pets(
    window: WebviewWindow,
    changes: State<'_, Mutex<()>>,
) -> Result<Vec<&'static str>, String> {
    if window.label() != MAIN {
        return Err("仅主窗口可以查看所有精灵".into());
    }
    let _guard = changes.lock().await;
    Ok(PETS
        .iter()
        .filter_map(|pet| {
            let view = window.app_handle().get_webview_window(pet.label)?;
            view.is_visible().unwrap_or(false).then_some(pet.id)
        })
        .collect())
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if matches!(event, WindowEvent::Destroyed) {
        if window.label() == MAIN {
            // No tray in the prototype. Closing the workbench must also
            // close every floating window and terminate the app.
            window.app_handle().exit(0);
        } else if PETS.iter().any(|pet| pet.label == window.label()) {
            notify_main(window.app_handle());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::PhysicalSize;

    #[test]
    fn only_the_workbench_can_open_pets_and_a_pet_can_only_close_itself() {
        for pet in PETS {
            assert!(resolve_pet(MAIN, pet.id, true).is_ok());
            assert!(resolve_pet(MAIN, pet.id, false).is_ok());
            assert!(resolve_pet(pet.label, pet.id, false).is_ok());
            assert!(resolve_pet(pet.label, pet.id, true).is_err());
        }
        assert!(resolve_pet("pet-codex", "antigravity", false).is_err());
        assert!(resolve_pet(MAIN, "main", false).is_err());
        assert!(resolve_pet(MAIN, "codex&pet=antigravity", true).is_err());
    }

    #[test]
    fn pets_start_separated_on_a_scaled_monitor_left_of_primary() {
        let origin = PhysicalPosition::new(-1920, -100);
        let size = PhysicalSize::new(1920, 1080);
        let first = initial_position(origin, size, 1.5, 0);
        let second = initial_position(origin, size, 1.5, 1);
        assert_eq!(first, PhysicalPosition::new(-300, 644));
        assert_eq!(second, PhysicalPosition::new(-582, 644));
    }

    #[test]
    fn tiny_work_area_keeps_the_upper_left_corner_reachable() {
        let origin = PhysicalPosition::new(25, 42);
        let size = PhysicalSize::new(180, 180);
        assert_eq!(initial_position(origin, size, 2.0, 1), origin);
    }
}
