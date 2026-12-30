// Only consumed by the Linux CI example and host tests. Use the small
// generated application icon as a public image instead of private media.
pub fn add_pack(bundle: &mut ai_fairy::solo::content::Bundle) -> Result<(), &'static str> {
    let manifest =
        r#"{"format":"ai-fairy","schemaVersion":3,"name":"小白","appearance":"appearance.json"}"#;
    let appearance =
        r#"{"assets":{"picture":{"type":"image","src":"pet.png"}},"actions":{"idle":["picture"]}}"#;
    for (name, data) in [
        ("manifest.json", manifest.as_bytes()),
        ("appearance.json", appearance.as_bytes()),
        (
            "pet.png",
            include_bytes!("../../gen/icons/icon.png").as_slice(),
        ),
    ] {
        bundle.append(name, data).map_err(|_| "invalid fixture")?;
    }
    Ok(())
}
