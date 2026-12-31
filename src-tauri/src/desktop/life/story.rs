//! Published interactive plays. The workbench may select a key and cast, but
//! only the original, registered actor window can acknowledge or answer.
use super::{main_only, pet_id, random, unix, Book, Config, Event, Life, Profiles, MAIN};
use crate::{core::PetId, desktop::Registry, packs::Packs};
use ai_fairy::{
    actions::Segment,
    social::Ack,
    timeline::{inspect, Actor, Coordinator, Outcome, Plan, Priority, Receipt, Ticket},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
    time::Instant,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

struct Pending {
    plan: Plan,
    source: String,
    catalog: u64,
    until: u64,
}
#[derive(Clone)]
struct Show {
    ticket: Ticket,
    source: String,
    catalog: u64,
    cast: Vec<Actor>,
    // Only the directions enabled when the desktop performance started
    // may be credited. A rehearsal has no native ticket or capture.
    directions: BTreeMap<String, u64>,
    memory_grant: Option<u64>,
}
#[derive(Default)]
struct Stage {
    clock: Option<Instant>,
    coordinator: Coordinator,
    sequence: u64,
    pending: BTreeMap<u64, Pending>,
    shows: BTreeMap<u64, Show>,
}
#[derive(Default)]
pub(crate) struct Stories(Mutex<Stage>);

impl Stage {
    fn now(&mut self) -> u64 {
        self.clock
            .get_or_insert_with(Instant::now)
            .elapsed()
            .as_millis() as u64
    }
    fn sweep(&mut self, now: u64) {
        self.pending.retain(|_, ready| ready.until > now);
        let roster = self
            .shows
            .values()
            .flat_map(|s| s.cast.iter().cloned())
            .collect::<Vec<_>>();
        for t in self.coordinator.tick(now, &roster) {
            self.shows.remove(&t.session);
        }
    }
    fn occupied(&self, cast: &[Actor]) -> bool {
        self.shows
            .values()
            .any(|show| show.cast.iter().any(|a| cast.iter().any(|b| b.id == a.id)))
    }
    fn stop(&mut self, ticket: Ticket) {
        self.coordinator.cancel(ticket, Priority::Recall);
        self.shows.remove(&ticket.session);
    }
}

// Keep the same lock order as story_poll. A clear or pause must also
// invalidate any pending or running story, including its *next* segment.
pub(super) fn with_recall(
    app: &AppHandle,
    pair: Option<[&str; 2]>,
    update: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let Some([a, b]) = pair else { return update() };
    let shows = app.state::<Stories>();
    let mut stage = shows.0.lock().unwrap();
    update()?;
    let involved =
        |actors: &[Actor]| actors.iter().any(|m| m.id == a) && actors.iter().any(|m| m.id == b);
    stage.pending.retain(|_, p| !involved(p.plan.roles()));
    let cancel: Vec<_> = stage
        .shows
        .values()
        .filter(|s| involved(&s.cast))
        .map(|s| s.ticket)
        .collect();
    for ticket in cancel {
        stage.stop(ticket);
    }
    Ok(())
}

const CHANGED: &str = "角色、窗口或动作库已变化，请重新选择";
fn current(app: &AppHandle, actor: &Actor) -> bool {
    let Ok(id) = PetId::parse(&actor.id) else {
        return false;
    };
    app.state::<Registry>().owner(&actor.window) == Some(id)
        && app
            .state::<Profiles>()
            .social_identity(id)
            .is_some_and(|(r, _, _)| r == actor.revision)
        && app.get_webview_window(&actor.window).is_some_and(|w| {
            w.is_visible().unwrap_or(false)
                && !w.is_minimized().unwrap_or(true)
                && !w.is_fullscreen().unwrap_or(true)
        })
}
fn available(app: &AppHandle, cast: &[Actor], catalog: u64) -> bool {
    if crate::follow::muted(app)
        || app.state::<Packs>().story_revision().ok() != Some(catalog)
        || !cast.iter().all(|actor| current(app, actor))
    {
        return false;
    }
    let life = app.state::<Life>();
    let state = life.lock().unwrap();
    state.config.pause_until <= unix()
        && cast.iter().all(|a| !state.config.prefs(&a.id).paused)
        && !state.book.as_ref().is_some_and(|book| {
            cast.iter().enumerate().any(|(i, a)| {
                cast[i + 1..]
                    .iter()
                    .any(|b| book.get(&a.id, &b.id).is_some_and(|p| p.paused))
            })
        })
}

#[tauri::command]
pub(crate) async fn story_prepare(
    window: WebviewWindow,
    key: String,
    cast: Vec<PetId>,
) -> Result<u64, String> {
    main_only(&window)?;
    if !(1..=3).contains(&cast.len()) {
        return Err("请选择 1–3 只精灵".into());
    }
    let app = window.app_handle();
    let packs = app.state::<Packs>();
    let (catalog, library, source, action) = packs.story_library(&key)?;
    let play = library
        .composites
        .iter()
        .find(|c| c.id == action)
        .ok_or(CHANGED)?;
    if usize::from(play.slots) != cast.len() {
        return Err("角色数与剧目不符".into());
    }
    let mut actors = vec![];
    for (slot, id) in cast.iter().enumerate() {
        let pet = app
            .state::<Registry>()
            .lookup(*id)
            .ok_or("请先召唤所有角色")?;
        let (revision, look, _) = app
            .state::<Profiles>()
            .social_identity(*id)
            .ok_or(CHANGED)?;
        let mut variants = BTreeMap::new();
        for segment in &play.segments {
            for step in segment.steps.iter().filter(|s| s.slot == Some(slot as u8)) {
                if !matches!(step.kind.as_str(), "body" | "dialogue" | "prop") && !step.optional {
                    return Err(format!("{} → {} 需要额外舞台能力", segment.id, step.id));
                }
                let Some(atom) = &step.action else { continue };
                if !variants.contains_key(atom)
                    && packs.story_atom(&look, id.as_str(), &source, atom)
                {
                    variants.insert(atom.clone(), 1);
                }
            }
        }
        actors.push(Actor {
            id: id.as_str().into(),
            window: pet.label,
            revision,
            permitted: true,
            busy: false,
            capabilities: ["body", "dialogue", "prop"]
                .map(String::from)
                .into_iter()
                .collect(),
            variants,
            contacts: BTreeSet::new(),
        });
    }
    if !available(app, &actors, catalog) {
        return Err(CHANGED.into());
    }
    {
        let life = app.state::<Life>();
        let state = life.lock().unwrap();
        if actors.iter().any(|a| {
            state.night.reserved(&a.id)
                || state.samples.get(&a.id).is_some_and(|sample| sample.busy)
        }) {
            return Err("有角色正在忙，请稍后再试".into());
        }
    }
    let locked: Vec<_> = (0..actors.len()).collect();
    let plan = inspect(&library, &action, &actors, &locked, random())
        .map_err(|_| "请检查所有可达分段的角色、时长、动作与能力")?;
    if plan.needs_confirmation() {
        return Err("请先解决缺失素材，或在工作台确认替代后重新发布".into());
    }
    let stories = app.state::<Stories>();
    let mut stage = stories.0.lock().unwrap();
    let now = stage.now();
    stage.sweep(now);
    if stage.occupied(&actors) || stage.pending.len() >= 16 {
        return Err("有角色已在合演".into());
    }
    stage.sequence += 1;
    let token = stage.sequence;
    stage.pending.insert(
        token,
        Pending {
            plan,
            catalog,
            source,
            until: now + 4000,
        },
    );
    Ok(token)
}

#[tauri::command]
pub(crate) async fn story_begin(window: WebviewWindow, token: u64) -> Result<(), String> {
    main_only(&window)?;
    let app = window.app_handle();
    let stories = app.state::<Stories>();
    let mut stage = stories.0.lock().unwrap();
    let now = stage.now();
    stage.sweep(now);
    let Pending {
        plan,
        source,
        catalog,
        ..
    } = stage.pending.remove(&token).ok_or(CHANGED)?;
    let cast = plan.roles().to_vec();
    if !available(app, &cast, catalog) || stage.occupied(&cast) {
        return Err(CHANGED.into());
    }
    let mut roster: Vec<_> = stage
        .shows
        .values()
        .flat_map(|s| s.cast.iter().cloned())
        .collect();
    roster.extend(cast.iter().cloned());
    let revision = plan.revision();
    let ticket = stage
        .coordinator
        .start(plan, revision, false, Priority::Manual, now, &roster)
        .map_err(|_| CHANGED)?;
    let (memory_grant, directions) = {
        let life = app.state::<Life>();
        let state = life.lock().unwrap();
        let revisions = cast
            .iter()
            .filter_map(|m| {
                Some((
                    m.id.clone(),
                    state.psychology.as_ref()?.active(&m.id)?.revision,
                ))
            })
            .collect();
        (state.config.memory_grant(), revisions)
    };
    stage.shows.insert(
        ticket.session,
        Show {
            ticket,
            source,
            catalog,
            cast: cast.clone(),
            memory_grant,
            directions,
        },
    );
    drop(stage);
    for actor in cast {
        let _ = app.emit_to(actor.window.as_str(), "story-wake", ticket.session);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Input {
    Ready,
    Done,
    Refuse,
    Near,
    Answer { id: Option<String> },
    Receive { hotspot: String },
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Message {
    ticket: Ticket,
    input: Input,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Frame {
    ticket: Ticket,
    slot: usize,
    source: String,
    revision: u64,
    elapsed: Option<u64>,
    segment: Option<Segment>,
}

impl Show {
    fn permitted(&self, config: &Config) -> bool {
        self.memory_grant.is_some() && self.memory_grant == config.memory_grant()
    }

    fn affinity(&self, config: &Config, book: Option<&Book>, a: &str, b: &str) -> Option<u8> {
        if !self.permitted(config) {
            return None;
        }
        book?
            .get(a, b)
            .filter(|pair| !pair.paused)
            .map(|pair| pair.score)
    }

    fn settle(
        &self,
        config: &Config,
        book: Option<&mut Book>,
        profiles: Option<&ai_fairy::psychology::Store>,
        ids: &[String],
        ticket: Ticket,
    ) -> bool {
        if !self.permitted(config) {
            return false;
        }
        let Some(book) = book else { return false };
        let Ok(clock) = book.clock() else {
            return false;
        };
        let mut changed = false;
        for (i, a) in ids.iter().enumerate() {
            for b in &ids[i + 1..] {
                let policies = [a, b].map(|id| {
                    let current = profiles?.active(id)?;
                    (self.directions.get(id) == Some(&current.revision))
                        .then(|| super::Policy::from_snapshot(current))
                });
                changed |= book
                    .complete_with(
                        clock,
                        [a, b],
                        ticket.session,
                        ticket.round as u8,
                        Event::Story,
                        policies,
                    )
                    .unwrap_or(false);
            }
        }
        changed
    }
}

fn settle(app: &AppHandle, ids: &[String], ticket: Ticket, show: &Show) {
    let life = app.state::<Life>();
    let mut state = life.lock().unwrap();
    let super::State {
        config,
        book,
        psychology,
        ..
    } = &mut *state;
    let changed = show.settle(config, book.as_mut(), psychology.as_ref(), ids, ticket);
    if changed {
        for id in ids {
            state.refresh_growth(id);
        }
    }
    drop(state);
    if changed {
        let _ = app.emit_to(MAIN, "partners-changed", ());
    }
}

#[tauri::command]
pub(crate) async fn story_poll(
    window: WebviewWindow,
    session: u64,
    message: Option<Message>,
) -> Result<Option<Frame>, String> {
    let id = pet_id(&window)?;
    let app = window.app_handle();
    let stories = app.state::<Stories>();
    let mut stage = stories.0.lock().unwrap();
    let now = stage.now();
    stage.sweep(now);
    let Some(show) = stage.shows.get(&session).cloned() else {
        return Ok(None);
    };
    let slot = show
        .cast
        .iter()
        .position(|p| p.id == id.as_str() && p.window == window.label())
        .ok_or(CHANGED)?;
    if !available(app, &show.cast, show.catalog) {
        stage.stop(show.ticket);
        return Ok(None);
    }
    let actor = &show.cast[slot];
    let mut ticket = show.ticket;
    if let Some(msg) = message.filter(|msg| msg.ticket == ticket) {
        match msg.input {
            Input::Refuse => {
                stage.stop(ticket);
                return Ok(None);
            }
            Input::Answer { id } => {
                stage.coordinator.answer(ticket, actor, id.as_deref(), now);
            }
            Input::Receive { hotspot } => {
                stage.coordinator.receive(ticket, actor, &hotspot, now);
            }
            Input::Near => {
                if stage
                    .coordinator
                    .current(ticket)
                    .is_some_and(|(part, _)| part.slots.contains(&slot))
                {
                    stage.coordinator.signal(ticket, "near", now);
                }
            }
            Input::Ready | Input::Done => {
                let ack = if matches!(msg.input, Input::Ready) {
                    Ack::Ready
                } else {
                    Ack::Done
                };
                let msg = Receipt {
                    ticket,
                    id: &actor.id,
                    window: &actor.window,
                    revision: actor.revision,
                    ack,
                };
                let outcome = stage
                    .coordinator
                    .ack_with_bonds(now, msg, &show.cast, |a, b| {
                        let life = app.state::<Life>();
                        let state = life.lock().ok()?;
                        show.affinity(&state.config, state.book.as_ref(), a, b)
                    });
                match outcome {
                    Outcome::Finished(done) => {
                        if done.cooperative {
                            settle(app, &done.ids, done.ticket, &show);
                        }
                        let Some(next) = done.next else {
                            stage.shows.remove(&session);
                            return Ok(None);
                        };
                        ticket = next;
                        if let Some(show) = stage.shows.get_mut(&session) {
                            show.ticket = next;
                        }
                    }
                    Outcome::Cancelled => {
                        stage.shows.remove(&session);
                        return Ok(None);
                    }
                    _ => {}
                }
            }
        }
    }
    let Some((part, start)) = stage.coordinator.current(ticket) else {
        return Ok(None);
    };
    let segment = (part.slots.contains(&slot)
        && stage.coordinator.reserved(ticket).is_some_and(|t| now >= t))
    .then(|| {
        let mut segment = part.segment.clone();
        segment.next.clear();
        segment.steps = part
            .cues
            .iter()
            .filter(|c| c.step.slot == Some(slot as u8))
            .map(|cue| cue.step.clone())
            .collect();
        if !stage.coordinator.accepting(ticket)
            || segment
                .choice
                .as_ref()
                .is_some_and(|c| c.slot as usize != slot)
        {
            segment.choice = None;
        }
        segment
    });
    Ok(Some(Frame {
        ticket,
        slot,
        source: show.source,
        revision: actor.revision,
        elapsed: start.map(|s| now.saturating_sub(s)),
        segment,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn begin(config: &Config, session: u64) -> Show {
        Show {
            ticket: Ticket {
                session,
                segment: 0,
                round: 1,
            },
            source: "test".into(),
            catalog: 1,
            cast: vec![],
            directions: BTreeMap::new(),
            memory_grant: config.memory_grant(),
        }
    }

    fn edit(old: &Config, enabled: bool) -> Config {
        // A save comes from a serialized form, which never carries a grant.
        let value = serde_json::to_value(old).unwrap();
        assert!(value.get("memoryEpoch").is_none());
        let mut next: Config = serde_json::from_value(value).unwrap();
        next.memory = enabled;
        next.advance_from(old);
        next
    }

    #[test]
    fn old_performance_cannot_read_or_settle_across_a_memory_toggle() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        let ids = ["a".to_owned(), "b".to_owned()];
        let enabled = edit(&Config::default(), true);
        let first = begin(&enabled, 1);
        assert!(first.settle(&enabled, Some(&mut book), None, &ids, first.ticket));
        let stale = begin(&enabled, 2);
        assert_eq!(stale.affinity(&enabled, Some(&book), "a", "b"), Some(1));

        let disabled = edit(&enabled, false);
        let unapproved = begin(&disabled, 3);
        let resumed = edit(&disabled, true);
        for show in [&stale, &unapproved] {
            for config in [&disabled, &resumed] {
                assert_eq!(show.affinity(config, Some(&book), "a", "b"), None);
                assert!(!show.settle(config, Some(&mut book), None, &ids, show.ticket));
            }
        }
        assert_eq!(book.get("a", "b").unwrap().recent.len(), 1);

        let fresh = begin(&resumed, 4);
        let unrelated = edit(&resumed, true);
        assert_eq!(fresh.affinity(&unrelated, Some(&book), "a", "b"), Some(1));
        assert!(fresh.settle(&unrelated, Some(&mut book), None, &ids, fresh.ticket));
        assert!(!fresh.settle(&unrelated, Some(&mut book), None, &ids, fresh.ticket));
        assert_eq!(book.get("a", "b").unwrap().recent.len(), 2);
    }
}
