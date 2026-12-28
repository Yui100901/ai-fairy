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

#[derive(Clone)]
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
                .map(|s| s.trim().to_owned())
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

    // A detached window can still have a "current" monitor. Windows returns
    // the nearest one even when no part of the window intersects it.
    fn intersects(&self, size: LogicalSize<f64>, point: PhysicalPosition<i32>) -> bool {
        let size = size.to_physical::<u32>(self.scale);
        let dx = i64::from(point.x) - i64::from(self.origin.x);
        let dy = i64::from(point.y) - i64::from(self.origin.y);
        dx < i64::from(self.size.width)
            && dx > -i64::from(size.width)
            && dy < i64::from(self.size.height)
            && dy > -i64::from(size.height)
    }

    // Scale only the offset within the display, never its virtual desktop origin.
    fn restore(&self, size: LogicalSize<f64>, saved: &Position) -> PhysicalPosition<i32> {
        let size = size.to_physical::<u32>(self.scale);
        let offset = |extent: u32, length: u32, saved: f64| {
            (saved * self.scale)
                .round()
                .clamp(0.0, f64::from(extent.saturating_sub(length))) as i32
        };
        PhysicalPosition::new(
            self.origin
                .x
                .saturating_add(offset(self.size.width, size.width, saved.x)),
            self.origin
                .y
                .saturating_add(offset(self.size.height, size.height, saved.y)),
        )
    }

    // Keep stable slots across simultaneous opens and independent recovery
    // timers. Shrink margins before stacking vertically on a narrow display.
    fn arrange(&self, sizes: &[LogicalSize<f64>], slot: usize) -> PhysicalPosition<i32> {
        let sizes: Vec<_> = sizes
            .iter()
            .map(|s| s.to_physical::<u32>(self.scale))
            .collect();
        let margin = (MARGIN * self.scale).round() as u32;
        let gap = (GAP * self.scale).round() as u32;
        let width: u32 = sizes.iter().map(|s| s.width).sum();
        let height: u32 = sizes.iter().map(|s| s.height).sum();
        let fit = |extent: u32, total: u32, before: u32, length: u32| {
            let free = extent - total;
            let count = sizes.len() as u32 - 1;
            let spacing = gap.min(free / count.max(1));
            let padding = margin.min(free - count * spacing);
            extent - padding - before - spacing * slot as u32 - length
        };
        let mut x = self.size.width.saturating_sub(sizes[slot].width + margin);
        let mut y = self.size.height.saturating_sub(sizes[slot].height + margin);
        if width <= self.size.width {
            let before = sizes[..slot].iter().map(|s| s.width).sum();
            x = fit(self.size.width, width, before, sizes[slot].width);
        } else if height <= self.size.height {
            let before = sizes[..slot].iter().map(|s| s.height).sum();
            y = fit(self.size.height, height, before, sizes[slot].height);
        } else if slot > 0 {
            // Neither row nor column fits. Leave opposite corners reachable.
            (x, y) = (0, 0);
        }
        PhysicalPosition::new(
            self.origin.x.saturating_add_unsigned(x),
            self.origin.y.saturating_add_unsigned(y),
        )
    }
}

// Resolve an entire recall against one snapshot, even if the main window
// moves between the two native set_position calls.
pub(super) struct Layout {
    areas: Vec<Area>,
    active: Area,
    sizes: Vec<LogicalSize<f64>>,
}

impl Layout {
    pub(super) fn capture(app: &AppHandle) -> Option<Self> {
        if compatibility_mode() {
            return None;
        }
        let areas: Vec<_> = app
            .available_monitors()
            .unwrap_or_default()
            .iter()
            .map(Area::from)
            .collect();
        let current = app
            .get_webview_window(MAIN)
            .and_then(|main| main.current_monitor().ok().flatten());
        let primary = app.primary_monitor().ok().flatten();
        let active = Self::active_area(
            &areas,
            current.as_ref().map(Area::from),
            primary.as_ref().map(Area::from),
        )?;
        Some(Self {
            areas,
            active,
            sizes: PETS.iter().map(|p| size(app, p)).collect(),
        })
    }

    fn active_area(areas: &[Area], current: Option<Area>, primary: Option<Area>) -> Option<Area> {
        if areas.is_empty() {
            return current.or(primary);
        }
        [current, primary]
            .into_iter()
            .flatten()
            .find_map(|a| {
                areas
                    .iter()
                    .find(|b| a.name == b.name && a.origin == b.origin)
            })
            .or_else(|| areas.first())
            .cloned()
    }

    pub(super) fn position(&self, slot: usize, saved: Option<&Position>) -> PhysicalPosition<i32> {
        if let Some(saved) = saved {
            let mut matches = self.areas.iter().filter(|a| a.name == saved.monitor);
            // Some platforms report only the model name. An ambiguous match
            // must not send a pet to an arbitrary sibling display.
            if let (Some(area), None) = (matches.next(), matches.next()) {
                return area.restore(self.sizes[slot], saved);
            }
        }
        self.active.arrange(&self.sizes, slot)
    }
}

fn recover(window: &WebviewWindow, slot: usize) {
    if let Some(layout) = Layout::capture(window.app_handle()) {
        let _ = window.set_position(layout.position(slot, None));
    }
}

