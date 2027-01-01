//! Input regions for the composited X11 backend.
use super::super::platform::Platform;
use super::{Mask, Masks};
use gtk::{
    prelude::{WidgetExt, WidgetExtManual},
    ApplicationWindow,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

impl Mask {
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

fn refresh(widget: &ApplicationWindow, app: &AppHandle, label: &str) {
    let mask = app.state::<Masks>().read(label);
    if let Some(regions) = &app.state::<Platform>().regions {
        if let Some(surface) = widget.window() {
            regions.apply(&surface, &mask, widget.scale_factor());
        }
    } else {
        widget.input_shape_combine_region(mask.region().as_ref());
    }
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
            // Set the empty shape on the real X11 surface before it is mapped.
            if watch && target.state::<Platform>().regions.is_some() && !native.is_realized() {
                native.realize();
            }
            refresh(&native, target.app_handle(), target.label());
            if watch {
                // Some X11 window managers create a full input frame around a
                // client already shaped before MapNotify. Reapply the latest
                // mask after each map, without retaining the webview itself.
                let app = target.app_handle().clone();
                let label = target.label().to_owned();
                let reapply = move |widget: &ApplicationWindow, scaled: bool| {
                    refresh(widget, &app, &label);
                    // WebKit may skip media queries until the next gesture
                    // when only GTK's scale changes. Wake this window only.
                    if scaled {
                        let _ = app.emit_to(label.as_str(), "pet-scale-changed", ());
                    }
                };
                let scaled = reapply.clone();
                native.connect_scale_factor_notify(move |widget| scaled(widget, true));
                native.connect_map_event(move |widget, _| {
                    reapply(widget, false);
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
