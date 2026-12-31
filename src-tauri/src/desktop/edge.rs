//! The webview chooses a side, never a screen coordinate. Work in physical
//! pixels, converting saved offsets only within a uniquely matched display.
use super::{members::Peer, platform, surface::Area};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

type Point = PhysicalPosition<i32>;
type Size = PhysicalSize<u32>;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Spot {
    monitor: String,
    x: f64,
    y: f64,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Read,
    Dock {
        right: Option<bool>,
        preferred: Option<Spot>,
        snap: bool,
    },
    Restore {
        point: Spot,
    },
}

#[derive(Serialize)]
pub struct Reply {
    gap: f64,
    joined: bool,
    display: String,
    before: Spot,
    point: Spot,
    right: bool,
}

pub(super) fn reset(view: &WebviewWindow) {
    let _ = view.emit_to(view.label(), "edge-reset", ());
}

#[derive(Clone, Copy)]
struct Rect {
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
}

impl Rect {
    fn new(p: Point, size: Size) -> Self {
        Self {
            left: p.x.into(),
            top: p.y.into(),
            right: i64::from(p.x) + i64::from(size.width),
            bottom: i64::from(p.y) + i64::from(size.height),
        }
    }

    fn across(self, display: Self, right: bool) -> bool {
        if right {
            self.left <= display.right && self.right > display.right
        } else {
            self.left < display.left && self.right >= display.left
        }
    }
}

fn spot(area: &Area, size: Size, point: Point) -> Spot {
    let fraction =
        |offset: i32, range: u32| (f64::from(offset) / f64::from(range.max(1))).clamp(0., 1.);
    Spot {
        monitor: area.name.clone(),
        x: fraction(
            point.x.saturating_sub(area.origin.x),
            area.size.width.saturating_sub(size.width),
        ),
        y: fraction(
            point.y.saturating_sub(area.origin.y),
            area.size.height.saturating_sub(size.height),
        ),
    }
}

fn restore(area: &Area, size: Size, saved: &Spot) -> Point {
    let offset =
        |range: u32, fraction: f64| (f64::from(range) * fraction.clamp(0., 1.)).round() as u32;
    Point::new(
        area.origin
            .x
            .saturating_add_unsigned(offset(area.size.width.saturating_sub(size.width), saved.x)),
        area.origin.y.saturating_add_unsigned(offset(
            area.size.height.saturating_sub(size.height),
            saved.y,
        )),
    )
}

// Try the requested ordinate first, then each maximal free interval's
// endpoints. A touching monitor blocks only the shared seam, not the
// rest of a taller display. Each visible copy reserves only its own span.
fn slot(work: Rect, size: Size, wanted: Point, right: bool, obstacles: &[Rect]) -> Option<Point> {
    let width = i64::from(size.width);
    let height = i64::from(size.height);
    let end = work.bottom - height;
    if work.top > end || work.left + width > work.right {
        return None;
    }
    let x = if right { work.right - width } else { work.left };
    let y = i64::from(wanted.y).clamp(work.top, end);
    let intervals: Vec<_> = obstacles
        .iter()
        .filter(|r| x < r.right && x + width > r.left)
        .map(|r| (r.top - height, r.bottom))
        .collect();
    [y, work.top, end]
        .into_iter()
        .chain(intervals.iter().flat_map(|&(a, b)| [a, b]))
        .filter(|t| {
            (work.top..=end).contains(t) && intervals.iter().all(|&(a, b)| *t <= a || *t >= b)
        })
        .min_by_key(|t| (t.abs_diff(y), *t))
        .and_then(|t| Some(Point::new(x.try_into().ok()?, t.try_into().ok()?)))
}

// Only proximity to this pet is exposed. Never send raw cursor data.
pub(super) fn near(view: &WebviewWindow, right: bool, expanded: bool) -> bool {
    if platform::compatible(view.app_handle(), view.label()) || !view.is_visible().unwrap_or(false)
    {
        return false;
    }
    let (Ok(position), Ok(size), Ok(scale), Ok(cursor)) = (
        view.inner_position(),
        view.inner_size(),
        view.scale_factor(),
        view.cursor_position(),
    ) else {
        return false;
    };
    #[cfg(target_os = "macos")]
    let pointer_scale = view
        .primary_monitor()
        .ok()
        .flatten()
        .map_or(0., |m| m.scale_factor());
    #[cfg(not(target_os = "macos"))]
    let pointer_scale = scale;
    let Some((x, _)) = super::input::local_pointer(cursor, position, size, scale, pointer_scale)
    else {
        return false;
    };
    let width = f64::from(size.width) / scale;
    let distance = if right { width - x } else { x };
    expanded || distance <= (width * 0.38).clamp(36., 160.)
}

