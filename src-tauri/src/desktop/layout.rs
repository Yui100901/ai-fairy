use super::{compatibility_mode, Pet, MAIN, PETS};
use crate::core::{Position, Profiles};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow,
    WindowEvent,
};

const MARGIN: f64 = 24.0;
const GAP: f64 = 12.0;

fn dimensions(scale: f64) -> LogicalSize<f64> {
    LogicalSize::new(
        (176.0 * scale).round().max(160.0),
        (164.0 * scale).round() + 36.0,
    )
}

pub(super) fn size(app: &AppHandle, pet: &Pet) -> LogicalSize<f64> {
    dimensions(app.state::<Profiles>().scale(pet.id))
}

struct Area {
    name: String,
    origin: PhysicalPosition<i32>,
    size: PhysicalSize<u32>,
    scale: f64,
}

impl From<&Monitor> for Area {
    fn from(monitor: &Monitor) -> Self {
        let area = monitor.work_area();
        Self {
            name: monitor
                .name()
                .cloned()
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "default".into()),
            origin: area.position,
            size: area.size,
            scale: monitor.scale_factor(),
        }
    }
}

impl Area {
    fn logical(&self, point: PhysicalPosition<i32>) -> Position {
        Position {
            monitor: self.name.clone(),
            x: (f64::from(point.x) - f64::from(self.origin.x)) / self.scale,
            y: (f64::from(point.y) - f64::from(self.origin.y)) / self.scale,
        }
    }

    // Scale only the offset within the display, never its virtual desktop origin.
    fn place(
        &self,
        size: LogicalSize<f64>,
        gap: f64,
        saved: Option<&Position>,
    ) -> PhysicalPosition<i32> {
        let offset = |extent: u32, length: f64, extra: f64, saved: Option<f64>| {
            let limit = (f64::from(extent) - length * self.scale).max(0.0);
            let proposed = saved.map_or(limit - (MARGIN + extra) * self.scale, |v| v * self.scale);
            proposed.clamp(0.0, limit).round() as i32
        };
        PhysicalPosition::new(
            self.origin.x.saturating_add(offset(
                self.size.width,
                size.width,
                gap,
                saved.map(|p| p.x),
            )),
            self.origin.y.saturating_add(offset(
                self.size.height,
                size.height,
                0.0,
                saved.map(|p| p.y),
            )),
        )
    }
}

fn main_display(app: &AppHandle) -> Option<Monitor> {
    app.get_webview_window(MAIN)
        .and_then(|main| main.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
}

pub(super) fn place(window: &WebviewWindow, slot: usize, restore: bool) -> tauri::Result<()> {
    if compatibility_mode() {
        return Ok(());
    }
    let app = window.app_handle();
    let pet = &PETS[slot];
    if let Some(saved) = restore
        .then(|| app.state::<Profiles>().position(pet.id))
        .flatten()
    {
        let monitor = window
            .available_monitors()?
            .iter()
            .map(Area::from)
            .find(|area| area.name == saved.monitor);
        if let Some(area) = monitor {
            return window.set_position(area.place(size(app, pet), 0.0, Some(&saved)));
        }
    }
    if let Some(display) = main_display(app) {
        let gap = PETS[..slot]
            .iter()
            .map(|other| size(app, other).width + GAP)
            .sum();
        window.set_position(Area::from(&display).place(size(app, pet), gap, None))?;
    }
    Ok(())
}

pub(super) fn remember(window: &WebviewWindow, pet: &Pet) {
    if compatibility_mode() {
        return;
    }
    let (Ok(Some(monitor)), Ok(point)) = (window.current_monitor(), window.outer_position()) else {
        return;
    };
    let position = Area::from(&monitor).logical(point);
    let profiles = window.state::<Profiles>();
    if profiles.position(pet.id).as_ref() != Some(&position) {
        let _ = profiles.save_position(pet.id, Some(position));
    }
}

// A single timer for each open desktop pet. Never write once per drag event.
// On display changes the compositor may leave an orphaned window off screen.
pub(super) fn watch(window: &WebviewWindow, slot: usize) {
    if compatibility_mode() {
        return;
    }
    let activity = Arc::new(Mutex::new(Some(Instant::now())));
    let listener = activity.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_)
        | WindowEvent::ScaleFactorChanged { .. }
        | WindowEvent::Resized(_) => *listener.lock().unwrap() = Some(Instant::now()),
        WindowEvent::Destroyed => *listener.lock().unwrap() = None,
        _ => {}
    });
    let target = window.clone();
    tauri::async_runtime::spawn(async move {
        let mut last_saved = None;
        let mut last_check = Instant::now();
        loop {
            tokio::time::sleep(Duration::from_millis(450)).await;
            let Some(timestamp) = *activity.lock().unwrap() else {
                break;
            };
            if timestamp.elapsed() < Duration::from_millis(350) {
                continue;
            }
            let changed = Some(timestamp) != last_saved;
            if !changed && last_check.elapsed() < Duration::from_secs(4) {
                continue;
            }
            last_check = Instant::now();
            let Ok(point) = target.outer_position() else {
                continue;
            };
            let pet = &PETS[slot];
            match target.current_monitor() {
                Ok(Some(monitor)) => {
                    let area = Area::from(&monitor);
                    let clamped = area.place(
                        size(target.app_handle(), pet),
                        0.0,
                        Some(&area.logical(point)),
                    );
                    if clamped != point {
                        let _ = target.set_position(clamped);
                    } else if changed {
                        remember(&target, pet);
                    }
                }
                Ok(None) => {
                    let _ = place(&target, slot, false);
                }
                Err(_) => {}
            }
            last_saved = Some(timestamp);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn left_screen() -> Area {
        Area {
            origin: PhysicalPosition::new(-1920, -100),
            size: PhysicalSize::new(1920, 1080),
            name: "left".into(),
            scale: 1.5,
        }
    }

    #[test]
    fn pets_start_separated_on_a_scaled_monitor_left_of_primary() {
        let area = left_screen();
        let size = dimensions(1.0);
        assert_eq!(
            area.place(size, 0.0, None),
            PhysicalPosition::new(-300, 644)
        );
        assert_eq!(
            area.place(size, size.width + GAP, None),
            PhysicalPosition::new(-582, 644)
        );
    }

    #[test]
    fn tiny_work_area_keeps_the_upper_left_corner_reachable() {
        let mut area = left_screen();
        area.size = PhysicalSize::new(180, 100);
        assert_eq!(area.place(dimensions(1.5), 0.0, None), area.origin);
    }

    #[test]
    fn offset_roundtrips_and_scales_without_moving_the_monitor_origin() {
        let mut area = left_screen();
        let saved = area.logical(PhysicalPosition::new(-1770, 50));
        assert_eq!((saved.x, saved.y), (100.0, 100.0));
        area.scale = 1.0;
        assert_eq!(
            area.place(dimensions(1.0), 0.0, Some(&saved)),
            PhysicalPosition::new(-1820, 0)
        );
    }

    #[test]
    fn clamps_stale_offsets_and_keeps_the_badge_reachable() {
        let area = left_screen();
        let saved = Position {
            x: -200.0,
            y: 3000.0,
            monitor: area.name.clone(),
        };
        assert_eq!(dimensions(0.75), LogicalSize::new(160.0, 159.0));
        assert_eq!(dimensions(1.5), LogicalSize::new(264.0, 282.0));
        assert_eq!(
            area.place(dimensions(1.5), 0.0, Some(&saved)),
            PhysicalPosition::new(-1920, 557)
        );
    }
}
