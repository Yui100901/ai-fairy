use super::{
    dispatch::{Delivery, Facts, Ticket, HOUSE},
    ledger::{self, Ledger, Status},
    model::{name, source, Edit, Event, Rules, FRESH},
    store::{Store, DAY},
    Hint, Message, Sender, Signal, ERROR,
};
use crate::{
    adapters::{
        quota::{quota_sources, QuotaAdapter, ReadError, Snapshot},
        watch::Watches,
        Processes,
    },
    core::{PetId, Profiles, QuotaOwner},
    desktop, follow,
    voice::Voice,
};
use ai_fairy::session::{Fault, Runtime};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, AppHandle, Manager, WebviewWindow};
use tokio::sync::mpsc::Receiver;

fn clock() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[derive(Default)]
struct Slot {
    reading: u64,
    busy: bool,
    // A change during I/O can retain an authorized display, but that old
    // observation may never alert a newly eligible recipient.
    display_only: bool,
    due: u64,
    failures: u32,
    throttle: u64,
    queued: Option<u64>,
    snapshot: Option<Snapshot>,
    // A read can lose recipients, but cannot add a newly authorized original.
    wallet_revisions: BTreeMap<PetId, u64>,
    error: Option<Fault>,
    account: Option<String>,
    ephemeral: Ledger,
    delivery: Option<Delivery>,
    showing: Option<Ticket>,
    mirror: Option<String>,
    status: Option<Status>,
    watch: Option<u32>,
}
impl Slot {
    fn begin_wallet(&mut self, roster: &[QuotaOwner], rules: &Rules) {
        self.wallet_revisions = roster
            .iter()
            .filter(|p| rules.assigned(p, "dsh"))
            .map(|p| (p.id, p.revision))
            .collect();
    }

    fn retain_wallet(
        &mut self,
        previous: &[QuotaOwner],
        roster: &[QuotaOwner],
        rules: &Rules,
    ) -> bool {
        self.wallet_revisions.retain(|id, revision| {
            roster.iter().any(|p| {
                p.id == *id
                    && p.revision == *revision
                    && rules.assigned(p, "dsh")
                    && previous
                        .iter()
                        .any(|old| old.id == *id && old.generation == p.generation)
            })
        });
        // Losing one owner must not clear the shared picture or reset its
        // refresh timer for another original with an uninterrupted grant.
        previous.iter().any(|old| {
            rules.assigned(old, "dsh")
                && roster.iter().any(|p| {
                    p.id == old.id && p.generation == old.generation && rules.assigned(p, "dsh")
                })
        })
    }

    fn ledger<'a>(&'a self, store: &'a Store, s: &Snapshot) -> &'a Ledger {
        if ledger::durable(s) {
            &store.ledger
        } else {
            &self.ephemeral
        }
    }
    fn ledger_mut<'a>(&'a mut self, store: &'a mut Store, s: &Snapshot) -> &'a mut Ledger {
        if ledger::durable(s) {
            &mut store.ledger
        } else {
            &mut self.ephemeral
        }
    }
    fn view(&self, key: &str, store: &Store) -> Event {
        let limits = self
            .snapshot
            .as_ref()
            .filter(|_| self.error.is_none())
            .map(|s| {
                s.items
                    .iter()
                    .map(|i| self.ledger(store, s).limit(s, i))
                    .collect()
            })
            .unwrap_or_default();
        Event::View {
            source: key.into(),
            reading: self.reading,
            busy: self.busy,
            snapshot: self.snapshot.clone(),
            wallet_revisions: (key == "dsh" && !self.busy && self.snapshot.is_some())
                .then(|| self.wallet_revisions.clone()),
            error: self.error,
            limits,
            status: self.status.clone(),
        }
    }
    fn schedule(&mut self, key: &str, now: u64) {
        let delay = if key == "claude" {
            30_000
        } else {
            FRESH * (1u64 << self.failures.saturating_sub(1).min(3)).min(6)
        };
        self.due = self.queued.take().unwrap_or(u64::MAX).min(now + delay);
        if let Some(s) = &self.snapshot {
            let stale = s.observed_at + if self.error.is_some() { DAY } else { FRESH };
            if stale > now {
                self.due = self.due.min(stale)
            }
            for reset in s
                .items
                .iter()
                .filter_map(|i| i.reset_at)
                .filter(|t| *t > now)
            {
                self.due = self.due.min(reset)
            }
        }
    }
    fn limits(&mut self, now: u64) {
        let after = (now + 350).max(self.throttle);
        if self.busy {
            self.queued.get_or_insert(after);
        } else {
            self.due = self.due.min(after)
        }
    }
}

