// The repository contains no binary artwork. Generate the shell's icon before
// both tauri-build (Windows resources) and generate_context! (window icon).
use std::fs;

const SIDE: u8 = 128;

fn draw_icon() -> Result<Vec<u8>, png::EncodingError> {
    let mut pixels = Vec::with_capacity(usize::from(SIDE).pow(2) * 4);
    for y in 0..SIDE {
        for x in 0..SIDE {
            let dx = (f32::from(x) - 63.5).abs();
            let dy = (f32::from(y) - 63.5).abs();
            let color = if dx.sqrt() + dy.sqrt() < 6.6 {
                [248, 253, 218, 255]
            } else if dx.hypot(dy) <= 61.0 {
                [51, 102, 92, 255]
            } else {
                [0, 0, 0, 0]
            };
            pixels.extend_from_slice(&color);
        }
    }
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, SIDE.into(), SIDE.into());
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(&pixels)?;
    writer.finish()?;
    Ok(bytes)
}

fn write_icon(name: &str, data: &[u8]) -> std::io::Result<()> {
    let path = format!("gen/icons/{name}");
    if fs::read(&path).ok().as_deref() != Some(data) {
        fs::write(&path, data)?;
    }
    println!("cargo:rerun-if-changed={path}");
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    fs::create_dir_all("gen/icons")?;
    let png = draw_icon()?;
    write_icon("icon.png", &png)?;

    // ICO has a six-byte header and one 16-byte directory entry.
    let len = u32::try_from(png.len())?;
    let mut ico = vec![0, 0, 1, 0, 1, 0, SIDE, SIDE, 0, 0, 1, 0, 32, 0];
    ico.extend_from_slice(&len.to_le_bytes());
    ico.extend_from_slice(&22_u32.to_le_bytes());
    ico.extend_from_slice(&png);
    write_icon("icon.ico", &ico)?;

    // ICNS element ic07 carries a 128 x 128 PNG, with big-endian sizes.
    let mut icns = b"icns".to_vec();
    icns.extend_from_slice(&(len + 16).to_be_bytes());
    icns.extend_from_slice(b"ic07");
    icns.extend_from_slice(&(len + 8).to_be_bytes());
    icns.extend_from_slice(&png);
    write_icon("icon.icns", &icns)?;
    // tauri-winres canonicalizes even a relative path. Keep *both* inputs
    // (ICO and RC) next to windres's output, independent of the checkout.
    let mut attributes = tauri_build::Attributes::new();
    if std::env::var("TARGET")?.ends_with("-windows-gnu") {
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").ok_or("missing OUT_DIR")?);
        if !out.canonicalize()?.as_os_str().is_ascii() {
            return Err("MinGW windres requires an ASCII output directory. Set CARGO_TARGET_DIR to an ASCII path (see README).".into());
        }
        let path = out.join("shell.ico");
        if fs::read(&path).ok().as_deref() != Some(ico.as_slice()) {
            fs::write(&path, &ico)?;
        }
        attributes = attributes
            .windows_attributes(tauri_build::WindowsAttributes::new().window_icon_path(path));
    }
    tauri_build::try_build(attributes)?;
    Ok(())
}
