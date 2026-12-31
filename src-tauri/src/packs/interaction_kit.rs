//! Save the ZIP built by the house without relying on WebView blob-download
//! support. File names and destinations never come from the renderer.
use super::{main_only, Packs, BUSY, EXPIRED, STORAGE, WRITE_FAILED};
use std::{io::Write, path::PathBuf, sync::atomic::Ordering};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;

// The writer produces ZIP32 without a comment. Do not unpack or execute it.
fn archive(bytes: &[u8]) -> bool {
    (52..=STORAGE + 1024 * 1024).contains(&(bytes.len() as u64))
        && bytes.starts_with(b"PK\x03\x04")
        && bytes[bytes.len() - 22..].starts_with(b"PK\x05\x06")
}

fn save(packs: &Packs, path: PathBuf, bytes: &[u8]) -> Result<(), String> {
    save_as(packs, path, bytes, "zip")
}

pub(super) fn public_recipe(module: &serde_json::Value) -> Result<Vec<u8>, String> {
    if let Some(problem) = ai_fairy::psychology::validate(module).first() {
        return Err(format!(
            "psychology.json · {} · {}",
            problem.path, problem.message
        ));
    }
    let bytes = serde_json::to_vec(module).map_err(|_| WRITE_FAILED)?;
    if bytes.len() > 131072 {
        return Err("心理配方超过 128 KiB".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub(crate) async fn export_psychology_recipe(
    window: WebviewWindow,
    module: serde_json::Value,
) -> Result<bool, String> {
    main_only(window.label())?;
    let bytes = public_recipe(&module)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("保存公开心理配方，请使用新文件名")
            .set_file_name("psychology.json")
            .add_filter("JSON", &["json"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        save_as(
            &window.state::<Packs>(),
            file.into_path().map_err(|_| "仅支持本地文件")?,
            &bytes,
            "json",
        )?;
        Ok(true)
    })
    .await
    .map_err(|_| WRITE_FAILED)?
}

fn save_as(packs: &Packs, mut path: PathBuf, bytes: &[u8], extension: &str) -> Result<(), String> {
    let _pending = packs.pending.try_lock().map_err(|_| BUSY)?;
    if packs.exiting.load(Ordering::Acquire) {
        return Err(EXPIRED.into());
    }
    if path.extension().is_none() {
        path.set_extension(extension);
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(format!("请保留 .{extension} 扩展名。"));
    }
    let parent = path.parent().ok_or(WRITE_FAILED)?;
    packs.check_destination(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE_FAILED)?;
    temp.write_all(bytes).map_err(|_| WRITE_FAILED)?;
    temp.persist_noclobber(path)
        .map_err(|_| "保存失败，请选择未使用的文件名。")?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn export_interaction_kit(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<bool, String> {
    main_only(window.label())?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("缺少角色包文件。".into());
    };
    if !archive(bytes) {
        return Err("请检查互动创作包的大小和格式。".into());
    }
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("保存互动创作包，请使用新文件名")
            .set_file_name("ai-fairy-kit.zip")
            .add_filter("ZIP", &["zip"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        save(
            &window.state::<Packs>(),
            file.into_path().map_err(|_| "仅支持本地文件")?,
            &bytes,
        )?;
        Ok(true)
    })
    .await
    .map_err(|_| WRITE_FAILED)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_uses_a_fresh_zip_outside_the_installed_library() {
        let root = tempfile::tempdir().unwrap();
        let packs = Packs::new(root.path().to_path_buf());
        std::fs::create_dir(&packs.dir).unwrap();
        let mut bytes = vec![0_u8; 52];
        assert!(!archive(&[]));
        assert!(!archive(&bytes));
        bytes[..4].copy_from_slice(b"PK\x03\x04");
        bytes[30..34].copy_from_slice(b"PK\x05\x06");
        assert!(archive(&bytes));
        assert!(save(&packs, packs.dir.join("inside.zip"), &bytes).is_err());
        assert!(save(&packs, root.path().join("wrong.txt"), &bytes).is_err());
        save(&packs, root.path().join("测试"), &bytes).unwrap();
        let path = root.path().join("测试.zip");
        assert!(save(&packs, path.clone(), b"other").is_err());
        assert_eq!(std::fs::read(path).unwrap(), bytes);
    }
}
