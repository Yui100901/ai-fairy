//! CI writes a synthetic AppImage to a private temporary directory.
#[cfg(target_os = "linux")]
#[path = "../solo/linux/sample.rs"]
mod fixture;

#[cfg(target_os = "linux")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use ai_fairy::solo::{content::Bundle, platform, read};
    let dest = std::env::args_os()
        .nth(1)
        .ok_or("missing temporary directory")?;
    let mut sample: serde_json::Value =
        serde_json::from_slice(include_bytes!("../../docs/solo.sample.json"))?;
    sample["runtime"]["os"] = "linux".into();
    let manifest = read(sample.to_string().as_bytes()).map_err(|_| "invalid sample")?;
    let mut bundle = Bundle::new(manifest).map_err(|_| "unsupported sample")?;
    bundle
        .append("icon.png", include_bytes!("../gen/icons/icon.png"))
        .map_err(|_| "invalid icon")?;
    fixture::add_pack(&mut bundle)?;
    let result = platform::export(
        &platform::bundled()?,
        &std::fs::canonicalize(dest)?,
        &bundle,
        &|| false,
        &|_| {},
    )?;
    println!("{}", serde_json::to_string(&result)?);
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn main() {
    panic!("Run the AppImage export fixture on Linux x86_64 only")
}
