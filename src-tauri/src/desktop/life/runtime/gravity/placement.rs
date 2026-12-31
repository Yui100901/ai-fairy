//! A quick captured drag can finish before the OS starts its move loop or
//! before the grip has its control lock. Only repair a stationary window,
//! using the native cursor after corroborating a fresh local release.
use super::{allows_grip, geometry, motion, pet_id, Manager, Profiles, WebviewWindow};
use crate::desktop::{
    drag::{correction, Release},
    platform,
};
use serde::Deserialize;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DragCheck {
    schema: u8,
    revision: u64,
    grip: bool,
    sample: Option<Release>,
}

// None preserves the platform's own drag behavior. No destination, other
// window label, position readback or throw grant is exposed to the caller.
#[tauri::command]
pub(crate) fn confirm_pet_drag(
    window: WebviewWindow,
    request: DragCheck,
) -> Result<Option<bool>, String> {
    let owner = pet_id(&window)?;
    if !cfg!(windows) || platform::compatible(window.app_handle(), window.label()) {
        return Ok(None);
    }
    let valid = || {
        window.is_visible().unwrap_or(false)
            && !window.is_minimized().unwrap_or(true)
            && window
                .state::<Profiles>()
                .social_identity(owner)
                .is_some_and(|(rev, _, single)| single && rev == request.revision)
            && (!request.grip || allows_grip(&window, owner.as_str()))
    };
    let start = motion::drag_origin(&window).ok_or("拖动已结束")?;
    if request.schema != 1 || !valid() {
        return Err("拖动已失效".into());
    }
    let read = || window.outer_position().map_err(|_| "无法核验拖动位置");
    let mut actual = read()?;
    if actual == start {
        let Some(sample) = request.sample else {
            return Ok(Some(false));
        };
        let g = geometry(&window, true).ok_or("无法验证窗口位置")?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| "无法核验松手时间")?;
        let Some(point) = correction(start, read()?, &g, &sample, now.as_millis() as u64) else {
            return Ok(Some(false));
        };
        if motion::drag_origin(&window) != Some(start) || !valid() {
            return Err("拖动已结束".into());
        }
        window.set_position(point).map_err(|_| "无法跟随拖动")?;
        actual = read()?;
        if actual != start && request.grip {
            motion::release::confirmed(&window, request.revision);
        }
    }
    Ok(Some(
        actual != start && (!request.grip || motion::release::gripped(&window, request.revision)),
    ))
}
