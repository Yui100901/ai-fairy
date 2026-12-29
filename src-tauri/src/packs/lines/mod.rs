//! Dialogue library management. File pickers and the original audio bytes
//! only run in the main window. Floating pets receive presentation events.
use super::*;
mod audio;
mod book;
mod store;
pub(super) use audio::Clip;
use audio::{save_dialog, AUDIO_ERROR, MAX_AUDIO};
pub use book::{Book, BookSummary, Library};
pub(super) use book::{Index, Source, SIDECAR};

const INVALID: &str = "台词库已丢失或损坏，请重新导入。";

async fn manage<T: Send + 'static>(
    window: WebviewWindow,
    task: impl FnOnce(&WebviewWindow, &Packs) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || task(&window, &window.state::<Packs>()))
        .await
        .map_err(|_| "台词库操作失败。")?
}

#[tauri::command]
pub async fn list_books(window: WebviewWindow) -> Result<Vec<BookSummary>, String> {
    manage(window, |_, packs| packs.summaries()).await
}

#[tauri::command]
pub async fn load_book(window: WebviewWindow, id: String) -> Result<Option<Library>, String> {
    manage(window, move |_, packs| {
        Ok(packs.book(&id)?.map(|book| book.library(&id)))
    })
    .await
}

#[tauri::command]
pub async fn save_book(window: WebviewWindow, book: Book) -> Result<Library, String> {
    manage(window, move |_, packs| packs.save_library(book, None)).await
}

#[tauri::command]
pub async fn delete_book(window: WebviewWindow, id: String) -> Result<(), String> {
    manage(window, move |window, packs| {
        packs.delete_library(&window.state::<Profiles>(), &id)
    })
    .await
}

#[tauri::command]
pub async fn import_book(window: WebviewWindow) -> Result<Option<Library>, String> {
    manage(window, |window, packs| {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(window)
            .add_filter("AI Fairy · lines.json / fairy.lines.json", &["json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|_| "仅支持本地文件")?;
        packs.import_library(&path).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn export_book(window: WebviewWindow, id: String) -> Result<Option<String>, String> {
    manage(window, move |window, packs| {
        let Some(folder) = window
            .dialog()
            .file()
            .set_parent(window)
            .set_title("选择导出位置，将新建 AI Fairy 台词库文件夹")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|_| "仅支持本地目录")?;
        packs.export_library(&id, &path).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn pick_audio(window: WebviewWindow) -> Result<Option<String>, String> {
    manage(window, |window, packs| {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(window)
            .add_filter("WAV / MP3", &["wav", "mp3"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|_| "仅支持本地文件")?;
        packs.keep_clip(Clip::read(&path)?).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn read_audio(
    window: WebviewWindow,
    audio: String,
) -> Result<tauri::ipc::Response, String> {
    manage(window, move |_, packs| {
        Ok(tauri::ipc::Response::new(packs.clip(&audio)?.data))
    })
    .await
}

#[tauri::command]
pub async fn export_audio(window: WebviewWindow, audio: String) -> Result<bool, String> {
    manage(window, move |window, packs| {
        save_dialog(window, packs, &audio)
    })
    .await
}

#[tauri::command]
pub fn discard_audio(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    audio: String,
) -> Result<(), String> {
    main_only(window.label())?;
    packs.discard_clip(&audio)
}

#[cfg(test)]
mod tests;
