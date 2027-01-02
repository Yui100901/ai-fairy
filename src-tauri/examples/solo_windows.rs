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
    let mut manifest =
        read(include_bytes!("../../docs/solo.sample.json")).map_err(|_| "invalid sample")?;
    // The UI test must never open a pre-existing recipient, including a
    // previous copy of the public self-check example. Only the receipt is
    // used to derive the fresh application's identity on the test runner.
    if std::env::args_os().nth(2).as_deref() == Some(std::ffi::OsStr::new("--fresh-offline")) {
        manifest.release = ai_fairy::solo::scope::new_release().map_err(|_| "no randomness")?;
        manifest.optional.clear();
        if manifest.preset != "offline" || manifest.required != ["play"] {
            return Err("unexpected sample capabilities".into());
        }
    }
    let mut bundle = Bundle::new(manifest).map_err(|_| "unsupported sample")?;
    bundle
        .append("icon.png", include_bytes!("../gen/icons/icon.png"))
        .map_err(|_| "invalid icon")?;
    let result = bundled().export_windows(&dest, &bundle, &|| false)?;
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}
