//! One server-side ShapeInput writer for the lifetime of a capable X11 connection.
//! Installing a GTK logical region as well would leave a second, stale event filter.
use super::Mask;
use gdkx11::{X11Display, X11Window};
use gtk::{gdk, prelude::Cast};
use x11_dl::{
    xfixes,
    xlib::{self, XRectangle},
};

pub(crate) struct Regions {
    api: xfixes::Xlib,
    batch: usize,
}

// XFixes 2 introduced regions. Limits are in four-byte units: reserve
// header space, count two units per rectangle and never require BIG-REQUESTS.
fn batch_size(major: i32, units: std::ffi::c_long) -> Option<usize> {
    let count = (usize::try_from(units).ok()?.checked_sub(4)? / 2).min(32_500);
    (major >= 2 && count != 0).then_some(count)
}

impl Regions {
    // Probe once, on GTK's main thread. No display or native window is retained.
    // Missing library, symbols or server support keep the entire session on GTK.
    pub(crate) fn open(display: &gdk::Display) -> Option<Self> {
        if display.is_closed() {
            return None;
        }
        let display = display.downcast_ref::<X11Display>()?;
        let api = xfixes::Xlib::open().ok()?;
        let xlib = xlib::Xlib::open().ok()?;
        let (mut event, mut error, mut major, mut minor) = (0, 0, 0, 0);
        // SAFETY: GDK owns this live connection. Both bindings use the Xlib ABI.
        // QueryExtension is safe on servers where the extension is absent.
        let units = unsafe {
            let dpy: *mut xlib::Display = display.xdisplay().cast();
            if dpy.is_null()
                || (api.XFixesQueryExtension)(dpy, &mut event, &mut error) == 0
                || (api.XFixesQueryVersion)(dpy, &mut major, &raw mut minor) == 0
            {
                return None;
            }
            (xlib.XMaxRequestSize)(dpy)
        };
        Some(Self {
            api,
            batch: batch_size(major, units)?,
        })
    }

    pub(super) fn apply(&self, surface: &gdk::Window, mask: &Mask, scale: i32) {
        let display = surface.display();
        let (Some(window), Some(x11)) = (
            surface.downcast_ref::<X11Window>(),
            display.downcast_ref::<X11Display>(),
        ) else {
            return;
        };
        if surface.is_destroyed() || display.is_closed() {
            return;
        }
        // A disappearing window must not cause a process-wide X error. Do not
        // synchronously wait for an X server reply on each animation frame.
        x11.error_trap_push();
        self.replace(x11, window, mask, scale, surface.height());
        x11.error_trap_pop_ignored();
    }

    fn replace(
        &self,
        display: &X11Display,
        window: &X11Window,
        mask: &Mask,
        scale: i32,
        height: i32,
    ) {
        const SHAPE_INPUT: i32 = 2;
        // SAFETY: this call borrows a live GTK window and its own display on
        // the main thread. Xlib copies each bounded array before returning.
        let dpy: *mut xlib::Display = unsafe { display.xdisplay().cast() };
        let region = if mask.unrestricted() {
            None
        } else {
            let Some(region) = combine(
                rectangles(mask, scale, height),
                self.batch,
                |chunk| {
                    let data = if chunk.is_empty() {
                        std::ptr::null_mut()
                    } else {
                        chunk.as_mut_ptr()
                    };
                    let id =
                        unsafe { (self.api.XFixesCreateRegion)(dpy, data, chunk.len() as i32) };
                    if id == 0 {
                        return None;
                    }
                    Some(Region {
                        api: &self.api,
                        dpy,
                        id,
                    })
                },
                |dest, source| unsafe {
                    (self.api.XFixesUnionRegion)(dpy, dest.id, dest.id, source.id)
                },
            ) else {
                return;
            };
            Some(region)
        };
        // Zero restores ordinary input for locks and controls. A real, empty
        // region leaves the loading or hidden surface entirely transparent.
        let id = region.as_ref().map_or(0, |r| r.id);
        unsafe { (self.api.XFixesSetWindowShapeRegion)(dpy, window.xid(), SHAPE_INPUT, 0, 0, id) }
    }
}

struct Region<'a> {
    api: &'a xfixes::Xlib,
    dpy: *mut xlib::Display,
    id: xfixes::XserverRegion,
}