pub(super) type Windows = BTreeMap<String, Channel<Event>>;
pub(super) fn emit(w: &Windows, label: &str, e: Event) -> bool {
    w.get(label).is_some_and(|c| c.send(e).is_ok())
}
fn cancel(w: &Windows, slot: &mut Slot) {
    slot.delivery = None;
    if let Some(t) = slot.showing.take() {
        if let Some(label) = slot.mirror.take() {
            emit(
                w,
                &label,
                Event::Clear {
                    ticket: t.number,
                    id: t.id,
                },
            );
        }
        emit(
            w,
            &t.label,
            Event::Clear {
                ticket: t.number,
                id: t.id,
            },
        );
    }
}
fn revoke(watches: &Watches, w: &Windows, slot: &mut Slot) {
    cancel(w, slot);
    if let Some(watch) = slot.watch.take() {
        watches.clear(Some(watch))
    }
}
struct Owner {
    store: Store,
    path: PathBuf,
    session: u64,
    present: bool,
    hidden: bool,
    busy: bool,
    roster: Vec<QuotaOwner>,
    blocked: Vec<crate::core::PetId>,
    available: Vec<String>,
    slots: BTreeMap<String, Slot>,
    discovery: u64,
    dirty: bool,
    notify: bool,
}
impl Owner {
    fn rules(&self) -> Event {
        let rules = &self.store.rules;
        let mut assigned = BTreeMap::new();
        let mut order = BTreeMap::new();
        for key in &self.available {
            for p in &self.roster {
                if rules.assigned(p, key) {
                    assigned.insert(p.id, key.clone());
                }
            }
            order.insert(key.clone(), rules.order(&self.roster, key));
        }
        Event::Rules {
            rules: rules.clone(),
            assigned,
            order,
            candidates: self.available.clone(),
            active: self.slots.keys().cloned().collect(),
        }
    }
    fn reconcile(&mut self, app: &AppHandle, w: &Windows, main: &WebviewWindow) -> Facts {
        let mut facts = Facts {
            house: !self.hidden
                && main.is_visible().unwrap_or(false)
                && !main.is_minimized().unwrap_or(true),
            windows: desktop::quota_windows(app),
            busy: self.busy || follow::muted(app) || app.state::<Voice>().recording(),
            blocked: self.blocked.iter().copied().collect(),
        };
        let roster = app.state::<Profiles>().quota_roster();
        for p in &roster {
            if desktop::life::quota_blocked(app, p.id.as_str()) {
                facts.blocked.insert(p.id);
            }
        }
        let rules = &self.store.rules;
        let changed = self.roster != roster;
        self.slots.retain(|key, slot| {
            let bound = |p: &&QuotaOwner| rules.assigned(p, key);
            let mut keep = self.available.contains(key)
                && roster
                    .iter()
                    .filter(bound)
                    .any(|p| facts.house || facts.windows.contains_key(&p.id));
            if keep && key == "dsh" {
                keep = slot.retain_wallet(&self.roster, &roster, rules);
            } else if keep
                && changed
                && !self
                    .roster
                    .iter()
                    .filter(bound)
                    .eq(roster.iter().filter(bound))
            {
                // A presentation-only revision cannot start another network request.
                // Actual changes to the authorized binding retire the connection.
                let identity = |p: &QuotaOwner| (p.id, p.generation, p.runtime, p.wallet);
                keep = self
                    .roster
                    .iter()
                    .filter(bound)
                    .map(identity)
                    .eq(roster.iter().filter(bound).map(identity));
                if keep {
                    cancel(w, slot);
                    slot.display_only = true;
                }
            }
            if !keep {
                revoke(&app.state::<Watches>(), w, slot);
                emit(w, HOUSE, Slot::default().view(key, &self.store));
                self.notify = true;
            }
            keep
        });
        if changed {
            self.roster = roster;
            self.discovery = 0;
            self.notify = true;
        }
        for key in &self.available {
            if !self.slots.contains_key(key)
                && self.roster.iter().any(|p| {
                    rules.assigned(p, key) && (facts.house || facts.windows.contains_key(&p.id))
                })
            {
                self.slots.insert(key.clone(), Slot::default());
                self.notify = true;
            }
        }
        facts
    }
    async fn edit(
        &mut self,
        w: &Windows,
        revision: u64,
        edit: Edit,
        now: u64,
    ) -> Result<(), String> {
        if self.store.rules.revision != revision {
            self.notify = true;
            return Err("规则已有更新，请核对后再试。".into());
        }
        let mut next = self.store.clone();
        let mut temporary = None;
        match edit {
            Edit::Monitor { id, metric, value } => {
                if value.is_some() && !self.roster.iter().any(|pet| pet.id == id && pet.enabled) {
                    return Err("提醒对象不可用".into());
                }
                next.monitors.edit(id, metric, value.map(|b| *b))?;
                next.rules.revision += 1;
                next.save(self.path.clone())
                    .await
                    .map_err(|_| "本机监控规则未保存")?;
                self.store = next;
                self.notify = true;
                return Ok(());
            }
            Edit::Refresh { source: Some(key) } => {
                if let Some(s) = self.slots.get_mut(&key) {
                    if !s.busy {
                        s.due = 0
                    }
                }
                return Ok(());
            }
            Edit::Refresh { source: None } => {
                self.discovery = 0;
                return Ok(());
            }
            Edit::Limit {
                source: key,
                reading,
                index,
                value,
            } => {
                let slot = self
                    .slots
                    .get(&key)
                    .filter(|s| !s.busy && s.error.is_none() && s.reading == reading)
                    .ok_or(ERROR)?;
                let s = slot
                    .snapshot
                    .as_ref()
                    .filter(|s| s.observed_at + FRESH > now)
                    .ok_or(ERROR)?;
                let i = s
                    .items
                    .get(index)
                    .filter(|i| i.reset_at.is_none_or(|t| t > now))
                    .ok_or(ERROR)?;
                if ledger::durable(s) {
                    next.ledger.set_limit(s, i, value)?;
                } else {
                    let mut local = slot.ephemeral.clone();
                    local.set_limit(s, i, value)?;
                    temporary = Some((key, local));
                }
            }
            other => next.rules.update(other, &self.roster)?,
        }
        if next.rules.disabled.contains("codex") {
            next.forget()
        }
        next.rules.revision += 1;
        next.save(self.path.clone())
            .await
            .map_err(|_| "本机提醒规则未保存，请检查存储空间。")?;
        self.store = next;
        if let Some((key, local)) = temporary {
            self.slots.get_mut(&key).unwrap().ephemeral = local
        }
        for (key, slot) in &mut self.slots {
            cancel(w, slot);
            slot.display_only = true;
            slot.status = slot
                .snapshot
                .as_ref()
                .and_then(|s| slot.ledger(&self.store, s).receipt(s, now));
            emit(w, HOUSE, slot.view(key, &self.store));
        }
        self.notify = true;
        Ok(())
    }

