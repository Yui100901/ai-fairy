use crate::{
    calendar::{Actor, Entry, Permission},
    owner, Host, Role, MAIN, PANEL,
};
use tauri::{AppHandle, Manager, WebviewWindow};

pub const VIEWS: &[&str] = &[MAIN, PANEL];
pub fn editor(w: &WebviewWindow) -> bool {
    matches!(owner(w), Ok(Role::Settings))
}
pub fn player(w: &WebviewWindow) -> bool {
    matches!(owner(w), Ok(Role::Pet))
}
pub fn voter(_w: &WebviewWindow) -> bool {
    false
}

pub fn access(app: &AppHandle, p: &Entry) -> Option<Permission> {
    let host = app.try_state::<Host>()?;
    if p.target != format!("pet-{}", host.manifest.release) || !p.partner.is_empty() {
        return None;
    }
    let session = host.session();
    Some(Permission {
        first: None,
        paused: session.prefs().muted || !session.shown,
    })
}

pub fn actor(app: &AppHandle, id: &str) -> Option<Actor> {
    let host = app.try_state::<Host>()?;
    let session = host.session();
    (id == format!("pet-{}", host.manifest.release) && session.shown && !session.prefs().muted)
        .then(|| Actor {
            label: MAIN.into(),
            revision: 1,
        })
}
