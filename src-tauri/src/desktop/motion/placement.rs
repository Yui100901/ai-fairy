//! Replay the native boundary of a Shift placement. The screen, outer window
//! samples and clock are synthetic; registration, motion, storage and reopening
//! use the production code. Never move a desktop window or the user's cursor.
use super::*;
use crate::{core::PetId, desktop::surface::Area};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tauri::{LogicalSize, PhysicalSize};

const PRIMARY: PetId = PetId::Codex;
const PEER: PetId = PetId::Antigravity;

#[derive(Clone, Copy, Debug)]
struct Case {
    end: Point,
    drag_ms: u64,
    regrab: bool,
    recall_ms: u64,
}

fn matrix() -> Vec<Case> {
    let mut cases = vec![];
    for (x, y) in [
        (815, 159),
        (815, 160),
        (815, 161),
        (815, 162),
        (815, 163),
        (775, 157),
        (894, 230),
    ] {
        for drag_ms in [230, 1800] {
            for regrab in [false, true] {
                for recall_ms in [0, 1200, 6300] {
                    cases.push(Case {
                        end: Point::new(x, y),
                        drag_ms,
                        regrab,
                        recall_ms,
                    });
                }
            }
        }
    }
    cases
}

fn restored(area: &Area, profiles: &Profiles, id: PetId) -> Point {
    let position = profiles.position(id.as_str()).unwrap();
    area.restore(LogicalSize::new(176., 200.), &position)
}

impl Case {
    fn replay(self, area: &Area, profiles: &Profiles) {
        let registry = Registry::default();
        let window = registry.reserve(PRIMARY).unwrap();
        let peer = registry.reserve(PEER).unwrap();
        let id = window.id.as_str();
        let origin = Point::new(578, 129);
        let save = |point| layout::persist(profiles, id, area.logical(point)).unwrap();
        assert!(save(origin), "{self:?}");
        let mut track = Track::default();
        let mut start = origin;
        let stale = self.regrab.then(|| {
            start = Point::new(578, 191);
            let ticket = Arc::new(Ticket::default());
            track.temporary = true;
            track.ticket = Some(ticket.clone());
            track.issued = Some(start);
            assert!(!track.may_remember(start, true));
            Receipt {
                ticket,
                labels: vec![window.label.clone()],
                flight: None,
            }
        });
        track.interact(true, start);
        if let Some(old) = &stale {
            assert_eq!(old.ticket.status(), Outcome::Cancelled);
        }
        let begin = Instant::now();
        let moved = begin + Duration::from_millis(self.drag_ms);
        let released = moved + Duration::from_millis(180);
        let recalled = released + Duration::from_millis(self.recall_ms);
        let mut tick = begin + layout::WATCH_INTERVAL;
        // Ten move notifications, just as in the WebView event fixture.
        // The slow path crosses several checks before reaching the endpoint.
        let cadence = self.drag_ms / 10;
        while tick <= released {
            let elapsed = tick.duration_since(begin).as_millis() as u64;
            let latest =
                begin + Duration::from_millis(elapsed.min(self.drag_ms) / cadence * cadence);
            assert!(!layout::watch_due(tick, latest, true, begin));
            tick += layout::WATCH_INTERVAL;
        }
        track.interact(false, self.end);
        assert!(track.control.is_none());
        let mut tracks = HashMap::from([(window.label.clone(), track)]);
        if let Some(old) = stale.as_ref().filter(|_| self.recall_ms != 0) {
            old.ticket.finish(Outcome::Completed);
            assert_eq!(old.ticket.status(), Outcome::Cancelled);
            assert_eq!(old.inspect(&tracks), Outcome::Cancelled);
        }

        let track = tracks.get_mut(&window.label).unwrap();
        let mut last_check = begin;
        let mut checks = 0;
        let remember = |track: &mut Track| {
            let inside =
                area.restore(LogicalSize::new(176., 200.), &area.logical(self.end)) == self.end;
            assert!(inside && track.may_remember(self.end, inside), "{self:?}");
            save(self.end)
        };
        while tick <= recalled {
            let changed = checks == 0;
            if layout::watch_due(tick, moved, changed, last_check) {
                if changed {
                    assert!(remember(track), "{self:?}");
                }
                checks += 1;
                last_check = tick;
            }
            tick += layout::WATCH_INTERVAL;
        }
        let expected = match self.recall_ms {
            0 => 0,
            1200 => 1,
            _ => 2,
        };
        assert_eq!(checks, expected, "{self:?}");
        assert_eq!(
            restored(area, profiles, PRIMARY),
            if checks == 0 { origin } else { self.end }
        );
        // Synchronous hide flush wins before debounce; after debounce it is a no-op.
        assert_eq!(remember(track), checks == 0, "{self:?}");
        tracks.remove(&window.label).unwrap().interrupt();
        assert_eq!(registry.remove(&window.label), Some(PRIMARY));
        let reopened = registry.reserve(PRIMARY).unwrap();
        assert_ne!(window.label, reopened.label);
        assert_eq!(registry.owner(&window.label), None);
        assert_eq!(registry.lookup(PEER), Some(peer));
        tracks.insert(reopened.label, Track::default());
        if let Some(old) = stale {
            // Immediate recall can finish before the previous flight reports.
            old.ticket.finish(Outcome::Completed);
            assert_eq!(old.ticket.status(), Outcome::Cancelled);
            assert_eq!(old.inspect(&tracks), Outcome::Cancelled);
        }
        self.verify(area, profiles);
    }

    fn verify(self, area: &Area, profiles: &Profiles) {
        assert_eq!(restored(area, profiles, PRIMARY), self.end, "{self:?}");
        assert_eq!(
            restored(area, profiles, PEER),
            Point::new(1539, 652),
            "{self:?}"
        );
    }
}

#[test]
fn positions_survive_fresh_processes_at_150_percent() {
    let area = Area {
        name: "primary".into(),
        origin: Point::new(0, 0),
        size: PhysicalSize::new(2160, 1440),
        scale: 1.5,
    };
    let cases = matrix();
    assert_eq!(cases.len(), 84);
    const READER: &str = "AI_FAIRY_TEST_POSITION_READER";
    if let Some(root) = std::env::var_os(READER) {
        for (i, case) in cases.iter().enumerate() {
            let profiles = Profiles::open(Path::new(&root).join(i.to_string()));
            case.verify(&area, &profiles);
        }
        println!("verified all fractional positions");
        return;
    }

    let dir = tempfile::tempdir().unwrap();
    for round in 0..10 {
        for (i, case) in cases.iter().enumerate() {
            let profiles = Profiles::open(dir.path().join(i.to_string()));
            if round == 0 {
                profiles
                    .save_position(PEER.as_str(), Some(area.logical(Point::new(1539, 652))))
                    .unwrap();
            } else {
                case.verify(&area, &profiles);
            }
            case.replay(&area, &profiles);
        }
        let reader = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "desktop::motion::placement::positions_survive_fresh_processes_at_150_percent",
                "--nocapture",
            ])
            .env(READER, dir.path())
            .output()
            .unwrap();
        assert!(
            reader.status.success()
                && String::from_utf8_lossy(&reader.stdout)
                    .contains("verified all fractional positions"),
            "round {round}: {reader:?}"
        );
    }
}
