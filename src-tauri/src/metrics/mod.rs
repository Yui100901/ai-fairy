//! One demand-driven sampler per OS source for the whole desktop process.
mod devices;
#[cfg(all(test, target_os = "linux"))]
pub(crate) use devices::synthetic_gpu;
mod platform;
mod sample;
#[cfg(test)]
mod tests;

use platform::Volume;
use sample::{Baseline, Kind, Raw, Status};
pub(crate) use sample::{Metric, Reading};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, SystemTime},
};
use tauri::{ipc::Channel, State, WebviewWindow};
use tokio::{
    sync::{watch, Semaphore},
    time::{sleep_until, timeout, Instant},
};

const DEADLINE: Duration = Duration::from_millis(1500);
const SAVE_ERROR: &str = "无法保存本机监控授权，仍使用原设置";
const VOLUME_ERROR: &str = "无法列出本地卷，请检查权限或稍后再试";

#[derive(Default, Debug, PartialEq, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Permissions {
    #[serde(default)]
    revision: u32,
    cpu: bool,
    memory: bool,
    network: bool,
    volume: Option<String>,
    #[serde(default)]
    gpu: Option<String>,
    #[serde(default)]
    vram: Option<String>,
    #[serde(default, rename = "diskBusy")]
    disk_busy: Option<String>,
}

