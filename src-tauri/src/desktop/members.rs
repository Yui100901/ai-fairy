//! One transparent surface, one stable slot per member. The host owns screen
//! coordinates. Neither coordinates nor window labels come from the WebView.
use super::surface::{grid_cells, grid_size, Area};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Mutex};
use tauri::{Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

#[derive(Default)]
pub(super) struct Positions(Mutex<HashMap<String, Vec<Slot>>>);

#[derive(Clone)]
struct Slot {
    area: Area,
    // Logical offsets from this display's work area. Slot zero describes the
    // ordinary single window, including its horizontal padding.
    x: f64,
    y: f64,
    fit: f64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Drag {
    member: Option<usize>, // None = explicit group handle
    anchor: [f64; 2],
    #[serde(default)]
    mouse: bool,
}

#[derive(Serialize, Debug, PartialEq)]
struct Member {
    left: f64,
    top: f64,
    size: f64,
}

#[derive(Serialize)]
pub struct Projection {
    members: Vec<Member>,
    width: f64,
    height: f64,
}

// Cocoa's global coordinate space is measured in points. In particular,
// a Retina screen can be adjacent to a non-Retina one at a negative origin.
fn unit(scale: f64) -> f64 {
    if cfg!(target_os = "macos") {
        1.
    } else {
        scale
    }
}

fn screen(a: &Area) -> [f64; 4] {
    let factor = unit(a.scale) / a.scale;
    [
        f64::from(a.origin.x),
        f64::from(a.origin.y),
        f64::from(a.size.width),
        f64::from(a.size.height),
    ]
    .map(|n| n * factor)
}

fn nearest(areas: &[Area], x: f64, y: f64) -> &Area {
    let distance = |a: &Area| {
        let [l, t, w, h] = screen(a);
        (x - x.clamp(l, l + w - 1.)).hypot(y - y.clamp(t, t + h - 1.))
    };
    areas
        .iter()
        .min_by(|a, b| distance(a).total_cmp(&distance(b)))
        .unwrap()
}

impl Slot {
    fn point(&self) -> [f64; 2] {
        let [l, t, ..] = screen(&self.area);
        let u = unit(self.area.scale);
        [(l + self.x * u).round(), (t + self.y * u).round()]
    }

    fn locate(&mut self, area: &Area, x: f64, y: f64) {
        let [l, t, ..] = screen(area);
        self.area = area.clone();
        self.x = (x - l) / unit(area.scale);
        self.y = (y - t) / unit(area.scale);
    }

    // The requested size survives both DPI changes and temporary clamping.
    fn frame(&self, scale: f64, original: bool) -> [f64; 3] {
        let single = grid_size(&[scale], Some(&self.area));
        let edge = ((164. * scale).round() * self.fit)
            .round()
            .min(single.height - 36.)
            .min(single.width)
            .max(1.);
        if original && self.fit >= 1. {
            [single.width, single.height, edge]
        } else {
            [edge, edge + 36., edge]
        }
    }

    fn reconcile(&mut self, areas: &[Area], scale: f64, original: bool) {
        let [x, y] = self.point();
        let area = areas
            .iter()
            .find(|a| a.name == self.area.name && a.origin == self.area.origin)
            .or_else(|| areas.iter().find(|a| a.name == self.area.name))
            .unwrap_or_else(|| nearest(areas, x, y));
        self.area = area.clone();
        let [w, h, _] = self.frame(scale, original);
        self.x = self
            .x
            .clamp(0., (f64::from(area.size.width) / area.scale - w).max(0.));
        self.y = self
            .y
            .clamp(0., (f64::from(area.size.height) / area.scale - h).max(0.));
    }

    fn member(&self, scale: f64, original: bool) -> Member {
        let [x, y] = self.point();
        let [w, _, size] = self.frame(scale, original);
        let u = unit(self.area.scale);
        Member {
            left: x + ((w - size) / 2.).floor() * u,
            top: y,
            size: (size * u).round().max(1.),
        }
    }
}

pub(super) type Footprint = (PhysicalPosition<i32>, PhysicalSize<u32>);

pub(super) struct Peer {
    pub view: WebviewWindow,
    pub id: String,
    pub scales: Vec<f64>,
}

impl Peer {
    pub(super) fn occupied(&self) -> Option<Vec<Footprint>> {
        let window = (
            self.view.outer_position().ok()?,
            self.view.outer_size().ok()?,
        );
        if window.1.width == 0 || window.1.height == 0 {
            return None;
        }
        if self.scales.len() < 2 {
            return Some(vec![window]);
        }
        let scale = self.view.scale_factor().unwrap_or_default();
        Some(
            self.view
                .state::<Positions>()
                .occupied(&self.id, &self.scales, window, scale),
        )
    }
}

impl Positions {
    // Use the same projection as the shared WebView, in physical pixels.
    // Never open a gap against a stale, partial or not-yet-placed layout.
    fn occupied(&self, id: &str, scales: &[f64], window: Footprint, scale: f64) -> Vec<Footprint> {
        let all = self.0.lock().unwrap();
        let Some(slots) = all.get(id) else {
            return vec![window];
        };
        if scales.len() < 2 || slots.len() != scales.len() || !scale.is_finite() || scale <= 0. {
            return vec![window];
        }
        let [left, top, width, height] = bounds(slots, scales);
        let factor = scale / unit(scale);
        let (origin, size) = window;
        if [
            (left * factor).round(),
            (top * factor).round(),
            (width * factor).round(),
            (height * factor).round(),
        ] != [
            f64::from(origin.x),
            f64::from(origin.y),
            f64::from(size.width),
            f64::from(size.height),
        ] {
            return vec![window];
        }
        slots
            .iter()
            .zip(scales)
            .enumerate()
            .map(|(i, (slot, &scale))| {
                let m = slot.member(scale, i == 0);
                let x = (m.left - left) * factor;
                let y = (m.top - top) * factor;
                let side = m.size * factor;
                (
                    PhysicalPosition::new(
                        origin.x.saturating_add(x.floor() as i32),
                        origin.y.saturating_add(y.floor() as i32),
                    ),
                    PhysicalSize::new(
                        ((x + side).ceil() - x.floor()) as u32,
                        ((y + side).ceil() - y.floor()) as u32,
                    ),
                )
            })
            .collect()
    }

    pub(super) fn retain(&self, keep: impl Fn(&str) -> bool) {
        self.0.lock().unwrap().retain(|id, _| keep(id));
    }

    pub(super) fn truncate(&self, id: &str, count: usize) {
        let mut all = self.0.lock().unwrap();
        if count < 2 {
            all.remove(id);
        } else if let Some(slots) = all.get_mut(id) {
            slots.truncate(count);
        }
    }

    pub(super) fn original(&self, id: &str) -> Option<(Area, PhysicalPosition<i32>)> {
        let all = self.0.lock().unwrap();
        let slot = all.get(id)?.first()?;
        let a = &slot.area;
        Some((
            a.clone(),
            PhysicalPosition::new(
                a.origin.x + (slot.x * a.scale).round() as i32,
                a.origin.y + (slot.y * a.scale).round() as i32,
            ),
        ))
    }
}

fn arrange(slots: &mut Vec<Slot>, areas: &[Area], scales: &[f64], start: [f64; 2]) {
    slots.truncate(scales.len());
    for (i, slot) in slots.iter_mut().enumerate() {
        if scales.len() == 1 {
            slot.fit = 1.;
        }
        slot.reconcile(areas, scales[i], i == 0);
    }
    if slots.len() == scales.len() {
        return;
    }
    let [x, y] = slots.first().map(Slot::point).unwrap_or(start);
    let area = nearest(areas, x, y);
    let [l, t, w, h] = screen(area);
    let u = unit(area.scale);
    let grid = grid_size(scales, Some(area));
    let (cols, side) = grid_cells(scales, grid.width, grid.height);
    let edge = (164. * scales.iter().copied().fold(0.5, f64::max)).round() + 8.;
    let left = x.clamp(l, (l + w - grid.width * u).max(l));
    let top = y.clamp(t, (t + h - grid.height * u).max(t));
    for i in slots.len()..scales.len() {
        let mut slot = Slot {
            area: area.clone(),
            x: 0.,
            y: 0.,
            fit: if scales.len() == 1 { 1. } else { side / edge },
        };
        if i == 0 {
            slot.locate(area, x, y);
        } else {
            let inset = ((side - slot.frame(scales[i], false)[2]) / 2.).floor();
            // Prefer an empty cell. When survivors cover several cells,
            // maximize separation instead of stacking new copies at the end.
            let mut best = (-1., 0., 0.);
            for n in (i..scales.len()).chain(0..i) {
                slot.locate(
                    area,
                    left + ((n % cols) as f64 * side + inset) * u,
                    top + ((n / cols) as f64 * side + inset) * u,
                );
                let candidate = slot.member(scales[i], false);
                let mut distance = f64::INFINITY;
                let mut empty = true;
                for (j, other) in slots.iter().enumerate() {
                    let m = other.member(scales[j], j == 0);
                    let dx = (m.left - candidate.left + (m.size - candidate.size) / 2.).abs();
                    let dy = (m.top - candidate.top + (m.size - candidate.size) / 2.).abs();
                    let gap = dx.max(dy);
                    empty &= gap >= (m.size + candidate.size) / 2.;
                    distance = distance.min(gap);
                }
                if empty || distance > best.0 {
                    best = (distance, slot.x, slot.y);
                }
                if empty {
                    break;
                }
            }
            (_, slot.x, slot.y) = best;
        }
        slot.reconcile(areas, scales[i], i == 0);
        slots.push(slot);
    }
}

fn bounds(slots: &[Slot], scales: &[f64]) -> [f64; 4] {
    let mut left = f64::INFINITY;
    let mut top = f64::INFINITY;
    let mut right = f64::NEG_INFINITY;
    let mut bottom = f64::NEG_INFINITY;
    for (i, slot) in slots.iter().enumerate() {
        let [x, y] = slot.point();
        let [w, h, _] = slot.frame(scales[i], i == 0);
        left = left.min(x);
        top = top.min(y);
        right = right.max(x + w * unit(slot.area.scale));
        bottom = bottom.max(y + h * unit(slot.area.scale));
    }
    [left, top, (right - left).ceil(), (bottom - top).ceil()]
}

fn move_to(
    slots: &mut [Slot],
    areas: &[Area],
    scales: &[f64],
    drag: &Drag,
    cursor: [f64; 2],
) -> Result<(), String> {
    let [ax, ay] = drag.anchor;
    let [x, y] = cursor;
    if !drag.anchor.iter().all(|n| (0.0..=1.).contains(n)) || !cursor.iter().all(|n| n.is_finite())
    {
        return Err("拖动位置无效".into());
    }
    if let Some(i) = drag.member {
        let slot = slots.get_mut(i).ok_or("分身已收回")?;
        let area = nearest(areas, x, y);
        slot.area = area.clone();
        let [w, _, size] = slot.frame(scales[i], i == 0);
        let u = unit(area.scale);
        slot.locate(
            area,
            x - u * (ax * size + ((w - size) / 2.).floor()),
            y - u * ay * size,
        );
        slot.reconcile(areas, scales[i], i == 0);
    } else {
        let [l, t, w, h] = bounds(slots, scales);
        let (mut dx, mut dy) = (x - ax * w - l, y - ay * h - t);
        let area = nearest(areas, x, y);
        if slots.iter().all(|s| s.area == *area) {
            // Keep the formation intact when the handle reaches an edge.
            let [left, top, width, height] = screen(area);
            dx = dx.clamp(left - l, (left + width - w - l).max(left - l));
            dy = dy.clamp(top - t, (top + height - h - t).max(top - t));
        }
        for (i, slot) in slots.iter_mut().enumerate() {
            let [px, py] = slot.point();
            let m = slot.member(scales[i], i == 0);
            let area = nearest(areas, m.left + dx + m.size / 2., m.top + dy + m.size / 2.);
            slot.locate(area, px + dx, py + dy);
            slot.reconcile(areas, scales[i], i == 0);
        }
    }
    Ok(())
}

pub(super) const MAX_SPAN: u16 = 16384;

// Both hosts serialize this request with changes to the group. On X11
// the GTK sample itself must also be taken while the mouse is down.
pub(super) async fn place(
    view: &WebviewWindow,
    id: &str,
    scales: &[f64],
    drag: Option<Drag>,
) -> Result<Option<Projection>, String> {
    let sample = if let Some(request) = drag {
        let point = if request.mouse && view.state::<super::platform::Platform>().track_drag() {
            let Some(point) = super::drag::held_cursor(view).await? else {
                return Ok(None);
            };
            point
        } else {
            let error = || "无法更新分身位置";
            let cursor = view.cursor_position().map_err(|_| error())?;
            let mut point = [cursor.x, cursor.y];
            if cfg!(target_os = "macos") {
                let primary = view.primary_monitor().ok().flatten().ok_or_else(error)?;
                point = point.map(|n| n / primary.scale_factor());
            }
            point
        };
        Some((request, point))
    } else {
        None
    };
    update(view, id, scales, sample).map(Some)
}

pub(super) fn update(
    view: &WebviewWindow,
    id: &str,
    scales: &[f64],
    drag: Option<(Drag, [f64; 2])>,
) -> Result<Projection, String> {
    let error = || "无法更新分身位置".to_owned();
    if !(1..=64).contains(&scales.len())
        || (drag.is_some() && (scales.len() == 1 || !view.is_visible().unwrap_or(false)))
    {
        return Err(error());
    }
    let areas: Vec<_> = view
        .available_monitors()
        .map_err(|_| error())?
        .iter()
        .map(Area::from)
        .filter(Area::usable)
        .collect();
    if areas.is_empty() {
        return Err(error());
    }
    let state = view.state::<Positions>();
    let mut slots = state.0.lock().unwrap().get(id).cloned().unwrap_or_default();
    let scale = view.scale_factor().map_err(|_| error())?;
    let origin = view.outer_position().map_err(|_| error())?;
    let start = [f64::from(origin.x), f64::from(origin.y)].map(|n| n * unit(scale) / scale);
    arrange(&mut slots, &areas, scales, start);
    if let Some((request, point)) = drag {
        move_to(&mut slots, &areas, scales, &request, point)?;
    }
    let [left, top, w, h] = bounds(&slots, scales);
    if w.max(h) > f64::from(MAX_SPAN) {
        return Err(error());
    }
    let destination = nearest(&areas, left, top);
    if start != [left, top] {
        let factor = destination.scale / unit(destination.scale);
        view.set_position(destination.native(PhysicalPosition::new(
            (left * factor).round() as i32,
            (top * factor).round() as i32,
        )))
        .map_err(|_| error())?;
    }
    let scale = view.scale_factor().map_err(|_| error())?;
    let u = unit(scale);
    let size = PhysicalSize::new(
        (w * scale / u).round() as u32,
        (h * scale / u).round() as u32,
    );
    if view.inner_size().ok() != Some(size) {
        super::surface::resize(view, size).map_err(|_| error())?;
    }
    let members = slots
        .iter()
        .enumerate()
        .map(|(i, slot)| {
            let m = slot.member(scales[i], i == 0);
            Member {
                left: (m.left - left) / u,
                top: (m.top - top) / u,
                size: m.size / u,
            }
        })
        .collect();
    if scales.len() == 1 {
        state.truncate(id, 1);
    } else {
        state.0.lock().unwrap().insert(id.to_owned(), slots);
    }
    Ok(Projection {
        members,
        width: w / u,
        height: h / u,
    })
}

#[cfg(test)]
pub(super) fn separated_members(scale: f64) -> Vec<Footprint> {
    let window = (
        PhysicalPosition::new(0, 0),
        PhysicalSize::new((1920. * scale) as u32, (1040. * scale) as u32),
    );
    let area = Area {
        name: "main".into(),
        origin: window.0,
        size: window.1,
        scale,
    };
    let positions = Positions::default();
    let original = Slot {
        area,
        x: 0.,
        y: 0.,
        fit: 1.,
    };
    let copy = Slot {
        x: 1756.,
        y: 840.,
        ..original.clone()
    };
    positions
        .0
        .lock()
        .unwrap()
        .insert("a".into(), vec![original, copy]);
    positions.occupied("a", &[1., 1.], window, scale)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen_at(name: &str, x: i32, scale: f64) -> Area {
        Area {
            name: name.into(),
            origin: PhysicalPosition::new(x, 0),
            size: PhysicalSize::new((1920. * scale) as u32, (1040. * scale) as u32),
            scale,
        }
    }

    fn drag(member: Option<usize>) -> Drag {
        Drag {
            member,
            anchor: [0.5, 0.5],
            mouse: false,
        }
    }

    #[test]
    fn group_mouse_requests_keep_coordinates_native_and_accept_existing_inputs() {
        use serde_json::{from_value, json};
        let mut request = json!({"member":1,"anchor":[0.5,0.5]});
        assert!(!from_value::<Drag>(request.clone()).unwrap().mouse);
        request["mouse"] = json!(true);
        assert!(from_value::<Drag>(request.clone()).unwrap().mouse);
        for key in ["point", "cursor", "target", "window", "pressed"] {
            let mut extra = request.clone();
            extra[key] = json!(1);
            assert!(from_value::<Drag>(extra).is_err());
        }
    }

    #[test]
    fn moving_each_member_rebases_the_window_without_moving_its_neighbors() {
        let areas = [screen_at("main", 0, 1.)];
        let scales = [1., 0.75, 1.5];
        let mut slots = Vec::new();
        arrange(&mut slots, &areas, &scales, [520., 360.]);
        for (i, point) in [(1, [80., 80.]), (0, [1370., 810.]), (2, [400., 810.])] {
            let before = slots.iter().map(Slot::point).collect::<Vec<_>>();
            move_to(&mut slots, &areas, &scales, &drag(Some(i)), point).unwrap();
            let [l, t, w, h] = bounds(&slots, &scales);
            for (j, slot) in slots.iter().enumerate() {
                let m = slot.member(scales[j], j == 0);
                assert!(
                    m.left >= l
                        && m.top >= t
                        && m.left + m.size <= l + w
                        && m.top + m.size <= t + h
                );
                if j == i {
                    assert_ne!(slot.point(), before[j]);
                    assert!((m.left + m.size / 2. - point[0]).abs() <= 1.);
                } else {
                    assert_eq!(slot.point(), before[j]);
                }
            }
        }
        let original = slots[0].point();
        let copy = slots[1].point();
        arrange(&mut slots, &areas, &[1., 0.5], [0., 0.]);
        assert_eq!(slots[0].point(), original);
        assert_eq!(slots[1].point(), copy);
        assert_eq!(slots[1].member(0.5, false).size, 82.);
        arrange(&mut slots, &areas, &[1.], [0., 0.]);
        assert_eq!(slots.len(), 1);
        assert_eq!(slots[0].point(), original);
    }

    #[test]
    fn restoring_on_mixed_dpi_screens_and_removing_a_display_keeps_each_member_visible() {
        let mut areas = [screen_at("main", 0, 1.), screen_at("left", -2880, 1.5)];
        let scales = [1., 1.];
        let mut slots = Vec::new();
        arrange(&mut slots, &areas, &scales, [100., 200.]);
        move_to(&mut slots, &areas, &scales, &drag(Some(1)), [-920., 250.]).unwrap();
        let left = slots[1].member(1., false);
        assert_eq!(left.size, 164. * unit(1.5));
        assert_eq!(slots[1].area.name, "left");
        assert_eq!(slots[0].point(), [100., 200.]);
        areas[1] = screen_at("left", -1920, 1.);
        arrange(&mut slots, &areas, &scales, [22., 11.]);
        assert_eq!(slots[1].member(1., false).size, 164.);
        assert!(slots[1].point()[0] < 0.);
        arrange(&mut slots, &areas[..1], &scales, [11., 17.]);
        assert_eq!(slots[0].point(), [100., 200.]);
        let [l, t, w, h] = bounds(&slots, &scales);
        assert!(l >= 0. && t >= 0. && l + w <= 1920. && t + h <= 1040.);
    }

    #[test]
    fn group_handle_moves_all_members_and_only_the_original_is_remembered_per_owner() {
        let areas = [screen_at("main", 0, 1.)];
        let scales = [1., 1.];
        let mut slots = Vec::new();
        arrange(&mut slots, &areas, &scales, [100., 200.]);
        let [l, t, w, h] = bounds(&slots, &scales);
        let before = slots[1].point();
        move_to(
            &mut slots,
            &areas,
            &scales,
            &drag(None),
            [l + w / 2. + 50., t + h / 2. + 90.],
        )
        .unwrap();
        assert_eq!(slots[1].point(), [before[0] + 50., before[1] + 90.]);
        let mut at_edge = slots.clone();
        move_to(&mut at_edge, &areas, &scales, &drag(None), [0., 0.]).unwrap();
        assert_eq!(
            at_edge[1].point()[0] - at_edge[0].point()[0],
            slots[1].point()[0] - slots[0].point()[0]
        );
        let positions = Positions::default();
        positions
            .0
            .lock()
            .unwrap()
            .insert("a".into(), slots.clone());
        move_to(&mut slots, &areas, &scales, &drag(Some(0)), [900., 400.]).unwrap();
        positions.0.lock().unwrap().insert("b".into(), slots);
        assert_eq!(
            positions.original("a").unwrap().1,
            PhysicalPosition::new(150, 290)
        );
        positions.truncate("b", 1);
        assert!(positions.original("b").is_none());
        assert!(positions.original("a").is_some());
        positions.retain(|_| false);
        assert!(positions.original("a").is_none());
    }

    #[test]
    fn pure_slot_bounds_accept_the_last_index_and_reject_removed_members_and_bad_anchors() {
        let areas = [screen_at("main", 0, 1.)];
        let mut slots = Vec::new();
        let scales = [1.; 64];
        arrange(&mut slots, &areas, &scales, [0., 0.]);
        assert_eq!(slots.len(), 64);
        for (i, slot) in slots.iter().enumerate() {
            let m = slot.member(scales[i], i == 0);
            for (j, other) in slots[..i].iter().enumerate() {
                let p = other.member(scales[j], j == 0);
                assert!(
                    p.left + p.size <= m.left
                        || m.left + m.size <= p.left
                        || p.top + p.size <= m.top
                        || m.top + m.size <= p.top
                );
            }
        }
        let mut expanded = Vec::new();
        arrange(&mut expanded, &areas, &scales[..2], [15., 23.]);
        arrange(&mut expanded, &areas, &scales, [15., 23.]);
        for (i, slot) in expanded.iter().enumerate() {
            assert!(expanded[..i].iter().all(|p| p.point() != slot.point()));
        }
        move_to(&mut slots, &areas, &scales, &drag(Some(63)), [1700., 900.]).unwrap();
        let before = slots[63].point();
        assert!(move_to(&mut slots, &areas, &scales, &drag(Some(64)), [100., 100.]).is_err());
        let mut invalid = drag(Some(63));
        invalid.anchor[0] = f64::NAN;
        assert!(move_to(&mut slots, &areas, &scales, &invalid, [100., 100.]).is_err());
        assert_eq!(before, slots[63].point());
        arrange(&mut slots, &areas, &scales[..1], [0., 0.]);
        assert_eq!(slots[0].member(1., true).size, 164.);
    }

    #[test]
    fn obstacles_match_rendered_members_across_dpi_and_reject_stale_layouts() {
        for dpi in [1., 1.5, 2.] {
            let actual = separated_members(dpi);
            assert_eq!(actual.len(), 2);
            let side = (164. * dpi) as u32;
            assert_eq!(
                actual[0],
                (
                    PhysicalPosition::new((6. * dpi) as i32, 0),
                    PhysicalSize::new(side, side)
                )
            );
            assert_eq!(
                actual[1],
                (
                    PhysicalPosition::new((1756. * dpi) as i32, (840. * dpi) as i32),
                    PhysicalSize::new(side, side)
                )
            );
        }
        let positions = Positions::default();
        let scales = [1., 0.5];
        let areas = [screen_at("secondary", -1920, 1.)];
        let mut slots = vec![];
        arrange(&mut slots, &areas, &scales, [-1920., 0.]);
        move_to(&mut slots, &areas, &scales, &drag(Some(1)), [-400., 500.]).unwrap();
        let [x, y, w, h] = bounds(&slots, &scales);
        let window = (
            PhysicalPosition::new(x as i32, y as i32),
            PhysicalSize::new(w as u32, h as u32),
        );
        assert_eq!(positions.occupied("a", &scales, window, 1.), vec![window]);
        positions.0.lock().unwrap().insert("a".into(), slots);
        let moved = positions.occupied("a", &scales, window, 1.);
        assert_eq!(
            moved[1],
            (PhysicalPosition::new(-441, 459), PhysicalSize::new(82, 82))
        );
        let stale = (PhysicalPosition::new(-1600, 0), window.1);
        assert_eq!(positions.occupied("a", &scales, stale, 1.), vec![stale]);
        assert_eq!(
            positions.occupied("a", &[1., 1., 1.], window, 1.),
            vec![window]
        );
        positions.truncate("a", 1);
        assert_eq!(positions.occupied("a", &scales, window, 1.), vec![window]);
        assert_eq!(positions.occupied("a", &[1.], window, 1.), vec![window]);
    }
}
