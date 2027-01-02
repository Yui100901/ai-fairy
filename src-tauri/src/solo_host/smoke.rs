//! Exercise the embedded single-pet UI with the platform WebView, real commands
//! and a temporary recipient. No private profiles or test-only IPC.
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
    #[cfg(target_os = "linux")]
    if app.state::<platform::Platform>().can_position {
        eprintln!("checking that the fixed X11 pet window can shrink below its initial size");
        let original = view.inner_size().map_err(|_| WINDOW_ERROR)?;
        let scale = view.scale_factor().map_err(|_| WINDOW_ERROR)?;
        for target in [
            tauri::LogicalSize::new(516., 208.).to_physical::<u32>(scale),
            surface::dimensions(0.5).to_physical::<u32>(scale),
            original,
        ] {
            surface::resize(&view, target).map_err(|_| WINDOW_ERROR)?;
            until(|| view.inner_size().ok() == Some(target), || {})?;
        }
    }
    eprintln!("checking settings and two temporary copies");
    until(
        || host.session().copies.extra == 2,
        || {
            let script = if host.manifest.preset == "offline" {
                r#"if (document.querySelector('.solo-services') && !document.querySelector('.chat-panel') && !document.querySelector('.solo-services input:checked'))
                    document.querySelector('[aria-label="分身数量"] button:last-child')?.click()"#
            } else if host.manifest.preset == "full" {
                r#"if(document.querySelector('.solo-links [data-grants="none"]') && !document.querySelector('.solo-services') && !document.querySelector('.solo-links input:checked'))
                    document.querySelector('[aria-label="分身数量"] button:last-child')?.click()"#
            } else {
                r#"(() => {
                    const controls=document.querySelector('.solo-services')
                    if(!controls || controls.querySelector('input:checked')) return
                    const chat=document.querySelector('dialog.chat-panel')
                    if(!chat?.open) {controls.querySelector('.solo-primary')?.click(); return}
                    if(!chat.textContent.includes('聊天已关闭') && !chat.textContent.includes('演示'))return
                    chat.querySelector('.chat-dismiss')?.click()
                    document.querySelector('[aria-label="分身数量"] button:last-child')?.click()
                })()"#
            };
            let _ = panel.eval(script);
        },
    )?;
    if host.manifest.preset == "full" {
        let has_work = || serde_json::json!(links::surface(app))["work"]["generation"].is_u64();
        if has_work() || links::chat_enabled(app) {
            return Err("完整独立版首次打开不得预先授权");
        }
        eprintln!("checking opt-in and revocation of the isolated local work inbox");
        for enabled in [true, false] {
            until(
                || has_work() == enabled,
                || {
                    let _ = panel.eval(format!(
                        r#"(() => {{
                    const box=document.querySelector('.solo-links [data-link="work"]')
                    if(box && box.checked !== {enabled})box.click()
                }})()"#
                    ));
                },
            )?;
            if links::chat_enabled(app) {
                return Err("工作状态不得启动聊天");
            }
        }
        eprintln!("checking the chat settings gate with no saved services");
        for enabled in [true, false] {
            until(
                || links::chat_enabled(app) == enabled,
                || {
                    let _ = panel.eval(format!(
                        r#"(() => {{
                    const box=document.querySelector('.solo-links [data-link="chat"]')
                    if(box && box.checked !== {enabled})box.click()
                }})()"#
                    ));
                },
            )?;
            if has_work() {
                return Err("聊天设置不得启用工作订阅");
            }
        }
    }
    eprintln!("checking the three-member group menu and hiding without a tray");
    let hide_group = || {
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
        )
    };
    hide_group()?;
    panel.close().map_err(|_| WINDOW_ERROR)?;
    eprintln!("checking recovery after the last settings window closes");
    until(
        || host.session().shown && app.get_webview_window(PANEL).is_none(),
        || {},
    )?;
    if !view.is_visible().unwrap_or(false) || app.webview_windows().len() != 1 {
        return Err("无托盘找回失败");
    }
    #[cfg(target_os = "linux")]
    {
        eprintln!("checking automatic panel creation when hiding with settings closed");
        hide_group()?;
        let recovery = app.get_webview_window(PANEL).ok_or(WINDOW_ERROR)?;
        let info = host.session().info(&host.manifest);
        if view.is_visible().map_err(|_| WINDOW_ERROR)?
            || !recovery.is_visible().map_err(|_| WINDOW_ERROR)?
            || info.can_through
            || info.preferences.through
        {
            return Err("收起后需要可见的恢复入口并禁用整窗穿透");
        }
        until(
            || host.session().shown,
            || {
                let _ = recovery.eval(
                    r#"(() => {
                    const show = document.querySelector('.solo-identity button')
                    if (show?.textContent === '唤出本只') show.click()
                })()"#,
                );
            },
        )?;
        if !view.is_visible().unwrap_or(false) || host.session().copies.extra != 2 {
            return Err("唤出后整组未恢复");
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "run scripts/check-solo-webkit.sh with Xvfb and a private session"]
fn linux_offline_webview() {
    assert_eq!(
        std::env::var("FAIRY_SOLO_WEBKIT_TEST").as_deref(),
        Ok("xvfb"),
        "use scripts/check-solo-webkit.sh to isolate the desktop and storage"
    );
    let (manifest, scope) = embedded().unwrap();
    assert_eq!(manifest.manifest.preset, "offline");
    run(manifest, scope);
}

#[cfg(windows)]
#[test]
#[ignore = "opens a temporary Windows WebView2 desktop pet"]
fn windows_offline_webview() {
    // This isolated smoke process bypasses main(), including its startup
    // environment. Exercise the same browser configuration as a release.
    browser::isolate();
    let (mut manifest, mut scope) = embedded().unwrap();
    if let Some(edition) = std::env::var("FAIRY_SOLO_SMOKE_PRESET")
        .ok()
        .filter(|s| matches!(s.as_str(), "ai" | "full"))
    {
        if edition == "full" {
            manifest.manifest.required.extend([
                "follow".into(),
                "autoStart".into(),
                "quota".into(),
                "work".into(),
            ]);
        }
        manifest.manifest.preset = edition;
        manifest
            .manifest
            .required
            .extend(["chat".into(), "memory".into(), "networkVoice".into()]);
        scope = Scope::verified(&manifest.manifest, &manifest.payload).unwrap();
    }
    run(manifest, scope);
}

fn run(manifest: Bundle, scope: Scope) {
    let base = tempfile::tempdir().unwrap();
    eprintln!(
        "testing {} with no accounts and no authorized services",
        manifest.manifest.preset
    );
    let mut context = tauri::generate_context!("solo/tauri.conf.json");
    context.config_mut().identifier = scope.identifier();
    let root = base.path().to_owned();
    let (done, result) = std::sync::mpsc::channel();
    let app = builder()
        .any_thread()
        .setup(move |app| {
            start(app.handle(), manifest, scope, &root)?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = exercise(&handle);
                eprintln!("desktop exercise {result:?}");
                done.send(result).unwrap();
                handle.exit(i32::from(result.is_err()));
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    let code = app.run_return(|_, _| {});
    assert_eq!(result.try_recv(), Ok(Ok(())));
    assert_eq!(code, 0);
    assert_eq!(std::fs::read_dir(base.path()).unwrap().count(), 1);
}

// Temporary, isolated Windows input measurements. Linux checks only the fixtures.
#[cfg(debug_assertions)]
mod input_samples;
#[cfg(all(debug_assertions, windows))]
mod windows_input;
