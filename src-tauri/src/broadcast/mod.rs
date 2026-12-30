//! House-only, read-only OBS source. The source never sees profiles, asset
//! handles, a Tauri window or a way to start, stop or change the performance.
use crate::{
    core::{PetId, Profiles},
    packs::Packs,
};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, State, WebviewWindow,
};

const PAGE: &str = include_str!("source.html");
const MAX_CLIENTS: usize = 4;
const CLOSED: &str = "直播源已停止，请重新核验出场精灵与节目。";
const FAILURE: &str = "无法启动本机直播源。";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Actor {
    id: PetId,
    revision: u64,
    allowed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Setup {
    actors: Vec<Actor>,
    catalog: u64,
    width: u32,
    height: u32,
    fps: u32,
    confirmed: bool,
}

impl Setup {
    fn allowed(&self) -> bool {
        self.confirmed
            && (1..=3).contains(&self.actors.len())
            && matches!(
                (self.width, self.height),
                (640, 360) | (960, 540) | (1280, 720)
            )
            && matches!(self.fps, 8 | 12 | 24)
            && self.actors.iter().enumerate().all(|(i, actor)| {
                actor.allowed && self.actors[..i].iter().all(|a| a.id != actor.id)
            })
    }
}

#[derive(Serialize)]
pub(crate) struct Address {
    id: String,
    url: String,
}

#[derive(Default)]
pub(crate) struct Broadcast(Mutex<Option<Arc<Room>>>);

impl Broadcast {
    pub(crate) fn shutdown(&self) {
        if let Ok(mut live) = self.0.lock() {
            if let Some(room) = live.take() {
                room.close()
            }
        }
    }
    fn current(&self, id: &str) -> Result<Arc<Room>, &'static str> {
        self.0
            .lock()
            .map_err(|_| CLOSED)?
            .as_ref()
            .filter(|r| r.id == id)
            .cloned()
            .ok_or(CLOSED)
    }
}

struct Feed {
    owner: Instant,
    viewer: Option<Instant>,
    latest: Option<(Instant, Arc<[u8]>)>,
}

impl Feed {
    fn watching(&self) -> bool {
        self.viewer
            .is_some_and(|v| v.elapsed() < Duration::from_millis(1400))
    }
}

struct Room {
    id: String,
    path: String,
    host: String,
    page: String,
    width: u32,
    height: u32,
    valid: Box<dyn Fn() -> bool + Send + Sync>,
    open: AtomicBool,
    feed: Mutex<Feed>,
}

fn token() -> Result<String, &'static str> {
    let mut bytes = [0; 24];
    getrandom::fill(&mut bytes).map_err(|_| FAILURE)?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

