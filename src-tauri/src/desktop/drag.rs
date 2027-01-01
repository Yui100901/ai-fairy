//! Window-relative geometry and release checks shared by the house and the standalone host.
use super::platform;
use serde::Deserialize;
use tauri::{Manager, PhysicalPosition, WebviewWindow};

type Point = PhysicalPosition<i32>;

pub(crate) struct Geometry {
    pub(crate) screen: String,
    pub(crate) scale: f64,
    pub(crate) size: [f64; 2],
    pub(crate) origin: [f64; 2],
    pub(crate) pointer: Option<[f64; 2]>,
}

pub(crate) fn geometry(w: &WebviewWindow, watch: bool) -> Option<Geometry> {
    if platform::compatible(w.app_handle(), w.label())
        || !w.is_visible().ok()?
        || w.is_minimized().ok()?
    {
        return None;
    }
    let monitor = w.current_monitor().ok()??;
    let area = monitor.work_area();
    let pos = w.inner_position().ok()?;
    let size = w.inner_size().ok()?;
    let scale = monitor.scale_factor();
    if area.size.width == 0
        || area.size.height == 0
        || !scale.is_finite()
        || scale <= 0.
        || w.scale_factor().ok()? != scale
        || size.width == 0
        || size.height == 0
    {
        return None;
    }
    let origin = [f64::from(pos.x), f64::from(pos.y)];
    let pointer = watch
        .then(|| {
            let p = w.cursor_position().ok()?;
            #[cfg(target_os = "macos")]
            let unit = w.primary_monitor().ok()??.scale_factor();
            #[cfg(not(target_os = "macos"))]
            let unit = scale;
            let local = [
                p.x / unit - origin[0] / scale,
                p.y / unit - origin[1] / scale,
            ];
            local.iter().all(|x| x.is_finite()).then_some(local)
        })
        .flatten();
    Some(Geometry {
        screen: format!("{:?}:{:?}:{:?}", monitor.name(), area.position, area.size),
        scale,
        origin,
        size: [size.width as f64 / scale, size.height as f64 / scale],
        pointer,
    })
}

impl Geometry {
    pub(crate) fn valid(&self, [x, y]: [f64; 2]) -> bool {
        x >= 0. && y >= 0. && x <= self.size[0] + 1. && y <= self.size[1] + 1.
    }
}

// GTK's asynchronous WM handoff may start *after* the button was released.
// Instead, while WebKit keeps capture, sample both the live primary button
// and cursor together on the main thread. All units below are GTK logical.
#[cfg(any(target_os = "linux", test))]
fn cursor(origin: (i32, i32), local: (i32, i32), primary: bool) -> Option<(i32, i32)> {
    if !primary {
        return None;
    }
    Some((
        origin.0.checked_add(local.0)?,
        origin.1.checked_add(local.1)?,
    ))
}

#[cfg(any(target_os = "linux", test))]
fn follow(
    anchor: [f64; 2],
    size: (i32, i32),
    origin: (i32, i32),
    local: (i32, i32),
    primary: bool,
) -> Option<(i32, i32)> {
    let [x, y] = anchor;
    if !(0. ..=f64::from(size.0)).contains(&x) || !(0. ..=f64::from(size.1)).contains(&y) {
        return None;
    }
    let (px, py) = cursor(origin, local, primary)?;
    Some((
        px.checked_sub(x.round() as i32)?,
        py.checked_sub(y.round() as i32)?,
    ))
}

#[cfg(target_os = "linux")]
struct Sample {
    native: gtk::ApplicationWindow,
    origin: (i32, i32),
    local: (i32, i32),
    primary: bool,
}

#[cfg(target_os = "linux")]
fn sample(window: &WebviewWindow) -> Result<Sample, &'static str> {
    use gtk::{
        gdk::{prelude::SeatExt, ModifierType},
        prelude::{GtkWindowExt, WidgetExt},
    };
    if !window.state::<platform::Platform>().track_drag() || !gtk::is_initialized_main_thread() {
        return Err("当前窗口不支持跟随拖动");
    }
    let native = window.gtk_window().map_err(|_| "无法读取窗口")?;
    let surface = native.window().ok_or("窗口已关闭")?;
    let pointer = surface
        .display()
        .default_seat()
        .and_then(|seat| seat.pointer())
        .ok_or("无法确定指针位置")?;
    let origin = native.position();
    let (_, x, y, buttons) = surface.device_position(&pointer);
    Ok(Sample {
        native,
        origin,
        local: (x, y),
        primary: buttons.contains(ModifierType::BUTTON1_MASK),
    })
}

