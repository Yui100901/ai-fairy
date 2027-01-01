//! Window geometry, hit map limits and builder shared by the two hosts.
use tauri::{
    AppHandle, LogicalSize, Monitor, PhysicalPosition, PhysicalSize, WebviewUrl,
    WebviewWindowBuilder, Wry,
};
pub(super) const MARGIN: f64 = 24.0;

#[cfg(any(target_os = "linux", test))]
fn gtk_request(size: tauri::Size, scale: i32) -> (i32, i32) {
    let size = size.to_logical::<i32>(f64::from(scale.max(1)));
    (size.width.max(1), size.height.max(1))
}

// A non-resizable GTK window can retain its original minimum dimensions
// after resize(). Keep the widget request in sync with every pet resize,
// including the return from a wide group to its single owner.
pub(super) fn resize(
    view: &tauri::WebviewWindow,
    size: impl Into<tauri::Size>,
) -> tauri::Result<()> {
    let size = size.into();
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::{GtkWindowExt, WidgetExt};
        use tauri::Manager;
        if view.state::<super::platform::Platform>().can_position {
            let target = view.clone();
            return view.run_on_main_thread(move || {
                if let Ok(native) = target.gtk_window() {
                    let (width, height) = gtk_request(size, native.scale_factor());
                    native.set_size_request(width, height);
                    native.resize(width, height);
                }
            });
        }
    }
    view.set_size(size)
}

pub(super) fn dimensions(scale: f64) -> LogicalSize<f64> {
    LogicalSize::new(
        (176.0 * scale).round().max(160.0),
        (164.0 * scale).round() + 36.0,
    )
}

// Compact grid before any members are moved, also used in compatibility mode.
pub(super) const MAX_WIDTH: u16 = 1024;
pub(super) const MAX_HEIGHT: u16 = 856; // 164 × 500% plus the 36px status strip.

pub(super) fn grid_size(scales: &[f64], area: Option<&Area>) -> LogicalSize<f64> {
    let width = f64::from(MAX_WIDTH);
    let height = f64::from(MAX_HEIGHT);
    let (width, height) = area.map_or((width, height), |a| {
        // Reserve space for title bars in compatibility mode and for moving
        // the group between desktops with slightly different work areas.
        let fit = |pixels: u32, limit: f64| {
            let extent = (f64::from(pixels) / a.scale).floor();
            (extent - 2. * MARGIN).max(160.).min(extent).min(limit)
        };
        (fit(a.size.width, width), fit(a.size.height, height))
    });
    if let [single] = scales {
        // Keep the status strip at its natural height and fit the character
        // uniformly. Never write this monitor-specific size to the profile.
        let scale = single.min(width / 176.).min((height - 36.) / 164.);
        let size = dimensions(scale.max(0.));
        return LogicalSize::new(
            size.width.min(width).max(1.),
            size.height.min(height).max(1.),
        );
    }
    let (columns, side) = grid_cells(scales, width, height);
    LogicalSize::new(
        columns as f64 * side,
        scales.len().div_ceil(columns) as f64 * side + 36.,
    )
}

pub(super) fn grid_cells(scales: &[f64], width: f64, height: f64) -> (usize, f64) {
    let edge = (164. * scales.iter().copied().fold(0.5, f64::max)).round() + 8.;
    // Same cell pitch as groupLayout.ts. Reflow first, then reduce every
    // member proportionally only when its requested size cannot fit.
    let count = scales.len();
    let mut best = (0., f64::INFINITY);
    let mut cells = (1, 1.);
    for n in 1..=count {
        let cols = n as f64;
        let rows = count.div_ceil(n) as f64;
        let side = edge
            .min(width / cols)
            .min((height - 36.) / rows)
            .floor()
            .max(1.);
        let cost = cols * rows + (cols - 1.5 * rows).abs() / count as f64;
        if side > best.0 || (side == best.0 && cost < best.1) {
            best = (side, cost);
            cells = (n, side);
        }
    }
    cells
}

#[derive(Clone, PartialEq)]
pub(super) struct Area {
    pub name: String,
    pub origin: PhysicalPosition<i32>,
    pub size: PhysicalSize<u32>,
    pub scale: f64,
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
    pub fn usable(&self) -> bool {
        self.size.width > 0 && self.size.height > 0 && self.scale.is_finite() && self.scale > 0.0
    }

    pub fn native(&self, point: PhysicalPosition<i32>) -> tauri::Position {
        // Cocoa and GTK set frame origins in desktop points. Supplying the
        // physical destination would divide it by the *old* screen's scale.
        if cfg!(any(target_os = "macos", target_os = "linux")) {
            point.to_logical::<f64>(self.scale).into()
        } else {
            point.into()
        }
    }

    pub fn center(&self, size: LogicalSize<f64>) -> PhysicalPosition<i32> {
        let size = size.to_physical::<u32>(self.scale);
        PhysicalPosition::new(
            self.origin
                .x
                .saturating_add_unsigned(self.size.width.saturating_sub(size.width) / 2),
            self.origin
                .y
                .saturating_add_unsigned(self.size.height.saturating_sub(size.height) / 2),
        )
    }

    // A detached window can still have a "current" monitor. Windows returns
    // the nearest one even when no part of the window intersects it.
    pub fn intersects(&self, size: LogicalSize<f64>, point: PhysicalPosition<i32>) -> bool {
        let size = size.to_physical::<u32>(self.scale);
        let dx = i64::from(point.x) - i64::from(self.origin.x);
        let dy = i64::from(point.y) - i64::from(self.origin.y);
        dx < i64::from(self.size.width)
            && dx > -i64::from(size.width)
            && dy < i64::from(self.size.height)
            && dy > -i64::from(size.height)
    }
}

pub(super) fn floating<'a>(
    app: &'a AppHandle,
    label: &str,
    url: WebviewUrl,
    title: &str,
    size: LogicalSize<f64>,
    compat: bool,
) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    WebviewWindowBuilder::new(app, label, url)
        .title(title)
        .inner_size(size.width, size.height)
        .decorations(compat)
        .transparent(!compat)
        .shadow(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .skip_taskbar(!compat)
        .always_on_top(!compat)
        .visible_on_all_workspaces(cfg!(target_os = "macos") && !compat)
        .accept_first_mouse(true)
        .focused(false)
        .focusable(compat)
        .visible(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_bounds_and_a_restored_single_use_the_same_gtk_units() {
        for scale in [1, 2] {
            let physical = PhysicalSize::new(176u32 * scale as u32, 678u32 * scale as u32);
            assert_eq!(gtk_request(physical.into(), scale), (176, 678));
            assert_eq!(gtk_request(dimensions(1.).into(), scale), (176, 200));
            assert_eq!(gtk_request(dimensions(0.5).into(), scale), (160, 118));
        }
    }
}
