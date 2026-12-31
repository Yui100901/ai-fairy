use super::{members::Positions, Pet, Platform, Registry, MAIN};
use crate::core::{Position, Profiles};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, WebviewWindow, WindowEvent};

#[cfg(test)]
use super::surface::{dimensions, MAX_HEIGHT, MAX_WIDTH};
use super::surface::{grid_size, Area, MARGIN};
#[cfg(test)]
use tauri::PhysicalSize;
const GAP: f64 = 12.0;

pub(super) fn size(app: &AppHandle, pet: &Pet) -> LogicalSize<f64> {
    let profiles = app.state::<Profiles>();
    let scales = profiles.group_scales(pet.id.as_str());
    // Before first show the OS may report a temporary creation monitor.
    // Use the saved destination until the window has actually been placed.
    let current = app
        .get_webview_window(&pet.label)
        .filter(|w| w.is_visible().unwrap_or(false))
        .and_then(|w| w.current_monitor().ok().flatten());
    let saved = || {
        let name = profiles.position(pet.id.as_str())?.monitor;
        areas(app).into_iter().find(|area| area.name == name)
    };
    let area = current
        .as_ref()
        .map(Area::from)
        .filter(Area::usable)
        .or_else(saved)
        .or_else(|| {
            app.get_webview_window(MAIN)?
                .current_monitor()
                .ok()
                .flatten()
                .as_ref()
                .map(Area::from)
                .filter(Area::usable)
        })
        .or_else(|| {
            app.primary_monitor()
                .ok()
                .flatten()
                .as_ref()
                .map(Area::from)
        })
        .filter(Area::usable);
    grid_size(&scales, area.as_ref())
}

impl Area {
    fn live(self, areas: &[Self]) -> Option<Self> {
        if areas.is_empty() {
            return self.usable().then_some(self);
        }
        areas
            .iter()
            .find(|a| a.name == self.name && a.origin == self.origin)
            .cloned()
    }

    fn logical(&self, point: PhysicalPosition<i32>) -> Position {
        Position {
            monitor: self.name.clone(),
            x: (f64::from(point.x) - f64::from(self.origin.x)) / self.scale,
            y: (f64::from(point.y) - f64::from(self.origin.y)) / self.scale,
        }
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
        } else {
            // Use three corners when a single row and a single column both
            // overflow. Put the smallest in the shared row/column, so mixed
            // scales don't cause an avoidable collision.
            let right = self.size.width.saturating_sub(sizes[slot].width);
            let bottom = self.size.height.saturating_sub(sizes[slot].height);
            let room = sizes
                .iter()
                .all(|s| s.width < self.size.width && s.height < self.size.height);
            // If a larger set fits a grid, use rows before resorting to
            // overlap. Every position stays within the current work area.
            let tile_width = sizes.iter().map(|s| s.width).max().unwrap_or(1).max(1);
            let tile_height = sizes.iter().map(|s| s.height).max().unwrap_or(1).max(1);
            let cols = (self.size.width / tile_width).max(1);
            let rows = self.size.height / tile_height;
            if sizes.len() > 3 && cols.saturating_mul(rows) >= sizes.len() as u32 {
                x = right.saturating_sub((slot as u32 % cols) * tile_width);
                y = bottom.saturating_sub((slot as u32 / cols) * tile_height);
            } else if sizes.len() == 3 && room {
                let corner = (0..3)
                    .rev()
                    .min_by_key(|&i| sizes[i].width + sizes[i].height)
                    .unwrap();
                (x, y) = if slot == corner {
                    (right, 0)
                } else if slot == usize::from(corner == 0) {
                    (right, bottom)
                } else {
                    (0, 0)
                };
            } else {
                // On very small screens stagger along the remaining axis.
                let last = (sizes.len() as u32 - 1).max(1);
                let index = last - slot as u32;
                (x, y) = (right / last * index, bottom / last * index);
            }
        }
        PhysicalPosition::new(
            self.origin.x.saturating_add_unsigned(x),
            self.origin.y.saturating_add_unsigned(y),
        )
    }
}

fn areas(app: &AppHandle) -> Vec<Area> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(Area::from)
        .filter(Area::usable)
        .collect()
}

fn live_area(window: &WebviewWindow) -> tauri::Result<Option<Area>> {
    Ok(window
        .current_monitor()?
        .as_ref()
        .map(Area::from)
        .and_then(|a| a.live(&areas(window.app_handle()))))
}

