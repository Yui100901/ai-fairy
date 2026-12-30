use super::*;
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use std::io::Cursor;

fn setup() -> Setup {
    Setup {
        actors: vec![Actor {
            id: PetId::Codex,
            revision: 1,
            allowed: true,
        }],
        width: 640,
        height: 360,
        fps: 12,
        catalog: 1,
        confirmed: true,
    }
}

fn png(color: u8) -> Vec<u8> {
    let mut pixels = RgbaImage::new(640, 360);
    pixels.put_pixel(205, 83, Rgba([color, 42, 123, 159]));
    let mut file = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(pixels)
        .write_to(&mut file, ImageFormat::Png)
        .unwrap();
    file.into_inner()
}

fn get(room: &Room, path: &str) -> Vec<u8> {
    let Ok(mut client) = TcpStream::connect(&room.host) else {
        return Vec::new();
    };
    client
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let _ = write!(client, "GET {path} HTTP/1.1\r\nHost: {}\r\n\r\n", room.host);
    let mut output = Vec::new();
    let _ = client.read_to_end(&mut output);
    output
}

#[test]
fn local_browser_sees_only_the_latest_transparent_stage() {
    let live = Broadcast::default();
    let address = Room::start(&live, setup(), || true).unwrap();
    assert!(address.url.starts_with("http://127.0.0.1:"));
    let room = live.current(&address.id).unwrap();
    let page = String::from_utf8(get(&room, &room.path)).unwrap();
    assert!(page.contains("Cache-Control: no-store") && page.contains("fetch('frame'"));
    assert!(!page.contains(&room.path) && !page.contains("codex"));
    assert!(get(&room, "/other/frame").starts_with(b"HTTP/1.1 404"));
    assert!(!room.status().unwrap());
    let endpoint = room.path.clone() + "frame";
    assert!(get(&room, &endpoint).starts_with(b"HTTP/1.1 204"));
    assert!(room.status().unwrap());
    let mut first = png(60);
    let latest = png(219);
    room.publish(&first).unwrap();
    first = latest.clone();
    // A metadata chunk must never be relayed to the browser.
    first.splice(33..33, *b"\0\0\0\x07tEXtprivate\0\0\0\0");
    room.publish(&first).unwrap();
    let response = get(&room, &endpoint);
    assert!(response.starts_with(b"HTTP/1.1 200"));
    let body = &response[response.windows(4).position(|s| s == b"\r\n\r\n").unwrap() + 4..];
    assert_eq!(body, image(&latest, 640, 360).unwrap());
    let rendered = ::image::load_from_memory(body).unwrap().into_rgba8();
    assert_eq!(rendered.get_pixel(0, 0).0, [0; 4]);
    assert_eq!(rendered.get_pixel(205, 83).0, [219, 42, 123, 159]);
    room.feed.lock().unwrap().viewer = Some(Instant::now() - Duration::from_secs(2));
    assert!(!room.status().unwrap());
    assert!(room.feed.lock().unwrap().latest.is_none());
    assert!(get(&room, &endpoint).starts_with(b"HTTP/1.1 204"));
    live.shutdown();
    assert!(!get(&room, &endpoint).starts_with(b"HTTP/1.1 200"));
}

#[test]
fn slow_connection_rebuild_shutdown_and_revocation_never_reuse_a_frame() {
    let live = Broadcast::default();
    let active = Arc::new(AtomicBool::new(true));
    let allowed = active.clone();
    let old = Room::start(&live, setup(), || true).unwrap();
    let prior = live.current(&old.id).unwrap();
    let mut slow = TcpStream::connect(&prior.host).unwrap();
    slow.write_all(b"GET ").unwrap();
    let endpoint = prior.path.clone() + "frame";
    assert!(get(&prior, &endpoint).starts_with(b"HTTP/1.1 204"));
    let frame = png(46);
    for _ in 0..60 {
        prior.publish(&frame).unwrap()
    }
    assert!(get(&prior, &endpoint).starts_with(b"HTTP/1.1 200"));
    let changed = Room::start(&live, setup(), move || allowed.load(Ordering::Acquire)).unwrap();
    assert!(old.url != changed.url);
    assert!(prior.feed.lock().unwrap().latest.is_none());
    assert!(live.current(&old.id).is_err());
    assert!(prior.publish(&frame).is_err());
    assert!(!get(&prior, &endpoint).starts_with(b"HTTP/1.1 200"));
    let next = live.current(&changed.id).unwrap();
    assert!(get(&next, &endpoint).starts_with(b"HTTP/1.1 404"));
    let new_endpoint = next.path.clone() + "frame";
    assert!(get(&next, &new_endpoint).starts_with(b"HTTP/1.1 204"));
    next.publish(&frame).unwrap();
    active.store(false, Ordering::Release);
    assert!(!get(&next, &new_endpoint).starts_with(b"HTTP/1.1 200"));
    assert!(next.feed.lock().unwrap().latest.is_none());
    assert!(next.status().is_err());
    live.shutdown();
}

#[test]
fn no_license_oversize_wrong_dimensions_and_non_local_configuration_are_rejected() {
    let live = Broadcast::default();
    let mut denied = setup();
    denied.actors[0].allowed = false;
    assert!(Room::start(&live, denied, || true).is_err());
    assert!(Room::start(&live, setup(), || false).is_err());
    assert!(!Setup {
        fps: 120,
        ..setup()
    }
    .allowed());
    assert!(!Setup {
        width: 4096,
        ..setup()
    }
    .allowed());
    assert!(!Setup {
        confirmed: false,
        ..setup()
    }
    .allowed());
    assert!(serde_json::from_value::<Setup>(serde_json::json!({
        "width":640,"height":360,"fps":8,"confirmed":true,"catalog":1,
        "actors":[{"id":"codex","revision":1,"allowed":true}],"host":"0.0.0.0"
    }))
    .is_err());
    assert!(image(&[1, 2, 3], 640, 360).is_none());
    assert!(image(&png(23), 1280, 720).is_none());
    assert!(image(&vec![0; 4 * 1024 * 1024 + 1], 640, 360).is_none());
}
