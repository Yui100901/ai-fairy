// The renderer reports a compact snapshot on pose/layout changes. The OS owns
// pointer routing: never synthesize clicks or forward them to another process.
use super::members::MAX_SPAN;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, WebviewWindow};

#[cfg(any(windows, test))]
#[path = "input/recheck.rs"]
mod recheck;
#[cfg(windows)]
#[allow(dead_code)] // The standalone host has no WebView recheck request.
pub(super) fn request(window: &WebviewWindow) -> Result<(), String> {
    recheck::request(window, "web")
}

#[cfg(any(all(windows, debug_assertions), test))]
#[path = "input/trace.rs"]
pub(crate) mod trace;

#[path = "input/bitmap.rs"]
mod bitmap;
#[path = "input/columns.rs"]
mod columns;

type Rows = Vec<Vec<u16>>;
const MAX_ENDPOINTS: usize = 1_048_576;
const MAX_PHYSICAL_WORDS: usize = 65_000;

#[derive(Default, Clone)]
struct Mask {
    rows: Arc<Rows>,
    // GTK distinguishes a pending frame from an explicit [] for error controls.
    // Interaction changes can arrive before the first frame.
    #[cfg(target_os = "linux")]
    published: bool,
    #[cfg(target_os = "linux")]
    physical: bool,
    #[cfg(target_os = "linux")]
    row_counts: Option<Arc<Vec<u16>>>,
    #[cfg(target_os = "linux")]
    column_height: Option<u16>,
    interacting: bool,
    #[cfg(any(not(target_os = "linux"), test))]
    through: bool,
    #[cfg(any(windows, test))]
    route: recheck::Route,
    revision: u64,
}

#[derive(Default)]
pub(super) struct Masks(Mutex<HashMap<String, Mask>>);

impl Masks {
    pub(super) fn remove(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }

    fn update(&self, label: &str, change: impl FnOnce(&mut Mask)) -> u64 {
        let mut entries = self.0.lock().unwrap();
        let mask = entries.entry(label.to_owned()).or_default();
        change(mask);
        #[cfg(any(windows, test))]
        if mask.through || mask.interacting || mask.rows.is_empty() {
            mask.route.applied = None;
        }
        mask.revision = mask.revision.wrapping_add(1);
        mask.revision
    }

    fn read(&self, label: &str) -> Mask {
        self.0
            .lock()
            .unwrap()
            .get(label)
            .cloned()
            .unwrap_or_default()
    }
}

// Rows use half-open [start,end) spans in mask units. Leave a small margin
// above the largest supported size for rounding under fractional scaling.
fn valid(rows: &Rows) -> bool {
    // Bound the number of GTK rectangles independently of desktop size.
    rows.len() <= usize::from(MAX_SPAN) + 1
        && rows.iter().map(Vec::len).sum::<usize>() <= MAX_ENDPOINTS
        && rows.iter().all(|row| {
            row.len() <= usize::from(MAX_SPAN) + 2
                && row.len().is_multiple_of(2)
                && row.last().is_none_or(|&x| x <= MAX_SPAN + 1)
                && row.windows(2).all(|pair| pair[0] <= pair[1])
                && row.as_chunks::<2>().0.iter().all(|pair| pair[0] < pair[1])
        })
}

impl Mask {
    #[cfg(target_os = "linux")]
    fn unrestricted(&self) -> bool {
        self.interacting || (self.published && self.rows.is_empty())
    }

    fn publish(&mut self, rows: Rows) {
        self.rows = Arc::new(rows);
        #[cfg(target_os = "linux")]
        {
            self.published = true;
            self.row_counts = None;
            self.column_height = None;
        }
    }
}