#[allow(dead_code)] // Shared with the solo host, which has no toss command.
pub(super) fn still_exterior(view: &WebviewWindow, right: bool) -> bool {
    apply(view, Request::Read, &[]).is_ok_and(|reply| {
        !reply.joined && reply.right == right && (0.0..=1.0).contains(&reply.gap)
    })
}

// The motion player already verified all obstacles and placed the entire
// window. Unlike manual docking this must never seek a slot or change sides.
#[allow(dead_code)] // Shared with the solo host, which has no toss command.
pub(super) fn after_throw(
    view: &WebviewWindow,
    right: bool,
    origin: Point,
) -> Result<Reply, &'static str> {
    const UNAVAILABLE: &str = "此侧没有安全空位，已保持全身可见";
    let mut reply = apply(view, Request::Read, &[]).map_err(|_| UNAVAILABLE)?;
    if reply.joined {
        return Err("两屏接缝，已在原侧停下");
    }
    if reply.right != right || !(0.0..=1.0).contains(&reply.gap) {
        return Err(UNAVAILABLE);
    }
    let current = view.current_monitor().ok().flatten().ok_or(UNAVAILABLE)?;
    let size = view.outer_size().map_err(|_| UNAVAILABLE)?;
    reply.before = spot(&Area::from(&current), size, origin);
    Ok(reply)
}

