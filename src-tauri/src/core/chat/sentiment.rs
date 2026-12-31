//! Main-window commands for a native one-turn tone review.
use super::context::Previews;
use crate::core::{main_only, Profiles};
use crate::desktop::life::psychology;
pub(crate) use ai_fairy::session::sentiment::{
    describe, Approvals, Categories, Confirmation, Options, Preview, Projection,
};
use ai_fairy::session::{Fault, Target};
use tauri::{Manager, WebviewWindow};

#[tauri::command]
pub(crate) fn preview_sentiment(
    window: WebviewWindow,
    target: Target,
    text: String,
    service_revision: u64,
    options: Options,
) -> Result<Preview, Fault> {
    main_only(window.label()).map_err(|_| Fault::Restricted)?;
    let profiles = window.state::<Profiles>();
    if profiles.direct_service(&target)?.revision != service_revision {
        return Err(Fault::Stale);
    }
    let values = psychology::summary(&window, &target.pet_id, options).ok_or(Fault::Restricted)?;
    window
        .state::<Previews>()
        .summaries
        .issue(target, &text, service_revision, values)
}

#[tauri::command]
pub(crate) fn discard_sentiment(
    window: WebviewWindow,
    pet_id: String,
    token: String,
) -> Result<(), Fault> {
    main_only(window.label()).map_err(|_| Fault::Restricted)?;
    window
        .state::<Previews>()
        .summaries
        .discard(&pet_id, Some(&token));
    Ok(())
}