impl Permissions {
    fn device(&self, kind: Kind) -> Option<&str> {
        match kind {
            Kind::Disk => self.volume.as_deref(),
            Kind::Gpu => self.gpu.as_deref(),
            Kind::Vram => self.vram.as_deref(),
            Kind::DiskBusy => self.disk_busy.as_deref(),
            _ => None,
        }
    }
    pub(crate) fn permits(&self, metric: Metric, scope: &str) -> bool {
        self.allows(metric.kind()) && self.device(metric.kind()).unwrap_or("machine") == scope
    }
    fn allows(&self, kind: Kind) -> bool {
        match kind {
            Kind::Cpu => self.cpu,
            Kind::Memory => self.memory,
            Kind::Network => self.network,
            _ => self.device(kind).is_some(),
        }
    }
    fn valid(&self) -> bool {
        [&self.volume, &self.gpu, &self.vram, &self.disk_busy]
            .into_iter()
            .flatten()
            .all(|id| {
                id.len() == 64
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
    }

    fn load(path: &Path) -> Option<Self> {
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_file() || meta.len() > 4096 {
            return None;
        }
        let prefs: Self = serde_json::from_reader(fs::File::open(path).ok()?.take(4096)).ok()?;
        prefs.valid().then_some(prefs)
    }

    fn persist(&self, path: &Path) -> io::Result<()> {
        let directory = path.parent().ok_or(io::ErrorKind::NotFound)?;
        fs::create_dir_all(directory)?;
        match path.symlink_metadata() {
            Ok(meta) if !meta.is_file() || meta.permissions().readonly() => {
                return Err(io::ErrorKind::PermissionDenied.into())
            }
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => (),
        }
        let mut temp = tempfile::NamedTempFile::new_in(directory)?;
        serde_json::to_writer(&mut temp, self)?;
        temp.as_file().sync_all()?;
        temp.persist(path)?;
        Ok(())
    }
}

type Discover = dyn Fn(&[Metric]) -> Vec<devices::Device> + Send + Sync;
type Probe = dyn Fn(Kind, Option<&str>) -> Result<Raw, Status> + Send + Sync;
type Emit = Box<dyn Fn(Vec<Reading>) -> bool + Send + Sync>;

struct Consumer {
    owner: String,
    requested: BTreeSet<Metric>,
    scopes: Option<BTreeSet<(Metric, String)>>,
    emit: Arc<dyn Fn(Vec<Reading>) -> bool + Send + Sync>,
}

struct Runner {
    // Dropping the sender wakes a sleeping worker immediately. The receiver
    // is also checked under the state lock before starting or publishing.
    _cancel: watch::Sender<()>,
    volume: Option<String>,
}

#[derive(Default)]
struct StateBook {
    closed: bool,
    grants: Permissions,
    serial: u32,
    clients: BTreeMap<u32, Consumer>,
    dirty: BTreeMap<u32, BTreeSet<Metric>>,
    draining: bool,
    runners: BTreeMap<Kind, Runner>,
    cache: BTreeMap<Metric, Reading>,
    // Keep these across subscription churn. Even an uninterruptible OS call
    // past its deadline holds its permit until the actual syscall returns.
    next: BTreeMap<Kind, Instant>,
    permits: BTreeMap<Kind, Arc<Semaphore>>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl StateBook {
    fn check_revision(&self, revision: u32) -> Result<&Permissions, &'static str> {
        if self.closed || revision != self.grants.revision {
            return Err("授权已变更，请重新读取");
        }
        Ok(&self.grants)
    }

    fn demand(&self) -> BTreeSet<Kind> {
        self.clients
            .values()
            .flat_map(|c| {
                c.requested
                    .iter()
                    .filter(move |m| {
                        c.scopes.as_ref().is_none_or(|scopes| {
                            scopes.iter().any(|(metric, scope)| {
                                metric == *m && self.grants.permits(*metric, scope)
                            })
                        })
                    })
                    .map(|m| m.kind())
            })
            .filter(|kind| self.grants.allows(*kind))
            .collect()
    }

    fn retire(&mut self) {
        self.dirty.retain(|id, _| self.clients.contains_key(id));
        let desired = self.demand();
        self.runners.retain(|kind, runner| {
            desired.contains(kind) && runner.volume.as_deref() == self.grants.device(*kind)
        });
        self.cache
            .retain(|m, _| self.runners.contains_key(&m.kind()));
    }

    // Coalesce by subscription and field. Only current client IDs are retained,
    // so a slow channel never creates an unbounded queue of stale snapshots.
    fn notify(&mut self, only: Option<u32>, source: Option<Kind>) {
        for (id, client) in &self.clients {
            if only.is_some_and(|wanted| *id != wanted) {
                continue;
            }
            for metric in &client.requested {
                if source.is_none_or(|kind| metric.kind() == kind) {
                    self.dirty.entry(*id).or_default().insert(*metric);
                }
            }
        }
    }

    fn snapshot(&self, metric: Metric, at: u64) -> Reading {
        // Tag the projection while the subscription and permissions are
        // locked together. Reusing an authorized cache entry must not move
        // its original sampling instant or deadline.
        let mut reading = self
            .cache
            .get(&metric)
            .filter(|r| self.grants.permits(metric, &r.scope) && r.current(at))
            .cloned()
            .unwrap_or_else(|| {
                let status = if self.grants.allows(metric.kind()) {
                    Status::Warming
                } else {
                    Status::Disabled
                };
                Reading::new(metric, self.grants.device(metric.kind()), at, Err(status))
            });
        reading.grant_revision = self.grants.revision;
        reading
    }
}

#[derive(Clone)]
pub(crate) struct Hub {
    path: PathBuf,
    writes: Arc<tokio::sync::Mutex<()>>,
    list: Arc<Semaphore>,
    discover: Arc<Discover>,
    state: Arc<Mutex<StateBook>>,
    probe: Arc<Probe>,
}

impl Hub {
    pub(crate) fn open(directory: PathBuf) -> Self {
        let path = directory.join("metrics.json");
        let book = StateBook {
            grants: Permissions::load(&path).unwrap_or_default(),
            ..Default::default()
        };
        Self {
            path,
            writes: Arc::default(),
            list: Arc::new(Semaphore::new(1)),
            discover: Arc::new(devices::list),
            state: Arc::new(Mutex::new(book)),
            probe: Arc::new(platform::sample),
        }
    }

    fn book(&self) -> MutexGuard<'_, StateBook> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    // One drainer preserves channel order. It copies at most nine current
    // fields at a time and releases the book before entering WebView code.
    fn flush(&self) {
        let mut book = self.book();
        if book.draining {
            return;
        }
        book.draining = true;
        while let Some((id, dirty)) = book.dirty.pop_first() {
            let Some(client) = book.clients.get(&id) else {
                continue;
            };
            let emit = client.emit.clone();
            let at = now();
            let payload = dirty.into_iter().map(|m| book.snapshot(m, at)).collect();
            drop(book);
            let alive = emit(payload);
            book = self.book();
            if !alive {
                book.clients.remove(&id);
                book.retire();
            }
        }
        book.draining = false;
    }

    async fn devices(&self, requested: Vec<Metric>) -> Result<Vec<devices::Device>, String> {
        let error = "扩展设备列表暂不可用";
        let permit = self.list.clone().try_acquire_owned().map_err(|_| error)?;
        let discover = self.discover.clone();
        timeout(
            DEADLINE,
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                discover(&requested)
            }),
        )
        .await
        .map_err(|_| error)?
        .map_err(|_| error.into())
    }

    async fn save(&self, mut grants: Permissions) -> Result<Permissions, String> {
        if !grants.valid() {
            return Err("请选择本机卷".into());
        }
        // A slow driver must never pin the writer or prevent revocation.
        let previous = self.book().check_revision(grants.revision)?.clone();
        devices::check_changes(self, &previous, &grants).await?;
        // No queued edits. Hold the single writer until the file and the
        // in-memory revision agree, even if the requesting view disappears.
        let writer = self
            .writes
            .clone()
            .try_lock_owned()
            .map_err(|_| "正在保存其他授权修改")?;
        self.book().check_revision(grants.revision)?;
        grants.revision = grants.revision.checked_add(1).ok_or(SAVE_ERROR)?;
        let hub = self.clone();
        let writer_task = tokio::runtime::Handle::current();
        tokio::task::spawn_blocking(move || {
            let _writer = writer;
            grants.persist(&hub.path).map_err(|_| SAVE_ERROR)?;
            let _runtime = writer_task.enter();
            hub.apply(grants.clone());
            Ok(grants)
        })
        .await
        .map_err(|_| SAVE_ERROR)?
    }

