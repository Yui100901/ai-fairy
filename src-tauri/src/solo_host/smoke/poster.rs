//! Temporary, test-only probe for #733. No input, screen capture, navigation,
//! profile discovery, debug interface or additional IPC.
use super::*;
use serde_json::{json, Value};
use std::{fs, sync::mpsc};

fn image() -> Vec<u8> {
    let mut data = Vec::new();
    for y in 0..88 {
        for x in 0..88 {
            let visible = (11..33).contains(&x) && (15..73).contains(&y);
            data.extend(if visible { [255u8, 0, 0, 255] } else { [0; 4] });
        }
    }
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, 88, 88);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .write_header()
        .unwrap()
        .write_image_data(&data)
        .unwrap();
    png
}

fn material(case: &str) -> (Bundle, Scope) {
    let digest = match case {
        "movie" | "timeout" => "22e0c0ba1a2cb16ccbe8d3d0c524a3ed600097d5518c70dda83a1b2f606598ac",
        "interrupted" => "1df4171c40a5c4016c9f1afc80cfd90f202ab20457249be46d56b6ed4f7d4bb7",
        "blank" => "9f2c3791b879d6a16f408d56b862ca77e1149d2b1b82ae88fb16c1c550660292",
        _ => panic!("invalid control"),
    };
    let file = std::env::temp_dir().join("movie.webm");
    assert!(fs::metadata(&file).unwrap().len() <= 4187);
    let bytes = fs::read(file).unwrap();
    assert_eq!(ai_fairy::solo::digest(&bytes), digest);
    let (mut bundle, _) = embedded().unwrap();
    assert_eq!(bundle.manifest.preset, "offline");
    bundle.manifest.release = ai_fairy::solo::scope::new_release().unwrap();
    let manifest =
        json!({"format":"ai-fairy","schemaVersion":3,"name":"QA","appearance":"appearance.json"});
    let appearance = json!({
        "assets":{"movie":{"type":"video","src":"movie.webm","poster":"poster.png"}},
        "actions":{"idle":["movie"]},
        "regions":[{"id":"body","x":0,"y":0,"width":1,"height":1}]
    });
    for (key, data) in [("manifest.json", manifest), ("appearance.json", appearance)] {
        bundle
            .append(key, &serde_json::to_vec(&data).unwrap())
            .unwrap();
    }
    bundle.append("movie.webm", &bytes).unwrap();
    bundle.append("poster.png", &image()).unwrap();
    let scope = Scope::verified(&bundle.manifest, &bundle.payload).unwrap();
    (bundle, scope)
}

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
        .map_err(|problem| match problem {
            mpsc::RecvTimeoutError::Disconnected => "queued at startup",
            mpsc::RecvTimeoutError::Timeout => "no response",
        })?;
    if raw.len() > 4096 {
        return Err("oversized probe");
    }
    serde_json::from_str(&raw).map_err(|_| "invalid page record")
}

fn record(view: &WebviewWindow, record: &mut Value) -> Result {
    if record["points"].is_array() {
        let mut coords = [(0., 0.); 3];
        for (index, xy) in coords.iter_mut().enumerate() {
            let p = &record["points"][index];
            *xy = (
                p["x"].as_f64().ok_or("bad x")?,
                p["y"].as_f64().ok_or("bad y")?,
            );
        }
        record["mask"] = input::qa_poster(view, coords);
    }
    println!("QA_POSTER_RAW {record}");
    Ok(())
}

