//! Opt-in Windows debug trace for #754. One opening, no pointer coordinates,
//! no OS hook, and no disk access on the input path.
use serde::Serialize;
use std::{
    fs::File,
    io::Write,
    path::Path,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Serialize)]
struct Event {
    seq: usize,
    ms: u128,
    kind: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Log {
    schema: u8,
    source: &'static str,
    run: String,
    started_at: u128,
    #[serde(skip)]
    start: Instant,
    dropped: u32,
    events: Vec<Event>,
}

impl Log {
    fn new(run: String) -> Option<Self> {
        if !(1..=48).contains(&run.len())
            || !run
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        {
            return None;
        }
        Some(Self {
            schema: 1,
            source: "native",
            run,
            started_at: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .ok()?
                .as_millis(),
            start: Instant::now(),
            dropped: 0,
            events: Vec::new(),
        })
    }

    fn record(&mut self, kind: &'static str) {
        if self.events.len() >= 2048 {
            self.dropped = self.dropped.saturating_add(1);
            return;
        }
        self.events.push(Event {
            seq: self.events.len() + 1,
            ms: self.start.elapsed().as_millis(),
            kind,
        });
    }

    fn save(&self, directory: &Path) -> std::io::Result<()> {
        let path = directory.join(format!("fairy-drag-{}.json", self.run));
        let file = File::create_new(path)?;
        let mut writer = std::io::BufWriter::new(file);
        serde_json::to_writer(&mut writer, self)?;
        writer.flush()
    }
}

#[cfg(all(windows, debug_assertions))]
mod windows {
    use super::Log;
    use std::sync::{Arc, Mutex};
    use tauri::{AppHandle, Manager, WebviewWindow, WindowEvent};

    struct Trace {
        label: String,
        buffer: Arc<Mutex<Option<Log>>>,
    }

    pub(crate) fn watch(window: &WebviewWindow) {
        let Ok(label) = std::env::var("FAIRY_DRAG_WINDOW") else {
            return;
        };
        if window.label() != label {
            return;
        }
        let Some(log) = std::env::var("FAIRY_DRAG_TRACE").ok().and_then(Log::new) else {
            return;
        };
        let buffer = Arc::new(Mutex::new(Some(log)));
        if !window.manage(Trace {
            label,
            buffer: buffer.clone(),
        }) {
            return;
        }
        // Non-focusable house pets cannot always receive the F12 shortcut.
        if std::env::var("FAIRY_DRAG_DEVTOOLS").as_deref() == Ok("1") {
            window.open_devtools();
        }
        window.on_window_event(move |event| {
            if matches!(event, WindowEvent::Moved(_)) {
                if let Some(log) = buffer.lock().unwrap().as_mut() {
                    log.record("move");
                }
            }
        });
    }

    pub(crate) fn record(window: &WebviewWindow, kind: &'static str) {
        if let Some(trace) = window.try_state::<Trace>() {
            if trace.label == window.label() {
                if let Some(log) = trace.buffer.lock().unwrap().as_mut() {
                    log.record(kind);
                }
            }
        }
    }

    pub(crate) fn finish(app: &AppHandle) {
        if let Some(trace) = app.try_state::<Trace>() {
            let snapshot = trace.buffer.lock().unwrap().take();
            if let Some(log) = snapshot {
                if log.save(&std::env::temp_dir()).is_err() {
                    eprintln!("未能创建本轮拖动记录，请检查临时目录或更换轮次编号");
                }
            }
        }
    }
}
#[cfg(all(windows, debug_assertions))]
pub(crate) use windows::{finish, record, watch};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_is_bounded_ordered_and_exclusive() {
        for invalid in ["", "..", "a/b", "rt\n", &"x".repeat(49)] {
            assert!(Log::new(invalid.into()).is_none());
        }
        let mut log = Log::new("Win-fast_1".into()).unwrap();
        log.record("pass-on");
        for _ in 0..2049 {
            log.record("move");
        }
        let dir = tempfile::tempdir().unwrap();
        log.save(dir.path()).unwrap();
        assert!(log.save(dir.path()).is_err());
        let json = std::fs::read(dir.path().join("fairy-drag-Win-fast_1.json")).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&json).unwrap();
        assert_eq!(value["source"], "native");
        assert!(value["startedAt"].is_u64());
        assert_eq!(value["dropped"], 2);
        let events = value["events"].as_array().unwrap();
        assert_eq!(events.len(), 2048);
        assert_eq!(events[0]["kind"], "pass-on");
        for (i, event) in events.iter().enumerate() {
            assert_eq!(event["seq"], i + 1);
            assert_eq!(event.as_object().unwrap().len(), 3);
        }
    }
}
