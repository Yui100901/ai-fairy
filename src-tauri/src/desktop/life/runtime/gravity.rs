//! The pointer stays captured by the pet for opt-in throws. The host reads
//! its own cursor and window, never a requested desktop destination.
use super::{
    fresh, geometry, motion, pet_id, unix, Kind, Life, Manager, Outcome, Profiles, Travel,
    WebviewWindow,
};
use crate::desktop::{drag, edge, platform};
pub(crate) mod placement;
use motion::toss::{preview, Flight, Launch, Progress, SideImpact};
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, PhysicalPosition};

// One immutable, synthetic preview per user request. Reject concurrent
// work rather than queueing obsolete slider positions or blocking the UI.
#[tauri::command]
pub(crate) async fn rehearse_toss(
    window: WebviewWindow,
    request: preview::Request,
) -> Result<preview::Preview, String> {
    static ACTIVE: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let _permit = ACTIVE.try_acquire().map_err(|_| "试抛正在进行")?;
    preview::run(window.label(), request).map_err(str::to_owned)
}

fn allows_grip(window: &WebviewWindow, owner: &str) -> bool {
    let state = window.state::<Life>();
    let s = state.lock().unwrap();
    let p = s.config.prefs(owner);
    (p.gravity || p.lift_motion || (p.perch && cfg!(windows)))
        && !p.fixed
        && !p.paused
        && !s.config.reduced
        && s.config.pause_until <= unix()
}

#[tauri::command]
pub(crate) fn track_grip(
    window: WebviewWindow,
    anchor: [f64; 2],
    revision: u64,
) -> Result<Option<bool>, String> {
    let owner = pet_id(&window)?;
    let actual = window.state::<Profiles>().social_identity(owner);
    if !allows_grip(&window, owner.as_str())
        || !actual.is_some_and(|(rev, _, single)| single && rev == revision)
        || !motion::controlled(&window)
    {
        return Err("拖动已结束".into());
    }
    let tracking = window.state::<platform::Platform>().track_drag();
    let g = geometry(&window, !tracking)
        .filter(|g| g.valid(anchor))
        .ok_or("无法验证窗口位置")?;
    if tracking {
        if motion::drag_origin(&window).is_none() {
            return Err("拖动已结束".into());
        }
        if !drag::track_held(&window, anchor)? {
            return Ok(Some(false));
        }
    } else {
        follow_cursor(&window, &g, anchor)?;
    }
    if !motion::release::confirmed(&window, revision) {
        return Err("拖动已结束".into());
    }
    // Other hosts retain their existing null acknowledgement.
    Ok(tracking.then_some(true))
}

fn follow_cursor(
    window: &WebviewWindow,
    g: &drag::Geometry,
    anchor: [f64; 2],
) -> Result<(), String> {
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

#[derive(Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Stamp {
    schema: u8,
    request_id: u32,
    revision: u64,
}

#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Signal {
    Start {
        #[serde(flatten)]
        stamp: Stamp,
        flight: Box<Flight>,
    },
    Progress {
        #[serde(flatten)]
        stamp: Stamp,
        progress: Progress,
    },
}

#[derive(serde::Serialize)]
pub(crate) struct ResultReceipt {
    #[serde(flatten)]
    stamp: Stamp,
    #[serde(flatten)]
    finish: Finish,
}

#[derive(Clone)]
pub(in crate::desktop::life) struct Signals {
    stamp: Stamp,
    sender: Channel<Signal>,
}

impl Signals {
    pub(in crate::desktop::life) fn start(&self, mut flight: Flight) -> bool {
        flight.observe(0);
        self.sender
            .send(Signal::Start {
                stamp: self.stamp,
                flight: Box::new(flight),
            })
            .is_ok()
    }
}

#[tauri::command]
pub(crate) async fn toss_pet(
    window: WebviewWindow,
    schema: u8,
    request_id: u32,
    revision: u64,
    started: Channel<Signal>,
) -> Result<ResultReceipt, String> {
    if schema != 1 || request_id == 0 {
        return Err("抛掷参数或版本无效".into());
    }
    let stamp = Stamp {
        schema,
        request_id,
        revision,
    };
    let signals = Signals {
        stamp,
        sender: started,
    };
    let finish = release(window, signals).await?;
    Ok(ResultReceipt { stamp, finish })
}

async fn release(window: WebviewWindow, started: Signals) -> Result<Finish, String> {
    let app = window.app_handle();
    let Stamp {
        request_id,
        revision,
        ..
    } = started.stamp;
    let mut original = None;
    let mut measured = None;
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
            // A declined relay may reuse the exact release once in this
            // command. No second invocation can spend the same grant.
            let Some(velocity) =
                measured.or_else(|| motion::release::consume(&window, request_id, revision))
            else {
                return Ok(Finish::Cancelled);
            };
            measured = Some(velocity);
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
                    || p.paused
                    || p.fixed
                    || m.reduced
                    || s.config.reduced
                    || s.config.pause_until > unix()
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
            if original.is_some_and(|point| point != g.origin)
                || !motion::release::current(&window, request_id)
            {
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
    if !started.start(flight.clone()) {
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
                let Some(current) = geometry(&window, false).filter(|g| {
                    g.screen == release.screen && g.scale == release.scale && g.size == release.size
                }) else {
                    return Ok(Finish::Cancelled);
                };
                if !window
                    .state::<Profiles>()
                    .social_identity(pet_id(&window)?)
                    .is_some_and(|(rev, _, single)| single && rev == revision)
                    || motion::controlled(&window)
                    || ticket.status(app) != Outcome::Completed
                {
                    return Ok(Finish::Cancelled);
                }
                let finish = match flight.edge {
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
                };
                if let Some((_, right)) = flight.edge {
                    let peek = matches!(&finish, Finish::Entered { .. }).then_some(right);
                    if !motion::wall::settle(
                        &window,
                        &ticket,
                        request_id,
                        current.placement(revision),
                        peek,
                    ) {
                        return Ok(Finish::Cancelled);
                    }
                }
                return Ok(finish);
            }
            Outcome::Cancelled => return Ok(Finish::Cancelled),
            Outcome::Running => {
                if flight.observe(ticket.confirmed_ms()) {
                    let signal = Signal::Progress {
                        stamp: started.stamp,
                        progress: flight.progress.unwrap(),
                    };
                    if started.sender.send(signal).is_err() {
                        ticket.cancel();
                        return Ok(Finish::Cancelled);
                    }
                }
                // Notification permits survive an update that races this await.
                if tokio::time::timeout_at(deadline.into(), ticket.changed())
                    .await
                    .is_err()
                {
                    ticket.cancel();
                    return Ok(Finish::Cancelled);
                }
            }
        }
    }
}