// The encoded table is bounded before native delivery. Check expanded bounds
// separately, without allocating repeated rows or multiplying unchecked counts.
fn valid_scale(
    rows: &Rows,
    scale: Option<u8>,
    supports_pixels: bool,
    counts: Option<&[u16]>,
    column_height: Option<u16>,
) -> bool {
    if scale.is_none() {
        return counts.is_none() && column_height.is_none();
    }
    if scale != Some(2) || !supports_pixels {
        return false;
    }
    let endpoints: usize = rows.iter().map(Vec::len).sum();
    if let Some(height) = column_height {
        // Charge each column (even empty ones) and one height scalar.
        return counts.is_none()
            && endpoints + rows.len() < MAX_PHYSICAL_WORDS
            && columns::valid(rows, height);
    }
    let Some(counts) = counts else {
        return endpoints <= MAX_PHYSICAL_WORDS;
    };
    if counts.len() != rows.len() || endpoints + counts.len() > MAX_PHYSICAL_WORDS {
        return false;
    }
    let (mut height, mut expanded) = (0usize, 0usize);
    for (row, &count) in rows.iter().zip(counts) {
        height += usize::from(count);
        if count == 0 || height > usize::from(MAX_SPAN) || row.last().is_some_and(|&x| x > MAX_SPAN)
        {
            return false;
        }
        expanded += row.len() * usize::from(count);
        if expanded > MAX_ENDPOINTS {
            return false;
        }
    }
    height.is_multiple_of(2) && expanded > MAX_PHYSICAL_WORDS
}

// Density and packing errors must leave the previous shape untouched.
fn physical_rows(
    rows: Rows,
    scale: Option<u8>,
    supported: bool,
    counts: Option<&[u16]>,
    column_height: Option<u16>,
    bitmap_width: Option<u16>,
) -> Option<Rows> {
    if let Some(width) = bitmap_width {
        if !supported || scale != Some(2) || counts.is_some() || column_height.is_some() {
            return None;
        }
        return bitmap::decode(&rows, width);
    }
    (valid(&rows) && valid_scale(&rows, scale, supported, counts, column_height)).then_some(rows)
}

pub(super) fn set_rows(
    window: &WebviewWindow,
    rows: Rows,
    scale: Option<u8>,
    row_counts: Option<Vec<u16>>,
    column_height: Option<u16>,
    bitmap_width: Option<u16>,
) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let supports_pixels = scale.is_some()
        && !super::platform::compatible(window.app_handle(), window.label())
        && window
            .state::<super::platform::Platform>()
            .regions
            .is_some();
    #[cfg(not(target_os = "linux"))]
    let supports_pixels = false;
    let (rows, valid) = if scale.is_some()
        || row_counts.is_some()
        || column_height.is_some()
        || bitmap_width.is_some()
    {
        let rows = physical_rows(
            rows,
            scale,
            supports_pixels,
            row_counts.as_deref(),
            column_height,
            bitmap_width,
        )
        .ok_or("精灵热区比例或范围不受支持")?;
        (rows, true)
    } else {
        let accepted = valid(&rows);
        (rows, accepted)
    };
    // [] restores normal input for errors or explicit controls. A valid row
    // per CSS pixel with no spans is a transparent (e.g. loading) frame.
    // Keep its height so an invisible window cannot eat desktop clicks.
    let rows = if valid { rows } else { vec![] };
    window.state::<Masks>().update(window.label(), |m| {
        m.publish(rows);
        #[cfg(target_os = "linux")]
        {
            m.physical = scale.is_some();
            m.row_counts = row_counts.map(Arc::new);
            m.column_height = column_height;
        }
    });
    apply(window)?;
    valid.then_some(()).ok_or_else(|| "精灵热区超出范围".into())
}

pub(super) fn interact(window: &WebviewWindow, active: bool) -> Result<(), String> {
    window
        .state::<Masks>()
        .update(window.label(), |m| m.interacting = active);
    #[cfg(all(windows, debug_assertions))]
    trace::record(window, if active { "lock" } else { "unlock" });
    apply(window)
}

#[cfg(target_os = "linux")]
pub(super) fn interacting(window: &WebviewWindow) -> bool {
    window.state::<Masks>().read(window.label()).interacting
}

#[cfg(target_os = "linux")]
#[path = "input/x11.rs"]
mod x11;
#[cfg(target_os = "linux")]
pub(super) use x11::Regions;

#[cfg(target_os = "linux")]
#[path = "input/linux.rs"]
mod linux;
#[cfg(target_os = "linux")]
pub(super) use linux::shape;

