use super::{info, metadata, optional, Media, PackSpec, Source};
use std::path::Path;

pub(super) fn load(root: &Path, pack: &mut PackSpec) -> Result<(), String> {
    let data = metadata(root, "character.json")?;
    info(pack, &data);
    if data.as_object().is_some_and(|obj| {
        obj.keys()
            .any(|k| !matches!(k.as_str(), "name" | "author" | "license" | "attribution"))
    }) {
        pack.warnings
            .push("仅转换 CrossPet 固定姿态和公开署名，未导入软件绑定、脚本或其他设置。".into());
    }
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
