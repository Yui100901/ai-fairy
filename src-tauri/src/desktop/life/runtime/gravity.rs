//! The pointer stays captured by the pet for opt-in throws. The host reads
//! its own cursor and window, never a requested desktop destination.
use super::{
    fresh, geometry, motion, pet_id, unix, Kind, Life, Manager, Outcome, Profiles, Travel,
    WebviewWindow,
};
use crate::desktop::edge;
use motion::toss::{Flight, Launch, SideImpact};
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, PhysicalPosition};

#[tauri::command]
pub(crate) fn track_grip(
    window: WebviewWindow,
    anchor: [f64; 2],
    revision: u64,
) -> Result<(), String> {
    let owner = pet_id(&window)?;
    let actual = window.state::<Profiles>().social_identity(owner);
    let state = window.state::<Life>();
    let allowed = {
        let s = state.lock().unwrap();
        let p = s.config.prefs(owner.as_str());
        (p.gravity || p.lift_motion || (p.perch && cfg!(windows)))
            && !p.fixed
            && !p.paused
            && !s.config.reduced
            && s.config.pause_until <= unix()
    };
    if !allowed
        || !actual.is_some_and(|(rev, _, single)| single && rev == revision)
        || !motion::controlled(&window)
    {
        return Err("拖动已结束".into());
    }
    let g = geometry(&window, true)
        .filter(|g| g.valid(anchor))
        .ok_or("无法验证窗口位置")?;
    let pointer = g.pointer.ok_or("无法确定指针位置")?;
    let point = PhysicalPosition::<i32>::new(
        (g.origin[0] + (pointer[0] - anchor[0]) * g.scale).round() as i32,
        (g.origin[1] + (pointer[1] - anchor[1]) * g.scale).round() as i32,
    );
    let moved = if cfg!(any(target_os = "macos", target_os = "linux")) {
        window.set_position(point.to_logical::<f64>(g.scale))
    } else {
        window.set_position(point)
    };
    moved.map_err(|_| "无法跟随拖动".to_owned())
}

#[derive(serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum Finish {
    Landed,
    Stopped {
        right: bool,
        reason: Option<&'static str>,
    },
    Entered {
        edge: edge::Reply,
    },
    Caught,
    Blocked,
    Cancelled,
}

#[tauri::command]
pub(crate) async fn toss_pet(
    window: WebviewWindow,
    velocity: [f64; 2],
    revision: u64,
    started: Channel<Flight>,
) -> Result<Finish, String> {
    let app = window.app_handle();
    let mut original = None;
    let mut strategy = None;
    let (ticket, release) = loop {
        let gate = window.state::<tauri::async_runtime::Mutex<()>>();
        let guard = gate.lock().await;
        if motion::controlled(&window) {
            return Ok(Finish::Cancelled);
        }
        let pending = {
            let owner = pet_id(&window)?;
            let id = owner.as_str();
            let (actual, _, single) = window
                .state::<Profiles>()
                .social_identity(owner)
                .ok_or("精灵已失效")?;
            let g = geometry(&window, false).ok_or("桌面无法定位")?;
            // An explicit leave must fall past the old contact, even when
            // the release is still within the gentle placement radius.
            let terrain = cfg!(windows)
                && !crate::follow::muted(app)
                && !motion::terrain::detached(app, window.label(), revision);
            let bar = motion::quota::current(app, window.label(), revision);
            let state = window.state::<Life>();
            let (member, launch) = {
                let s = state.lock().unwrap();
                let p = s.config.prefs(id);
                let m = s.samples.get(id).ok_or("精灵尚未就绪")?;
                if !p.gravity
                    || !single
                    || actual != revision
                    || revision != m.revision
                    || m.label != window.label()
                    || m.screen != g.screen
                    || m.scale != g.scale
                    || !fresh(s.origin.elapsed().as_millis() as u64, m.sampled_at)
                    || s.engaged(id)
                {
                    return Err("本次拖动已失效".into());
                }
                (
                    m.clone(),
                    Launch {
                        velocity,
                        preset: p.physics,
                        side_impact: *strategy.get_or_insert(p.side_impact),
                        quota: bar.filter(|_| p.pin_quota),
                        silhouette: if p.perch && terrain {
                            s.local_bodies
                                .get(id)
                                .copied()
                                .filter(|b| g.body(*b).is_some())
                        } else {
                            None
                        },
                    },
                )
            };
            if original.is_some_and(|point| point != g.origin) {
                return Ok(Finish::Cancelled);
            }
            let reservation = if original.is_some() {
                None
            } else {
                original = Some(g.origin);
                super::super::relay::reserve(app, &member, launch, started.clone())
            };
            let Some(reservation) = reservation else {
                let travel = Travel::single(&member, Kind::Toss(launch));
                match motion::start(app, travel) {
                    Ok(ticket) => break (ticket, g),
                    Err(motion::Rejection::Blocked) => return Ok(Finish::Blocked),
                    Err(motion::Rejection::Revoked) => return Ok(Finish::Cancelled),
                }
            };
            reservation
        };
        drop(guard);
        if let Some(completed) = pending.wait(app).await {
            return Ok(completed);
        }
        // No shared ticket was issued. Revalidate the original, exactly once.
    };
    let Some(mut flight) = ticket.flight.clone() else {
        ticket.cancel();
        return Ok(Finish::Cancelled);
    };
    // Never hold the desktop gate while waiting for the exact native ticket.
    let deadline = Instant::now() + Duration::from_millis(flight.ms + 500);
    flight.observe(0);
    if started.send(flight.clone()).is_err() {
        ticket.cancel();
        return Ok(Finish::Cancelled);
    }
    loop {
        if Instant::now() >= deadline {
            ticket.cancel();
            return Ok(Finish::Cancelled);
        }
        match ticket.status(app) {
            Outcome::Completed => {
                let gate = window.state::<tauri::async_runtime::Mutex<()>>();
                let _guard = gate.lock().await;
                // A new drag can replace a completed ticket before its last
                // receipt is read. Never decorate that newer window position.
                if !geometry(&window, false).is_some_and(|g| {
                    g.screen == release.screen && g.scale == release.scale && g.size == release.size
                }) || !window
                    .state::<Profiles>()
                    .social_identity(pet_id(&window)?)
                    .is_some_and(|(rev, _, single)| single && rev == revision)
                    || motion::controlled(&window)
                    || ticket.status(app) != Outcome::Completed
                {
                    return Ok(Finish::Cancelled);
                }
                return Ok(match flight.edge {
                    None => Finish::Landed,
                    Some((SideImpact::Peek, right)) => {
                        let [x, y] = release.origin;
                        match edge::after_throw(
                            &window,
                            right,
                            PhysicalPosition::new(x as i32, y as i32),
                        ) {
                            Ok(edge) => Finish::Entered { edge },
                            Err(reason) => Finish::Stopped {
                                right,
                                reason: Some(reason),
                            },
                        }
                    }
                    Some((_, right)) => Finish::Stopped {
                        right,
                        reason: None,
                    },
                });
            }
            Outcome::Cancelled => return Ok(Finish::Cancelled),
            Outcome::Running => {
                if flight.observe(ticket.confirmed_ms()) && started.send(flight.clone()).is_err() {
                    ticket.cancel();
                    return Ok(Finish::Cancelled);
                }
                tokio::time::sleep(Duration::from_millis(16)).await;
            }
        }
    }
}