    fn update(
        &mut self,
        w: &Windows,
        key: &str,
        reading: u64,
        result: Result<Snapshot, ReadError>,
        facts: &Facts,
        now: u64,
    ) {
        let Some(slot) = self
            .slots
            .get_mut(key)
            .filter(|s| s.busy && s.reading == reading)
        else {
            return;
        };
        slot.busy = false;
        slot.status = None;
        let result = result.and_then(|mut s| {
            if key == "dsh" && slot.wallet_revisions.is_empty() {
                return Err(ReadError::Failure(Fault::Cancelled));
            }
            ledger::clean(&mut s);
            if key != name(s.runtime)
                || s.observed_at > now
                || s.observed_at + FRESH <= now
                || slot
                    .snapshot
                    .as_ref()
                    .is_some_and(|old| old.observed_at > s.observed_at)
                || !s.items.iter().any(|i| i.remaining.is_some())
            {
                return Err(ReadError::Failure(Fault::Invalid));
            }
            Ok(s)
        });
        match result {
            Ok(s) => {
                if slot.account != s.account_ref {
                    slot.ephemeral = Ledger::default();
                    slot.account = s.account_ref.clone();
                    emit(
                        w,
                        HOUSE,
                        Event::Account {
                            source: key.into(),
                            account_ref: slot.account.clone(),
                        },
                    );
                }
                slot.failures = 0;
                slot.error = None;
                self.store.remember(&s, now);
                // Only durable account records and the fixed Codex history can
                // change on a read. Local file polling performs no disk writes.
                self.dirty |= ledger::durable(&s) || key == "codex";
                let event = if slot.display_only {
                    None
                } else {
                    slot.ledger_mut(&mut self.store, &s).prepare(&s, now)
                };
                if let Some(event) = event {
                    let rules = &self.store.rules;
                    let mut delivery =
                        Delivery::new(event, &rules.order(&self.roster, key), &self.roster, facts);
                    if delivery.silent(rules, facts) {
                        slot.ledger_mut(&mut self.store, &s)
                            .commit(delivery.event, None);
                        delivery.status.silent = true;
                        delivery.status.waiting = false;
                        slot.status = Some(delivery.status);
                    } else {
                        slot.status = Some(delivery.status.clone());
                        if !facts.busy {
                            slot.delivery = Some(delivery);
                        }
                    }
                } else {
                    slot.status = slot.ledger(&self.store, &s).receipt(&s, now)
                }
                slot.snapshot = Some(s);
            }
            Err(e) => {
                slot.failures = slot.failures.saturating_add(1);
                let (reason, confirmed) = match e {
                    ReadError::Failure(f) => (f, None),
                    ReadError::Confirmed {
                        reason,
                        account_ref,
                    } => (reason, Some(account_ref)),
                };
                slot.error = Some(reason);
                slot.snapshot = None;
                if reason == Fault::Disconnected && slot.account.is_none() {
                    slot.ephemeral = Ledger::default();
                }
                if let Some(account) = confirmed.filter(|_| key == "codex") {
                    slot.snapshot = self.store.history(&account, now);
                    if slot.snapshot.is_none() {
                        self.store.forget();
                        self.dirty = true;
                    }
                    if slot.account.as_ref() != Some(&account) {
                        slot.account = Some(account);
                        emit(
                            w,
                            HOUSE,
                            Event::Account {
                                source: key.into(),
                                account_ref: slot.account.clone(),
                            },
                        );
                    }
                } else if matches!(
                    reason,
                    Fault::SignedOut
                        | Fault::SelectionMissing
                        | Fault::Stale
                        | Fault::SubscriptionRequired
                        | Fault::Restricted
                        | Fault::Unsupported
                ) {
                    if key == "codex" {
                        self.store.forget();
                        self.dirty = true
                    }
                    slot.ephemeral = Ledger::default();
                    if !matches!(reason, Fault::Restricted | Fault::Unsupported) {
                        slot.account = None;
                        emit(
                            w,
                            HOUSE,
                            Event::Account {
                                source: key.into(),
                                account_ref: None,
                            },
                        );
                    }
                }
            }
        }
        slot.schedule(key, now);
        emit(w, HOUSE, slot.view(key, &self.store));
    }
}
impl Owner {
    fn respond(
        &mut self,
        w: &Windows,
        label: &str,
        n: u64,
        accepted: bool,
        facts: &Facts,
        now: u64,
    ) {
        for (key, slot) in &mut self.slots {
            let Some(delivery) = slot
                .delivery
                .as_mut()
                .filter(|d| d.matches(label, n, now, facts))
            else {
                continue;
            };
            let ticket = delivery.ticket.as_ref().unwrap();
            let s = slot.snapshot.as_ref().unwrap();
            if !accepted
                || !emit(
                    w,
                    label,
                    ticket.show(&delivery.event, s, &self.store.rules, now),
                )
            {
                delivery.decline();
                return;
            }
            let mut completed = slot.delivery.take().unwrap();
            let mut t = completed.ticket.take().unwrap();
            t.until = completed.event.expires.min(now + 4500);
            if label == HOUSE {
                if let Some(window) = facts.windows.get(&t.id) {
                    let mirror = Ticket {
                        label: window.clone(),
                        ..t.clone()
                    };
                    if emit(
                        w,
                        window,
                        mirror.show(&completed.event, s, &self.store.rules, now),
                    ) {
                        slot.mirror = Some(window.clone());
                    }
                }
            }
            let ledger = if ledger::durable(s) {
                &mut self.store.ledger
            } else {
                &mut slot.ephemeral
            };
            ledger.commit(completed.event, Some(t.id));
            self.dirty |= ledger::durable(s);
            completed.status.waiting = false;
            completed.status.by = Some(t.id);
            slot.status = Some(completed.status);
            slot.showing = Some(t);
            emit(w, HOUSE, slot.view(key, &self.store));
            return;
        }
    }
    fn hint(&mut self, watches: &Watches, w: &Windows, hint: Hint, now: u64) {
        // probe_runtime returns the authoritative login to its own caller. An
        // extra Account event here would invalidate that very probe in flight.
        let diagnostic = matches!(hint, Hint::Login(..));
        let (runtime, account) = match hint {
            Hint::Limits(account) => {
                let Some(s) = self.slots.get_mut("codex") else {
                    return;
                };
                if s.account == account {
                    s.limits(now);
                    return;
                }
                (Runtime::Codex, account)
            }
            Hint::Login(r, a) => {
                if self
                    .slots
                    .get(&name(QuotaAdapter::Runtime(r)))
                    .is_some_and(|s| s.account == a && a.is_some())
                {
                    return;
                }
                (r, a)
            }
            Hint::Reset(r) => (r, None),
        };
        let key = name(QuotaAdapter::Runtime(runtime));
        if runtime == Runtime::Codex {
            self.store.forget();
            self.dirty = true
        }
        if let Some(s) = self.slots.get_mut(&key) {
            revoke(watches, w, s);
            *s = Slot {
                due: now + 350,
                account: account.clone(),
                ..Slot::default()
            };
            emit(w, HOUSE, s.view(&key, &self.store));
            if !diagnostic {
                emit(
                    w,
                    HOUSE,
                    Event::Account {
                        source: key,
                        account_ref: account,
                    },
                );
            }
        }
        self.discovery = now + 350;
    }
}