fn outer_size(window: &WebviewWindow) -> Option<LogicalSize<f64>> {
    let scale = window.scale_factor().ok()?;
    if !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let size = window.outer_size().ok()?;
    (size.width > 0 && size.height > 0).then(|| size.to_logical(scale))
}

// Resolve an entire recall against one snapshot, even if the main window
// moves between the two native set_position calls.
pub(super) struct Layout {
    areas: Vec<Area>,
    active: Area,
    sizes: Vec<LogicalSize<f64>>,
    visible: Vec<usize>,
}

impl Layout {
    pub(super) fn capture(app: &AppHandle, pets: &[Pet]) -> Option<Self> {
        if !app.state::<Platform>().can_position {
            return None;
        }
        let areas = areas(app);
        let current = app
            .get_webview_window(MAIN)
            .and_then(|main| main.current_monitor().ok().flatten());
        let primary = app.primary_monitor().ok().flatten();
        let active = Self::active_area(
            &areas,
            current.as_ref().map(Area::from),
            primary.as_ref().map(Area::from),
        )?;
        let mut visible = Vec::new();
        let mut sizes = Vec::with_capacity(pets.len());
        for (slot, pet) in pets.iter().enumerate() {
            let mut dimensions = size(app, pet);
            if let Some(window) = app.get_webview_window(&pet.label) {
                if window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
                    visible.push(slot);
                    // A compatibility window also needs room for its title bar.
                    if let Some(outer) = outer_size(&window) {
                        dimensions = outer;
                    }
                }
            }
            sizes.push(dimensions);
        }
        Some(Self {
            areas,
            active,
            sizes,
            visible,
        })
    }

    fn active_area(areas: &[Area], current: Option<Area>, primary: Option<Area>) -> Option<Area> {
        current
            .and_then(|a| a.live(areas))
            .or_else(|| primary.and_then(|a| a.live(areas)))
            .or_else(|| areas.first().cloned())
    }

    fn placement(&self, slot: usize, saved: Option<&Position>) -> (&Area, PhysicalPosition<i32>) {
        if let Some(saved) = saved {
            let mut matches = self.areas.iter().filter(|a| a.name == saved.monitor);
            // Some platforms report only the model name. An ambiguous match
            // must not send a pet to an arbitrary sibling display.
            if let (Some(area), None) = (matches.next(), matches.next()) {
                return (area, area.restore(self.sizes[slot], saved));
            }
        }
        // Use only the occupied slots in the captured layout. A window being opened
        // has not yet been shown. Append it, even if its ID sorts first, so
        // it does not take the only visible pet's position.
        let mut sizes: Vec<_> = self.visible.iter().map(|&i| self.sizes[i]).collect();
        let index = self
            .visible
            .iter()
            .position(|&i| i == slot)
            .unwrap_or_else(|| {
                sizes.push(self.sizes[slot]);
                sizes.len() - 1
            });
        (&self.active, self.active.arrange(&sizes, index))
    }

    pub(super) fn destination(&self, slot: usize, saved: Option<&Position>) -> tauri::Position {
        let (area, point) = self.placement(slot, saved);
        area.native(point)
    }

    #[cfg(test)]
    fn position(&self, slot: usize, saved: Option<&Position>) -> PhysicalPosition<i32> {
        self.placement(slot, saved).1
    }
}

// The workbench may be the only way to exit on a trayless desktop. Reuse
// the regular presence tick and restore it only when the display topology
// changes, never while a compositor owns positioning or the window is hidden.
#[derive(Default)]
pub(crate) struct DisplayWatch(Vec<Area>);

impl DisplayWatch {
    fn changed(&mut self, current: Vec<Area>) -> bool {
        if current.is_empty()
            || (self.0.len() == current.len() && current.iter().all(|area| self.0.contains(area)))
        {
            return false;
        }
        self.0 = current;
        true
    }

    pub(crate) fn reconcile(&mut self, app: &AppHandle) {
        if !app.state::<Platform>().can_position {
            return;
        }
        let Some(main) = app.get_webview_window(MAIN) else {
            return;
        };
        if main.is_visible().unwrap_or(false)
            && !main.is_minimized().unwrap_or(true)
            && !main.is_maximized().unwrap_or(true)
            && !main.is_fullscreen().unwrap_or(true)
            && self.changed(areas(app))
        {
            restore_main(&main);
        }
    }
}

