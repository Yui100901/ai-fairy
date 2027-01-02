// Ignored, test-binary-only WebView2 recipient for scripts/qa-input/run.py.
// No test IPC, clipboard, developer tools, navigation or profile reuse.
use super::*;
use serde_json::{json, Value};
use std::{fs, path::Path, sync::mpsc};

fn eval(view: &WebviewWindow, js: &str) -> Result<Value> {
    if !session::local(&view.url().map_err(|_| WINDOW_ERROR)?) {
        return Err("unexpected URL");
    }
    let (send, receive) = mpsc::channel();
    view.eval_with_callback(js, move |text| {
        let _ = send.send(text);
    })
    .map_err(|_| "script dispatch failed")?;
    let raw = receive
        .recv_timeout(Duration::from_secs(3))
        .map_err(|_| "page did not respond")?;
    if raw.len() > 512 * 1024 {
        return Err("oversized page record");
    }
    serde_json::from_str(&raw).map_err(|_| "invalid page result")
}

fn write(path: &Path, value: &Value) -> Result {
    write_raw(path, &value.to_string())
}

fn write_raw(path: &Path, text: &str) -> Result {
    use std::io::Write;
    let mut file = fs::File::create_new(path).map_err(|_| "duplicate recording")?;
    file.write_all(text.as_bytes()).map_err(|_| "record failed")
}

fn observe(app: &AppHandle, run: &str, folder: &Path) -> Result {
    let view = app.get_webview_window(MAIN).ok_or(WINDOW_ERROR)?;
    if app.webview_windows().len() != 1
        || platform::compatible(app, MAIN)
        || app.state::<Host>().session().tray
    {
        return Err("expected one transparent offline pet");
    }
    let started = Instant::now();
    loop {
        if started.elapsed() > Duration::from_secs(15) {
            return Err("missing trace API or pet");
        }
        if eval(
            &view,
            r#"!!(window.fairyDragTrace && document.querySelector('[data-member="0"] canvas'))"#,
        )
        .ok()
            == Some(Value::Bool(true))
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let start = include_str!("windows_trace.js").replace("RUN_NUMBER", run);
    view.eval(start).map_err(|_| "start page failed")?;
    let ready = loop {
        if started.elapsed() > Duration::from_secs(20) {
            return Err("page did not arm");
        }
        let ready = eval(&view, "window.qaInputReady || null")?;
        if ready.is_number() {
            break ready;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    write(
        &folder.join("pet-ready.json"),
        &json!({
            "run":run,"hwnd":view.hwnd().map_err(|_|WINDOW_ERROR)?.0 as usize,"dpr":ready
        }),
    )?;
    let armed = Instant::now();
    while !folder.join("stop").is_file() {
        if armed.elapsed() > Duration::from_secs(40) {
            return Err("controller timeout");
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    // Preserve the recorder's own JSON. Reconstructing an object via
    // ExecuteScript can turn an exact millisecond integer into a float.
    let trace = eval(&view, "window.qaInputFinish()")?;
    let facts = eval(&view, "JSON.stringify(window.qaInputObserved)")?;
    write_raw(
        &folder.join("observed.json"),
        facts.as_str().ok_or("missing observation")?,
    )?;
    let original = match trace.as_str() {
        Some("changed") => return Err("recorder changed"),
        Some("stopped") => return Err("recorder stopped"),
        Some(data) => data,
        None => return Err("missing receipt"),
    };
    let value: Value = serde_json::from_str(original).map_err(|_| "invalid trace")?;
    if value["run"] != run {
        return Err("wrong trace");
    }
    write_raw(&folder.join("pet.json"), original)
}

#[test]
#[ignore = "isolated windows-2022 desktop only, via scripts/qa-input/run.py"]
fn trial() {
    for (k, v) in [
        ("GITHUB_ACTIONS", "true"),
        ("GITHUB_EVENT_NAME", "workflow_dispatch"),
        ("RUNNER_ENVIRONMENT", "github-hosted"),
        ("FAIRY_DRAG_WINDOW", MAIN),
    ] {
        assert_eq!(std::env::var(k).as_deref(), Ok(v));
    }
    let run = std::env::var("FAIRY_DRAG_TRACE").unwrap();
    assert!(run.len() == 24 && run.bytes().all(|b| b.is_ascii_hexdigit()));
    assert!(std::env::var_os("FAIRY_DRAG_DEVTOOLS").is_none());
    browser::isolate();
    session::webview_available(tauri::webview_version().ok()).unwrap();
    let spatial = match std::env::var("FAIRY_QA_CONTROL").as_deref() {
        Ok("2d") => false,
        Ok("3d") => true,
        _ => panic!("missing fixture"),
    };
    let folder = std::env::temp_dir();
    assert_eq!(fs::read_to_string(folder.join("owner")).unwrap(), run);
    let (bundle, scope) = input_samples::controls(spatial);
    let base = tempfile::tempdir_in(&folder).unwrap();
    let mut context = tauri::generate_context!("solo/tauri.conf.json");
    context.config_mut().identifier = scope.identifier();
    let (done, result) = mpsc::channel();
    let root = base.path().to_owned();
    let app = builder()
        .any_thread()
        .setup(move |app| {
            start(app.handle(), bundle, scope, &root)?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let value = observe(&handle, &run, &folder);
                // Flush while the owned recipient is still alive. The
                // existing Exit fallback consumes the same Option only once.
                input::trace::finish(&handle);
                let _ = write(
                    &folder.join("pet-status.json"),
                    &json!({"run":run,"observation":value.err().unwrap_or("recorded")}),
                );
                let _ = done.send(value);
                handle.exit(i32::from(value.is_err()));
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    let code = app.run_return(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            input::trace::finish(handle);
        }
    });
    assert_eq!(result.try_recv(), Ok(Ok(())));
    assert_eq!(code, 0);
}