    fn apply(&self, grants: Permissions) {
        let mut book = self.book();
        book.grants = grants;
        book.retire();
        book.notify(None, None);
        self.start(&mut book);
        drop(book);
        self.flush();
    }

    pub(crate) fn grants(&self) -> Permissions {
        self.book().grants.clone()
    }
    pub(crate) fn watch_rules(
        &self,
        scopes: BTreeSet<(Metric, String)>,
        emit: Emit,
    ) -> Result<u32, String> {
        let metrics = scopes
            .iter()
            .map(|(metric, _)| *metric)
            .collect::<BTreeSet<_>>();
        self.register(
            "native-alerts".into(),
            metrics.into_iter().collect(),
            Some(scopes),
            emit,
        )
    }
    pub(crate) fn stop_rules(&self, watch_id: u32) {
        self.remove("native-alerts", Some(watch_id))
    }
    fn subscribe(&self, owner: String, metrics: Vec<Metric>, emit: Emit) -> Result<u32, String> {
        self.register(owner, metrics, None, emit)
    }
    fn register(
        &self,
        owner: String,
        metrics: Vec<Metric>,
        scopes: Option<BTreeSet<(Metric, String)>>,
        emit: Emit,
    ) -> Result<u32, String> {
        let mut book = self.book();
        if book.closed
            || book.clients.len() >= 256
            || metrics.is_empty()
            || metrics.len() > 9
            || book
                .clients
                .values()
                .filter(|client| client.owner == owner)
                .count()
                >= 64
        {
            return Err("无法订阅本机读数".into());
        }
        book.serial = book.serial.checked_add(1).ok_or("无法建立新的订阅")?;
        let id = book.serial;
        book.clients.insert(
            id,
            Consumer {
                owner,
                scopes,
                requested: metrics.into_iter().collect(),
                emit: Arc::from(emit),
            },
        );
        book.notify(Some(id), None);
        self.start(&mut book);
        drop(book);
        self.flush();
        Ok(id)
    }

    fn remove(&self, owner: &str, watch_id: Option<u32>) {
        let mut book = self.book();
        book.clients.retain(|id, client| {
            client.owner != owner || watch_id.is_some_and(|wanted| *id != wanted)
        });
        book.retire();
    }

    pub(crate) fn remove_window(&self, owner: &str) {
        self.remove(owner, None)
    }

    pub(crate) fn shutdown(&self) {
        let mut book = self.book();
        book.closed = true;
        book.clients.clear();
        book.retire();
    }

    fn start(&self, book: &mut StateBook) {
        for kind in book.demand() {
            if book.runners.contains_key(&kind) {
                continue;
            }
            let (cancel, rx) = watch::channel(());
            let volume = book.grants.device(kind).map(str::to_owned);
            book.runners.insert(
                kind,
                Runner {
                    _cancel: cancel,
                    volume: volume.clone(),
                },
            );
            let hub = self.clone();
            tokio::spawn(async move { hub.sample_loop(kind, volume, rx).await });
        }
    }

