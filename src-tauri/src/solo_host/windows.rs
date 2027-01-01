use super::*;
use platform::Platform;
use std::{path::PathBuf, time::Duration};
use surface::{grid_size, Area};
use tauri::{PhysicalPosition, WebviewUrl, WebviewWindowBuilder};

fn directory(host: &Host) -> Result<PathBuf> {
    host.session()
        .instance
        .webview_dir()
        .map_err(|_| session::STORAGE)
}

fn show_panel(app: &AppHandle) -> Result {
    let panel = match app.get_webview_window(PANEL) {
        Some(w) => w,
        None => {
            let host = app.state::<Host>();
            let location = directory(&host)?;
            let panel = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::default())
                .data_directory(location.clone())
                .on_navigation(session::local)
                .title(format!("{} · 本只设置", host.manifest.pet.name))
                .inner_size(488., 640.)
                .min_inner_size(308., 320.)
                .center()
                .build()
                .map_err(|_| WINDOW_ERROR)?;
            #[cfg(windows)]
            browser::verify(&panel, location)?;
            panel
        }
    };
    let _ = panel.unminimize();
    panel
        .show()
        .and_then(|_| panel.set_focus())
        .map_err(|_| WINDOW_ERROR)
}

fn screens(app: &AppHandle) -> Vec<Area> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(Area::from)
        .filter(Area::usable)
        .collect()
}

fn primary_area(app: &AppHandle) -> Option<Area> {
    app.primary_monitor()
        .ok()
        .flatten()
        .as_ref()
        .map(Area::from)
        .filter(Area::usable)
}

// A compositor may report a primary monitor but still own all positioning.
// Never send an absolute move in that case, even to regroup temporary copies.
fn center_group(
    can_position: bool,
    scales: &[f64],
    primary: impl FnOnce() -> Option<Area>,
    place_at: impl FnOnce(tauri::Position) -> Result,
) -> Result {
    if can_position && scales.len() > 1 {
        if let Some(area) = primary() {
            let point = area.center(grid_size(scales, Some(&area)));
            place_at(area.native(point))?;
        }
    }
    Ok(())
}

fn place(view: &WebviewWindow, saved: Option<[i32; 2]>) -> Result {
    let app = view.app_handle();
    let scales = app.state::<Host>().session().scales();
    if !platform::compatible(app, MAIN)
        && (scales.len() > 1 || app.state::<members::Positions>().original(MAIN).is_some())
    {
        return members::update(view, MAIN, &scales, None)
            .map(|_| ())
            .map_err(|_| WINDOW_ERROR);
    }
    let areas = screens(app);
    let point = saved
        .filter(|_| app.state::<Platform>().can_position)
        .map(|[x, y]| PhysicalPosition::new(x, y));
    let primary = primary_area(app);
    let keep = point.and_then(|p| {
        areas
            .iter()
            .find(|a| a.intersects(grid_size(&scales, Some(a)), p))
    });
    let area = keep.or(primary.as_ref()).or(areas.first());
    let size = grid_size(&scales, area);
    surface::resize(view, size).map_err(|_| WINDOW_ERROR)?;
    if !app.state::<Platform>().can_position {
        return Ok(());
    }
    if let Some(area) = area {
        let mut target = point
            .filter(|_| keep.is_some())
            .unwrap_or_else(|| area.center(size));
        let span = size.to_physical::<u32>(area.scale);
        let clamp = |coord: i32, origin: i32, width: u32, extent: u32| {
            coord.clamp(
                origin,
                origin.saturating_add_unsigned(width.saturating_sub(extent)),
            )
        };
        target.x = clamp(target.x, area.origin.x, area.size.width, span.width);
        target.y = clamp(target.y, area.origin.y, area.size.height, span.height);
        view.set_position(area.native(target))
            .map_err(|_| WINDOW_ERROR)?;
    }
    Ok(())
}

fn position(view: &WebviewWindow) -> Option<[i32; 2]> {
    // A Wayland compositor owns absolute placement. Ignore any synthetic
    // origin and keep the last restorable X11 position.
    if !view.state::<Platform>().can_position {
        return None;
    }
    view.state::<members::Positions>()
        .original(MAIN)
        .map(|(_, p)| p)
        .or_else(|| view.outer_position().ok())
        .map(|p| [p.x, p.y])
}

fn apply(app: &AppHandle, view: &WebviewWindow, restore: bool) -> Result {
    let host = app.state::<Host>();
    let prefs = host.session().prefs();
    place(
        view,
        if restore {
            prefs.position
        } else {
            position(view)
        },
    )?;
    if !platform::compatible(app, MAIN) {
        view.set_always_on_top(prefs.topmost)
            .map_err(|_| WINDOW_ERROR)?;
        #[cfg(not(target_os = "linux"))]
        input::through(view, prefs.through).map_err(|_| WINDOW_ERROR)?;
    }
    Ok(())
}

pub(super) fn change(app: &AppHandle, change: Change) -> Result {
    let host = app.state::<Host>();
    let restore = matches!(change, Change::Restore(_));
    {
        let mut session = host.session();
        session.change(change)?;
        session.drag.interact(false);
    }
    let view = app.get_webview_window(MAIN).ok_or(WINDOW_ERROR)?;
    if restore {
        edge::reset(&view);
        app.state::<members::Positions>().retain(|_| false);
    }
    let result = apply(app, &view, restore);
    notify(app);
    result
}

