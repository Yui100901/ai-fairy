//! A quick captured drag can finish before the OS starts its move loop or
//! before the grip has its control lock. Only repair a stationary window,
//! using the native cursor after corroborating a fresh local release.
use super::{allows_grip, geometry, motion, pet_id, Manager, Profiles, WebviewWindow};
use crate::core::PetId;
use crate::desktop::{
    drag::{correction, track, Release},
    platform,
};
use serde::Deserialize;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DragMotion {
    schema: u8,
    revision: u64,
    anchor: [f64; 2],
}

fn available(window: &WebviewWindow, owner: PetId, revision: u64) -> bool {
    window.is_visible().unwrap_or(false)
        && !window.is_minimized().unwrap_or(true)
        && window
            .state::<Profiles>()
            .social_identity(owner)
            .is_some_and(|(rev, _, single)| {
                rev == revision
                    && (single || platform::compatible(window.app_handle(), window.label()))
            })
}

#[tauri::command]
pub(crate) fn track_pet_drag(window: WebviewWindow, request: DragMotion) -> Result<(), String> {
    let owner = pet_id(&window)?;
    if request.schema != 1
        || !available(&window, owner, request.revision)
        || motion::drag_origin(&window).is_none()
    {
        return Err("拖动已结束".into());
    }
    track(&window, request.anchor).map_err(str::to_owned)
}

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
    let tracking = window.state::<platform::Platform>().track_drag();
    if !tracking && (!cfg!(windows) || platform::compatible(window.app_handle(), window.label())) {
        return Ok(None);
    }
    let valid = || {
        available(&window, owner, request.revision)
            && (!request.grip
                || (!platform::compatible(window.app_handle(), window.label())
                    && allows_grip(&window, owner.as_str())))
    };
    let start = motion::drag_origin(&window).ok_or("拖动已结束")?;
    if request.schema != 1 || !valid() {
        return Err("拖动已失效".into());
    }
    let read = || window.outer_position().map_err(|_| "无法核验拖动位置");
    let mut actual = read()?;
    // X11 sampling ends on button-up. Only Windows can apply a fresh
    // corroborated correction here. A queued move alone proves nothing.
    if !tracking && actual == start {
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn x11_drag_only_accepts_own_revision_and_a_local_anchor() {
        let request = json!({"schema":1,"revision":38,"anchor":[90,93]});
        assert!(serde_json::from_value::<DragMotion>(request.clone()).is_ok());
        for key in [
            "ticket", "id", "role", "position", "window", "target", "grip",
        ] {
            let mut extra = request.clone();
            extra[key] = json!(1);
            assert!(serde_json::from_value::<DragMotion>(extra).is_err());
        }
    }
}
