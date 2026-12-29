//! Windows-only integration check. Exercises the packaged WebView2 entry in
//! a clean data directory. No shell automation, account data or test IPC.
use super::*;
use std::time::{Duration, Instant};

fn until(condition: impl Fn() -> bool, action: impl Fn()) -> Result {
    let start = Instant::now();
    while !condition() {
        if start.elapsed() > Duration::from_secs(20) {
            return Err("等待界面响应超时");
        }
        action();
        std::thread::sleep(Duration::from_millis(250));
    }
    Ok(())
}

fn exercise(app: &AppHandle) -> Result {
    let host = app.state::<Host>();
    let view = app.get_webview_window(MAIN).ok_or(WINDOW_ERROR)?;
    if app.webview_windows().len() != 1 || host.session().tray || host.session().scales().len() != 1
    {
        return Err("首开应只有一个浮窗");
    }
    eprintln!("checking keyboard menu and opening settings");
    until(
        || app.get_webview_window(PANEL).is_some(),
        || {
            let _ = view.eval(r#"(() => {
          const member = document.querySelector('[data-member="0"]')
          if (member && !document.querySelector('[data-manage]'))
            member.dispatchEvent(new KeyboardEvent('keydown', {bubbles:true, key:'F10',shiftKey:true}))
          document.querySelector('[data-manage]')?.click()
        })()"#);
        },
    )?;
    let panel = app.get_webview_window(PANEL).ok_or(WINDOW_ERROR)?;
    eprintln!("checking settings and two temporary copies");
    until(
        || host.session().copies.extra == 2,
        || {
            let _ = panel.eval(
                r#"document.querySelector('[aria-label="分身数量"] button:last-child')?.click()"#,
            );
        },
    )?;
    eprintln!("checking the three-member group menu and hiding without a tray");
    until(
        || !host.session().shown,
        || {
            let _ = view.eval(
                r#"(() => {
          const last = document.querySelector('[data-member="2"]')
          if (last && !document.querySelector('.fairy-hide'))
            last.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true}))
          document.querySelector('.fairy-hide')?.click()
        })()"#,
            );
        },
    )?;
    panel.close().map_err(|_| WINDOW_ERROR)?;
    eprintln!("checking recovery after the last settings window closes");
    until(
        || host.session().shown && app.get_webview_window(PANEL).is_none(),
        || {},
    )?;
    if !view.is_visible().unwrap_or(false) || app.webview_windows().len() != 1 {
        return Err("无托盘找回失败");
    }
    Ok(())
}

#[test]
#[ignore = "opens a temporary Windows WebView2 desktop pet"]
fn windows_offline_webview() {
    let base = tempfile::tempdir().unwrap();
    let (manifest, scope) = embedded().unwrap();
    let mut context = tauri::generate_context!("solo/tauri.conf.json");
    context.config_mut().identifier = scope.identifier();
    let root = base.path().to_owned();
    let app = builder()
        .any_thread()
        .setup(move |app| {
            start(app.handle(), manifest, scope, &root)?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = exercise(&handle);
                eprintln!("desktop exercise {result:?}");
                handle.exit(i32::from(result.is_err()));
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    let code = app.run_return(|_, _| {});
    assert_eq!(code, 0);
    assert_eq!(std::fs::read_dir(base.path()).unwrap().count(), 1);
}