    async fn sample_loop(
        &self,
        kind: Kind,
        volume: Option<String>,
        mut cancel: watch::Receiver<()>,
    ) {
        let mut baseline = Baseline::default();
        let mut failures = 0_u32;
        let origin = Instant::now();
        loop {
            let next = self
                .book()
                .next
                .get(&kind)
                .copied()
                .unwrap_or_else(Instant::now);
            tokio::select! {
                biased;
                _=cancel.changed()=>return,
                _=sleep_until(next)=>()
            }
            let permit = {
                let mut book = self.book();
                if cancel.has_changed().is_err() {
                    return;
                }
                book.next.insert(
                    kind,
                    Instant::now() + Duration::from_millis(kind.interval()),
                );
                book.permits
                    .entry(kind)
                    .or_insert_with(|| Arc::new(Semaphore::new(1)))
                    .clone()
                    .try_acquire_owned()
            };
            let (result, sampled, at) = if let Ok(permit) = permit {
                let probe = self.probe.clone();
                let scope = volume.clone();
                let current = cancel.clone();
                let job = tokio::task::spawn_blocking(move || {
                    let _guard = permit;
                    let result = current
                        .has_changed()
                        .map_err(|_| Status::Disabled)
                        .and_then(|_| probe(kind, scope.as_deref()));
                    (result, Instant::now(), now())
                });
                tokio::select! {
                    biased;
                    _=cancel.changed()=>return,
                    answer=timeout(DEADLINE,job)=>match answer {
                        Ok(Ok(raw))=>raw,
                        Ok(Err(_))=>(Err(Status::Missing),Instant::now(),now()),
                        Err(_)=>(Err(Status::Timeout),Instant::now(),now()),
                    }
                }
            } else {
                (Err(Status::Timeout), Instant::now(), now())
            };
            let mut book = self.book();
            if cancel.has_changed().is_err() {
                return;
            }
            #[cfg(any(target_os = "linux", target_os = "macos", test))]
            let bytes = match &result {
                Ok(Raw::Vram { used, total }) => Some((*used, *total)),
                _ => None,
            };
            let values = baseline.update(
                kind,
                result,
                sampled.duration_since(origin).as_millis() as u64,
                at,
            );
            if matches!(kind, Kind::Gpu | Kind::Vram | Kind::DiskBusy) {
                if values.is_err() && values != Err(Status::Warming) {
                    failures = (failures + 1).min(4);
                    let delay = (kind.interval() << failures).min(60_000);
                    book.next
                        .insert(kind, Instant::now() + Duration::from_millis(delay));
                } else {
                    failures = 0
                }
            }
            for metric in [
                Metric::Cpu,
                Metric::Memory,
                Metric::Download,
                Metric::Upload,
                Metric::DiskUsed,
                Metric::DiskFree,
                Metric::Gpu,
                Metric::Vram,
                Metric::DiskBusy,
            ] {
                if metric.kind() == kind {
                    let reading = Reading::new(metric, volume.as_deref(), at, values);
                    #[cfg(any(target_os = "linux", target_os = "macos", test))]
                    let reading = if let (Some((used, total)), Ok(_)) = (bytes, values) {
                        Reading {
                            used_bytes: Some(used),
                            total_bytes: Some(total),
                            ..reading
                        }
                    } else {
                        reading
                    };
                    book.cache.insert(metric, reading);
                }
            }
            book.notify(None, Some(kind));
            drop(book);
            self.flush();
        }
    }
}

fn main_only(label: &str) -> Result<(), String> {
    if label != "main" {
        return Err("仅小屋可管理本机监控".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn metric_permissions(
    window: WebviewWindow,
    hub: State<'_, Hub>,
) -> Result<Permissions, String> {
    main_only(window.label())?;
    // A freshly reopened settings view must observe an in-flight commit.
    let _reader = timeout(DEADLINE, hub.writes.lock())
        .await
        .map_err(|_| "授权正在保存，请稍后重读")?;
    let grants = hub.book().grants.clone();
    Ok(grants)
}

#[tauri::command]
pub(crate) async fn set_metric_permissions(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    permissions: Permissions,
) -> Result<Permissions, String> {
    main_only(window.label())?;
    hub.save(permissions).await
}

#[tauri::command]
pub(crate) async fn metric_volumes(
    window: WebviewWindow,
    hub: State<'_, Hub>,
) -> Result<Vec<Volume>, String> {
    main_only(window.label())?;
    let permit = hub
        .list
        .clone()
        .try_acquire_owned()
        .map_err(|_| VOLUME_ERROR)?;
    timeout(
        DEADLINE,
        tokio::task::spawn_blocking(move || {
            let _guard = permit;
            platform::volumes()
        }),
    )
    .await
    .map_err(|_| VOLUME_ERROR)?
    .map_err(|_| VOLUME_ERROR)?
    .map_err(|_| VOLUME_ERROR.into())
}

#[tauri::command]
pub(crate) async fn metric_devices(
    window: WebviewWindow,
    hub: State<'_, Hub>,
) -> Result<Vec<devices::Device>, String> {
    main_only(window.label())?;
    hub.devices(devices::EXTENSIONS.to_vec()).await
}

#[tauri::command]
pub(crate) async fn watch_metrics(
    window: WebviewWindow,
    hub: State<'_, Hub>,
    metrics: Vec<Metric>,
    events: Channel<Vec<Reading>>,
) -> Result<u32, String> {
    if window.label() != "main" {
        crate::desktop::pet_id(&window)?;
        if metrics.iter().any(|m| m.kind() != Kind::Network) {
            return Err("精灵只能订阅获准的网速".into());
        }
    }
    hub.subscribe(
        window.label().into(),
        metrics,
        Box::new(move |data| events.send(data).is_ok()),
    )
}

#[tauri::command]
pub(crate) fn unwatch_metrics(window: WebviewWindow, hub: State<'_, Hub>, watch_id: u32) {
    hub.remove(window.label(), Some(watch_id))
}