pub(super) fn action(app: &AppHandle, action: Action) -> Result {
    perform(app, action, true)?;
    if matches!(action, Action::Show | Action::Recall | Action::Hide) {
        super::links::manual(app, action != Action::Hide);
    }
    Ok(())
}

fn perform(app: &AppHandle, action: Action, manual: bool) -> Result {
    let host = app.state::<Host>();
    let view = app.get_webview_window(MAIN).ok_or(WINDOW_ERROR)?;
    if action != Action::Settings {
        host.session().drag.interact(false);
    }
    match action {
        Action::Settings => return show_panel(app),
        Action::Show | Action::Recall => {
            if action == Action::Recall {
                edge::reset(&view);
                app.state::<members::Positions>().truncate(MAIN, 0);
                let scales = host.session().scales();
                center_group(
                    app.state::<Platform>().can_position,
                    &scales,
                    || primary_area(app),
                    |point| view.set_position(point).map_err(|_| WINDOW_ERROR),
                )?;
                place(&view, None)?;
                // Recall also clears a saved preference masked by compatibility mode.
                if host.session().instance.preferences().through {
                    change(app, Change::Through(false))?;
                }
            } else {
                place(&view, position(&view))?;
            }
            let _ = view.unminimize();
            view.show().map_err(|_| WINDOW_ERROR)?;
            if manual {
                let _ = view.set_focus();
            }
            host.session().shown = true;
        }
        Action::Hide => {
            // The last visible recovery surface must exist before hiding.
            if !host.session().tray {
                show_panel(app)?;
            }
            view.hide().map_err(|_| WINDOW_ERROR)?;
            host.session().shown = false;
        }
        Action::Quit => {
            host.closing.store(true, Ordering::Release);
            app.exit(0);
        }
    }
    notify(app);
    Ok(())
}

pub(super) fn launch(app: &AppHandle) -> Result {
    let host = app.state::<Host>();
    let platform = app.state::<Platform>();
    let location = directory(&host)?;
    let build = |compat: bool| {
        let size = grid_size(&host.session().scales(), None);
        let tray = host.session().tray;
        surface::floating(
            app,
            MAIN,
            WebviewUrl::default(),
            &host.manifest.program,
            size,
            compat,
        )
        .skip_taskbar(tray && !compat)
        .focusable(true)
        .data_directory(location.clone())
        .on_navigation(session::local)
        .build()
        .map_err(|_| WINDOW_ERROR)
    };
    let compatible = platform::compatible(app, MAIN);
    let view = match build(compatible) {
        Ok(view) => view,
        Err(_) if !compatible => {
            platform.fallback(MAIN);
            build(true)?
        }
        Err(reason) => return Err(reason),
    };
    #[cfg(windows)]
    browser::verify(&view, location)?;
    host.session().compatible = platform::compatible(app, MAIN);
    #[cfg(not(target_os = "linux"))]
    if !host.session().compatible {
        input::watch(&view, |w| {
            !w.state::<Host>().closing.load(Ordering::Acquire)
        });
    }
    apply(app, &view, true)?;
    #[cfg(target_os = "linux")]
    input::shape(&view, true).map_err(|_| WINDOW_ERROR)?;
    view.show().map_err(|_| WINDOW_ERROR)?;
    watch(view);
    Ok(())
}

fn watch(view: WebviewWindow) {
    tauri::async_runtime::spawn(async move {
        let app = view.app_handle();
        let host = app.state::<Host>();
        let mut last = position(&view);
        let mut areas = screens(app);
        let mut sample = 0;
        while !host.closing.load(Ordering::Acquire) {
            tokio::time::sleep(Duration::from_millis(400)).await;
            if host.closing.load(Ordering::Acquire) {
                break;
            }
            let _guard = host.changes.lock().await;
            if host.session().instance.take_activation() {
                let _ = action(app, Action::Show);
            }
            super::links::tick(app, |app, visible| {
                let action = if visible { Action::Show } else { Action::Hide };
                perform(app, action, false).is_ok()
            })
            .await;
            if !app.state::<Platform>().can_position || !host.session().shown {
                continue;
            }
            let now = position(&view);
            if last == now {
                if let Some(p) = now {
                    host.session().moved(p);
                }
            }
            last = now;
            sample += 1;
            if sample == 8 {
                let detected = screens(app);
                if !detected.is_empty() && areas != detected {
                    areas = detected;
                    let _ = place(&view, now);
                }
                sample = 0;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recalling_copies_skips_unsupported_moves_before_restoring_the_window() {
        for count in 1..=3 {
            for can_position in [false, true] {
                for has_primary in [false, true] {
                    let mut moved = false;
                    center_group(
                        can_position,
                        &vec![1.; count],
                        || {
                            has_primary.then_some(Area {
                                name: "primary".into(),
                                origin: PhysicalPosition::new(-800, 0),
                                size: tauri::PhysicalSize::new(800, 600),
                                scale: 1.,
                            })
                        },
                        |_| {
                            moved = true;
                            can_position.then_some(()).ok_or(WINDOW_ERROR)
                        },
                    )
                    .unwrap();
                    assert_eq!(moved, can_position && has_primary && count > 1);
                }
            }
        }
    }
}