fn observe(app: &AppHandle, case: &str) -> Result {
    let view = app.get_webview_window(MAIN).ok_or(WINDOW_ERROR)?;
    if app.webview_windows().len() != 1
        || platform::compatible(app, MAIN)
        || app.state::<Host>().session().tray
    {
        return Err("expected one transparent offline window");
    }
    let started = Instant::now();
    let mut ready = false;
    let mut controls = 0;
    let mut observations = 0;
    let mut held = None;
    let mut released = None;
    while started.elapsed() < Duration::from_secs(18) {
        std::thread::sleep(Duration::from_millis(58));
        if !ready
            && view
                .url()
                .ok()
                .is_none_or(|url| url.as_str() == "about:blank")
        {
            continue;
        }
        // WebKitGTK queues scripts before the first page commit without
        // their callbacks. Only a side-effect-free readiness check may be
        // retried. Never replay the response release or drop a later sample.
        if !ready {
            match eval(&view, "!!window.qaPoster733") {
                Ok(Value::Bool(true)) => ready = true,
                Ok(_) | Err("queued at startup") => continue,
                Err(reason) => return Err(reason),
            }
        }
        let revision = input::qa_epoch(&view);
        let mut snapshot = eval(&view, "window.qaPoster733.sample()")?;
        if !snapshot.is_object() {
            return Err("missing sample");
        }
        snapshot["revisionBefore"] = json!(revision);
        if snapshot["reads"] == 0 {
            let preference = &snapshot["motion"];
            if (preference["native"] == true || preference["simulation"] == true)
                && preference["opened"] == false
                && snapshot["phase"] == "still"
                && snapshot["points"].is_array()
            {
                snapshot["control"] = json!(true);
                record(&view, &mut snapshot)?;
                controls += 1;
                if controls == 6 && eval(&view, "window.qaPoster733.animate()")? != true {
                    return Err("motion fixture unavailable");
                }
                continue;
            }
            if started.elapsed() > Duration::from_secs(7) {
                record(&view, &mut snapshot)?;
                return Err("no authorized video read");
            }
            continue;
        }
        record(&view, &mut snapshot)?;
        if snapshot["reads"] != 1 || snapshot["expired"] != false {
            return Err("repeated request or gate timeout");
        }
        let elapsed = snapshot["elapsed"].as_u64().ok_or("missing time")?;
        if let Some(opened) = released {
            let duration = match case {
                "timeout" => 900,
                "interrupted" => 2900,
                _ => 1800,
            };
            if elapsed >= opened + duration {
                return Ok(());
            }
        } else if snapshot["held"] == true {
            observations += 1;
            let first = *held.get_or_insert(elapsed);
            let release = if case == "timeout" { 5700 } else { first + 480 };
            if elapsed >= release && observations >= 4 {
                if eval(&view, "window.qaPoster733.open()")? != true {
                    return Err("release failed");
                }
                released = Some(elapsed);
            }
        }
    }
    Err("probe timeout")
}

#[test]
#[ignore = "temporary WebView test only, via scripts/qa-poster/run.py"]
fn trial() {
    #[cfg(windows)]
    {
        for (k, v) in [
            ("GITHUB_ACTIONS", "true"),
            ("GITHUB_EVENT_NAME", "workflow_dispatch"),
            ("RUNNER_ENVIRONMENT", "github-hosted"),
        ] {
            assert_eq!(std::env::var(k).as_deref(), Ok(v));
        }
        browser::isolate();
        session::webview_available(tauri::webview_version().ok()).unwrap();
    }
    #[cfg(target_os = "linux")]
    assert_eq!(
        std::env::var("FAIRY_SOLO_WEBKIT_TEST").as_deref(),
        Ok("xvfb")
    );
    if let Ok(engine) = tauri::webview_version() {
        if engine.len() < 40 && engine.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
            println!("QA_POSTER_ENGINE {engine}");
        }
    }
    let folder = std::env::temp_dir();
    let run = std::env::var("FAIRY_QA_POSTER_RUN").unwrap();
    assert!(run.len() == 24 && run.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(fs::read_to_string(folder.join("owner")).unwrap(), run);
    let case = std::env::var("FAIRY_QA_POSTER_CASE").unwrap();
    let (bundle, scope) = material(&case);
    let base = tempfile::tempdir_in(&folder).unwrap();
    let mut context = tauri::generate_context!("solo/tauri.conf.json");
    context.config_mut().identifier = scope.identifier();
    let root = base.path().to_owned();
    let (done, result) = mpsc::channel();
    let app = builder()
        .any_thread()
        .setup(move |app| {
            start(app.handle(), bundle, scope, &root)?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let value = observe(&handle, &case);
                if let Err(reason) = value {
                    println!("QA_POSTER_STOP {reason}");
                }
                let _ = done.send(value);
                handle.exit(i32::from(value.is_err()));
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    let code = app.run_return(|_, _| {});
    assert_eq!(result.try_recv(), Ok(Ok(())));
    assert_eq!(code, 0);
}