pub(super) fn remember(window: &WebviewWindow, pet: &Pet) {
    if compatibility_mode() {
        return;
    }
    let (Ok(Some(monitor)), Ok(point)) = (window.current_monitor(), window.outer_position()) else {
        return;
    };
    let area = Area::from(&monitor);
    if !area.intersects(size(window.app_handle(), pet), point) {
        return;
    }
    let position = area.logical(point);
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
            // A delayed move must never undo a newer recall or hide.
            let gate = target.state::<tauri::async_runtime::Mutex<()>>();
            let _guard = gate.lock().await;
            if *activity.lock().unwrap() != Some(timestamp) || !target.is_visible().unwrap_or(false)
            {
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
                    let dimensions = size(target.app_handle(), pet);
                    if !area.intersects(dimensions, point) {
                        recover(&target, slot);
                    } else {
                        let clamped = area.restore(dimensions, &area.logical(point));
                        if clamped != point {
                            let _ = target.set_position(clamped);
                        } else if changed {
                            remember(&target, pet);
                        }
                    }
                }
                Ok(None) => recover(&target, slot),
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
            area.arrange(&[size, size], 0),
            PhysicalPosition::new(-300, 644)
        );
        assert_eq!(
            area.arrange(&[size, size], 1),
            PhysicalPosition::new(-582, 644)
        );
    }

    #[test]
    fn tiny_work_area_keeps_the_upper_left_corner_reachable() {
        let mut area = left_screen();
        area.size = PhysicalSize::new(180, 100);
        assert_eq!(area.arrange(&[dimensions(1.5)], 0), area.origin);
    }

    #[test]
    fn offset_roundtrips_and_scales_without_moving_the_monitor_origin() {
        let mut area = left_screen();
        let saved = area.logical(PhysicalPosition::new(-1770, 50));
        assert_eq!((saved.x, saved.y), (100.0, 100.0));
        area.scale = 1.0;
        assert_eq!(
            area.restore(dimensions(1.0), &saved),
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
            area.restore(dimensions(1.5), &saved),
            PhysicalPosition::new(-1920, 557)
        );
    }

    fn primary() -> Area {
        Area {
            origin: PhysicalPosition::new(0, 40),
            size: PhysicalSize::new(1440, 920),
            name: "primary".into(),
            scale: 1.25,
        }
    }

    #[test]
    fn a09_reopening_and_restarting_restore_the_same_relative_offsets() {
        let dir = tempfile::tempdir().unwrap();
        let profiles = Profiles::open(dir.path().into());
        let saved = left_screen().logical(PhysicalPosition::new(-1698, 122));
        profiles.save_position("codex", Some(saved)).unwrap();
        let mut moved = left_screen();
        moved.origin = PhysicalPosition::new(1440, -280);
        moved.scale = 1.25;
        let layout = Layout {
            areas: vec![primary(), moved],
            active: primary(),
            sizes: vec![dimensions(1.0); 2],
        };
        let expected = PhysicalPosition::new(1625, -95);
        assert_eq!(
            layout.position(0, profiles.position("codex").as_ref()),
            expected
        );
        drop(profiles);
        let reopened = Profiles::open(dir.path().into());
        assert_eq!(
            layout.position(0, reopened.position("codex").as_ref()),
            expected
        );
        assert_ne!(layout.position(0, None), expected);
        assert_eq!(reopened.position("antigravity"), None);
    }

    #[test]
    fn a09_removed_monitor_and_repeated_recalls_use_live_slots_without_drift() {
        let areas = vec![primary()];
        let active = Layout::active_area(&areas, Some(left_screen()), Some(primary())).unwrap();
        let layout = Layout {
            areas,
            active,
            sizes: vec![dimensions(1.5), dimensions(0.75)],
        };
        let detached = PhysicalPosition::new(-1650, 110);
        let stale = left_screen().logical(detached);
        let first = layout.position(0, None);
        let second = layout.position(1, None);
        assert!(second.x + 200 <= first.x);
        for (slot, recalled) in [first, second].into_iter().enumerate() {
            let size = layout.sizes[slot];
            assert!(!layout.active.intersects(size, detached));
            assert!(layout.active.intersects(size, recalled));
            assert_eq!(layout.position(slot, Some(&stale)), recalled);
            let saved = layout.active.logical(recalled);
            assert_eq!(layout.position(slot, Some(&saved)), recalled);
            assert_eq!(layout.position(slot, None), recalled);
        }
    }

    #[test]
    fn a09_current_work_area_wins_and_narrow_displays_stack_different_sizes() {
        let mut narrow = left_screen();
        narrow.size = PhysicalSize::new(412, 667);
        let areas = vec![primary(), narrow.clone()];
        let active = Layout::active_area(&areas, Some(narrow.clone()), Some(primary())).unwrap();
        let sizes = [dimensions(1.5), dimensions(0.75)];
        let lower = active.arrange(&sizes, 0);
        let upper = active.arrange(&sizes, 1);
        assert!(upper.y >= narrow.origin.y);
        assert!(upper.y + 239 <= lower.y);
        assert!(lower.y + 423 <= narrow.origin.y + 667);
        assert!(lower.x >= narrow.origin.x && lower.x + 396 <= narrow.origin.x + 412);
        assert!(upper.x >= narrow.origin.x && upper.x + 240 <= narrow.origin.x + 412);
    }

    #[test]
    fn a09_a_single_pixel_can_be_clamped_but_a_detached_window_needs_recovery() {
        let area = primary();
        let size = dimensions(1.0);
        let edge = PhysicalPosition::new(-219, 41);
        assert!(area.intersects(size, edge));
        assert_eq!(
            area.restore(size, &area.logical(edge)),
            PhysicalPosition::new(0, 41)
        );
        assert!(!area.intersects(size, PhysicalPosition::new(-220, 41)));
        assert!(!area.intersects(size, PhysicalPosition::new(1440, 41)));
        assert!(!area.intersects(size, PhysicalPosition::new(1, 960)));
    }
}
