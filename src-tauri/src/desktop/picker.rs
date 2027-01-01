//! All callers open a native picker on a blocking worker, after checking
//! command ownership. Only the parent lookup needs the GTK main thread.
use tauri::{WebviewWindow, Wry};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

pub(crate) fn picker(window: &WebviewWindow) -> Result<FileDialogBuilder<Wry>, &'static str> {
    #[cfg(not(target_os = "linux"))]
    {
        Ok(window.dialog().file().set_parent(window))
    }
    #[cfg(target_os = "linux")]
    {
        const UNAVAILABLE: &str = "请在小屋窗口可见时重试。";
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let owner = window.clone();
        window
            .run_on_main_thread(move || {
                let _ = tx.send(linux::picker(&owner));
            })
            .map_err(|_| UNAVAILABLE)?;
        rx.recv_timeout(std::time::Duration::from_secs(2))
            .ok()
            .flatten()
            .ok_or(UNAVAILABLE)
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use gdkx11::{X11Screen, X11Window};
    use gtk::{
        gdk::WindowState,
        prelude::{Cast, WidgetExt},
    };
    use raw_window_handle::{
        DisplayHandle, HandleError, HasDisplayHandle, HasWindowHandle, WindowHandle,
        XlibDisplayHandle, XlibWindowHandle,
    };

    fn visible(mapped: bool, state: WindowState) -> bool {
        mapped && !state.intersects(WindowState::ICONIFIED | WindowState::WITHDRAWN)
    }

    pub(super) fn picker(owner: &WebviewWindow) -> Option<FileDialogBuilder<Wry>> {
        let widget = owner.gtk_window().ok()?;
        let surface = widget.window()?;
        if surface.is_destroyed() || !visible(widget.is_mapped(), surface.state()) {
            return None;
        }
        let picker = owner.dialog().file();
        let Some(x11) = surface.downcast_ref::<X11Window>() else {
            // Preserve Tauri's native Wayland display and surface handles.
            return Some(picker.set_parent(owner));
        };
        let screen = surface.screen().downcast::<X11Screen>().ok()?;
        Some(picker.set_parent(&Parent(x11, screen.screen_number())))
    }

    // rfd's GTK backend matches the XID against realized local toplevels.
    // This needs neither a new Xlib connection nor Tao's raw event listener.
    struct Parent<'a>(&'a X11Window, i32);

    impl HasWindowHandle for Parent<'_> {
        fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
            let handle = XlibWindowHandle::new(self.0.xid());
            // SAFETY: GTK owns the realized window throughout this main-thread
            // borrow. The handle contains an integer ID and no pointers.
            Ok(unsafe { WindowHandle::borrow_raw(handle.into()) })
        }
    }

    impl HasDisplayHandle for Parent<'_> {
        fn display_handle(&self) -> Result<DisplayHandle<'_>, HandleError> {
            let handle = XlibDisplayHandle::new(None, self.1);
            // SAFETY: use the parent screen with the default display. No GTK
            // connection pointer escapes to the file-dialog worker.
            Ok(unsafe { DisplayHandle::borrow_raw(handle.into()) })
        }
    }

    #[test]
    fn hidden_or_minimized_windows_cannot_open_detached_dialogs() {
        assert!(visible(true, WindowState::MAXIMIZED));
        assert!(!visible(false, WindowState::empty()));
        for state in [WindowState::ICONIFIED, WindowState::WITHDRAWN] {
            assert!(!visible(true, state | WindowState::MAXIMIZED));
        }
    }
}
