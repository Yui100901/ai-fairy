//! Linux has no default WebKitGTK user-media prompt. One native decision
//! arms exactly one later hold, never the gesture that opened the dialog.
use super::{Recording, Registry, Request, Result, Voice};
use gtk::{glib, prelude::*, ButtonsType, DialogFlags, MessageDialog, MessageType, ResponseType};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::{Manager, Url, WebviewWindow};
use tokio::sync::oneshot;
use webkit2gtk::{
    PermissionRequestExt, UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebViewExt,
};

const LIMIT: Duration = Duration::from_secs(30);

pub(super) enum Access {
    Pending,
    // Dropping the reservation closes the dialog even if the WebView is suspended.
    Prompt {
        token: Arc<()>,
        _cancel: oneshot::Sender<()>,
    },
    Approved,
    Holding,
    Used,
}

fn local(url: &Url, development: bool) -> bool {
    let origin = (url.scheme(), url.host_str(), url.port());
    (origin == ("tauri", Some("localhost"), None)
        || development && origin == ("http", Some("localhost"), Some(1420)))
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.path(), "/" | "/index.html")
        && url.query().is_none()
        && url.fragment().is_none()
}

pub(super) fn check_window(window: &WebviewWindow) -> Result<()> {
    if window.label() != "main"
        || !window.url().is_ok_and(|url| local(&url, tauri::is_dev()))
        || !window.is_focused().unwrap_or(false)
        || !window.is_visible().unwrap_or(false)
    {
        return Err("denied");
    }
    Ok(())
}

fn current<'a>(state: &'a mut Registry, request: &Request) -> Result<&'a mut Recording> {
    let record = state
        .recording
        .as_mut()
        .filter(|r| r.request == *request && !r.armed)
        .ok_or("stale")?;
    if record.reserved.elapsed() >= LIMIT {
        return Err("timeout");
    }
    Ok(record)
}

pub(super) struct Prompt {
    token: Arc<()>,
    cancelled: oneshot::Receiver<()>,
}

pub(super) fn prepare(state: &mut Registry, request: &Request) -> Result<Prompt> {
    let record = current(state, request)?;
    if !matches!(record.access, Access::Pending) {
        return Err("stale");
    }
    let (close, cancelled) = oneshot::channel();
    let token = Arc::new(());
    record.access = Access::Prompt {
        token: token.clone(),
        _cancel: close,
    };
    Ok(Prompt { token, cancelled })
}

fn dialog(parent: &gtk::ApplicationWindow) -> MessageDialog {
    // GTK owns its toplevels until destruction. Reuse this parent's dialog:
    // AT-SPI can still be enumerating its children after a response.
    thread_local! {
        static CACHED: glib::WeakRef<MessageDialog> = glib::WeakRef::new();
    }
    CACHED.with(|cached| {
        if let Some(dialog) = cached.upgrade().filter(|dialog| {
            dialog.transient_for().as_ref() == Some(parent.upcast_ref::<gtk::Window>())
        }) {
            return dialog;
        }
        let dialog = MessageDialog::new(
            Some(parent),
            DialogFlags::MODAL | DialogFlags::DESTROY_WITH_PARENT,
            MessageType::Question,
            ButtonsType::None,
            "",
        );
        dialog.set_title("麦克风使用确认");
        dialog.add_buttons(&[
            ("拒绝", ResponseType::Reject),
            ("仅允许本次", ResponseType::Accept),
        ]);
        dialog.connect_delete_event(|dialog, _| {
            dialog.response(ResponseType::Cancel);
            glib::Propagation::Stop
        });
        cached.set(Some(&dialog));
        dialog
    })
}

async fn decide(
    dialog: MessageDialog,
    address: bool,
    mut cancelled: oneshot::Receiver<()>,
) -> Result<()> {
    if dialog.is_visible()
        || !matches!(
            cancelled.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        )
    {
        return Err("cancelled");
    }
    dialog.set_text(Some(if address {
        "允许本次全局点名使用麦克风？"
    } else {
        "允许当前精灵本次语音输入使用麦克风？"
    }));
    dialog.set_secondary_text(Some(if address {
        "允许后请在 30 秒内再次按住点名。仅在按住时录音，松开后在本机转写，核对后手动发送。"
    } else {
        "允许后请在 30 秒内再次按住说话。仅在按住时录音，松开后在本机转写。开启松手即发时可能自动发送文字。"
    }));
    dialog.set_default_response(ResponseType::Reject);
    let reject = dialog
        .widget_for_response(ResponseType::Reject)
        .ok_or("cancelled")?;
    reject.grab_focus();
    let (tx, rx) = oneshot::channel();
    let answer = std::cell::Cell::new(Some(tx));
    let handler = dialog.connect_response(move |_, choice| {
        if let Some(tx) = answer.take() {
            let _ = tx.send(choice);
        }
    });
    dialog.show();
    let result = tokio::select! {
        biased;
        _ = cancelled => Err("cancelled"),
        _ = glib::timeout_future(LIMIT) => Err("timeout"),
        response = rx => match response {
            Ok(ResponseType::Accept) => Ok(()),
            Ok(ResponseType::Reject) => Err("declined"),
            _ => Err("cancelled"),
        }
    };
    dialog.disconnect(handler);
    dialog.hide();
    result
}