#[cfg(target_os = "linux")]
fn apply(window: &WebviewWindow) -> Result<(), String> {
    shape(window, false)
}

#[cfg(any(not(target_os = "linux"), test))]
impl Mask {
    // A missing row falls back to ordinary input. It is not evidence
    // that the pointer has reached a solid pixel.
    #[cfg(any(all(windows, debug_assertions), test))]
    fn observed(&self, point: Option<(f64, f64)>, hole: bool) -> Option<bool> {
        point
            .filter(|(_, y)| *y < self.rows.len() as f64)
            .map(|_| hole)
    }

    // Prefer normal pointer handling outside this window. This also restores
    // ordinary input when the desktop changes scale or the hit map is cleared.
    fn transparent(&self, x: f64, y: f64) -> bool {
        if self.interacting || self.rows.is_empty() || x < 0.0 || y < 0.0 {
            return false;
        }
        self.rows.get(y.floor() as usize).is_some_and(|row| {
            !row.as_chunks::<2>()
                .0
                .iter()
                .any(|p| f64::from(p[0]) <= x && x < f64::from(p[1]))
        })
    }
}

#[cfg(not(target_os = "linux"))]
pub(super) fn through(window: &WebviewWindow, enabled: bool) -> Result<(), String> {
    let _revision = window.state::<Masks>().update(window.label(), |m| {
        m.through = enabled;
        #[cfg(windows)]
        {
            m.route.applied = None;
        }
    });
    let result = window.set_ignore_cursor_events(enabled);
    #[cfg(all(windows, debug_assertions))]
    trace::probe(window, "through").result(_revision, None, enabled, result.is_ok());
    result.map_err(|e| e.to_string())
}

#[cfg(not(target_os = "linux"))]
fn apply(window: &WebviewWindow) -> Result<(), String> {
    let mask = window.state::<Masks>().read(window.label());
    if !mask.through && (mask.interacting || mask.rows.is_empty()) {
        let result = window.set_ignore_cursor_events(false);
        #[cfg(all(windows, debug_assertions))]
        trace::probe(
            window,
            if mask.interacting {
                "interaction"
            } else {
                "empty"
            },
        )
        .result(mask.revision, None, false, result.is_ok());
        result.map_err(|e| e.to_string())?;
    }
    #[cfg(windows)]
    if !mask.through && !mask.interacting && !mask.rows.is_empty() && mask.route.applied.is_none() {
        // First frame and return from capture should not wait for the next tick.
        recheck::request(window, "apply")?;
    }
    Ok(())
}

// Cocoa expresses the cursor in primary-display pixels and the window in
// its own display's pixels. Compare only after converting both to points.
pub(super) fn local_pointer(
    cursor: tauri::PhysicalPosition<f64>,
    origin: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    scale: f64,
    pointer_scale: f64,
) -> Option<(f64, f64)> {
    if !scale.is_finite() || !pointer_scale.is_finite() || scale <= 0.0 || pointer_scale <= 0.0 {
        return None;
    }
    // With a common physical scale subtract first. Dividing two large
    // screen coordinates separately can round a CSS edge into the prior row.
    let offset = |p: f64, start: i32| {
        if scale == pointer_scale {
            (p - f64::from(start)) / scale
        } else {
            p / pointer_scale - f64::from(start) / scale
        }
    };
    let x = offset(cursor.x, origin.x);
    let y = offset(cursor.y, origin.y);
    (x >= 0.0
        && y >= 0.0
        && x < f64::from(size.width) / scale
        && y < f64::from(size.height) / scale)
        .then_some((x, y))
}