#[cfg(any(target_os = "linux", test))]
type HeldCursor = Result<Option<[f64; 2]>, &'static str>;

#[cfg(any(target_os = "linux", test))]
async fn wait_held(rx: tokio::sync::oneshot::Receiver<HeldCursor>) -> HeldCursor {
    use tokio::time::{timeout_at, Duration, Instant};
    // Both callers hold the group change lock. A stalled event loop must
    // not block recall or accept a sample from a much later gesture.
    let deadline = Instant::now() + Duration::from_millis(150);
    match timeout_at(deadline, rx).await {
        Ok(reply) if Instant::now() < deadline => reply.map_err(|_| "窗口已关闭")?,
        _ => Ok(None),
    }
}

// Group placement runs on an async worker. Only the held physical point
// returns to Rust's layout code. No GTK object or coordinates go to JS.
pub(super) async fn held_cursor(window: &WebviewWindow) -> Result<Option<[f64; 2]>, &'static str> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::WidgetExt;
        let target = window.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        window
            .run_on_main_thread(move || {
                if tx.is_closed() {
                    return;
                }
                let point = if super::input::interacting(&target) {
                    sample(&target).map(|s| {
                        let scale = f64::from(s.native.scale_factor());
                        cursor(s.origin, s.local, s.primary)
                            .map(|(x, y)| [f64::from(x) * scale, f64::from(y) * scale])
                    })
                } else {
                    Ok(None)
                };
                let _ = tx.send(point);
            })
            .map_err(|_| "无法读取窗口")?;
        wait_held(rx).await
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = window;
        Err("当前窗口不支持跟随拖动")
    }
}

pub(crate) fn track(window: &WebviewWindow, anchor: [f64; 2]) -> Result<(), &'static str> {
    track_held(window, anchor).map(drop)
}

// A queued request may reach GTK after button-up. Keep that distinct
// from a held sample that already matches the current window position.
pub(crate) fn track_held(window: &WebviewWindow, anchor: [f64; 2]) -> Result<bool, &'static str> {
    #[cfg(target_os = "linux")]
    {
        use gtk::prelude::GtkWindowExt;
        let Sample {
            native,
            origin,
            local,
            primary,
        } = sample(window)?;
        let Some((x, y)) = follow(anchor, native.size(), origin, local, primary) else {
            return Ok(false);
        };
        if (x, y) != origin {
            native.move_(x, y);
        }
        Ok(true)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, anchor);
        Err("当前窗口不支持跟随拖动")
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Release {
    anchor: [f64; 2],
    local: [f64; 2],
    scale: f64,
    at: u64,
}

