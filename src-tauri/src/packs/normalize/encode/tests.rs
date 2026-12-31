use super::*;
use image::{imageops, ImageFormat, Rgba};
use std::{fs, io::Cursor};
use tempfile::tempdir;

fn grid(w: u32, h: u32, columns: u32, rows: u32, frame_count: u32) -> decode::Sheet {
    decode::Sheet {
        frame_width: w,
        frame_height: h,
        columns,
        rows,
        frame_count,
        fps: 12.5,
    }
}

fn pixels(s: &decode::Sheet) -> RgbaImage {
    let (w, h) = (s.frame_width, s.frame_height);
    RgbaImage::from_fn(w * s.columns, h * s.rows, |x, y| {
        let n = x / w + (y / h) * s.columns;
        if n >= s.frame_count {
            return Rgba([255, 0, 255, 255]); // never copy padding
        }
        let x = x % w;
        let y = y % h;
        let tag = if n == 1 { 0 } else { n as u8 }; // repeated first frame
        let alpha = [0, 1, 23, 24, 128, 255][((x + y) % 6) as usize];
        Rgba([tag, x as u8, y as u8, alpha])
    })
}

// Reference implementation from 4ccb8f0. Use the same decoder, PNG encoder,
// file order and output limits as the production path under test.
fn original(out: &mut Output<'_>, data: &[u8], s: &decode::Sheet) {
    let image = decode::source(data, Some(s)).unwrap();
    let crop = |n: u32| {
        let x = n % s.columns * s.frame_width;
        let y = n / s.columns * s.frame_height;
        decode::scaled(image.crop_imm(x, y, s.frame_width, s.frame_height))
    };
    let first = crop(0);
    let (w, h) = first.dimensions();
    let id = 7_u16;
    let still = format!("asset-{id}.png");
    out.save(&still, &decode::png(&first).unwrap(), FRAME_BYTES)
        .unwrap();
    for index in 0..s.frame_count.div_ceil(PER_STRIP) {
        let start = index * PER_STRIP;
        let count = (s.frame_count - start).min(PER_STRIP);
        let mut strip = RgbaImage::new(count * w, h);
        for offset in 0..count {
            let n = start + offset;
            if n == 0 {
                imageops::replace(&mut strip, &first, 0, 0);
            } else {
                imageops::replace(&mut strip, &crop(n), i64::from(w * offset), 0);
            }
        }
        out.save(
            &format!("asset-{id}-{index}.png"),
            &decode::png(&strip).unwrap(),
            FRAME_BYTES * u64::from(count),
        )
        .unwrap();
    }
}

fn compare(data: &[u8], sheet: &decode::Sheet) {
    let before = tempdir().unwrap();
    let after = tempdir().unwrap();
    let mut old = Output::new(before.path());
    let mut new = Output::new(after.path());
    original(&mut old, data, sheet);
    let asset = new.strip(7, data, sheet, None).unwrap();
    let Asset::Strip {
        still,
        frame_count,
        fps,
        per_strip,
        audio,
    } = asset
    else {
        panic!()
    };
    assert_eq!(still, "asset-7.png");
    assert_eq!(
        (frame_count, fps, per_strip),
        (sheet.frame_count, sheet.fps, PER_STRIP)
    );
    assert!(audio.is_none());
    assert_eq!(new.bytes, old.bytes);
    assert_eq!(
        fs::read_dir(after.path()).unwrap().count(),
        1 + frame_count.div_ceil(per_strip) as usize
    );
    for file in fs::read_dir(before.path()).unwrap() {
        let file = file.unwrap();
        let expected = fs::read(file.path()).unwrap();
        let current = fs::read(after.path().join(file.file_name())).unwrap();
        assert!(
            current == expected,
            "different PNG for {:?}",
            file.file_name()
        );
    }
}

#[test]
fn sheets_match_original_png_bytes_for_wraps_padding_alpha_and_resizing() {
    for s in [
        grid(7, 3, 5, 3, 13),
        grid(384, 9, 3, 2, 6),
        grid(385, 17, 2, 4, 7),
        grid(9, 385, 3, 1, 3),
        grid(1, 1, 17, 1, 1),
    ] {
        let rgba = pixels(&s);
        compare(&decode::png(&rgba).unwrap(), &s);
        let source = DynamicImage::ImageRgba8(rgba);
        for other in [
            DynamicImage::ImageRgb8(source.to_rgb8()),
            DynamicImage::ImageLumaA8(source.to_luma_alpha8()),
            DynamicImage::ImageRgba16(source.to_rgba16()),
        ] {
            let mut encoded = Cursor::new(Vec::new());
            other.write_to(&mut encoded, ImageFormat::Png).unwrap();
            compare(encoded.get_ref(), &s);
        }
    }
}

#[test]
fn a_reused_single_frame_still_spends_two_file_budgets() {
    let s = grid(7, 5, 1, 1, 1);
    let data = decode::png(&pixels(&s)).unwrap();
    for missing in [0, 1] {
        let dir = tempdir().unwrap();
        let mut out = Output::new(dir.path());
        out.bytes = STORAGE - 2 * data.len() as u64 + missing;
        let result = out.strip(7, &data, &s, None);
        let path = dir.path().join("asset-7-0.png");
        assert_eq!(fs::read(dir.path().join("asset-7.png")).unwrap(), data);
        if missing == 0 {
            assert!(result.is_ok());
            assert_eq!(out.bytes, STORAGE);
            assert_eq!(fs::read(path).unwrap(), data);
        } else {
            assert!(result.is_err());
            assert!(!path.exists());
            assert_eq!(out.bytes, STORAGE - data.len() as u64 + 1);
        }
    }
}

#[test]
fn rejects_invalid_cells_before_any_view_or_file() {
    let dir = tempdir().unwrap();
    let mut out = Output::new(dir.path());
    let data = decode::png(&pixels(&grid(3, 2, 2, 1, 2))).unwrap();
    for s in [
        grid(3, 2, 0, 1, 1),
        grid(3, 2, 2, 1, 3),
        grid(3, 2, 2, 1, 0),
        grid(u32::MAX, 2, 2, 1, 2),
        grid(4, 2, 2, 1, 2),
    ] {
        assert!(out.strip(7, &data, &s, None).is_err());
    }
    assert_eq!(out.bytes, 0);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
#[ignore = "release-only timing comparison, no CI time threshold"]
fn synthetic_sheet_copy_timing() {
    use std::time::Instant;
    const RUNS: usize = 20;
    let s = grid(384, 384, 4, 2, 8);
    let data = decode::png(&pixels(&s)).unwrap();
    compare(&data, &s); // same input and one warm-up of each path
    let mut times = [[0_u128; 2]; RUNS];
    for (index, sample) in times.iter_mut().enumerate() {
        for pass in [index % 2, 1 - index % 2] {
            let dir = tempdir().unwrap();
            let mut out = Output::new(dir.path());
            let begin = Instant::now();
            if pass == 0 {
                original(&mut out, &data, &s);
            } else {
                out.strip(7, &data, &s, None).unwrap();
            }
            sample[pass] = begin.elapsed().as_micros();
        }
    }
    for (pass, name) in ["reference", "copy"].into_iter().enumerate() {
        let mut values = times.map(|sample| sample[pass]);
        values.sort_unstable();
        println!(
            "{name} n={RUNS} us p50={} p95={} max={}",
            values[9], values[18], values[19]
        );
    }
}