#[cfg(not(target_os = "linux"))]
pub(super) fn watch(window: &WebviewWindow, live: fn(&WebviewWindow) -> bool) {
    use std::{
        sync::atomic::{AtomicBool, Ordering},
        time::Duration,
    };
    #[cfg(all(windows, debug_assertions))]
    trace::watch(window);
    let _ = through(window, false);
    let running = Arc::new(AtomicBool::new(true));
    let geometry_changed = Arc::new(AtomicBool::new(true));
    let stop = running.clone();
    let dirty = geometry_changed.clone();
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Destroyed => stop.store(false, Ordering::Release),
        tauri::WindowEvent::Moved(_)
        | tauri::WindowEvent::Resized(_)
        | tauri::WindowEvent::ScaleFactorChanged { .. } => dirty.store(true, Ordering::Release),
        _ => {}
    });
    #[cfg(all(windows, debug_assertions))]
    let observer = trace::probe(window, "observer");
    let target = window.clone();
    tauri::async_runtime::spawn(async move {
        #[cfg(not(windows))]
        let mut previous = None;
        let mut geometry = None;
        let mut checked = std::time::Instant::now();
        loop {
            tokio::time::sleep(Duration::from_millis(25)).await;
            if !running.load(Ordering::Acquire) || !live(&target) {
                break;
            }
            let mask = target.state::<Masks>().read(target.label());
            if mask.through || mask.interacting || mask.rows.is_empty() {
                #[cfg(not(windows))]
                {
                    previous = None;
                }
                continue;
            }
            // Webviews do not receive pointermove while ignoring the cursor.
            // The primary monitor can change without moving this window.
            if geometry_changed.swap(false, Ordering::AcqRel)
                || geometry.is_none()
                || (cfg!(target_os = "macos") && checked.elapsed() >= Duration::from_secs(4))
            {
                checked = std::time::Instant::now();
                geometry = target
                    .inner_position()
                    .ok()
                    .zip(target.inner_size().ok())
                    .zip(target.scale_factor().ok())
                    .map(|((origin, size), scale)| {
                        #[cfg(target_os = "macos")]
                        let pointer_scale = target
                            .primary_monitor()
                            .ok()
                            .flatten()
                            .map_or(0.0, |display| display.scale_factor());
                        #[cfg(not(target_os = "macos"))]
                        let pointer_scale = scale;
                        (origin, size, scale, pointer_scale)
                    });
            }
            let point = match (target.cursor_position(), geometry) {
                (Ok(p), Some((origin, size, scale, pointer_scale))) => {
                    local_pointer(p, origin, size, scale, pointer_scale)
                }
                _ => None,
            };
            let is_hole = point.is_some_and(|(x, y)| mask.transparent(x, y));
            #[cfg(all(windows, debug_assertions))]
            observer.note("route-sample", mask.revision, mask.observed(point, is_hole));
            #[cfg(windows)]
            if mask.route.applied != Some(is_hole) {
                // The worker may be queued behind a new pose, drag or pointer
                // event. Only a fresh sample on the owning thread may write.
                let _ = recheck::request(&target, "poll");
            }
            #[cfg(not(windows))]
            {
                let next = Some((mask.revision, is_hole));
                if previous != next && target.set_ignore_cursor_events(is_hole).is_ok() {
                    previous = next;
                }
            }
        }
    });
}

pub(super) fn clear(app: &AppHandle, label: &str) {
    app.state::<Masks>().remove(label);
}

// Temporary #733 observation, compiled only for debug example tests. Inspect
// the actual recipient snapshot, not a duplicate of the renderer request.
#[cfg(all(test, debug_assertions, feature = "solo-example"))]
#[allow(dead_code)]
pub(crate) fn qa_epoch(window: &WebviewWindow) -> u64 {
    window.state::<Masks>().read(window.label()).revision
}

