pub(crate) mod gravity;
use super::super::{platform, Registry};
use super::travel::{fresh, Anchor, Travel};
use super::{motion, pet_id, random, unix, Life, Profiles, State, MAIN};
use ai_fairy::{
    bonds::{Book, Clock, Event},
    social::{Ack, Action, Affinity, Cue, Member, Mode, Rect, Settlement},
};
use motion::{
    terrain::{self, Command, Options, Step},
    Kind, Outcome, Rejection,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Sample {
    revision: u64,
    night: Option<super::goodnight::Signal>,
    wall: Option<motion::wall::Watch>,
    body: Option<[f64; 4]>,
    quota_body: Option<[f64; 4]>,
    anchor: Option<[f64; 2]>,
    touch: u64,
    busy: bool,
    #[serde(default)]
    precise: bool,
    #[serde(default)]
    hold_perch: bool,
    #[serde(default)]
    placement: bool,
    perch_action: Option<Command>,
    sit_anchor: Option<f64>,
    hang_hands: Option<[[f64; 2]; 2]>,
    reduced: bool,
    receipt: Option<(u64, u8, Ack)>,
    first_frame: Option<super::timing::FirstFrame>,
    program_frame: Option<(u64, u8, u64)>,
}

fn terrain_allowed(prefs: &super::Preferences, single: bool, reduced: bool, windows: bool) -> bool {
    windows && single && prefs.perch && !prefs.fixed && !prefs.paused && !reduced
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reply {
    now: u64,
    cue: Option<Cue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    watch: Option<super::single::Watch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    psychology: Option<ai_fairy::social::signal::Signal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    program: Option<ai_fairy::social::program::Track>,
    #[serde(skip_serializing_if = "Option::is_none")]
    goodnight: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    goodnight_side: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quota: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    quota_side: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wall: Option<motion::wall::Update>,
    pointer: Option<[f64; 2]>,
    walking: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    ledge: Option<motion::LedgeCue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    support: Option<terrain::Support>,
    fall: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    drop: Option<motion::release::Grant>,
    beat: bool,
}

struct Geometry {
    screen: String,
    scale: f64,
    size: [f64; 2],
    origin: [f64; 2],
    pointer: Option<[f64; 2]>,
}

impl Geometry {
    fn placement(&self, revision: u64) -> motion::wall::Placement {
        motion::wall::Placement {
            revision,
            screen: self.screen.clone(),
            origin: self.origin,
            size: self.size,
            scale: self.scale,
        }
    }
}

fn geometry(w: &WebviewWindow, watch: bool) -> Option<Geometry> {
    if platform::compatible(w.app_handle(), w.label())
        || !w.is_visible().ok()?
        || w.is_minimized().ok()?
    {
        return None;
    }
    let monitor = w.current_monitor().ok()??;
    let area = monitor.work_area();
    let pos = w.inner_position().ok()?;
    let size = w.inner_size().ok()?;
    let scale = monitor.scale_factor();
    if area.size.width == 0
        || area.size.height == 0
        || !scale.is_finite()
        || scale <= 0.
        || w.scale_factor().ok()? != scale
        || size.width == 0
        || size.height == 0
    {
        return None;
    }
    let origin = [f64::from(pos.x), f64::from(pos.y)];
    let pointer = watch
        .then(|| {
            let p = w.cursor_position().ok()?;
            #[cfg(target_os = "macos")]
            let unit = w.primary_monitor().ok()??.scale_factor();
            #[cfg(not(target_os = "macos"))]
            let unit = scale;
            let local = [
                p.x / unit - origin[0] / scale,
                p.y / unit - origin[1] / scale,
            ];
            local.iter().all(|x| x.is_finite()).then_some(local)
        })
        .flatten();
    Some(Geometry {
        screen: format!("{:?}:{:?}:{:?}", monitor.name(), area.position, area.size),
        scale,
        origin,
        size: [size.width as f64 / scale, size.height as f64 / scale],
        pointer,
    })
}

impl Geometry {
    fn valid(&self, [x, y]: [f64; 2]) -> bool {
        x >= 0. && y >= 0. && x <= self.size[0] + 1. && y <= self.size[1] + 1.
    }
    fn body(&self, [x, y, w, h]: [f64; 4]) -> Option<Rect> {
        (self.valid([x, y]) && self.valid([x + w, y + h]) && w > 0. && h > 0.).then(|| Rect {
            x: self.origin[0] + x * self.scale,
            y: self.origin[1] + y * self.scale,
            width: w * self.scale,
            height: h * self.scale,
        })
    }
}

pub(super) fn affinity(
    book: Option<&Book>,
    clock: Option<Clock>,
    memory: bool,
    a: &str,
    b: &str,
) -> Affinity {
    let Some(pair) = book.and_then(|book| book.get(a, b)) else {
        return Affinity::default();
    };
    Affinity {
        score: if memory { pair.score } else { 0 },
        paused: pair.paused,
        warned: clock.is_none_or(|c| pair.warned_day >= c.day),
        avoiding: clock.is_some_and(|c| pair.until > c.seconds),
    }
}

fn confirmed(action: Action, receipt: Option<Outcome>) -> bool {
    !action.moves() || receipt == Some(Outcome::Completed)
}

fn event(action: Action) -> Option<Event> {
    Some(match action {
        Action::Rest => Event::Rest,
        Action::Mimic => Event::Mimic,
        Action::Paper => Event::Paper,
        Action::Carry => Event::Carry,
        Action::Snuggle => Event::Snuggle,
        Action::Fly => Event::Fly,
        Action::Chase => Event::Chase,
        Action::Threat => Event::Warn,
        Action::Tease => Event::Tease,
        Action::Retreat => Event::Retreat,
        Action::Counter => Event::Counter,
        _ => return None,
    })
}

// The window ticket measures actual OS positions. This second check catches
// motion of a named model node relative to the window while attached.
pub(super) struct Dock {
    offset: (f64, f64),
    misses: u8,
    last: u64,
}
impl Dock {
    fn observe(&mut self, elapsed: u64, from: (f64, f64), to: (f64, f64)) -> bool {
        if !(2310..=5530).contains(&elapsed) || elapsed.saturating_sub(self.last) < 70 {
            return true;
        }
        self.last = elapsed;
        let error = (from.0 - to.0 - self.offset.0).hypot(from.1 - to.1 - self.offset.1);
        self.misses = if error > 8. { self.misses + 1 } else { 0 };
        self.misses < 2
    }
}

// Only a finished two-party segment may trigger a visit in the workbench.
#[derive(Clone, Serialize)]
struct Encounter {
    ids: [String; 2],
    interaction: u64,
    segment: u8,
    #[serde(skip)]
    book_changed: bool,
}

impl State {
    fn settle(&mut self, s: Settlement, clock: Option<Clock>) -> bool {
        let policies = self.policies([&s.ids[0], &s.ids[1]]);
        let outcome = if self.observers.root(s.interaction).is_some() {
            Some(Event::Comfort)
        } else {
            event(s.action)
        };
        let (Some(event), Some(clock), Some(book)) = (outcome, clock, self.book.as_mut()) else {
            return false;
        };
        if !self.config.memory {
            return false;
        }
        let [a, b] = s.ids;
        let root = self.observers.root(s.interaction).unwrap_or(s.interaction);
        let changed = book
            .complete_episode(
                clock,
                [&a, &b],
                (s.interaction, s.segment),
                event,
                policies,
                root,
            )
            .unwrap_or(false);
        if changed {
            self.refresh_growth(&a);
            self.refresh_growth(&b);
        }
        changed
    }

    fn walk(&mut self, member: &Member, now: u64) -> Option<Travel> {
        if !member.mobile
            || self.night.reserved(&member.id)
            || self.config.mode == Mode::Off
            || !self.config.prefs(&member.id).wander
        {
            return None;
        }
        let delay = || now + 45_000 + random() % 45_001;
        let next = self
            .next_walk
            .entry(member.id.clone())
            .or_insert_with(delay);
        if now < *next {
            return None;
        }
        *next = delay();
        if member.busy
            || self.engine.scene().is_some()
            || self.moving.is_some()
            || random() % 10 < 6
        {
            return None;
        }
        let clock = self.book.as_ref().and_then(|b| b.clock().ok());
        let visit = self
            .samples
            .values()
            .filter(|peer| {
                peer.id != member.id
                    && !peer.busy
                    && !self.night.reserved(&peer.id)
                    && peer.respond
                    && member.initiate
                    && peer.screen == member.screen
                    && now.saturating_sub(peer.sampled_at) < 1000
                    && member.body.gap(peer.body) < member.body.width * 2.0
            })
            .filter_map(|peer| {
                let relation = affinity(
                    self.book.as_ref(),
                    clock,
                    self.config.memory,
                    &member.id,
                    &peer.id,
                );
                (!relation.paused && !relation.avoiding).then_some((relation.score, peer))
            })
            .max_by_key(|(score, _)| *score)
            .filter(|(score, _)| random() % 10 < 3 + u64::from(*score) / 2)
            .map(|(_, p)| p.label.clone());
        // One attempted walk per desktop interval, even if another deadline coincides.
        for t in self.next_walk.values_mut() {
            *t = (*t).max(now + 10_000);
        }
        Some(Travel::single(member, Kind::Wander { visit }))
    }

    fn advance(
        &mut self,
        app: &AppHandle,
        now: u64,
        member: &Member,
        sample: &Sample,
        muted: bool,
    ) -> (Option<Travel>, Option<Encounter>) {
        let id = &member.id;
        self.samples.insert(id.clone(), member.clone());
        if muted || self.config.mode == Mode::Off {
            self.night.clear();
        } else if sample.night.is_some() || self.config.prefs(id).goodnight {
            let config = &self.config;
            let scene = self.engine.scene();
            let registry = app.state::<Registry>();
            let profiles = app.state::<Profiles>();
            let book = self.book.as_ref();
            self.night.observe(
                member,
                sample.night.as_ref(),
                &self.samples,
                |m| {
                    let p = config.prefs(&m.id);
                    p.goodnight
                        && !p.paused
                        && scene.is_none_or(|s| !s.ids.contains(&m.id))
                        && registry.owner(&m.label).is_some_and(|owner| {
                            owner.as_str() == m.id
                                && profiles
                                    .social_identity(owner)
                                    .is_some_and(|(rev, _, _)| rev == m.revision)
                        })
                },
                |a, b| {
                    // A pair pause is a permission even when cooperation history is off.
                    if !config.memory {
                        return Affinity {
                            paused: book.and_then(|x| x.get(a, b)).is_some_and(|p| p.paused),
                            ..Affinity::default()
                        };
                    }
                    affinity(book, book.and_then(|b| b.clock().ok()), true, a, b)
                },
            );
        }
        let prior_scene = self.engine.scene().cloned();
        let was = self.engine.scene().and_then(|s| s.start);
        if let (Some(dock), Some(scene), Some(ticket)) =
            (&mut self.dock, self.engine.scene(), &self.moving)
        {
            let attached = match (
                scene.start,
                scene.ids.each_ref().map(|id| self.anchors.get(id)),
            ) {
                (Some(start), [Some(a), Some(b)]) => {
                    dock.observe(now.saturating_sub(start), a.point, b.point)
                }
                _ => false,
            };
            if !attached {
                ticket.cancel();
            }
        }
        let outcome = self.moving.as_ref().map(|ticket| ticket.status(app));
        let interrupted = outcome == Some(Outcome::Cancelled);
        // A menu can cancel the shared motion ticket just before its owner's
        // refusal arrives. Preserve that refusal, but never confirm a lost trip.
        if let Some((scene, segment, ack)) =
            self.checked_ack(app, now, member, sample.receipt, sample.program_frame)
        {
            if ack == Ack::Refuse
                || (!interrupted && (ack != Ack::Done || outcome != Some(Outcome::Running)))
            {
                self.engine.ack(now, member, scene, segment, ack);
            }
        }
        if interrupted {
            self.engine.clear();
            self.dock = None;
            if let Some(ticket) = self.moving.take() {
                ticket.cancel();
            }
        }
        let mut changed = None;
        if self.config.mode != Mode::Off
            && (now >= self.next_tick || self.engine.scene().is_some() || was.is_some())
        {
            self.next_tick = now + 190;
            let registry = app.state::<Registry>();
            let profiles = app.state::<Profiles>();
            let members: Vec<_> = self
                .samples
                .values()
                .filter(|m| {
                    registry.owner(&m.label).is_some_and(|owner| {
                        owner.as_str() == m.id
                            && profiles.social_identity(owner).is_some_and(
                                |(revision, _, single)| {
                                    revision == m.revision && (!m.mobile || single)
                                },
                            )
                    })
                })
                .cloned()
                .map(|mut m| {
                    m.busy |= self.night.reserved(&m.id);
                    m
                })
                .collect();
            self.continue_observation(app, now, &members, muted);
            let book = self.book.as_ref();
            let clock = book.and_then(|b| b.clock().ok());
            let memory = self.config.memory;
            let prior = self.engine.last_decision().map(|d| d.seed);
            let context = super::encounters::Context {
                book,
                clock,
                memory,
                profiles: self.psychology.as_ref(),
                minds: &self.minds,
            };
            let completed = self.engine.tick_with(
                now,
                self.config.mode,
                &members,
                |a, b| affinity(book, clock, memory, a, b),
                |a, b| context.read(now, a, b),
            );
            self.social_trace(app, now, prior);
            // A native takeover can race the last acknowledgement. Re-read
            // the exact shared ticket after validation and before any reward.
            if let Some(s) = completed.filter(|s| {
                let status = self.moving.as_ref().map(|ticket| ticket.status(app));
                if self.relay.is_some() {
                    status == Some(Outcome::Completed)
                } else {
                    confirmed(s.action, status)
                }
            }) {
                if !muted && self.config.memory {
                    self.witness_retreat(app, now, &members, &s);
                }
                self.social_result(now, &s);
                changed = Some(Encounter {
                    ids: s.ids.clone(),
                    interaction: s.interaction,
                    segment: s.segment,
                    book_changed: self.settle(s, clock),
                });
            }
        }
        self.finish_program(app, now, prior_scene, changed.is_some());
        let scene = self.engine.scene();
        if self
            .relay
            .as_ref()
            .is_some_and(|r| scene.is_none_or(|s| s.interaction != r.id))
        {
            if let Some(relay) = self.relay.take() {
                let success = outcome == Some(Outcome::Completed)
                    && changed.as_ref().is_some_and(|c| c.interaction == relay.id);
                relay.resolve(success);
            }
        }
        if scene.is_none() {
            self.dock = None;
            if let Some(ticket) = self
                .moving
                .take()
                .filter(|_| outcome != Some(Outcome::Completed))
            {
                ticket.cancel();
            }
        } else if was.is_none() {
            if let Some(s) = scene.filter(|s| s.start.is_some()) {
                let travel = self.plan(s);
                if (s.action.moves() || self.relay.is_some()) && travel.is_none() {
                    self.engine.clear();
                }
                return (travel, changed);
            }
        }
        (self.walk(member, now), changed)
    }
}

#[tauri::command]
pub(crate) async fn life_sample(window: WebviewWindow, sample: Sample) -> Result<Reply, String> {
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let owner = pet_id(&window)?;
    let id = owner.as_str();
    let app = window.app_handle();
    let (revision, look, single) = window
        .state::<Profiles>()
        .social_identity(owner)
        .ok_or("精灵已失效")?;
    let life = app.state::<Life>();
    let (prefs, enabled, reduce) = {
        let state = life.lock().unwrap();
        let c = &state.config;
        (
            c.prefs(id),
            c.pause_until <= unix() && sample.revision == revision,
            c.reduced || sample.reduced,
        )
    };
    let geometry = if enabled && !prefs.paused {
        geometry(&window, !reduce && (prefs.gaze || prefs.flee))
    } else {
        None
    };
    let Some((g, body)) = geometry
        .as_ref()
        .and_then(|g| Some((g, g.body(sample.body?)?)))
    else {
        if sample.revision == revision {
            let mut state = life.lock().unwrap();
            if state.frame_gap(id, window.label(), revision) {
                super::release_geometry(app, window.label());
            }
            motion::cancel(app, window.label());
            terrain::clear(app, window.label());
        }
        return Ok(Reply {
            psychology: None,
            program: None,
            now: 0,
            cue: None,
            watch: None,
            goodnight: None,
            goodnight_side: None,
            quota: None,
            quota_side: None,
            wall: motion::wall::sample(&window, sample.wall, |_| false, true).1,
            pointer: None,
            walking: false,
            ledge: None,
            target: None,
            support: None,
            fall: false,
            drop: None,
            beat: false,
        });
    };
    let label = window.label();
    if let Some(action) = sample.perch_action {
        // A keyboard command can interrupt a walk. A grip or release may
        // arrive during a local posture transition, before the last frame.
        let cue = motion::ledge_cue(app, label);
        if cue.is_some_and(|cue| cue.walk)
            || (matches!(action, Command::Hang | Command::Leave)
                && cue.is_none()
                && motion::outcome(app, label) == Some(Outcome::Running)
                && terrain::support(app, label, revision).is_some())
        {
            motion::cancel(app, label);
            terrain::suspend(app, label, true);
        }
    }
    let muted = crate::follow::muted(app);
    let (at_wall, wall) = motion::wall::sample(
        &window,
        sample.wall,
        |at| {
            prefs.gravity
                && single
                && !prefs.fixed
                && !reduce
                && at.revision == revision
                && at.screen == g.screen
                && at.size == g.size
                && at.origin == g.origin
                && at.scale == g.scale
        },
        muted,
    );
    let strip = motion::quota::sync(
        &window,
        id,
        revision,
        sample.quota_body.filter(|b| {
            prefs.pin_quota
                && prefs.gravity
                && single
                && !prefs.fixed
                && !muted
                && !reduce
                && g.body(*b).is_some()
        }),
    );
    let quota = strip.as_ref().map(|p| p.state);
    let moving = motion::outcome(app, label) == Some(Outcome::Running);
    let (member, now, travel, changed) = {
        let mut s = life.lock().unwrap();
        let now = s.origin.elapsed().as_millis() as u64;
        let mobile = single && !prefs.fixed && prefs.move_allowed && !reduce;
        let contact = mobile && prefs.contact;
        let capability = s
            .config
            .abilities
            .get(id)
            .filter(|a| a.look == look)
            .map(|a| (a.flies, a.capacity, a.mass));
        let flies = capability.is_some_and(|a| a.0);
        let lift = contact && prefs.lift && s.config.experimental && s.config.memory;
        let catch = contact && prefs.catch;
        let in_pair = s.engaged(id);
        let stable = if let Some([x, y]) = sample.anchor.filter(|p| (lift || catch) && g.valid(*p))
        {
            let previous = s.anchors.get(id).copied().filter(|_| {
                s.samples.get(id).is_some_and(|m| {
                    m.label == label
                        && m.revision == revision
                        && m.scale == g.scale
                        && m.screen == g.screen
                })
            });
            let point = Anchor::observe(previous, (x, y), now, in_pair && s.dock.is_some());
            s.anchors.insert(id.into(), point);
            point.stable()
        } else {
            s.anchors.remove(id);
            false
        };
        let (capacity, mass) = capability
            .filter(|_| stable && lift)
            .map_or((0, 0), |(_, capacity, mass)| (capacity, mass));
        // The last sampled desktop position may predate the final grip move.
        // Keep the validated window-relative silhouette for native releases.
        if let Some(local) = sample.body {
            s.local_bodies.insert(id.into(), local);
        }
        let member = Member {
            id: id.into(),
            label: label.into(),
            screen: g.screen.clone(),
            revision,
            body,
            sampled_at: now,
            scale: g.scale,
            touch: sample.touch,
            reduced: reduce,
            busy: sample.busy || at_wall || (moving && !in_pair),
            initiate: prefs.initiate,
            respond: prefs.respond,
            temperament: prefs.temperament,
            mobile,
            contact,
            threat: prefs.threat && !reduce && s.config.memory && s.book.is_some(),
            flies,
            capacity,
            mass,
        };
        if sample.busy || reduce {
            motion::cancel(app, label);
        }
        let (travel, changed) = s.advance(app, now, &member, &sample, muted);
        // Geometry samples the pointer only for gaze or flee. Recheck the
        // current grants under the lock in case a save raced the OS read.
        let current = s.config.prefs(id);
        if !current.paused && (current.gaze || current.flee) && !s.config.reduced {
            if let Some([x, y]) = g.pointer {
                s.engine.notice_pointer(
                    now,
                    &member,
                    g.origin[0] + x * g.scale,
                    g.origin[1] + y * g.scale,
                );
            }
        }
        (member, now, travel, changed)
    };
    let mut fall = false;
    let mut travel = travel;
    let controlled = motion::controlled(&window);
    let placing = sample.placement && controlled && sample.busy;
    let terrain = quota != Some("seat")
        && ((!at_wall && !sample.precise) || placing)
        && terrain_allowed(&prefs, single, reduce, cfg!(windows))
        && !muted;
    let mut target = None;
    let options = Options {
        follow: prefs.follow_edge,
        walk: prefs.walk_edge,
        jump: prefs.leap,
        climb: prefs.climb,
        revision,
        action: sample.perch_action,
        sit_anchor: sample.sit_anchor,
        hang_hands: sample.hang_hands,
    };
    let b = member.body;
    let body = [b.x, b.y, b.width, b.height];
    let work = || {
        let monitor = window.current_monitor().ok().flatten()?;
        let area = monitor.work_area();
        Some([
            area.position.x.into(),
            area.position.y.into(),
            area.size.width.into(),
            area.size.height.into(),
        ])
    };
    if travel
        .as_ref()
        .is_some_and(|t| matches!(t.kind, Kind::Wander { .. }))
        && terrain
        && terrain::support(app, label, revision).is_some()
    {
        travel = None;
    }
    if !terrain || travel.is_some() {
        terrain::clear(app, label);
    } else if placing {
        terrain::clear(app, label);
        target = Some(work().map_or("none", |area| {
            terrain::preview(
                app,
                label,
                body,
                area,
                g.scale,
                Options {
                    climb: !prefs.gravity && prefs.climb,
                    ..options
                },
            )
        }));
    } else if controlled || sample.busy {
        // A menu or short cue does not revoke the grip's settled contact.
        // The first idle sample rechecks the external window from scratch.
        // The busy sample already revoked a running ticket. Retain the
        // support, but remeasure from the actual interrupted frame.
        if controlled || sample.hold_perch || terrain::detached(app, label, revision) {
            terrain::hold(app, label, revision, moving);
        } else {
            terrain::clear(app, label);
        }
    } else if !moving && !member.busy && {
        let state = life.lock().unwrap();
        !state.engaged(id) && !state.night.reserved(id)
    } {
        if sample.perch_action == Some(Command::Leave) {
            fall = terrain::depart(app, label, revision) && prefs.gravity;
        } else if let Some(area) = work() {
            match terrain::sample(app, label, body, area, g.scale, options) {
                Step::Move(p) => travel = Some(Travel::single(&member, Kind::Perch(p))),
                Step::Idle => {}
                Step::Lost if prefs.gravity => fall = true,
                Step::Lost => motion::home(app, label),
            }
        } else {
            terrain::clear(app, label);
        }
    }
    if let Some(travel) = travel {
        let paired = travel.paired();
        let mut dock = match &travel.kind {
            Kind::Lift { from, to } => Some(Dock {
                offset: (from.0 - to.0, from.1 - to.1),
                misses: 0,
                last: 0,
            }),
            _ => None,
        };
        let perch = match travel.kind {
            Kind::Perch(p) => Some(p),
            _ => None,
        };
        let mut started = motion::start(app, travel);
        if let (Some(p), Err(error)) = (perch, &started) {
            if p.walking() && *error == Rejection::Blocked {
                terrain::interrupted(app, label, Some(p), false);
            } else {
                terrain::clear(app, label);
                if *error == Rejection::Blocked {
                    if prefs.gravity {
                        fall = true;
                    } else {
                        motion::home(app, label);
                    }
                }
            }
        }
        // Only physical path rejection can downgrade a carry before launch.
        // A preemption, missing opening or revoked permission cancels it.
        if matches!(started, Err(Rejection::Blocked)) && dock.take().is_some() {
            let retry = {
                let mut state = life.lock().unwrap();
                let mode = state.config.mode;
                if state.engine.companion_flight(mode) {
                    state.engine.scene().and_then(|scene| state.plan(scene))
                } else {
                    None
                }
            };
            if let Some(flight) = retry {
                started = motion::start(app, flight);
            }
        }
        if paired {
            let mut s = life.lock().unwrap();
            match started {
                Ok(ticket) if s.engine.scene().is_some() => {
                    if s.relay.as_mut().is_some_and(|r| !r.issue(&ticket)) {
                        ticket.cancel();
                    }
                    s.moving = Some(ticket);
                    s.dock = dock;
                }
                Ok(ticket) => ticket.cancel(),
                Err(Rejection::Blocked) if s.engine.fallback() => {}
                Err(_) => {
                    s.engine.clear();
                    if let Some(r) = s.relay.take() {
                        r.resolve(false);
                    }
                }
            }
        }
    }
    if let Some(encounter) = changed {
        if encounter.book_changed {
            let _ = app.emit_to(MAIN, "partners-changed", ());
        }
        if app.get_webview_window(MAIN).is_some_and(|room| {
            room.is_visible().unwrap_or(false) && !room.is_minimized().unwrap_or(true)
        }) {
            let _ = app.emit_to(MAIN, "trip-encounter", encounter);
        }
    }
    let activity = if prefs.desktop_rhythm && !reduce && !member.busy && !moving {
        super::rhythm::activity(app)
    } else {
        None
    };
    let ledge = if terrain && !sample.busy {
        motion::ledge_cue(app, label)
    } else {
        None
    };
    let support = if terrain && !placing && ledge.is_none_or(|cue| cue.walk) {
        terrain::support(app, label, revision)
    } else {
        None
    };
    let drop_grant = if fall {
        motion::release::prepare(&window, revision, [0., 0.])
    } else {
        None
    };
    let mut s = life.lock().unwrap();
    let cue = s.engine.cue(&member);
    // The native work above can include route and storage checks. Stamp the
    // reply at dispatch so a late window can seek past that time as well.
    let dispatch = s.origin.elapsed().as_millis() as u64;
    let mut watch = None;
    if let (Some(active), Some(frame)) = (cue.as_ref(), sample.first_frame) {
        if s.timings.observe(dispatch, active, frame) {
            s.social_frame(dispatch, active);
            if active.action == Action::Watch
                && active.role == 1
                && prefs.affection
                && !muted
                && !reduce
                && !member.busy
            {
                watch = s.single.watch(id, active.interaction, dispatch);
            }
        }
    }
    let goodnight = s.night.show(id, dispatch);
    let beat =
        if let Some((stamp, point)) = activity.filter(|_| cue.is_none() && goodnight.is_none()) {
            s.rhythm
                .entry(id.into())
                .or_default()
                .observe(now, stamp, point)
        } else {
            s.rhythm.remove(id);
            false
        };
    Ok(Reply {
        now: dispatch,
        watch,
        psychology: s.signals.take(dispatch, id),
        program: s.track_for(&member),
        goodnight,
        goodnight_side: s.night.side(id, dispatch),
        quota,
        quota_side: strip.map(|p| p.side),
        wall,
        walking: (moving || ledge.is_some()) && cue.is_none(),
        ledge,
        target,
        support,
        fall,
        drop: drop_grant,
        beat,
        cue,
        pointer: g.pointer,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Evade {
    Flee,
    Escape,
}

#[tauri::command]
pub(crate) async fn evade(window: WebviewWindow, reason: Evade) -> Result<(), String> {
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let owner = pet_id(&window)?;
    let id = owner.as_str();
    let (revision, _, single) = window
        .state::<Profiles>()
        .social_identity(owner)
        .ok_or("精灵已失效")?;
    let app = window.app_handle();
    let g = geometry(&window, matches!(reason, Evade::Flee)).ok_or("当前桌面无法移动")?;
    let state = window.state::<Life>();
    let travel = {
        let mut s = state.lock().unwrap();
        let c = &s.config;
        let p = c.prefs(id);
        let now = s.origin.elapsed().as_millis() as u64;
        let m = s.samples.get(id).ok_or("精灵尚未就绪")?;
        if !p.move_allowed
            || p.fixed
            || p.paused
            || c.reduced
            || m.reduced
            || c.pause_until > unix()
            || !single
            || m.label != window.label()
            || revision != m.revision
            || !fresh(now, m.sampled_at)
            || m.screen != g.screen
            || m.scale != g.scale
            || s.engaged(id)
            || s.night.reserved(id)
            || s.evaded.get(id).is_some_and(|until| *until > now)
        {
            return Err("当前不可移动".into());
        }
        let kind = match reason {
            Evade::Flee if p.flee && !m.busy => {
                let [x, y] = g.pointer.ok_or("无法确定指针方向")?;
                Kind::Flee { x, y }
            }
            Evade::Escape if p.escape => Kind::Escape,
            _ => return Err("未允许此动作".into()),
        };
        let cooldown = if matches!(kind, Kind::Escape) {
            30_000
        } else {
            25_000
        };
        let travel = Travel::single(m, kind);
        let key = if matches!(reason, Evade::Flee) {
            "flee"
        } else {
            "escape"
        };
        if !s.single.claim_move(id, key, now) {
            return Err("此移动机会已过期".into());
        }
        s.evaded.insert(id.into(), now + cooldown);
        travel
    };
    if matches!(travel.kind, Kind::Escape) {
        // A real drag may finish before the normal 350 ms placement debounce.
        super::super::layout::remember(&window, &super::super::pet_window(&window)?);
    }
    motion::start(app, travel)
        .map(|_| ())
        .map_err(|_| "附近没有安全位置".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hanging_uses_the_existing_terrain_grant_and_never_enables_geometry() {
        let sample: Sample = serde_json::from_value(serde_json::json!({
            "revision": 1, "touch": 0, "busy": false, "reduced": false,
            "perchAction": "hang", "hangHands": [[0.25, 0.1], [0.75, 0.1]]
        }))
        .unwrap();
        assert_eq!(sample.perch_action, Some(Command::Hang));
        assert_eq!(sample.hang_hands, Some([[0.25, 0.1], [0.75, 0.1]]));
        let mut prefs = super::super::Preferences {
            perch: true,
            ..Default::default()
        };
        assert!(terrain_allowed(&prefs, true, false, true));
        assert!(!terrain_allowed(&prefs, true, false, false));
        assert!(!terrain_allowed(&prefs, false, false, true));
        assert!(!terrain_allowed(&prefs, true, true, true));
        prefs.fixed = true;
        assert!(!terrain_allowed(&prefs, true, false, true));
        prefs.fixed = false;
        prefs.perch = false;
        assert!(!terrain_allowed(&prefs, true, false, true));
    }

    #[test]
    fn local_bounds_scale_once_across_negative_desktop_origins() {
        let g = Geometry {
            screen: "left".into(),
            scale: 1.5,
            size: [176., 200.],
            origin: [-900., 300.],
            pointer: None,
        };
        let rect = g.body([10., 20., 80., 100.]).unwrap();
        assert_eq!(
            rect,
            Rect {
                x: -885.,
                y: 330.,
                width: 120.,
                height: 150.
            }
        );
        for invalid in [
            [-1., 0., 1., 1.],
            [0., 0., 1770., 10.],
            [0., 0., 1., f64::NAN],
            [0.; 4],
        ] {
            assert!(g.body(invalid).is_none());
        }
    }
    #[test]
    fn model_drift_requires_two_separate_observations_during_attachment() {
        let mut dock = Dock {
            offset: (12., 0.),
            misses: 0,
            last: 0,
        };
        assert!(dock.observe(2200, (100., 0.), (0., 0.)));
        assert!(dock.observe(2330, (30., 0.), (0., 0.)));
        assert!(dock.observe(2340, (30., 0.), (0., 0.)));
        assert!(dock.observe(2440, (20., 0.), (0., 0.)));
        assert!(dock.observe(2540, (30., 0.), (0., 0.)));
        assert!(!dock.observe(2640, (30., 0.), (0., 0.)));
    }
    #[test]
    fn settlement_memory_and_reset_change_dormant_traits_without_a_new_stimulus() {
        use ai_fairy::psychology::{state::MindEvent, Store};
        use serde_json::{json, Value};
        let path = std::path::Path::new(":memory:");
        let mut store = Store::open(path).unwrap();
        let mut module: Value = serde_json::from_str(include_str!(
            "../../../../schemas/psychology/slow-warmup.json"
        ))
        .unwrap();
        module["traits"]["extraversion"] = json!(50);
        module["development"] = json!([{"id":"cooperate","on":"social.cooperation.completed",
            "trait":"extraversion","minSessions":5,"minDays":3,"minPartners":2,
            "step":1,"limit":15,"halfLifeMs":864000000}]);
        store
            .save(
                "a",
                0,
                true,
                Some(module.clone()),
                Some(json!({"growth":"enabled"})),
            )
            .unwrap();
        let mut state = super::super::coordinator(
            Default::default(),
            super::super::Config {
                memory: true,
                ..Default::default()
            },
            Some(Book::open(path).unwrap()),
            Some(store),
        );
        let event = MindEvent::new("a", "pet.idle", "start", 0);
        state
            .minds
            .report(&event, &module, 1, 0, &json!({"blocked":"busy"}))
            .unwrap();
        let read = |state: &State| state.minds.current("a").unwrap().traits["extraversion"];
        let receipt = |id, partner: &str| Settlement {
            interaction: id,
            segment: 0,
            action: Action::Paper,
            ids: ["a".into(), partner.into()],
        };
        for (id, day, peer) in [
            (1, 1, "b"),
            (2, 1, "c"),
            (3, 2, "b"),
            (4, 2, "c"),
            (5, 3, "b"),
        ] {
            assert!(state.settle(
                receipt(id, peer),
                Some(Clock {
                    seconds: day * 86400,
                    day
                })
            ));
        }
        assert!(state.openings.is_empty());
        assert_eq!(read(&state), 51.);
        state.refresh_memory_permission(false);
        state.config.memory = false;
        assert_eq!(read(&state), 50.);
        assert!(!state.settle(
            receipt(6, "c"),
            Some(Clock {
                seconds: 4 * 86400,
                day: 4
            })
        ));
        state.refresh_memory_permission(true);
        state.config.memory = true;
        assert_eq!(read(&state), 51.);
        let book = state.book.as_mut().unwrap();
        let revision = book.development("a").revision;
        book.reset_development("a", revision, "offsets").unwrap();
        state.refresh_growth("a");
        assert_eq!(read(&state), 50.);
        assert!(state.minds.current("b").is_none());
    }

    #[test]
    fn settlement_requires_both_native_endpoints_even_after_a_late_takeover() {
        for action in [
            Action::Carry,
            Action::Fly,
            Action::Snuggle,
            Action::Chase,
            Action::Counter,
            Action::Retreat,
        ] {
            assert!(!confirmed(action, None));
            assert!(!confirmed(action, Some(Outcome::Running)));
            assert!(!confirmed(action, Some(Outcome::Cancelled)));
            assert!(confirmed(action, Some(Outcome::Completed)));
        }
        assert!(confirmed(Action::Greet, None));
        assert!(event(Action::Greet).is_none());
    }

    #[test]
    fn travel_receipts_send_only_the_pair_and_completed_segment() {
        let receipt = Encounter {
            ids: ["a".into(), "b".into()],
            interaction: 32,
            segment: 1,
            book_changed: true,
        };
        assert_eq!(
            serde_json::to_value(receipt).unwrap(),
            serde_json::json!({"ids": ["a", "b"], "interaction": 32, "segment": 1})
        );
    }
    #[test]
    fn greetings_and_spectators_are_not_cooperation() {
        for a in [Action::Greet, Action::Watch, Action::Welcome] {
            assert!(event(a).is_none());
        }
        assert_eq!(event(Action::Rest), Some(Event::Rest));
        assert_eq!(event(Action::Paper), Some(Event::Paper));
    }
}
