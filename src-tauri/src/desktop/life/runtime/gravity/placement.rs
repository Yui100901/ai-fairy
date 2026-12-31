//! A quick captured drag can finish before the OS starts its move loop or
//! before the grip has its control lock. Only repair a stationary window,
//! using the native cursor after corroborating a fresh local release.
use super::{allows_grip, geometry, motion, pet_id, Manager, Profiles, WebviewWindow};
use crate::desktop::{life::runtime::Geometry, platform};
use serde::Deserialize;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::PhysicalPosition;

type Point = PhysicalPosition<i32>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DragCheck {
    schema: u8,
    revision: u64,
    grip: bool,
    sample: Option<Release>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Release {
    anchor: [f64; 2],
    local: [f64; 2],
    scale: f64,
    at: u64,
}

fn correction(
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

// None preserves the platform's own drag behavior. No destination, other
// window label, position readback or throw grant is exposed to the caller.
#[tauri::command]
pub(crate) fn confirm_pet_drag(
    window: WebviewWindow,
    request: DragCheck,
) -> Result<Option<bool>, String> {
    let owner = pet_id(&window)?;
    if !cfg!(windows) || platform::compatible(window.app_handle(), window.label()) {
        return Ok(None);
    }
    let valid = || {
        window.is_visible().unwrap_or(false)
            && !window.is_minimized().unwrap_or(true)
            && window
                .state::<Profiles>()
                .social_identity(owner)
                .is_some_and(|(rev, _, single)| single && rev == request.revision)
            && (!request.grip || allows_grip(&window, owner.as_str()))
    };
    let start = motion::drag_origin(&window).ok_or("拖动已结束")?;
    if request.schema != 1 || !valid() {
        return Err("拖动已失效".into());
    }
    let read = || window.outer_position().map_err(|_| "无法核验拖动位置");
    let mut actual = read()?;
    if actual == start {
        let Some(sample) = request.sample else {
            return Ok(Some(false));
        };
        let g = geometry(&window, true).ok_or("无法验证窗口位置")?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "无法核验松手时间")?;
        let Some(point) = correction(start, read()?, &g, &sample, now.as_millis() as u64) else {
            return Ok(Some(false));
        };
        if motion::drag_origin(&window) != Some(start) || !valid() {
            return Err("拖动已结束".into());
        }
        window.set_position(point).map_err(|_| "无法跟随拖动")?;
        actual = read()?;
        if actual != start && request.grip {
            motion::release::confirmed(&window, request.revision);
        }
    }
    Ok(Some(
        actual != start && (!request.grip || motion::release::gripped(&window, request.revision)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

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
