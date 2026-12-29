//! CI fixture. Only embedded public sample fields enter this output.
#[cfg(not(windows))]
fn main() {
    eprintln!("This example requires the Windows x64 template.");
}

#[cfg(windows)]
use ai_fairy::solo::{content::Bundle, read, windows::bundled};

#[cfg(windows)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let dest = std::env::args_os()
        .nth(1)
        .ok_or("missing temporary output folder")?;
    std::fs::create_dir_all(&dest)?;
    let dest = std::fs::canonicalize(dest)?;
    let manifest =
        read(include_bytes!("../../docs/solo.sample.json")).map_err(|_| "invalid sample")?;
    let mut bundle = Bundle::new(manifest).map_err(|_| "unsupported sample")?;
    bundle
        .append("icon.png", include_bytes!("../gen/icons/icon.png"))
        .map_err(|_| "invalid icon")?;
    let result = bundled().export_windows(&dest, &bundle, &|| false)?;
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}