impl Room {
    fn start(
        live: &Broadcast,
        setup: Setup,
        valid: impl Fn() -> bool + Send + Sync + 'static,
    ) -> Result<Address, &'static str> {
        if !setup.allowed() || !valid() {
            return Err(CLOSED);
        }
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| FAILURE)?;
        socket.set_nonblocking(true).map_err(|_| FAILURE)?;
        let host = socket.local_addr().map_err(|_| FAILURE)?.to_string();
        let path = format!("/{}/", token()?);
        let id = token()?;
        let url = format!("http://{host}{path}");
        let page = PAGE.replace("{{period}}", &1000u32.div_ceil(setup.fps).to_string());
        let room = Arc::new(Self {
            id: id.clone(),
            path,
            host,
            page,
            width: setup.width,
            height: setup.height,
            valid: Box::new(valid),
            open: AtomicBool::new(true),
            feed: Mutex::new(Feed {
                owner: Instant::now(),
                viewer: None,
                latest: None,
            }),
        });
        let mut current = live.0.lock().map_err(|_| CLOSED)?;
        if let Some(previous) = current.take() {
            previous.close()
        }
        let worker = room.clone();
        thread::Builder::new()
            .name("fairy-obs".into())
            .spawn(move || worker.listen(socket))
            .map_err(|_| FAILURE)?;
        *current = Some(room);
        Ok(Address { id, url })
    }

    fn close(&self) {
        self.open.store(false, Ordering::Release);
        if let Ok(mut feed) = self.feed.lock() {
            feed.latest = None;
            feed.viewer = None;
        }
    }
    fn check(&self) -> Result<(), &'static str> {
        if !self.open.load(Ordering::Acquire) || !(self.valid)() {
            self.close();
            return Err(CLOSED);
        }
        Ok(())
    }
    fn status(&self) -> Result<bool, &'static str> {
        self.check()?;
        let mut feed = self.feed.lock().map_err(|_| CLOSED)?;
        feed.owner = Instant::now();
        if !feed.watching() {
            feed.latest = None;
        }
        Ok(feed.watching())
    }

    fn publish(&self, png: &[u8]) -> Result<(), &'static str> {
        self.check()?;
        let clean = image(png, self.width, self.height).ok_or("透明画布无效或超过上限。")?;
        let mut feed = self.feed.lock().map_err(|_| CLOSED)?;
        if self.open.load(Ordering::Acquire) && feed.watching() {
            feed.latest = Some((Instant::now(), clean.into()));
        }
        Ok(())
    }

    fn listen(self: Arc<Self>, socket: TcpListener) {
        let mut clients: Vec<thread::JoinHandle<()>> = Vec::new();
        while self.open.load(Ordering::Acquire) {
            if !self
                .feed
                .lock()
                .is_ok_and(|f| f.owner.elapsed() < Duration::from_secs(8))
            {
                break;
            }
            clients.retain(|job| !job.is_finished());
            match socket.accept() {
                Ok((stream, peer)) if peer.ip().is_loopback() && clients.len() < MAX_CLIENTS => {
                    let room = self.clone();
                    if let Ok(handle) = thread::Builder::new().spawn(move || room.respond(stream)) {
                        clients.push(handle);
                    }
                }
                Ok(_) => {}
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(6))
                }
                Err(_) => break,
            }
        }
        self.close();
    }

    fn respond(&self, mut stream: TcpStream) {
        if stream.set_nonblocking(false).is_err() {
            return;
        }
        let Ok(()) = stream.set_write_timeout(Some(Duration::from_millis(400))) else {
            return;
        };
        let Some(path) = route(&mut stream, &self.host) else {
            return;
        };
        let send = |mut stream: TcpStream, code: &str, mime: &str, bytes: &[u8]| {
            if !self.open.load(Ordering::Acquire) {
                return;
            }
            let header = format!("HTTP/1.1 {code}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'\r\n\r\n",bytes.len());
            if stream.write_all(header.as_bytes()).is_err() {
                return;
            }
            let started = Instant::now();
            for chunk in bytes.chunks(65536) {
                if !self.open.load(Ordering::Acquire)
                    || started.elapsed() > Duration::from_millis(500)
                    || stream.write_all(chunk).is_err()
                {
                    break;
                }
            }
        };
        if path == self.path {
            send(
                stream,
                "200 OK",
                "text/html; charset=utf-8",
                self.page.as_bytes(),
            );
        } else if path.strip_prefix(&self.path) == Some("frame") && self.check().is_ok() {
            // Never hold a feed lock while a client is reading. A slow reader
            // owns at most its current frame, independent of the producer.
            let bytes = {
                let Ok(mut feed) = self.feed.lock() else {
                    return;
                };
                if !feed.watching() {
                    feed.latest = None;
                }
                feed.viewer = Some(Instant::now());
                feed.latest
                    .as_ref()
                    .filter(|(at, _)| at.elapsed() < Duration::from_millis(750))
                    .map(|(_, png)| png.clone())
            };
            if let Some(png) = bytes {
                send(stream, "200 OK", "image/png", &png);
            } else {
                send(stream, "204 No Content", "text/plain", &[]);
            }
        } else {
            send(stream, "404 Not Found", "text/plain", &[]);
        }
    }
}

