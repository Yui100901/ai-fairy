use super::{info, metadata, optional, Media, PackSpec, Source};
use std::path::Path;

pub(super) fn load(root: &Path, pack: &mut PackSpec) -> Result<(), String> {
    info(pack, &metadata(root, "character.json")?);
    let mut media = Media::new(root);
    // CrossPet's software bindings, text, scripts and custom paths are ignored.
    for (pose, file) in [
        ("idle", "idle.webp"),
        ("happy", "happy.webp"),
        ("done", "done.webp"),
        ("empty", "empty.webp"),
        ("low", "low.webp"),
        ("restored", "reset.webp"),
        ("tired", "tired.webp"),
        ("sleep", "sleeping.webp"),
        ("listening", "listening.webp"),
        ("thinking", "thinking.webp"),
        ("talking", "talking.webp"),
        ("touched", "surprised.webp"),
        ("dragging", "dragged.webp"),
        ("playing", "hum.webp"),
    ] {
        if optional(root, file)? {
            let src = media.image(file).map_err(|e| format!("{file} · {e}"))?;
            pack.assets
                .insert(pose.into(), Source::Image { src, audio: None });
            pack.actions.insert(pose.into(), vec![pose.into()]);
        }
    }
    Ok(())
}
