//! Explicit, read-only inspection of a completed app. With --ticket the
//! developer requests a stapled ticket check using local Xcode tools.
#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("请在 macOS 上检查 .app。");
    std::process::exit(1);
}

#[cfg(target_os = "macos")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let usage =
        "cargo run --manifest-path src-tauri/Cargo.toml --example solo_macos -- <app> [--ticket]";
    let mut args = std::env::args_os().skip(1);
    let path = std::path::absolute(args.next().ok_or(usage)?)?;
    let ticket = match args.next() {
        None => false,
        Some(value) if value == "--ticket" && args.next().is_none() => true,
        _ => return Err(usage.into()),
    };
    let report = ai_fairy::solo::macos::inspect(&path, ticket)?;
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}
