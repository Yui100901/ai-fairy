//! Input regions for the composited X11 backend.
use super::{Mask, Masks};
use gdkx11::{
    x11::xlib::{Display, Window, XRectangle},
    X11Display, X11Window,
};
use gtk::{
    prelude::{Cast, WidgetExt, WidgetExtManual},
    ApplicationWindow,
};
use tauri::{AppHandle, Manager, WebviewWindow};

impl Mask {
    fn unrestricted(&self) -> bool {
        self.interacting || (self.published && self.rows.is_empty())
    }

    // No shape for controls. An empty shape while loading or when a new
    // scale has invalidated a prior physical map but not repainted yet.
    fn device_region(&self, scale: i32) -> Option<Vec<XRectangle>> {
        if self.unrestricted() {
            return None;
        }
        let mut rects = Vec::new();
        if scale == 2 && self.physical {
            for (y, row) in self.rows.iter().enumerate() {
                rects.extend(
                    row.as_chunks::<2>()
                        .0
                        .iter()
                        .map(|&[left, right]| XRectangle {
                            x: left as i16,
                            y: y as i16,
                            width: right - left,
                            height: 1,
                        }),
                );
            }
        }
        Some(rects)
    }

    fn region(&self) -> Option<gtk::cairo::Region> {
        use gtk::cairo::{RectangleInt, Region};
        if self.unrestricted() {
            return None;
        }
        let rectangles: Vec<_> = self
            .rows
            .iter()
            .enumerate()
            .flat_map(|(y, row)| {
                row.as_chunks::<2>().0.iter().map(move |pair| {
                    RectangleInt::new(
                        i32::from(pair[0]),
                        y as i32,
                        i32::from(pair[1] - pair[0]),
                        1,
                    )
                })
            })
            .collect();
        Some(Region::create_rectangles(&rectangles))
    }
}

// GTK accepts integer logical cells. The X Shape extension used by GDK
// accepts physical pixels and can keep two adjacent subpixels independent.
#[link(name = "Xext")]
extern "C" {
    fn XShapeCombineMask(
        display: *mut Display,
        destination: Window,
        kind: i32,
        x: i32,
        y: i32,
        source: gdkx11::x11::xlib::Pixmap,
        operation: i32,
    );
    fn XShapeCombineRectangles(
        display: *mut Display,
        destination: Window,
        kind: i32,
        x: i32,
        y: i32,
        rectangles: *mut XRectangle,
        count: i32,
        operation: i32,
        ordering: i32,
    );
}

fn pixels(widget: &ApplicationWindow, mask: &Mask) -> bool {
    let Some(surface) = widget.window() else {
        return false;
    };
    let display = surface.display();
    let (Some(window), Some(x11)) = (
        surface.downcast_ref::<X11Window>(),
        display.downcast_ref::<X11Display>(),
    ) else {
        return false;
    };
    if surface.is_destroyed() {
        return false;
    }
    // Keep GTK's local filter unset throughout doubled input, including
    // the first transparent map. Resetting it here would briefly remove the
    // server shape before each replacement.
    let rects = mask.device_region(widget.scale_factor());
    const INPUT: i32 = 2;
    const SET: i32 = 0;
    const YX_SORTED: i32 = 2;
    // SAFETY: this is GTK's main thread. Borrow the realized local window and
    // its own Xlib display for this call only. The bounds checked in set_rows
    // fit XRectangle and the ordered array is live until Xlib copies it.
    unsafe {
        if let Some(mut rects) = rects {
            XShapeCombineRectangles(
                x11.xdisplay(),
                window.xid(),
                INPUT,
                0,
                0,
                rects.as_mut_ptr(),
                rects.len() as i32,
                SET,
                YX_SORTED,
            );
        } else {
            // A zero pixmap removes the shape even if GTK did not install it.
            XShapeCombineMask(x11.xdisplay(), window.xid(), INPUT, 0, 0, 0, SET);
        }
    }
    true
}

fn refresh(widget: &ApplicationWindow, app: &AppHandle, label: &str) {
    let mask = app.state::<Masks>().read(label);
    let direct =
        mask.physical || (widget.scale_factor() == 2 && mask.rows.iter().all(Vec::is_empty));
    if direct && pixels(widget, &mask) {
        return;
    }
    widget.input_shape_combine_region(mask.region().as_ref());
}

pub(crate) fn shape(window: &WebviewWindow, watch: bool) -> Result<(), String> {
    if super::super::platform::compatible(window.app_handle(), window.label()) {
        return Ok(());
    }
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(native) = target.gtk_window() else {
                return;
            };
            // Realize before pre-map input so GTK never caches an empty
            // logical filter while waiting for a native X11 surface.
            if watch && !native.is_realized() {
                native.realize();
            }
            refresh(&native, target.app_handle(), target.label());
            if watch {
                // Some X11 window managers create a full input frame around a
                // client already shaped before MapNotify. Reapply the latest
                // mask after each map, without retaining the webview itself.
                let app = target.app_handle().clone();
                let label = target.label().to_owned();
                native.connect_map_event(move |widget, _| {
                    refresh(widget, &app, &label);
                    gtk::glib::Propagation::Proceed
                });
            }
        })
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn doubled_input_keeps_subpixels_and_lock_state_independent() {
        let mut mask = Mask::default();
        assert!(mask.device_region(2).unwrap().is_empty());
        mask.publish(vec![vec![0, 1, 2, 3], vec![3, 4]]);
        mask.physical = true;
        let pixels = mask.device_region(2).unwrap();
        let values: Vec<_> = pixels
            .iter()
            .map(|r| (r.x, r.y, r.width, r.height))
            .collect();
        assert_eq!(values, [(0, 0, 1, 1), (2, 0, 1, 1), (3, 1, 1, 1)]);
        assert!(mask.device_region(1).unwrap().is_empty());
        mask.interacting = true;
        assert!(mask.device_region(2).is_none());
        mask.interacting = false;
        assert_eq!(mask.device_region(2).unwrap().len(), 3);
        mask.publish(vec![vec![]; 400]);
        assert!(mask.device_region(2).unwrap().is_empty());
        mask.publish(vec![]);
        assert!(mask.device_region(2).is_none());
    }

    #[test]
    fn gtk_input_waits_for_the_first_frame_of_each_opening() {
        let masks = Masks::default();
        let region = |label| masks.read(label).region();
        assert!(region("first").unwrap().is_empty());
        masks.update("first", |m| m.interacting = false);
        assert!(region("first").unwrap().is_empty());
        masks.remove("first");

        // A delayed publication for a retired opening cannot shape its replacement.
        masks.update("first", |m| m.publish(vec![]));
        assert!(region("second").unwrap().is_empty());
        masks.update("second", |m| m.publish(vec![vec![4, 8]]));
        let visible = region("second").unwrap();
        assert!(visible.contains_point(4, 0));
        assert!(!visible.contains_point(8, 0));
        masks.update("second", |m| m.interacting = true);
        assert!(region("second").is_none());
        masks.update("second", |m| m.interacting = false);
        assert_eq!(region("second").unwrap(), visible);

        for _ in 0..2 {
            masks.update("second", |m| m.publish(vec![vec![]; 200]));
            assert!(region("second").unwrap().is_empty());
        }
        masks.update("second", |m| m.publish(vec![]));
        assert!(region("second").is_none(), "explicit error controls");
        masks.remove("second");
        assert!(region("second").unwrap().is_empty());
    }
}
