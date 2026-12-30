//! Catalog and publication are main-window operations. Pickers and filesystem
//! paths never cross the renderer boundary.
use super::{
    compiler::{Use, View},
    shelf::{
        author::{Binding, Document},
        AuthorData, Review, Shelf,
    },
    CatalogFilter, Library,
};
use crate::packs::{main_only, Packs, BUSY, EXPIRED};
use serde::Serialize;
use std::sync::{atomic::Ordering, MutexGuard};
use tauri::{Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize, Clone)]
struct Change {
    revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    removed: Option<String>,
}

impl Packs {
    pub(crate) fn current_catalog(&self, revision: u64) -> bool {
        self.shelf().is_ok_and(|s| s.revision() == revision)
    }

    pub(in crate::packs) fn shelf(&self) -> Result<MutexGuard<'_, Shelf>, String> {
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let mut shelf = self.actions.lock().map_err(|_| BUSY)?;
        shelf.load(self)?;
        Ok(shelf)
    }

    pub(crate) fn binding_layers(
        &self,
        pet_id: &str,
        pack_id: &str,
        action_id: &str,
    ) -> Result<super::shelf::Layers, String> {
        Ok(self.shelf()?.layers(pet_id, pack_id, action_id))
    }

    pub(crate) fn shortcut_item(&self, key: &str) -> Result<super::ActionItem, String> {
        let (source, action) = super::action_reference(key)?;
        let shelf = self.shelf()?;
        let filter = CatalogFilter {
            source_id: Some(source.into()),
            action_id: Some(action.into()),
            entry: Some("shortcut".into()),
            slots: Some(1),
            ..CatalogFilter::default()
        };
        shelf
            .compiled
            .query(shelf.revision(), filter)
            .items
            .into_iter()
            .find(|item| item.reason.is_none() && (item.atom.is_some() || item.composite.is_some()))
            .ok_or_else(|| "快捷动作已缺失、已停用或不适用于单只精灵".into())
    }

    pub(crate) fn story_revision(&self) -> Result<u64, String> {
        Ok(self.shelf()?.revision())
    }

    pub(crate) fn story_library(
        &self,
        key: &str,
    ) -> Result<(u64, Library, String, String), String> {
        let (source, action) = super::action_reference(key)?;
        let shelf = self.shelf()?;
        let filter = CatalogFilter {
            source_id: Some(source.into()),
            action_id: Some(action.into()),
            entry: Some("demo".into()),
            ..Default::default()
        };
        if !shelf
            .compiled
            .query(shelf.revision(), filter)
            .items
            .iter()
            .any(|i| i.reason.is_none() && i.composite.is_some())
        {
            return Err("请先发布可演示的组合动作".into());
        }
        Ok((
            shelf.revision(),
            shelf.library(source)?.clone(),
            source.into(),
            action.into(),
        ))
    }

    pub(crate) fn action_library(&self, source_id: &str) -> Result<Library, String> {
        self.shelf()?.library(source_id).cloned()
    }

    pub(in crate::packs) fn notify_pack(&self, window: &WebviewWindow, removed: Option<String>) {
        if let Ok(mut shelf) = self.actions.lock() {
            if shelf.pack_changed(self).is_ok() {
                notify(window, shelf.revision(), removed);
            }
        }
    }
}

pub(super) fn notify(window: &WebviewWindow, revision: u64, removed: Option<String>) {
    let _ = window.emit("action-catalog-changed", Change { revision, removed });
}

/// An advisory, side-effect-free preview. No desktop session can be started
/// from the returned data. The editor can also inspect unpublished drafts.
#[tauri::command]
pub(crate) fn inspect_action(
    window: WebviewWindow,
    library: ai_fairy::actions::Library,
    action: String,
    materials: Vec<ai_fairy::timeline::preview::Material>,
) -> Result<ai_fairy::timeline::preview::Projection, String> {
    main_only(window.label())?;
    ai_fairy::timeline::preview::project(&library, &action, materials)
}

#[tauri::command]
pub(crate) fn query_action_catalog(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    filter: CatalogFilter,
) -> Result<View, String> {
    main_only(window.label())?;
    let shelf = packs.shelf()?;
    Ok(shelf.compiled.query(shelf.revision(), filter))
}