pub(super) fn apply(
    view: &WebviewWindow,
    request: Request,
    peers: &[Peer],
) -> Result<Reply, String> {
    let app = view.app_handle();
    if platform::compatible(app, view.label()) {
        return Err("此桌面无法可靠贴边".into());
    }
    // Suspend a reservation while the compositor owns this window.
    if !view.is_visible().unwrap_or(false)
        || view.is_fullscreen().unwrap_or(false)
        || view.is_minimized().unwrap_or(false)
    {
        return Err("edge-busy".into());
    }
    let monitors = view.available_monitors().map_err(|e| e.to_string())?;
    let current = view
        .current_monitor()
        .map_err(|e| e.to_string())?
        .ok_or("无法定位当前显示器")?;
    let size = view.outer_size().map_err(|e| e.to_string())?;
    let origin = view.outer_position().map_err(|e| e.to_string())?;
    let current_area = Area::from(&current);
    let before = spot(&current_area, size, origin);
    let saved = match &request {
        Request::Dock { preferred, .. } => preferred.as_ref(),
        Request::Restore { point } => Some(point),
        Request::Read => None,
    };
    let target = saved
        .and_then(|point| {
            let mut matches = monitors
                .iter()
                .filter(|m| Area::from(*m).name == point.monitor);
            let first = matches.next()?;
            matches.next().is_none().then_some(first)
        })
        .unwrap_or(&current);
    let area = Area::from(target);
    if !area.usable() || size.width == 0 || size.height == 0 {
        return Err("无法读取显示器工作区".into());
    }
    let wanted = restore(&area, size, saved.unwrap_or(&before));
    let work = Rect::new(area.origin, area.size);
    let old = Rect::new(origin, size);
    let nearest = work.right.abs_diff(old.right) < work.left.abs_diff(old.left);
    let gap = if nearest {
        work.right - old.right
    } else {
        old.left - work.left
    } as f64
        / area.scale;
    let display = Rect::new(*target.position(), *target.size());
    let display_key = format!("{},{}", display.left, display.top);
    let (point, right) = match request {
        Request::Read => {
            return Ok(Reply {
                gap,
                joined: monitors.iter().any(|m| {
                    let other = Rect::new(*m.position(), *m.size());
                    other.across(display, nearest)
                        && old.top < other.bottom
                        && old.bottom > other.top
                }),
                display: display_key,
                point: before.clone(),
                before,
                right: nearest,
            })
        }
        Request::Restore { .. } => (wanted, nearest),
        Request::Dock { right, snap, .. } => {
            let side = right.unwrap_or(nearest);
            let pick = |side: bool| {
                if snap {
                    let gap = if side {
                        work.right - old.right
                    } else {
                        old.left - work.left
                    };
                    if gap > (32. * area.scale).round() as i64 || gap < -i64::from(size.width) {
                        return None;
                    }
                }
                let mut obstacles: Vec<_> = monitors
                    .iter()
                    .map(|m| Rect::new(*m.position(), *m.size()))
                    .filter(|r| r.across(display, side))
                    .map(|r| Rect {
                        left: work.left,
                        right: work.right,
                        ..r
                    })
                    .collect();
                if snap
                    && obstacles
                        .iter()
                        .any(|r| old.top < r.bottom && old.bottom > r.top)
                {
                    return None;
                }
                for other in peers {
                    if !other.view.is_visible().unwrap_or(false)
                        || other.view.is_minimized().unwrap_or(false)
                    {
                        continue;
                    }
                    obstacles.extend(other.occupied()?.into_iter().map(|(p, s)| Rect::new(p, s)));
                }
                slot(work, size, wanted, side, &obstacles).map(|p| (p, side))
            };
            pick(side)
                .or_else(|| {
                    if right.is_none() && !snap {
                        pick(!side)
                    } else {
                        None
                    }
                })
                .ok_or("此侧为拼接边或没有空位，请换一侧或缩小精灵")?
        }
    };
    if point != origin {
        view.set_position(area.native(point))
            .map_err(|e| e.to_string())?;
    }
    Ok(Reply {
        gap,
        joined: false,
        display: display_key,
        before,
        point: spot(&area, size, point),
        right,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: i32, y: i32, w: u32, h: u32) -> Rect {
        Rect::new(Point::new(x, y), Size::new(w, h))
    }

    #[test]
    fn shared_seam_blocks_only_the_adjacent_span() {
        let work = rect(-1600, -300, 1600, 1200);
        let adjacent = rect(0, 0, 1920, 1080);
        assert!(adjacent.across(work, true));
        assert!(!adjacent.across(work, false));
        let seam = Rect {
            left: work.left,
            right: work.right,
            ..adjacent
        };
        let point = Point::new(-210, 30);
        assert_eq!(
            slot(work, Size::new(200, 200), point, true, &[seam]),
            Some(Point::new(-200, -200))
        );
        assert_eq!(slot(work, Size::new(200, 301), point, true, &[seam]), None);
    }

    #[test]
    fn three_occupants_then_no_more_room() {
        let work = rect(-600, 0, 600, 600);
        let mut others = vec![];
        for y in [200, 0, 400] {
            let p = slot(
                work,
                Size::new(160, 200),
                Point::new(0, 200),
                false,
                &others,
            )
            .unwrap();
            assert_eq!(p, Point::new(-600, y));
            others.push(rect(p.x, p.y, 160, 200));
        }
        assert_eq!(
            slot(
                work,
                Size::new(160, 200),
                Point::new(0, 200),
                false,
                &others
            ),
            None
        );
        assert_eq!(
            slot(work, Size::new(601, 300), Point::new(0, 200), true, &[]),
            None
        );
    }

    #[test]
    fn scale_range_stays_in_a_negative_work_area() {
        let work = rect(-2560, -1500, 2560, 1440);
        for scale in [0.5_f64, 1., 2., 5.] {
            for dpi in [1_f64, 1.25, 1.5] {
                let size = Size::new(
                    ((176. * scale).max(160.) * dpi).round() as u32,
                    ((164. * scale + 36.) * dpi).round() as u32,
                );
                for right in [false, true] {
                    let point = slot(work, size, Point::new(200, 10), right, &[]).unwrap();
                    let placed = Rect::new(point, size);
                    assert_eq!(placed.bottom, work.bottom);
                    assert!(placed.top >= work.top);
                    assert!(placed.left >= work.left && placed.right <= work.right);
                }
            }
        }
    }

    #[test]
    fn restore_fraction_survives_dpi_and_size_changes() {
        let area = Area {
            name: "left".into(),
            origin: Point::new(-1800, -100),
            size: Size::new(1800, 1400),
            scale: 1.5,
        };
        let small = Size::new(240, 180);
        let saved = spot(&area, small, Point::new(-1020, 510));
        assert_eq!(restore(&area, small, &saved), Point::new(-1020, 510));
        let smaller = Area { scale: 1., ..area };
        assert_eq!(
            restore(&smaller, Size::new(880, 856), &saved),
            Point::new(-1340, 172)
        );
    }

    #[test]
    fn copy_group_leaves_transparent_spans_available_at_both_screen_edges() {
        let work = rect(0, 0, 1920, 1040);
        let size = Size::new(176, 200);
        let peers: Vec<_> = super::super::members::separated_members(1.)
            .into_iter()
            .map(|(p, s)| Rect::new(p, s))
            .collect();
        for (right, x) in [(false, 0), (true, 1744)] {
            let wanted = Point::new(x, 420);
            assert_eq!(slot(work, size, wanted, right, &peers), Some(wanted));
        }
        assert_eq!(
            slot(work, size, Point::new(0, 0), false, &peers),
            Some(Point::new(0, 164))
        );
        assert_eq!(
            slot(work, size, Point::new(1744, 840), true, &peers),
            Some(Point::new(1744, 640))
        );
    }
}