async fn ask(
    window: &WebviewWindow,
    address: bool,
    cancelled: oneshot::Receiver<()>,
) -> Result<()> {
    let (tx, rx) = oneshot::channel();
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(parent) = owner.gtk_window() else {
                return;
            };
            if !parent.is_active() || !parent.is_mapped() {
                return;
            }
            let prompt = dialog(&parent);
            glib::MainContext::default().spawn_local(async move {
                let _ = tx.send(decide(prompt, address, cancelled).await);
            });
        })
        .map_err(|_| "cancelled")?;
    rx.await.map_err(|_| "cancelled")?
}

// A request ID comes from the WebView and may be reused after cancellation.
// Only this exact native dialog can decide or release its reservation.
fn resolve(
    state: &mut Registry,
    request: &Request,
    token: &Arc<()>,
    result: Result<()>,
) -> Result<()> {
    let Some(record) = state.recording.as_mut().filter(|r| {
        r.request == *request && matches!(&r.access, Access::Prompt { token: active, .. } if Arc::ptr_eq(active, token))
    }) else { return Err("stale") };
    if record.reserved.elapsed() >= LIMIT {
        state.stop(Some(request));
        return Err("timeout");
    }
    if let Err(err) = result {
        state.stop(Some(request));
        return Err(err);
    }
    record.access = Access::Approved;
    record.reserved = Instant::now();
    Ok(())
}

pub(super) async fn confirm(
    window: &WebviewWindow,
    voice: &Voice,
    request: &Request,
    prompt: Prompt,
) -> Result<()> {
    let address = request.target.session_id.as_deref() == Some("voice-address");
    let result = ask(window, address, prompt.cancelled).await;
    resolve(&mut voice.lock(), request, &prompt.token, result)
}

impl Recording {
    pub(super) fn approved(&self) -> bool {
        matches!(
            self.access,
            Access::Approved | Access::Holding | Access::Used
        )
    }
}

pub(super) fn hold(state: &mut Registry, request: &Request) -> Result<()> {
    let record = current(state, request)?;
    if !matches!(record.access, Access::Approved) {
        return Err("stale");
    }
    record.access = Access::Holding;
    Ok(())
}

pub(super) fn check_hold(state: &Registry, request: &Request) -> Result<()> {
    // WebKit can reuse its internal permission without another callback.
    // Either path must have consumed this recording's explicit second hold.
    state
        .recording
        .as_ref()
        .filter(|r| r.request == *request && matches!(r.access, Access::Holding | Access::Used))
        .map(|_| ())
        .ok_or("stale")
}

fn claim(state: &mut Registry, audio: bool, camera: bool, display: bool) -> bool {
    let Some(record) = state.recording.as_mut() else {
        return false;
    };
    if !audio
        || camera
        || display
        || record.armed
        || record.reserved.elapsed() >= LIMIT
        || !matches!(record.access, Access::Holding)
    {
        return false;
    }
    record.access = Access::Used;
    true
}

pub(super) fn observe(window: &WebviewWindow) {
    if window.label() != "main" {
        return;
    }
    let app = window.app_handle().clone();
    let _ = window.with_webview(move |platform| {
        platform
            .inner()
            .connect_permission_request(move |view, req| {
                let Some(media) = req.downcast_ref::<UserMediaPermissionRequest>() else {
                    return false;
                };
                // SAFETY: this is the borrowed user-media request from the GTK
                // callback. The display flag has no high-level gtk-rs accessor.
                let display = unsafe {
                    use glib::translate::ToGlibPtr;
                    webkit2gtk::ffi::webkit_user_media_permission_is_for_display_device(
                        media.to_glib_none().0,
                    ) != 0
                };
                let allowed = view
                    .uri()
                    .and_then(|uri| Url::parse(&uri).ok())
                    .is_some_and(|url| local(&url, tauri::is_dev()))
                    && view.is_mapped()
                    && view
                        .toplevel()
                        .and_then(|top| top.downcast::<gtk::Window>().ok())
                        .is_some_and(|top| top.is_active())
                    && app.try_state::<Voice>().is_some_and(|voice| {
                        claim(
                            &mut voice.lock(),
                            media.is_for_audio_device(),
                            media.is_for_video_device(),
                            display,
                        )
                    });
                if allowed {
                    req.allow()
                } else {
                    req.deny()
                }
                true
            });
    });
}

#[cfg(test)]
mod tests;