struct Driver {
    app: AppHandle,
    tx: Sender,
    windows: Windows,
    serial: u64,
    inflight: BTreeMap<String, u64>,
    scan: Option<u64>,
    monitor: super::monitor::Engine,
}
impl Driver {
    fn stop(&mut self, owner: &mut Option<Owner>) {
        self.monitor
            .stop(&self.app.state::<crate::metrics::Hub>(), &self.windows);
        if let Some(mut old) = owner.take() {
            for s in old.slots.values_mut() {
                revoke(&self.app.state::<Watches>(), &self.windows, s)
            }
        }
        self.windows.remove(HOUSE);
    }
    fn tick(&mut self, o: &mut Owner, main: &WebviewWindow, facts: &Facts, now: u64) -> u64 {
        let w = &self.windows;
        let mut wake = u64::MAX;
        if o.notify {
            emit(w, HOUSE, o.rules());
            o.notify = false;
        }
        if facts.house || !facts.windows.is_empty() {
            if self.scan.is_none() && o.discovery <= now {
                self.scan = Some(o.session);
                let (tx, window, n) = (self.tx.clone(), main.clone(), o.session);
                tauri::async_runtime::spawn(async move {
                    let found = quota_sources(window.clone(), window.state::<Profiles>())
                        .await
                        .unwrap_or_default();
                    let _ = tx.send(Message::Scan(n, found)).await;
                });
            }
            if self.scan.is_none() {
                wake = o.discovery;
            }
        }
        for (key, s) in &mut o.slots {
            if s.showing.as_ref().is_some_and(|t| !t.live(now, facts)) {
                cancel(w, s)
            }
            if let Some(t) = &s.showing {
                wake = wake.min(t.until).min(now + 500)
            }
            if let Some(delivery) = s.delivery.as_mut() {
                let active =
                    delivery.advance(now, facts, &o.store.rules, &mut self.serial, |l, e| {
                        emit(w, l, e)
                    });
                let changed = s
                    .status
                    .as_ref()
                    .is_none_or(|st| st.skipped != delivery.status.skipped);
                s.status = Some(delivery.status.clone());
                if active {
                    wake = wake.min(delivery.ticket.as_ref().map_or(now + 2000, |t| t.until))
                } else {
                    s.delivery = None;
                }
                if changed {
                    emit(w, HOUSE, s.view(key, &o.store));
                }
            }
            if self.inflight.contains_key(key) {
                continue;
            }
            if now < s.due {
                wake = wake.min(s.due);
                continue;
            }
            cancel(w, s);
            s.status = None;
            self.serial += 1;
            let n = self.serial;
            if key == "codex" {
                let tx = self.tx.clone();
                s.watch = Some(
                    self.app
                        .state::<Watches>()
                        .register(Arc::new(move |signal| {
                            tx.try_send(Message::Signal(n, signal)).is_ok()
                        })),
                );
                s.throttle = now + 15_000;
            }
            if s.snapshot
                .as_ref()
                .is_some_and(|v| v.observed_at + DAY <= now)
            {
                s.snapshot = None;
            }
            if key == "dsh" {
                s.begin_wallet(&o.roster, &o.store.rules);
            }
            s.reading = n;
            s.display_only = false;
            s.busy = true;
            emit(w, HOUSE, s.view(key, &o.store));
            self.inflight.insert(key.clone(), n);
            let (tx, window, id, watch) = (self.tx.clone(), main.clone(), key.clone(), s.watch);
            tauri::async_runtime::spawn(async move {
                let result = source(&id)
                    .unwrap()
                    .read(&window, &window.state::<Processes>(), watch, None)
                    .await;
                let _ = tx.send(Message::Read(id, n, result)).await;
            });
        }
        wake
    }
    async fn connect(
        &mut self,
        events: Channel<Event>,
        legacy: super::model::Legacy,
    ) -> Result<Owner, String> {
        let path = self
            .app
            .path()
            .app_local_data_dir()
            .map_err(|_| ERROR)?
            .join("v7/reminders.json");
        let file = path.clone();
        let store = tauri::async_runtime::spawn_blocking(move || Store::open(&file, legacy))
            .await
            .map_err(|_| ERROR)?
            .map_err(|_| "无法读取本机提醒规则，已暂停额度提醒。")?;
        self.serial += 1;
        self.windows.insert(HOUSE.into(), events);
        Ok(Owner {
            store,
            path,
            session: self.serial,
            present: false,
            busy: true,
            hidden: true,
            roster: vec![],
            blocked: vec![],
            available: vec![],
            slots: BTreeMap::new(),
            discovery: 0,
            dirty: false,
            notify: true,
        })
    }
}