fn route(stream: &mut TcpStream, host: &str) -> Option<String> {
    let started = Instant::now();
    let mut buffer = [0; 4096];
    let mut used = 0;
    while !buffer[..used].ends_with(b"\r\n\r\n") {
        let left = Duration::from_millis(400).checked_sub(started.elapsed())?;
        stream.set_read_timeout(Some(left)).ok()?;
        let count = stream.read(&mut buffer[used..]).ok()?;
        if count == 0 {
            return None;
        }
        used += count;
    }
    let mut lines = std::str::from_utf8(&buffer[..used]).ok()?.lines();
    let path = lines
        .next()?
        .strip_prefix("GET ")?
        .strip_suffix(" HTTP/1.1")?;
    let mut hosts = lines
        .filter_map(|line| line.split_once(':'))
        .filter(|(name, _)| name.eq_ignore_ascii_case("host"));
    (hosts.next()?.1.trim() == host && hosts.next().is_none()).then(|| path.to_owned())
}

// Canvas PNG only. Retain no ancillary chunks, filenames or text metadata.
fn image(bytes: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    if bytes.len() > 4 * 1024 * 1024 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return None;
    }
    let mut output = bytes[..8].to_vec();
    let mut rest = &bytes[8..];
    let mut pixels = false;
    for _ in 0..1024 {
        let len = u32::from_be_bytes(rest.get(..4)?.try_into().ok()?) as usize;
        let kind = rest.get(4..8)?;
        let chunk = rest.get(..len.checked_add(12)?)?;
        match kind {
            b"IHDR"
                if output.len() == 8
                    && len == 13
                    && chunk[8..12] == width.to_be_bytes()
                    && chunk[12..16] == height.to_be_bytes()
                    && chunk[16..18] == [8, 6] =>
            {
                output.extend(chunk)
            }
            b"IDAT" if output.len() > 8 => {
                pixels = true;
                output.extend(chunk);
            }
            b"IEND" if len == 0 && pixels && rest.len() == 12 => {
                output.extend(chunk);
                return Some(output);
            }
            _ if kind[0].is_ascii_lowercase() && output.len() > 8 => {}
            _ => return None,
        }
        rest = &rest[chunk.len()..];
    }
    None
}

fn house(window: &WebviewWindow) -> Result<(), &'static str> {
    (window.label() == "main").then_some(()).ok_or(CLOSED)
}

#[tauri::command]
pub(crate) fn start_broadcast(
    window: WebviewWindow,
    live: State<'_, Broadcast>,
    setup: Setup,
) -> Result<Address, &'static str> {
    house(&window)?;
    let actors: Vec<_> = setup.actors.iter().map(|p| (p.id, p.revision)).collect();
    let catalog = setup.catalog;
    let app = window.app_handle().clone();
    Room::start(&live, setup, move || {
        app.state::<Packs>().current_catalog(catalog)
            && actors.iter().all(|(id, rev)| {
                app.state::<Profiles>()
                    .social_identity(*id)
                    .is_some_and(|(revision, _, _)| revision == *rev)
            })
    })
}

#[tauri::command]
pub(crate) fn broadcast_status(
    window: WebviewWindow,
    live: State<'_, Broadcast>,
    id: String,
) -> Result<bool, &'static str> {
    house(&window)?;
    live.current(&id)?.status()
}

#[tauri::command]
pub(crate) fn broadcast_frame(
    window: WebviewWindow,
    live: State<'_, Broadcast>,
    request: Request<'_>,
) -> Result<(), &'static str> {
    house(&window)?;
    let id = request
        .headers()
        .get("x-fairy-id")
        .and_then(|v| v.to_str().ok())
        .ok_or(CLOSED)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(CLOSED);
    };
    live.current(id)?.publish(bytes)
}

#[tauri::command]
pub(crate) fn stop_broadcast(
    window: WebviewWindow,
    live: State<'_, Broadcast>,
    id: String,
) -> Result<(), &'static str> {
    house(&window)?;
    let mut active = live.0.lock().map_err(|_| CLOSED)?;
    if active.as_ref().is_some_and(|room| room.id == id) {
        if let Some(room) = active.take() {
            room.close()
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
