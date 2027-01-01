//! Revoke the Rust reservation even if a suspended WebView cannot run its blur
//! handler. Only the owning main window receives a request ID, never audio.
use super::Voice;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

fn interrupt(app: &AppHandle, include_prompt: bool) {
    let Some(voice) = app.try_state::<Voice>() else {
        return;
    };
    let request = voice.lock().interrupt(include_prompt);
    if let Some(id) = request {
        let _ = app.emit_to("main", "voice-interrupted", id);
    }
}

pub(crate) fn observe_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    #[cfg(windows)]
    windows::observe(&window);
    #[cfg(target_os = "linux")]
    {
        super::permission::observe(&window);
        observe_session(app.clone());
    }
    let app = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => interrupt(&app, false),
        WindowEvent::Destroyed | WindowEvent::CloseRequested { .. } => interrupt(&app, true),
        _ => (),
    });
}

// Subscribe on the GTK thread. A missing session bus must not block startup.
#[cfg(target_os = "linux")]
fn observe_session(app: AppHandle) {
    use gtk::gio::{bus_get, BusType, Cancellable, DBusSignalFlags};
    bus_get(BusType::Session, None::<&Cancellable>, move |result| {
        let Ok(connection) = result else { return };
        let Some(voice) = app.try_state::<Voice>() else {
            return;
        };
        let mut state = voice.lock();
        if state.closed {
            return;
        }
        for name in [
            "org.freedesktop.ScreenSaver",
            "org.gnome.ScreenSaver",
            "org.cinnamon.ScreenSaver",
            "org.mate.ScreenSaver",
        ] {
            let app = app.clone();
            state.session_signals.push(connection.subscribe_to_signal(
                Some(name),
                Some(name),
                Some("ActiveChanged"),
                None,
                None,
                DBusSignalFlags::NONE,
                move |signal| {
                    if signal.parameters.get::<(bool,)>() == Some((true,)) {
                        interrupt(&app, true);
                    }
                },
            ));
        }
    });
}

#[cfg(windows)]
mod windows {
    use super::{interrupt, AppHandle, Manager};
    use std::cell::RefCell;
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        System::RemoteDesktop::{
            WTSRegisterSessionNotification, WTSUnRegisterSessionNotification,
            NOTIFY_FOR_THIS_SESSION,
        },
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                PBT_APMSUSPEND, WM_NCDESTROY, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE,
                WTS_CONSOLE_DISCONNECT, WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK,
            },
        },
    };

    // Installed only on the single main HWND, on its owning UI thread. Avoid
    // passing a raw pointer to application state through the window procedure.
    thread_local! { static OWNER: RefCell<Option<AppHandle>> = const {RefCell::new(None)}; }

    pub(super) fn observe(window: &tauri::WebviewWindow) {
        let Ok(hwnd) = window.hwnd() else { return };
        // SAFETY: setup and the subclass callback run on the window thread.
        // Undo partial registration here and unregister on WM_NCDESTROY.
        unsafe {
            if WTSRegisterSessionNotification(hwnd.0, NOTIFY_FOR_THIS_SESSION) == 0 {
                return;
            }
            if SetWindowSubclass(hwnd.0, Some(notify), 1, 0) == 0 {
                WTSUnRegisterSessionNotification(hwnd.0);
                return;
            }
        }
        OWNER.with(|owner| *owner.borrow_mut() = Some(window.app_handle().clone()));
    }

    unsafe extern "system" fn notify(
        hwnd: HWND,
        message: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        id: usize,
        _: usize,
    ) -> LRESULT {
        if message == WM_NCDESTROY {
            RemoveWindowSubclass(hwnd, Some(notify), id);
            WTSUnRegisterSessionNotification(hwnd);
            let _ = OWNER.try_with(RefCell::take);
        } else if (message == WM_WTSSESSION_CHANGE
            && matches!(
                wparam as u32,
                WTS_SESSION_LOCK | WTS_CONSOLE_DISCONNECT | WTS_REMOTE_DISCONNECT
            ))
            || (message == WM_POWERBROADCAST && wparam as u32 == PBT_APMSUSPEND)
        {
            // Never unwind across the system callback, including during teardown.
            let _ = std::panic::catch_unwind(|| {
                if let Ok(Some(app)) = OWNER.try_with(|owner| owner.borrow().clone()) {
                    interrupt(&app, true);
                }
            });
        }
        DefSubclassProc(hwnd, message, wparam, lparam)
    }
}