pub(crate) fn correction(
    start: Point,
    actual: Point,
    g: &Geometry,
    sample: &Release,
    now: u64,
) -> Option<Point> {
    // No late cursor chase, cross-DPI correction or second displacement
    // after native placement. The quiet interval is also the witness TTL.
    if actual != start
        || now.checked_sub(sample.at)? > 350
        || g.scale != sample.scale
        || !g.valid(sample.anchor)
        || !sample.local.iter().all(|x| x.is_finite())
    {
        return None;
    }
    let [x, y] = g.pointer?;
    let [ax, ay] = sample.anchor;
    let [rx, ry] = sample.local;
    // WebView2 may round a CSS point on a fractional scale.
    if (x - rx).abs() > 1. || (y - ry).abs() > 1. || (rx - ax).hypot(ry - ay) < 6. {
        return None;
    }
    Some(Point::new(
        (g.origin[0] + (x - ax) * g.scale).round() as i32,
        (g.origin[1] + (y - ay) * g.scale).round() as i32,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn member_drag_never_waits_indefinitely_for_gtk_or_accepts_a_late_sample() {
        use tokio::time::{timeout, Duration};
        let (tx, rx) = tokio::sync::oneshot::channel();
        let result = timeout(Duration::from_millis(200), wait_held(rx)).await;
        assert_eq!(result, Ok(Ok(None)));
        assert!(tx.is_closed());
        assert!(tx.send(Ok(Some([23., 12.]))).is_err());

        let (tx, rx) = tokio::sync::oneshot::channel();
        tx.send(Ok(Some([32., 43.]))).unwrap();
        assert_eq!(wait_held(rx).await, Ok(Some([32., 43.])));
    }

    #[test]
    fn member_drag_needs_a_held_sample_and_a_valid_root_point() {
        assert_eq!(cursor((-63, 71), (44, -5), true), Some((-19, 66)));
        assert_eq!(cursor((-63, 71), (44, -5), false), None);
        assert_eq!(cursor((0, i32::MAX), (0, 1), true), None);
    }

    #[test]
    fn x11_follows_only_a_held_pointer_with_a_local_anchor() {
        let sample = |anchor, pressed| follow(anchor, (352, 364), (-800, 30), (272, 108), pressed);
        assert_eq!(sample([176., 108.], true), Some((-704, 30)));
        assert_eq!(sample([176., 108.], false), None);
        for anchor in [[-1., 10.], [10., 365.], [f64::NAN, 2.], [f64::INFINITY, 1.]] {
            assert_eq!(sample(anchor, true), None);
        }
    }

    #[test]
    fn x11_grip_keeps_a_stationary_hold_but_ignores_the_next_unpressed_point() {
        let origin = (620, 230);
        let sample = |local, held| follow([174., 70.], (352, 364), origin, local, held);
        assert_eq!(sample((174, 70), true), Some(origin));
        assert_eq!(sample((270, 70), true), Some((716, 230)));
        assert_eq!(sample((-276, 230), false), None);
    }

    fn sample(start: Point, scale: f64, local: [f64; 2]) -> (Geometry, Release) {
        let view = Geometry {
            screen: "one".into(),
            origin: [start.x as f64, start.y as f64],
            scale,
            size: [176., 200.],
            pointer: Some(local),
        };
        let end = Release {
            anchor: [90., 90.],
            local,
            scale,
            at: 2000,
        };
        (view, end)
    }

    #[test]
    fn repairs_compressed_moves_once_at_the_native_cursor() {
        // Replays the two 150% Windows captures, then a left-hand monitor.
        for (from, scale, local, expected) in [
            ([1857, 570], 1.5, [16., 188.], [1746, 717]),
            ([1857, 570], 1.5, [28., 38.666687], [1764, 493]),
            ([-800, 30], 1.25, [210., -42.], [-650, -135]),
            ([10, 20], 1., [120., 70.], [40, 0]),
        ] {
            let start = Point::new(from[0], from[1]);
            let (g, mut end) = sample(start, scale, local);
            end.local = local.map(f64::round);
            let point = correction(start, start, &g, &end, 2030).unwrap();
            assert_eq!(point, Point::new(expected[0], expected[1]));
            assert!(correction(start, point, &g, &end, 2040).is_none());
        }
    }

    #[test]
    fn no_repair_for_taps_return_to_origin_changed_dpi_or_unrelated_cursor() {
        let start = Point::new(100, 50);
        for local in [[90., 90.], [94., 94.], [100., 50.]] {
            let (mut g, mut end) = sample(start, 1.5, local);
            if local != [100., 50.] {
                assert!(correction(start, start, &g, &end, 2001).is_none());
                continue;
            }
            assert!(correction(start, start, &g, &end, 1999).is_none());
            assert!(correction(start, start, &g, &end, 2351).is_none());
            g.pointer = None;
            assert!(correction(start, start, &g, &end, 2010).is_none());
            g.pointer = Some([100., 52.]);
            assert!(correction(start, start, &g, &end, 2010).is_none());
            g.pointer = Some(local);
            end.scale = 1.25;
            assert!(correction(start, start, &g, &end, 2010).is_none());
            end.scale = g.scale;
            end.anchor[0] = -1.;
            assert!(correction(start, start, &g, &end, 2010).is_none());
            end.anchor[0] = 90.;
            end.local[1] = f64::NAN;
            assert!(correction(start, start, &g, &end, 2010).is_none());
        }
    }
}