#[cfg(all(test, debug_assertions, feature = "solo-example"))]
#[allow(dead_code)]
pub(crate) fn qa_poster(window: &WebviewWindow, points: [(f64, f64); 3]) -> serde_json::Value {
    let mask = window.state::<Masks>().read(window.label());
    serde_json::json!({
        "height": mask.rows.len(),
        "endpoints": mask.rows.iter().map(Vec::len).sum::<usize>(),
        "revision": mask.revision,
        "solid": points.map(|(x,y)| !mask.transparent(x,y)),
        "through": mask.through,
        "interacting": mask.interacting,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn physical_rows_require_server_support_and_a_bounded_payload() {
        let mut rows = vec![(0..130).collect::<Vec<u16>>(); 500];
        assert!(valid(&rows));
        assert!(valid_scale(&rows, None, false, None, None));
        assert!(!valid_scale(&rows, Some(2), false, None, None));
        assert!(valid_scale(&rows, Some(2), true, None, None));
        for scale in [0, 1, 3, u8::MAX] {
            assert!(!valid_scale(&rows, Some(scale), true, None, None));
        }
        rows.push(vec![0, 1]);
        assert!(valid(&rows));
        assert!(valid_scale(&rows, None, true, None, None));
        assert!(!valid_scale(&rows, Some(2), true, None, None));
    }

    #[test]
    fn repeated_rows_require_a_supported_dense_physical_frame() {
        let rows = vec![(0..256).collect::<Vec<u16>>(), vec![]];
        let counts = Some([255, 1].as_slice());
        assert!(valid_scale(&rows, Some(2), true, counts, None));
        assert!(!valid_scale(&rows, None, true, counts, None));
        assert!(!valid_scale(&rows, Some(1), true, counts, None));
        assert!(!valid_scale(&rows, Some(2), false, counts, None));
        for bad in [
            &[][..],
            &[256],
            &[255, 1, 2],
            &[256, 0],
            &[255, 2],
            &[253, 3],
            &[256, u16::MAX],
        ] {
            assert!(!valid_scale(&rows, Some(2), true, Some(bad), None));
        }
        assert!(!valid_scale(&vec![], Some(2), true, Some(&[]), None));
        let too_far = vec![vec![0, MAX_SPAN + 1], rows[0].clone()];
        assert!(!valid_scale(&too_far, Some(2), true, Some(&[1, 255]), None));
    }

    #[test]
    fn repeated_rows_bound_the_wire_and_the_expanded_projection_separately() {
        let row = (0..16248).collect::<Vec<u16>>();
        let mut rows: Rows = (0..4).flat_map(|_| [row.clone(), vec![]]).collect();
        let counts = Some([1, 1, 1, 1, 1, 1, 2, 2].as_slice());
        // 64,992 coordinates plus eight lengths fit exactly.
        assert!(valid(&rows) && valid_scale(&rows, Some(2), true, counts, None));
        rows[0].extend([16248, 16249]);
        assert!(valid(&rows) && !valid_scale(&rows, Some(2), true, counts, None));

        let limit = Some([MAX_SPAN].as_slice());
        let mut rows = vec![(0..64).collect::<Vec<u16>>()];
        assert!(valid_scale(&rows, Some(2), true, limit, None));
        rows[0].extend([64, 65]);
        assert!(!valid_scale(&rows, Some(2), true, limit, None));
    }

    #[test]
    fn mixed_retina_scales_keep_transparent_hits_aligned() {
        use tauri::{PhysicalPosition as Point, PhysicalSize as Size};
        for (scale, pointer_scale) in [(1., 2.), (2., 1.), (1.5, 1.5)] {
            let origin = Point::new((-600. * scale) as i32, (20. * scale) as i32);
            let size = Size::new((176. * scale) as u32, (200. * scale) as u32);
            let cursor = Point::new(-588. * pointer_scale, 42. * pointer_scale);
            assert_eq!(
                local_pointer(cursor, origin, size, scale, pointer_scale),
                Some((12., 22.))
            );
            assert!(local_pointer(cursor, origin, size, scale, 0.).is_none());
            let outside = Point::new(-424. * pointer_scale, 42. * pointer_scale);
            assert!(local_pointer(outside, origin, size, scale, pointer_scale).is_none());
        }
    }

    #[test]
    fn windows_regrab_preserves_the_same_hole_after_a_mixed_dpi_crossing() {
        use tauri::{PhysicalPosition as Point, PhysicalSize as Size};
        // One 100 CSS px window at the facing corners of two physical displays.
        // Row 79 matches the synthetic alpha hole in legacyTouchReplay.test.tsx.
        let mut rows = vec![vec![0, 100]; 100];
        rows[79] = vec![0, 59, 66, 100];
        let masks = Masks::default();
        let label = "fairy-view-4";
        masks.update(label, |m| m.rows = Arc::new(rows));
        let left = (Point::new(2160 - 150, 1440 - 150), 1.5);
        let right = (Point::new(2160, 1080 - 100), 1.);
        let through = |(origin, scale): (Point<i32>, f64), dx: f64| {
            let side = (100. * scale) as u32;
            let size = Size::new(side, side);
            let cursor = Point::new(
                f64::from(origin.x) + (dx * scale).round(),
                f64::from(origin.y) + (79. * scale).round(),
            );
            let (u, v) = local_pointer(cursor, origin, size, scale, scale).unwrap();
            masks.read(label).transparent(u, v)
        };
        for (from, to) in [(left, right), (right, left)] {
            assert!(through(from, 62.));
            assert!(!through(from, 66.));
            masks.update(label, |m| m.interacting = true);
            assert!(!through(to, 62.));
            masks.update(label, |m| m.interacting = false);
            assert!(through(to, 62.));
            assert!(!through(to, 66.));
        }
    }

    #[test]
    fn full_size_pet_keeps_the_last_status_row_and_fractional_dpi_tolerance() {
        let mut rows = vec![vec![30, 850]; 820];
        rows.resize(856, vec![400, 480]);
        assert!(valid(&rows));
        rows.push(vec![]);
        assert!(valid(&rows));
        let mask = Mask {
            rows: Arc::new(rows),
            ..Mask::default()
        };
        assert!(!mask.transparent(440., 855.5));
        assert!(mask.transparent(480., 855.5));
        assert!(mask.transparent(440., 856.));
    }

    #[test]
    fn spread_group_gaps_pass_through_across_display_boundaries() {
        let mut rows = vec![vec![]; 2160];
        rows[1700] = vec![4, 150, 4000, 4246];
        assert!(valid(&rows));
        let mask = Mask {
            rows: Arc::new(rows),
            ..Mask::default()
        };
        assert!(!mask.transparent(35., 1700.));
        assert!(mask.transparent(2600., 1700.));
        assert!(!mask.transparent(4200., 1700.));
    }

    #[test]
    fn only_ordered_complete_spans_inside_the_viewport_are_accepted() {
        assert!(valid(&vec![vec![], vec![1, 3, 9, 14]]));
        assert!(valid(&vec![vec![4, 140, 176, 325, 344, 508]]));
        for row in [
            vec![2],
            vec![2, 1],
            vec![2, 2],
            vec![1, 8, 7, 14],
            vec![0, MAX_SPAN + 2],
        ] {
            assert!(!valid(&vec![row]));
        }
        assert!(!valid(&vec![vec![]; usize::from(MAX_SPAN) + 2]));
    }

    #[test]
    fn published_blank_frame_passes_through_until_a_visible_frame_or_control_takes_over() {
        let mut mask = Mask {
            rows: Arc::new(vec![vec![], vec![]]),
            ..Mask::default()
        };
        assert!(valid(&mask.rows));
        assert!(mask.transparent(0.0, 0.0));
        assert!(mask.transparent(1.0, 1.0));
        mask.interacting = true;
        assert!(!mask.transparent(1.0, 1.0));
        mask.interacting = false;
        mask.rows = Arc::new(vec![vec![], vec![1, 3]]);
        assert!(!mask.transparent(1.0, 1.0));
        assert!(mask.transparent(0.0, 1.0));
        mask.rows = Arc::default();
        assert!(!mask.transparent(0.0, 1.0));
    }

    #[test]
    fn hit_test_handles_fractional_pixels_disjoint_controls_and_interaction_lock() {
        let mut mask = Mask {
            rows: Arc::new(vec![vec![], vec![3, 5, 10, 12]]),
            ..Mask::default()
        };
        assert!(mask.transparent(1.0, 0.0));
        assert!(!mask.transparent(3.0, 1.0));
        assert!(!mask.transparent(4.9, 1.9));
        assert!(mask.transparent(5.0, 1.0));
        assert!(!mask.transparent(10.0, 1.0));
        assert!(!mask.transparent(-1.0, 1.0));
        assert!(!mask.transparent(10.0, 2.0));
        mask.interacting = true;
        assert!(!mask.transparent(5.0, 1.0));
        assert!(!Mask::default().transparent(1.0, 1.0));
    }
}