/// JSON null means inherit. The explicit skip has its own wire value.
#[tauri::command]
pub(crate) fn read_action_bindings(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    pet_id: String,
    pack_id: String,
    action_id: String,
    source_id: Option<String>,
) -> Result<[serde_json::Value; 2], String> {
    main_only(window.label())?;
    let layers = if let Some(source) = source_id {
        packs
            .shelf()?
            .layers_for(Some(&source), &pet_id, &pack_id, &action_id)
    } else {
        packs.binding_layers(&pet_id, &pack_id, &action_id)?
    };
    Ok(layers.map(|layer| match layer {
        None => serde_json::Value::Null,
        Some(None) => serde_json::json!("skip"),
        Some(Some(candidates)) => serde_json::json!(candidates),
    }))
}

#[tauri::command]
pub(crate) fn read_action_library(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    source_id: String,
) -> Result<Library, String> {
    main_only(window.label())?;
    packs.action_library(&source_id)
}

#[tauri::command]
pub(crate) fn action_library_users(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    source_id: String,
    profiles: State<'_, crate::core::Profiles>,
) -> Result<Vec<Use>, String> {
    main_only(window.label())?;
    let mut affected = packs.shelf()?.users(&source_id);
    affected.extend(profiles.action_users(&source_id)?);
    Ok(affected)
}

#[tauri::command]
pub(crate) fn action_authors(
    window: WebviewWindow,
    packs: State<'_, Packs>,
) -> Result<AuthorData, String> {
    main_only(window.label())?;
    packs.shelf()?.authors()
}

#[tauri::command]
pub(crate) fn save_action_draft(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    library: Library,
    bindings: Option<Vec<Binding>>,
    expected: Option<String>,
) -> Result<String, String> {
    main_only(window.label())?;
    packs.shelf()?.save_document(
        Document {
            library,
            bindings: bindings.unwrap_or_default(),
        },
        expected.as_deref(),
    )
}

#[tauri::command]
pub(crate) fn validate_action_library(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    id: String,
    profiles: State<'_, crate::core::Profiles>,
    expected: Option<String>,
) -> Result<Review, String> {
    main_only(window.label())?;
    let mut review = packs
        .shelf()?
        .validate_document(&id, &packs, expected.as_deref())?;
    review.affected.extend(profiles.action_users(&id)?);
    Ok(review)
}

#[tauri::command]
pub(crate) fn publish_action_library(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    token: String,
) -> Result<u64, String> {
    main_only(window.label())?;
    let mut shelf = packs.shelf()?;
    shelf.publish(&token)?;
    notify(&window, shelf.revision(), None);
    Ok(shelf.revision())
}

#[tauri::command]
pub(crate) fn switch_action_library(
    window: WebviewWindow,
    packs: State<'_, Packs>,
    id: String,
    version: Option<u64>,
    revision: u64,
) -> Result<u64, String> {
    main_only(window.label())?;
    let mut shelf = packs.shelf()?;
    shelf.switch(&id, version, revision)?;
    notify(&window, shelf.revision(), version.is_none().then_some(id));
    Ok(shelf.revision())
}

#[tauri::command]
pub(crate) async fn import_action_library(window: WebviewWindow) -> Result<Option<Review>, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter("AI Fairy 动作库", &["json"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|_| "仅支持本地文件")?;
        let mut review = window.state::<Packs>().shelf()?.import(&path)?;
        review.affected.extend(
            window
                .state::<crate::core::Profiles>()
                .action_users(&review.source_id)?,
        );
        Ok(Some(review))
    })
    .await
    .map_err(|_| "无法读取所选动作库")?
}

#[tauri::command]
pub(crate) async fn export_action_library(
    window: WebviewWindow,
    id: String,
    revision: u64,
) -> Result<Option<String>, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择导出目录，将新建独立动作库文件夹")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|_| "仅支持本地目录")?;
        let packs = window.state::<Packs>();
        packs.write_public_actions(&path, &id, revision).map(Some)
    })
    .await
    .map_err(|_| "无法导出动作库")?
}
