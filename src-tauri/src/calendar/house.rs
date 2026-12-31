use crate::{
    calendar::{Actor, Entry, Permission},
    core::{PetId, Profiles},
    desktop,
};
use tauri::{AppHandle, Manager, WebviewWindow};

pub const VIEWS: &[&str] = &["main"];
pub fn editor(w: &WebviewWindow) -> bool {
    w.label() == "main"
}
pub fn player(w: &WebviewWindow) -> bool {
    editor(w)
}
pub fn voter(w: &WebviewWindow) -> bool {
    desktop::pet_id(w).is_ok()
}

pub fn access(app: &AppHandle, p: &Entry) -> Option<Permission> {
    desktop::life::calendar_access(app, &p.target, &p.partner, &p.event)
        .map(|(first, paused)| Permission { first, paused })
}

pub fn actor(app: &AppHandle, id: &str) -> Option<Actor> {
    let id = PetId::parse(id).ok()?;
    let label = desktop::life::calendar_label(app, id)?;
    let revision = app.state::<Profiles>().social_identity(id)?.0;
    let w = app.get_webview_window(&label)?;
    (w.is_visible().ok()? && !w.is_minimized().ok()? && !w.is_fullscreen().ok()?)
        .then_some(Actor { label, revision })
}
