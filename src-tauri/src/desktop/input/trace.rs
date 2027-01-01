//! Opt-in Windows debug trace for #754 and #762. One opening, no pointer coordinates,
//! no OS hook, and no disk access on the input path.
use serde::Serialize;
use std::{
    fs::File,
    io::Write,
    path::Path,
    sync::{Arc, Mutex},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Serialize)]
struct Event {
    seq: usize,
    ms: u128,
    kind: &'static str,
    #[serde(flatten)]
    route: Option<Sample>,
}

#[derive(Serialize)]
struct Sample {
    origin: &'static str,
    revision: u64,
    hit: &'static str,
}

// The observer and the window-thread recheck can alternate while a button
// stays down. Compress each stream separately, even across pose revisions.
#[derive(Default)]
struct Sampling {
    observer: Option<&'static str>,
    check: Option<(&'static str, &'static str)>,
    held: bool,
}

#[derive(Default, Clone)]
pub(crate) struct Probe {
    origin: &'static str,
    buffer: Option<Arc<Mutex<Option<Log>>>>,
}

impl Probe {
    #[cfg(test)]
    pub(super) fn capture(
        origin: &'static str,
    ) -> (Self, impl Fn() -> Vec<(&'static str, u64, &'static str)>) {
        let buffer = Arc::new(Mutex::new(Log::new("probe".into())));
        let probe = Self {
            origin,
            buffer: Some(buffer.clone()),
        };
        (probe, move || {
            buffer
                .lock()
                .unwrap()
                .as_ref()
                .unwrap()
                .events
                .iter()
                .map(|e| {
                    let sample = e.route.as_ref().unwrap();
                    (e.kind, sample.revision, sample.hit)
                })
                .collect()
        })
    }

    pub(super) fn note(&self, kind: &'static str, revision: u64, hole: Option<bool>) {
        let Some(buffer) = &self.buffer else { return };
        let hit = match hole {
            Some(true) => "hole",
            Some(false) => "solid",
            None => "unknown",
        };
        if let Some(log) = buffer.lock().unwrap().as_mut() {
            log.route(
                kind,
                Sample {
                    origin: self.origin,
                    revision,
                    hit,
                },
            );
        }
    }

    pub(super) fn result(&self, revision: u64, hole: Option<bool>, enabled: bool, success: bool) {
        self.note(
            match (enabled, success) {
                (_, false) => "pass-error",
                (true, true) => "pass-on",
                (false, true) => "pass-off",
            },
            revision,
            hole,
        );
    }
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
    #[serde(skip)]
    sampling: Sampling,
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
            sampling: Sampling::default(),
        })
    }

    fn record(&mut self, kind: &'static str) {
        if matches!(kind, "lock" | "unlock") {
            self.sampling = Sampling::default();
        }
        self.push(kind, None);
    }

    fn route(&mut self, kind: &'static str, sample: Sample) {
        let state = &mut self.sampling;
        match kind {
            "route-sample" if sample.origin == "observer" => {
                if state.observer.replace(sample.hit) == Some(sample.hit) {
                    return;
                }
            }
            "route-sample" => {
                let key = (sample.origin, sample.hit);
                if state.check.replace(key) == Some(key) {
                    return;
                }
                state.held = false;
            }
            "route-held" => {
                if state.held {
                    return;
                }
                state.held = true;
            }
            _ => state.check = None,
        }
        self.push(kind, Some(sample));
    }

    fn push(&mut self, kind: &'static str, route: Option<Sample>) {
        if self.events.len() >= 2048 {
            self.dropped = self.dropped.saturating_add(1);
            return;
        }
        self.events.push(Event {
            seq: self.events.len() + 1,
            ms: self.start.elapsed().as_millis(),
            kind,
            route,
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
    use super::{Log, Probe};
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

    pub(crate) fn probe(window: &WebviewWindow, origin: &'static str) -> Probe {
        let buffer = window
            .try_state::<Trace>()
            .filter(|trace| trace.label == window.label())
            .map(|trace| trace.buffer.clone());
        Probe { origin, buffer }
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
pub(super) use windows::probe;
#[cfg(all(windows, debug_assertions))]
pub(crate) use windows::{finish, record, watch};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compresses_idle_and_held_samples_but_keeps_transitions_and_separate_streams() {
        let buffer = Arc::new(Mutex::new(Log::new("route".into())));
        let probe = |origin| Probe {
            origin,
            buffer: Some(buffer.clone()),
        };
        let observer = probe("observer");
        let poll = probe("poll");
        for revision in 1..4097 {
            observer.note("route-sample", revision, Some(true));
            poll.note("route-sample", revision, Some(true));
            poll.note("route-held", revision, Some(true));
        }
        observer.note("route-sample", 4097, Some(false));
        poll.note("route-sample", 4097, Some(false));
        poll.result(4097, Some(false), false, true);
        buffer.lock().unwrap().as_mut().unwrap().record("lock");
        probe("interaction").result(4098, None, false, true);
        observer.note("route-sample", 4099, Some(false));
        let log = buffer.lock().unwrap().take().unwrap();
        assert_eq!(log.dropped, 0);
        assert_eq!(log.events.len(), 9);
        let rows = serde_json::to_value(log.events).unwrap();
        assert_eq!(rows[0]["origin"], "observer");
        assert_eq!(rows[0]["revision"], 1);
        assert_eq!(rows[0]["hit"], "hole");
        assert_eq!(rows[1]["origin"], "poll");
        assert_eq!(rows[2]["kind"], "route-held");
        assert_eq!(rows[3]["hit"], "solid");
        assert_eq!(rows[4]["revision"], 4097);
        assert_eq!(rows[5]["kind"], "pass-off");
        assert_eq!(rows[6].as_object().unwrap().len(), 3);
        assert_eq!(rows[7]["origin"], "interaction");
        assert_eq!(rows[7]["hit"], "unknown");
        assert_eq!(rows[8]["kind"], "route-sample");
        observer.note("route-sample", 4100, None);
        assert!(buffer.lock().unwrap().is_none());
    }

    #[test]
    fn trace_is_bounded_ordered_and_exclusive() {
        for invalid in ["", "..", "a/b", "rt\n", &"x".repeat(49)] {
            assert!(Log::new(invalid.into()).is_none());
        }
        let mut log = Log::new("Win-fast_1".into()).unwrap();
        log.record("move");
        for _ in 0..2049 {
            log.route(
                "pass-on",
                Sample {
                    origin: "through",
                    revision: u64::MAX,
                    hit: "unknown",
                },
            );
        }
        let dir = tempfile::tempdir().unwrap();
        log.save(dir.path()).unwrap();
        assert!(log.save(dir.path()).is_err());
        let json = std::fs::read(dir.path().join("fairy-drag-Win-fast_1.json")).unwrap();
        assert!(json.len() <= 512 * 1024);
        let value: serde_json::Value = serde_json::from_slice(&json).unwrap();
        assert_eq!(value["source"], "native");
        assert!(value["startedAt"].is_u64());
        assert_eq!(value["dropped"], 2);
        let events = value["events"].as_array().unwrap();
        assert_eq!(events.len(), 2048);
        assert_eq!(events[0]["kind"], "move");
        assert_eq!(events[1]["kind"], "pass-on");
        assert_eq!(events[1]["revision"], u64::MAX);
        for (i, event) in events.iter().enumerate() {
            assert_eq!(event["seq"], i + 1);
            assert_eq!(event.as_object().unwrap().len(), if i == 0 { 3 } else { 6 });
        }
    }
}