impl Drop for Region<'_> {
    fn drop(&mut self) {
        // SAFETY: private to replace(). Each successful allocation has one
        // owner. All requests use the same ordered, borrowed X11 connection.
        unsafe { (self.api.XFixesDestroyRegion)(self.dpy, self.id) }
    }
}

// Build off-window, at most two server regions and one client chunk at a time.
// A failed later allocation drops the partial region without ever publishing it.
fn combine<R>(
    mut pixels: impl Iterator<Item = XRectangle>,
    batch: usize,
    mut create: impl FnMut(&mut [XRectangle]) -> Option<R>,
    mut union: impl FnMut(&R, &R),
) -> Option<R> {
    let mut chunk: Vec<_> = pixels.by_ref().take(batch).collect();
    let result = create(&mut chunk)?;
    while chunk.len() == batch {
        chunk.clear();
        chunk.extend(pixels.by_ref().take(batch));
        if chunk.is_empty() {
            break;
        }
        let extra = create(&mut chunk)?;
        union(&result, &extra);
    }
    Some(result)
}

// Doubled frames already use device coordinates. A 2x WebView on a 1x
// display can also match the full physical height. Otherwise sample the
// centres of the reported CSS cells until the new density is available.
fn rectangles(mask: &Mask, scale: i32, height: i32) -> impl Iterator<Item = XRectangle> + '_ {
    let counts = mask.row_counts.as_deref();
    let lines = |values: &[u16]| values.iter().map(|&n| usize::from(n)).sum::<usize>();
    let full_height = || {
        mask.column_height.map_or_else(
            || counts.map_or(mask.rows.len(), |values| lines(values)),
            usize::from,
        )
    };
    let exact = mask.physical
        && (scale == 2 || (scale == 1 && usize::try_from(height).ok() == Some(full_height())));
    let step: u16 = if mask.physical && !exact { 2 } else { 1 };
    let unit = if exact {
        1
    } else {
        u16::try_from(scale.max(1)).unwrap_or(1)
    };
    // Keep a solid block a single rectangle instead of uploading one copy
    // per scanline. Coalescing never bridges a transparent row.
    let (mut index, mut bottom) = (0, 0);
    mask.rows.chunk_by(|a, b| a == b).flat_map(move |band| {
        let top = bottom / usize::from(step);
        // Round cumulative boundaries, not each run. Odd heights can move
        // the next CSS centre across a run boundary on a 2x -> 1x change.
        let end = index + band.len();
        bottom += counts.map_or(band.len(), |values| lines(&values[index..end]));
        index = end;
        let height = ((bottom / usize::from(step) - top) as u16).saturating_mul(unit);
        let y = i16::try_from(top * usize::from(unit)).ok();
        band[0]
            .as_chunks::<2>()
            .0
            .iter()
            .filter_map(move |&[left, right]| {
                let left = left / step;
                let width = (right / step - left).saturating_mul(unit);
                if width == 0 || height == 0 {
                    return None;
                }
                let x = i16::try_from(left.checked_mul(unit)?).ok()?;
                // Sampling the two axes commutes with transposition, including
                // a pending 2x -> 1x switch and odd interval boundaries.
                let (x, y, width, height) = if mask.column_height.is_some() {
                    (y?, x, height, width)
                } else {
                    (x, y?, width, height)
                };
                Some(XRectangle {
                    x,
                    y,
                    width,
                    height,
                })
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn reject_unsupported_regions_and_use_the_server_request_limit() {
        assert_eq!(batch_size(1, 65535), None);
        assert_eq!(batch_size(2, 5), None);
        assert_eq!(batch_size(2, -1), None);
        assert_eq!(batch_size(2, 4096), Some(2046));
        assert_eq!(batch_size(6, 65535), Some(32500));
    }

    fn boxes(mask: &Mask, scale: i32, height: i32) -> Vec<(i16, i16, u16, u16)> {
        rectangles(mask, scale, height)
            .map(|r| (r.x, r.y, r.width, r.height))
            .collect()
    }

    #[test]
    fn bitmap_rows_reuse_two_bounded_batches_and_sample_centres_on_a_scale_change() {
        let words = (0..256)
            .map(|y| vec![if y % 2 == 0 { 0x5555 } else { 0xaaaa }; 16])
            .collect();
        let mut mask = Mask::default();
        mask.publish(super::super::bitmap::decode(&words, 256).unwrap());
        mask.physical = true;
        let full = boxes(&mask, 2, 128);
        assert_eq!(full.len(), 32_768);
        assert_eq!(full[0], (0, 0, 1, 1));
        assert_eq!(full[32_767], (255, 255, 1, 1));
        assert_eq!(boxes(&mask, 1, 256), full);
        let logical = boxes(&mask, 1, 128);
        assert_eq!(logical.len(), 128 * 128);
        assert_eq!(logical[0], (0, 0, 1, 1));
        assert_eq!(logical[16_383], (127, 127, 1, 1));
    }

    #[test]
    fn column_masks_use_physical_height_and_restore_both_axes_after_scale_changes() {
        let mut columns = vec![vec![], vec![1, 257], vec![1, 257], vec![]];
        for _ in 0..128 {
            columns.extend([vec![], vec![0, 258]]);
        }
        assert!(super::super::valid_scale(
            &columns,
            Some(2),
            true,
            None,
            Some(258)
        ));
        let mut mask = Mask::default();
        mask.publish(columns);
        mask.physical = true;
        mask.column_height = Some(258);
        let full = boxes(&mask, 2, 129);
        assert_eq!(full.len(), 129);
        assert_eq!(full[0], (1, 1, 2, 256));
        assert_eq!(full[128], (259, 0, 1, 258));
        let logical = boxes(&mask, 1, 129);
        assert_eq!(logical[0], (0, 0, 1, 128));
        assert_eq!(logical[128], (129, 0, 1, 129));
        assert_eq!(boxes(&mask, 1, 260), logical);
        assert_eq!(boxes(&mask, 1, 258), full);
        assert_eq!(boxes(&mask, 2, 129), full);
        mask.publish(vec![vec![2, 4]]);
        assert!(mask.column_height.is_none());
        assert_eq!(boxes(&mask, 2, 129), [(2, 0, 2, 1)]);
    }

    #[test]
    fn packed_runs_preserve_blank_rows_and_css_centres_on_scale_changes() {
        let rows = vec![vec![], (0..256).collect(), vec![], (1..=256).collect()];
        let counts = vec![1, 255, 1, 1];
        assert!(super::super::valid_scale(
            &rows,
            Some(2),
            true,
            Some(&counts),
            None
        ));
        let mut ordinary = Mask::default();
        ordinary.publish(
            rows.iter()
                .zip(&counts)
                .flat_map(|(row, n)| std::iter::repeat_n(row.clone(), usize::from(*n)))
                .collect(),
        );
        ordinary.physical = true;
        let mut packed = Mask::default();
        packed.publish(rows);
        packed.physical = true;
        packed.row_counts = Some(std::sync::Arc::new(counts));
        for (scale, height) in [(2, 129), (1, 129), (1, 258), (2, 129)] {
            assert_eq!(
                boxes(&packed, scale, height),
                boxes(&ordinary, scale, height)
            );
        }
        assert_eq!(boxes(&packed, 2, 129).len(), 256);
        assert_eq!(boxes(&packed, 1, 129)[0], (0, 128, 1, 1));
        packed.publish(vec![vec![]; 258]);
        assert!(packed.row_counts.is_none());
        assert!(!packed.unrestricted());
        assert!(boxes(&packed, 2, 129).is_empty());
    }

    #[test]
    fn input_units_follow_the_frame_without_leaking_prior_filters() {
        let mut mask = Mask::default();
        assert!(!mask.unrestricted());
        assert!(boxes(&mask, 2, 1).is_empty());
        for _ in 0..2 {
            mask.publish(vec![vec![1, 2]]);
            mask.physical = false;
            assert_eq!(boxes(&mask, 1, 1), [(1, 0, 1, 1)]);
            assert_eq!(boxes(&mask, 2, 1), [(2, 0, 2, 2)]);
            mask.publish(vec![vec![0, 1, 2, 3], vec![3, 4]]);
            mask.physical = true;
            let precise = [(0, 0, 1, 1), (2, 0, 1, 1), (3, 1, 1, 1)];
            assert_eq!(boxes(&mask, 2, 1), precise);
            // A doubled WebView can fill a 1x native window. A stale mask at
            // the prior display scale instead falls back to its CSS centres.
            assert_eq!(boxes(&mask, 1, 2), precise);
            assert_eq!(boxes(&mask, 1, 1), [(1, 0, 1, 1)]);
            mask.interacting = true;
            assert!(mask.unrestricted());
            mask.interacting = false;
            assert!(!mask.unrestricted());
            assert_eq!(boxes(&mask, 2, 1), precise);
        }
        mask.publish(vec![vec![]; 400]);
        assert!(!mask.unrestricted());
        assert!(boxes(&mask, 2, 200).is_empty());
        mask.publish(vec![]);
        assert!(mask.unrestricted());
    }

    #[test]
    fn identical_rows_compress_without_bridging_a_hole() {
        let mut mask = Mask::default();
        let mut rows = vec![vec![2, 8]; 200];
        rows[21].clear();
        mask.publish(rows);
        assert_eq!(boxes(&mask, 1, 200), [(2, 0, 6, 21), (2, 22, 6, 178)]);
        assert_eq!(boxes(&mask, 2, 200), [(4, 0, 12, 42), (4, 44, 12, 356)]);
        mask.physical = true;
        assert_eq!(boxes(&mask, 1, 100), [(1, 0, 3, 10), (1, 11, 3, 89)]);
    }

    #[test]
    fn a_still_frame_can_follow_repeated_scale_changes_without_a_new_publication() {
        let masks = super::super::Masks::default();
        let mut rows = vec![vec![]; 200];
        rows[18..146].fill(vec![44, 132]);
        let revision = masks.update("pet", |m| m.publish(rows));
        for scale in [1, 2, 1, 2] {
            let latest = masks.read("pet");
            assert_eq!(latest.revision, revision);
            let expected = if scale == 1 {
                (44, 18, 88, 128)
            } else {
                (88, 36, 176, 256)
            };
            assert_eq!(boxes(&latest, scale, 200), [expected]);
        }

        let mut pixels = vec![vec![]; 400];
        pixels[37..291].fill(vec![89, 263]);
        let revision = masks.update("pet", |m| {
            m.publish(pixels);
            m.physical = true;
        });
        for scale in [2, 1, 2, 1] {
            let latest = masks.read("pet");
            assert_eq!(latest.revision, revision);
            let expected = if scale == 2 {
                (89, 37, 174, 254)
            } else {
                (44, 18, 87, 127)
            };
            assert_eq!(boxes(&latest, scale, 200), [expected]);
        }
    }

    #[test]
    fn rounding_margin_cannot_wrap_into_the_opposite_edge() {
        let mut mask = Mask::default();
        let mut rows = vec![vec![]; 16_385];
        rows[16_383] = vec![16_383, 16_384, 16_384, 16_385];
        rows[16_384] = vec![1, 2];
        mask.publish(rows);
        assert_eq!(boxes(&mask, 2, 16384), [(32766, 32766, 2, 2)]);
    }

    #[test]
    fn publish_only_a_complete_region_and_release_partial_batches() {
        struct Temporary<'a>(&'a Cell<usize>);
        impl Drop for Temporary<'_> {
            fn drop(&mut self) {
                self.0.set(self.0.get() - 1);
            }
        }
        for (count, fail_at, chunks) in [
            (0, None, 1),
            (32_500, None, 1),
            (32_501, None, 2),
            (65_000, None, 2),
            (65_000, Some(2), 2),
            (524_288, None, 17),
            (524_288, Some(1), 1),
            (524_288, Some(9), 9),
        ] {
            let live = Cell::new(0);
            let mut requests = 0;
            let mut merges = 0;
            let item = XRectangle {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
            };
            let result = combine(
                std::iter::repeat_n(item, count),
                32_500,
                |chunk| {
                    requests += 1;
                    assert!(chunk.len() <= 32_500);
                    if Some(requests) == fail_at {
                        return None;
                    }
                    live.set(live.get() + 1);
                    assert!(live.get() <= 2);
                    Some(Temporary(&live))
                },
                |_, _| merges += 1,
            );
            assert_eq!(requests, chunks);
            assert_eq!(result.is_some(), fail_at.is_none());
            assert_eq!(live.get(), usize::from(result.is_some()));
            if result.is_some() {
                assert_eq!(merges, chunks - 1);
            }
            drop(result);
            assert_eq!(live.get(), 0);
        }
    }
}