pub(super) async fn run(app: AppHandle, tx: Sender, mut rx: Receiver<Message>) {
    let mut d = Driver {
        app: app.clone(),
        tx: tx.clone(),
        windows: BTreeMap::new(),
        serial: 0,
        inflight: BTreeMap::new(),
        scan: None,
        monitor: Default::default(),
    };
    let mut owner: Option<Owner> = None;
    let mut wake = u64::MAX;
    loop {
        let msg = if wake == u64::MAX {
            rx.recv().await
        } else {
            tokio::select! {
                msg=rx.recv()=>msg,
                _=tokio::time::sleep(Duration::from_millis(wake.saturating_sub(clock())))=>None,
            }
        };
        wake = u64::MAX;
        if let Some(Message::Read(key, n, _)) = &msg {
            if d.inflight.get(key) == Some(n) {
                d.inflight.remove(key);
            }
        }
        if matches!(msg, Some(Message::Scan(..))) {
            d.scan = None;
        }
        match msg {
            Some(Message::Connect(events, legacy, reply)) => {
                d.stop(&mut owner);
                match d.connect(events, legacy).await {
                    Ok(o) => {
                        let _ = reply.send(Ok(o.session));
                        owner = Some(o);
                    }
                    Err(error) => {
                        let _ = reply.send(Err(error));
                    }
                }
                continue;
            }
            Some(Message::Dispose(k)) if owner.as_ref().is_some_and(|o| o.session == k) => {
                d.stop(&mut owner);
                continue;
            }
            _ => {}
        }
        if let Some(Message::Attach(label, channel)) = msg.as_ref() {
            d.windows
                .retain(|l, _| l == HOUSE || app.get_webview_window(l).is_some());
            if app.get_webview_window(label).is_some() {
                d.windows.insert(label.clone(), channel.clone());
            }
        }
        let Some(o) = owner.as_mut() else { continue };
        let Some(main) = app.get_webview_window(HOUSE) else {
            d.stop(&mut owner);
            continue;
        };
        if let Some(Message::Presence {
            key,
            busy,
            hidden,
            blocked,
        }) = &msg
        {
            if *key == o.session {
                o.present = true;
                o.busy = *busy;
                o.hidden = *hidden;
                o.blocked.clone_from(blocked);
            }
        }
        if !o.present {
            continue;
        }
        let w = &d.windows;
        let mut facts = o.reconcile(&app, w, &main);
        let now = clock();
        let hub = app.state::<crate::metrics::Hub>();
        let route = super::monitor::Routing {
            windows: w,
            facts: &facts,
        };
        d.monitor.sync(
            &hub,
            &tx,
            route,
            &mut o.store.monitors,
            &o.roster,
            &mut d.serial,
        );
        match msg {
            Some(Message::Metrics(generation, gap, batch)) => {
                o.dirty |= d
                    .monitor
                    .read(w, &mut o.store.monitors, generation, gap, &batch, now);
            }
            Some(Message::Edit(key, revision, edit, reply)) => {
                let monitor_edit = matches!(edit, Edit::Monitor { .. });
                let result = if key == o.session {
                    o.edit(w, revision, edit, now).await
                } else {
                    Err(ERROR.into())
                };
                if monitor_edit && result.is_ok() {
                    d.monitor.stop(&hub, w);
                    d.monitor.sync(
                        &hub,
                        &tx,
                        route,
                        &mut o.store.monitors,
                        &o.roster,
                        &mut d.serial,
                    );
                }
                let _ = reply.send(result);
                facts = o.reconcile(&app, w, &main);
            }
            Some(Message::Response(label, n, accepted)) => {
                o.dirty |=
                    d.monitor
                        .respond(route, &mut o.store.monitors, &label, n, accepted, now);
                o.respond(w, &label, n, accepted, &facts, now)
            }
            Some(Message::Scan(n, available)) if n == o.session => {
                let keys = available.into_iter().map(name).collect::<Vec<_>>();
                if keys != o.available {
                    o.available = keys;
                    o.notify = true;
                }
                o.discovery = now + 30_000;
                facts = o.reconcile(&app, w, &main);
            }
            Some(Message::Read(key, n, result)) => o.update(w, &key, n, result, &facts, now),
            Some(Message::Hint(hint)) => o.hint(&app.state::<Watches>(), w, hint, now),
            Some(Message::Signal(n, signal)) => {
                if let Some(slot) = o.slots.get_mut("codex").filter(|s| s.reading == n) {
                    match signal {
                        Signal::Limits => slot.limits(now),
                        Signal::Account => {
                            o.hint(&app.state::<Watches>(), w, Hint::Reset(Runtime::Codex), now)
                        }
                        Signal::Disconnected => {
                            revoke(&app.state::<Watches>(), w, slot);
                            slot.busy = false;
                            slot.error = Some(Fault::Disconnected);
                            slot.ephemeral = Ledger::default();
                            slot.snapshot = None;
                            slot.status = None;
                            slot.queued = None;
                            slot.schedule("codex", now);
                            emit(w, HOUSE, slot.view("codex", &o.store));
                        }
                    }
                }
            }
            _ => {}
        }
        let next = d
            .monitor
            .advance(w, &mut o.store.monitors, &facts, &mut d.serial, clock());
        wake = d.tick(o, &main, &facts, clock()).min(next);
        if o.dirty {
            o.dirty = false;
            if o.store.save(o.path.clone()).await.is_err() {
                emit(&d.windows, HOUSE, Event::Error);
                d.stop(&mut owner);
                wake = u64::MAX;
            }
        }
    }
}

#[cfg(test)]
mod tests;