// A second launch, tray click or Dock reopen must also recover a detached
// workbench. Never fight a compositor that owns positioning or fullscreen.
pub(crate) fn restore_main(window: &WebviewWindow) {
    if !window
        .try_state::<Platform>()
        .is_some_and(|p| p.can_position)
        || window.is_fullscreen().unwrap_or(false)
        || window.is_maximized().unwrap_or(false)
    {
        return;
    }
    let (Some(size), Ok(point)) = (outer_size(window), window.outer_position()) else {
        return;
    };
    if let Ok(Some(area)) = live_area(window) {
        if area.intersects(size, point) {
            let clamped = area.restore(size, &area.logical(point));
            if clamped != point {
                let _ = window.set_position(area.native(clamped));
            }
            return;
        }
    }
    if let Some(layout) = Layout::capture(window.app_handle(), &[]) {
        let area = layout.active;
        let _ = window.set_position(area.native(area.center(size)));
    }
}

// The index is ephemeral and belongs to this one immutable snapshot. The
// deferred watcher keeps the exact registry entry, never this index.
pub(super) fn place(window: &WebviewWindow, pet: &Pet, saved: Option<&Position>) {
    let pets = window.state::<Registry>().all();
    let Some(slot) = pets.iter().position(|entry| entry == pet) else {
        return;
    };
    if let Some(mut layout) = Layout::capture(window.app_handle(), &pets) {
        // A saved origin belongs to the original. Clamping it to a new
        // group's grid first would move a pet parked near the right edge.
        if let Some(position) = saved {
            let scales = window.state::<Profiles>().group_scales(pet.id.as_str());
            if scales.len() > 1 && !super::platform::compatible(window.app_handle(), window.label())
            {
                let area = layout.areas.iter().find(|a| a.name == position.monitor);
                layout.sizes[slot] = grid_size(&scales[..1], area);
            }
        }
        let _ = window.set_position(layout.destination(slot, saved));
    }
}

// No coordinates, profile, window or filesystem details in diagnostics.
// Limit each reason independently so an animation cannot hide a write failure.
#[derive(Clone, Copy)]
enum PositionNotice {
    Temporary,
    Readback,
    Write,
}

impl PositionNotice {
    fn report(self) {
        static LAST: Mutex<[Option<Instant>; 3]> = Mutex::new([None; 3]);
        let Ok(mut last) = LAST.lock() else { return };
        let slot = &mut last[self as usize];
        if slot.is_some_and(|at| at.elapsed() < Duration::from_secs(60)) {
            return;
        }
        *slot = Some(Instant::now());
        drop(last);
        let message = match self {
            Self::Temporary => "临时运动位置，跳过保存",
            Self::Readback => "配置回读不一致，未保存位置",
            Self::Write => "位置写入失败，保留上次已保存的位置",
        };
        eprintln!("桌面定位 · {message}");
    }
}

pub(super) fn remember(window: &WebviewWindow, pet: &Pet) {
    if !window.state::<Platform>().can_position {
        return;
    }
    let position =
        if let Some((area, point)) = window.state::<Positions>().original(pet.id.as_str()) {
            area.logical(point)
        } else {
            let (Ok(Some(area)), Ok(point)) = (live_area(window), window.outer_position()) else {
                return;
            };
            let dimensions = outer_size(window).unwrap_or_else(|| size(window.app_handle(), pet));
            if !area.intersects(dimensions, point) {
                return;
            }
            let placement = area.logical(point);
            let inside = area.restore(dimensions, &placement) == point;
            if !super::motion::may_save(window, point, inside) {
                PositionNotice::Temporary.report();
                return;
            }
            placement
        };
    let profiles = window.state::<Profiles>();
    if profiles.position(pet.id.as_str()).as_ref() == Some(&position) {
        return;
    }
    if let Err(reason) = profiles.save_position(pet.id.as_str(), Some(position)) {
        match reason.as_str() {
            crate::core::READBACK_ERROR => PositionNotice::Readback,
            _ => PositionNotice::Write,
        }
        .report();
    }
}

// A single timer for each open desktop pet. Never write once per drag event.
// On display changes the compositor may leave an orphaned window off screen.
pub(super) fn watch(window: &WebviewWindow, owner: Pet) {
    if !window.state::<Platform>().can_position {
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
            if target.state::<Registry>().owner(target.label()) != Some(owner.id) {
                break;
            }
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
            if target.state::<Registry>().owner(target.label()) != Some(owner.id) {
                break;
            }
            if *activity.lock().unwrap() != Some(timestamp) || !target.is_visible().unwrap_or(false)
            {
                continue;
            }
            // Don't clamp a stationary pointer mid-drag. Keep the timestamp
            // pending for normal placement checks once control is released.
            if super::motion::controlled(&target) {
                continue;
            }
            last_check = Instant::now();
            let Ok(point) = target.outer_position() else {
                continue;
            };
            let pet = &owner;
            // A spread group may span multiple displays. Clamping its
            // bounding rectangle would pull ungrabbed members along.
            if target
                .state::<Positions>()
                .original(pet.id.as_str())
                .is_some()
            {
                remember(&target, pet);
                last_saved = Some(timestamp);
                continue;
            }
            match live_area(&target) {
                Ok(Some(area)) => {
                    // Refit singles and groups on a smaller display and
                    // restore the requested size when space opens up again.
                    let scales = target.state::<Profiles>().group_scales(pet.id.as_str());
                    if !scales.is_empty() {
                        let desired = grid_size(&scales, Some(&area));
                        let expected = desired.to_physical::<u32>(area.scale);
                        if target.inner_size().is_ok_and(|actual| {
                            actual.width.abs_diff(expected.width) > 1
                                || actual.height.abs_diff(expected.height) > 1
                        }) {
                            let _ = target.set_size(desired);
                        }
                    }
                    let dimensions =
                        outer_size(&target).unwrap_or_else(|| size(target.app_handle(), pet));
                    if !area.intersects(dimensions, point) {
                        place(&target, pet, None);
                    } else {
                        let clamped = area.restore(dimensions, &area.logical(point));
                        if clamped != point {
                            if !super::motion::clamp_release(&target, point, clamped) {
                                let _ = target.set_position(area.native(clamped));
                            }
                        } else if changed {
                            remember(&target, pet);
                        }
                    }
                }
                Ok(None) => place(&target, pet, None),
                Err(_) => {}
            }
            last_saved = Some(timestamp);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_size_tracks_the_work_area_without_losing_the_requested_scale() {
        let mut area = left_screen();
        area.scale = 1.;
        let scales = [5.];
        let full = LogicalSize::new(880., 856.);
        assert_eq!(grid_size(&[0.5], Some(&area)), LogicalSize::new(160., 118.));
        assert_eq!(grid_size(&scales, None), full);
        assert_eq!(grid_size(&scales, Some(&area)), full);

        area.scale = 1.5;
        let compact = grid_size(&scales, Some(&area));
        assert_eq!(compact, LogicalSize::new(683., 672.));
        let saved = area.logical(PhysicalPosition::new(-2, 950));
        let point = area.restore(compact, &saved);
        let pixels = compact.to_physical::<u32>(area.scale);
        assert!(point.x + pixels.width as i32 <= 0);
        assert!(point.y + pixels.height as i32 <= 980);

        area.size = PhysicalSize::new(600, 1080);
        assert_eq!(grid_size(&scales, Some(&area)), dimensions(2.));
        area.size = PhysicalSize::new(2880, 1620);
        assert_eq!(grid_size(&scales, Some(&area)), full);
    }

    #[test]
    fn group_size_uses_the_full_range_and_stays_inside_hit_map_bounds() {
        let small = grid_size(&[0.5, 0.5], None);
        assert_eq!(small, LogicalSize::new(180., 126.));
        let mixed = grid_size(&[0.5, 1., 5.], None);
        assert_eq!(mixed, LogicalSize::new(820., 856.));
        assert!(mixed.width <= f64::from(MAX_WIDTH));
        assert!(mixed.height <= f64::from(MAX_HEIGHT));
    }

    #[test]
    fn group_size_preserves_individual_scales_and_reflows_on_narrow_screens() {
        let mut area = left_screen();
        assert_eq!(grid_size(&[1.5], Some(&area)), dimensions(1.5));
        assert_eq!(
            grid_size(&[0.75, 1.5], Some(&area)),
            LogicalSize::new(508., 290.)
        );
        area.size = PhysicalSize::new(465, 1080);
        let size = grid_size(&[0.75, 1.5], Some(&area));
        assert_eq!(size, LogicalSize::new(254., 544.));
        area.size = PhysicalSize::new(330, 510);
        let compact = grid_size(&[1.5, 1., 0.75], Some(&area));
        assert!(compact.width <= 220. && compact.height <= 340.);
        let point = area.arrange(&[compact], 0);
        assert!(area.intersects(compact, point));
        assert_eq!(area.restore(compact, &area.logical(point)), point);
    }

    #[test]
    fn a18_workbench_recovery_ignores_transient_probes_and_detects_hotplug_or_dpi_changes() {
        let mut watch = DisplayWatch::default();
        assert!(watch.changed(vec![primary(), left_screen()]));
        assert!(!watch.changed(vec![left_screen(), primary()]));
        assert!(!watch.changed(vec![]));
        assert!(!watch.changed(vec![primary(), left_screen()]));
        assert!(watch.changed(vec![primary()]));
        assert!(!watch.changed(vec![primary()]));
        let mut scaled = primary();
        scaled.scale = 2.;
        assert!(watch.changed(vec![scaled.clone()]));
        scaled.origin.x = -1280;
        assert!(watch.changed(vec![scaled.clone()]));
        scaled.size.height -= 32;
        assert!(watch.changed(vec![scaled]));
    }

    #[test]
    fn stale_and_zero_sized_monitors_cannot_capture_a_recalled_window() {
        assert!(left_screen().live(&[primary()]).is_none());
        let mut broken = primary();
        broken.size.width = 0;
        assert!(Layout::active_area(&[], Some(broken.clone()), None).is_none());
        broken = primary();
        broken.scale = f64::NAN;
        assert!(Layout::active_area(&[], Some(broken), Some(primary())).is_some());
        let area = primary();
        assert_eq!(
            area.center(LogicalSize::new(800., 400.)),
            PhysicalPosition::new(220, 250)
        );
        assert_eq!(area.center(LogicalSize::new(1600., 900.)), area.origin);
    }

    #[test]
    fn target_monitor_determines_native_position_on_mixed_dpi() {
        let mut area = left_screen();
        area.scale = 2.0;
        let saved = area.logical(PhysicalPosition::new(-1720, 50));
        let layout = Layout {
            areas: vec![primary(), area],
            active: primary(),
            sizes: vec![dimensions(1.)],
            visible: vec![0],
        };
        let destination = layout.destination(0, Some(&saved));
        let expected: tauri::Position = if cfg!(any(target_os = "linux", target_os = "macos")) {
            tauri::LogicalPosition::new(-860., 25.).into()
        } else {
            PhysicalPosition::new(-1720, 50).into()
        };
        assert_eq!(destination, expected);
    }

    #[test]
    fn wraps_five_saved_slots_across_rows_when_work_area_allows() {
        let area = Area {
            origin: PhysicalPosition::new(0, 0),
            size: PhysicalSize::new(580, 430),
            scale: 1.,
            ..left_screen()
        };
        let slots = [dimensions(1.); 5];
        let mut positions = std::collections::HashSet::new();
        for slot in 0..slots.len() {
            let point = area.arrange(&slots, slot);
            assert!(positions.insert((point.x, point.y)));
            assert!((0..=580 - 176).contains(&point.x));
            assert!((0..=430 - 200).contains(&point.y));
        }
    }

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
    fn fractional_placement_survives_reopen_without_drift_or_cross_pet_writes() {
        let size = LogicalSize::new(176.0, 200.0);
        let mut failures = vec![];
        for scale in [1.5, 1.0, 1.25, 1.75, 2.0] {
            let dir = tempfile::tempdir().unwrap();
            let area = Area {
                origin: PhysicalPosition::new(-2160, -1440),
                size: PhysicalSize::new(2160, 1440),
                name: "left".into(),
                scale,
            };
            let other = area.logical(PhysicalPosition::new(-621, -788));
            let open = || Profiles::open(dir.path().into());
            open()
                .save_position("antigravity", Some(other.clone()))
                .unwrap();
            for (x, y) in [
                (578, 129),
                (815, 159),
                (815, 160),
                (815, 161),
                (815, 162),
                (815, 163),
                (775, 157),
                (894, 230),
            ] {
                let expected = PhysicalPosition::new(area.origin.x + x, area.origin.y + y);
                let mut point = expected;
                for _ in 0..10 {
                    let profiles = open();
                    if let Err(error) = profiles.save_position("codex", Some(area.logical(point))) {
                        failures.push((scale, x, y, error));
                        break;
                    }
                    drop(profiles);
                    let reopened = open();
                    point = area.restore(size, &reopened.position("codex").unwrap());
                    assert_eq!(point, expected);
                    assert_eq!(reopened.position("antigravity").as_ref(), Some(&other));
                }
            }
        }
        assert!(failures.is_empty(), "{failures:?}");
    }

    #[test]
    fn positions_survive_fresh_processes_at_150_percent() {
        // Each reader starts with no shared profile, window or in-memory cache.
        // Include both regrabs, the Shift placement and the two-pet control.
        let points = [(815, 160), (815, 163), (775, 157), (894, 230)];
        let other = PhysicalPosition::new(1539, 652);
        let area = Area {
            origin: PhysicalPosition::new(0, 0),
            size: PhysicalSize::new(2160, 1440),
            name: "primary".into(),
            scale: 1.5,
        };
        let size = LogicalSize::new(176.0, 200.0);
        const READER: &str = "AI_FAIRY_TEST_POSITION_READER";
        if let Some(root) = std::env::var_os(READER) {
            for (i, (x, y)) in points.into_iter().enumerate() {
                let profiles = Profiles::open(std::path::Path::new(&root).join(i.to_string()));
                let restore = |id| area.restore(size, &profiles.position(id).unwrap());
                assert_eq!(restore("codex"), PhysicalPosition::new(x, y));
                assert_eq!(restore("antigravity"), other);
            }
            println!("verified all fractional positions");
            return;
        }

        let dir = tempfile::tempdir().unwrap();
        for round in 0..10 {
            for (i, (x, y)) in points.into_iter().enumerate() {
                let profiles = Profiles::open(dir.path().join(i.to_string()));
                if round == 0 {
                    profiles
                        .save_position("antigravity", Some(area.logical(other)))
                        .unwrap();
                }
                let save = |point| {
                    profiles
                        .save_position("codex", Some(area.logical(point)))
                        .unwrap()
                };
                save(PhysicalPosition::new(578, 129));
                save(PhysicalPosition::new(x, y));
            }
            let reader = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "desktop::layout::tests::positions_survive_fresh_processes_at_150_percent",
                    "--nocapture",
                ])
                .env(READER, dir.path())
                .output()
                .unwrap();
            assert!(
                reader.status.success()
                    && String::from_utf8_lossy(&reader.stdout)
                        .contains("verified all fractional positions"),
                "round {round}: {reader:?}"
            );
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
            visible: vec![0, 1],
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
            visible: vec![0, 1],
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
    fn recall_uses_three_distinct_corners_when_a_row_and_a_column_would_overflow() {
        let mut area = left_screen();
        area.size = PhysicalSize::new(1152, 1152); // 768 logical pixels at 150%.
        let layout = Layout {
            areas: vec![area.clone()],
            active: area.clone(),
            sizes: vec![dimensions(1.5); 3],
            visible: vec![0, 1, 2],
        };
        let points = [0, 1, 2].map(|slot| layout.position(slot, None));
        for (index, &point) in points.iter().enumerate() {
            assert_eq!(
                area.restore(layout.sizes[index], &area.logical(point)),
                point
            );
            for other in &points[..index] {
                assert!(point.x.abs_diff(other.x) >= 396 || point.y.abs_diff(other.y) >= 423);
            }
        }
        area.size.width = 396;
        let narrow = [0, 1, 2].map(|i| area.arrange(&layout.sizes, i).y);
        assert!(narrow[0] > narrow[1] && narrow[1] > narrow[2]);
    }

    #[test]
    fn closed_and_disabled_pets_do_not_reserve_slots_during_open_or_recall() {
        let mut active = primary();
        active.size = PhysicalSize::new(720, 820);
        let mut layout = Layout {
            areas: vec![active.clone()],
            active,
            sizes: vec![dimensions(1.5); 3],
            visible: vec![1, 2],
        };
        let pair = [1, 2].map(|i| layout.position(i, None));
        assert_eq!(pair[0].y, pair[1].y);
        assert!(pair[1].x + 330 <= pair[0].x);
        layout.visible = vec![2];
        assert_eq!(layout.position(2, None), pair[0]);
        assert_eq!(layout.position(0, None), pair[1]);
        layout.visible = vec![0, 1];
        assert_eq!(layout.position(0, None), pair[0]);
        assert_eq!(layout.position(1, None), pair[1]);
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
