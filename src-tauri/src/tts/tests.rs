//! Loopback fixtures only. Never read OS keys or contact a real provider.
use super::*;
pub(crate) fn silence() -> Vec<u8> {
    audio::silence()
}
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

fn service(url: &str) -> Service {
    Service {
        service_id: "tts-fixture".into(),
        name: "测试".into(),
        kind: Kind::Openai,
        enabled: true,
        revision: 1,
        url: Some(url.into()),
        model: Some("test/model".into()),
        format: Some("wav".into()),
        defaults: Params {
            voice: Some("test:vivian".into()),
            ..Default::default()
        },
        ..Default::default()
    }
}

fn confirmed() -> Change {
    Change {
        service_id: "tts-fixture".into(),
        confirmed: Some(true),
        session_only: Some(true),
        ..Default::default()
    }
}

pub(crate) async fn listener() -> (TcpListener, Service) {
    let server = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}/gateway/api/v1///", server.local_addr().unwrap());
    (server, service(&url))
}

async fn incoming(server: &TcpListener) -> (TcpStream, String, Value) {
    let (mut socket, _) = timeout(Duration::from_secs(6), server.accept())
        .await
        .unwrap()
        .unwrap();
    let mut raw = Vec::new();
    let mut one = [0; 1];
    while !raw.ends_with(b"\r\n\r\n") {
        socket.read_exact(&mut one).await.unwrap();
        raw.push(one[0]);
        assert!(raw.len() < 32768);
    }
    let headers = String::from_utf8(raw).unwrap();
    let size = headers
        .lines()
        .find_map(|line| {
            let (name, size) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| size.trim().parse::<usize>().unwrap())
        })
        .unwrap();
    let mut body = vec![0; size];
    socket.read_exact(&mut body).await.unwrap();
    (socket, headers, serde_json::from_slice(&body).unwrap())
}

pub(crate) async fn respond(server: &TcpListener, body: &[u8]) -> (String, Value) {
    let (mut socket, headers, data) = incoming(server).await;
    socket
        .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n")
        .await
        .unwrap();
    for chunk in body.chunks(19) {
        socket
            .write_all(format!("{:x}\r\n", chunk.len()).as_bytes())
            .await
            .unwrap();
        socket.write_all(chunk).await.unwrap();
        socket.write_all(b"\r\n").await.unwrap();
    }
    socket.write_all(b"0\r\n\r\n").await.unwrap();
    (headers, data)
}

#[test]
fn settings_accept_only_fixed_endpoints_typed_templates_and_safe_headers() {
    for url in [
        "file:///test",
        "https://example.invalid/v1/audio/speech/",
        "https://example.invalid/{{voice}}",
        "https://example.invalid/#test",
        "https://user:secret@example.invalid/v1",
        "http://localhost:8000/?key=private",
    ] {
        assert!(validate(&service(url)).is_err());
    }
    let mut custom = service("http://[::1]:8081/read");
    custom.kind = Kind::Http;
    for bad in [
        "[]",
        "{",
        r#"{"text":"a {{text}}"}"#,
        r#"{"{{bad}}":"{{text}}"}"#,
        r#"{"text":"{{unknown}}"}"#,
        r#"{"text":"{{voice}}"}"#,
    ] {
        custom.template = Some(bad.into());
        assert!(validate(&custom).is_err());
    }
    custom.template =
        Some(r#"{"text":"{{text}}","params":[1,"{{speed}}","{{voice}}","{{volume}}"]}"#.into());
    assert!(validate(&custom).is_ok());
    let zero = Params {
        volume: Some(0.),
        ..Default::default()
    };
    assert_eq!(
        request::body(&custom, &zero, "{{voice}}").unwrap(),
        json!({"text":"{{voice}}","params":[1,0.0]})
    );
    for path in ["a..b", "audio[]", "/url", "http://localhost/"] {
        custom.audio_path = Some(path.into());
        assert!(validate(&custom).is_err());
    }
    custom.audio_path = None;
    for invalid in [
        "Authorization",
        "X-Api-Key",
        "Host",
        "Cookie",
        "Content-Length",
        "Proxy-Authorization",
    ] {
        custom.headers = Some([(invalid.into(), "private".into())].into());
        assert!(validate(&custom).is_err());
    }
    custom.headers = Some(
        [
            ("X-Region".into(), "one".into()),
            ("x-region".into(), "two".into()),
        ]
        .into(),
    );
    assert!(validate(&custom).is_err());
    custom.headers = Some([("X-Region".into(), "one".into())].into());
    custom.secret_header = Some("x-region".into());
    assert!(validate(&custom).is_err());
}

#[test]
fn session_references_are_bound_to_the_exact_destination_and_can_be_rolled_back() {
    let tts = Tts::default();
    let mut original = service("http://localhost:9000");
    let mut change = confirmed();
    change.confirmed = None;
    change.secret = Some("synthetic-private".into());
    assert!(tts.prepare(&mut original, None, &change).is_err());
    change.confirmed = Some(true);
    tts.prepare(&mut original, None, &change).unwrap();
    assert!(tts.ready(&original));
    assert!(!Tts::default().ready(&original));
    assert!(!serde_json::to_string(&original)
        .unwrap()
        .contains("synthetic-private"));
    let mut next = original.clone();
    next.url = Some("http://localhost:9000/new".into());
    assert!(!tts.ready(&next));
    assert!(tts
        .prepare(&mut next, Some(&original), &confirmed())
        .is_err());
    change.secret = Some("replacement".into());
    tts.prepare(&mut next, Some(&original), &change).unwrap();
    assert_ne!(next.credential, original.credential);
    tts.remove(&next);
    assert!(!tts.ready(&next));
    assert!(tts.ready(&original));
    let mut cleared = original.clone();
    tts.prepare(
        &mut cleared,
        Some(&original),
        &Change {
            clear: Some(true),
            ..confirmed()
        },
    )
    .unwrap();
    assert!(cleared.credential.is_none());
    tts.remove(&original);
    assert!(!tts.ready(&original));
}

#[test]
fn secret_header_removal_requires_an_explicit_clear_and_confirmation() {
    let tts = Tts::default();
    let mut s = service("http://localhost:9000");
    s.kind = Kind::Http;
    s.secret_header = Some("Authorization".into());
    s.template = Some(r#"{"input":"{{text}}"}"#.into());
    let change = Change {
        secret: Some("Bearer synthetic-key".into()),
        ..confirmed()
    };
    tts.prepare(&mut s, None, &change).unwrap();
    let mut draft = s.clone();
    draft.secret_header = None;
    assert!(tts.prepare(&mut draft, Some(&s), &confirmed()).is_err());
    let mut clear = Change {
        confirmed: Some(false),
        clear: Some(true),
        ..confirmed()
    };
    assert!(tts.prepare(&mut draft, Some(&s), &clear).is_err());
    clear.confirmed = Some(true);
    let mut draft = s.clone();
    draft.secret_header = None;
    tts.prepare(&mut draft, Some(&s), &clear).unwrap();
    assert!(draft.credential.is_none());
    assert!(tts.ready(&s));
    tts.remove(&s);
    assert!(!tts.ready(&s));
}

#[tokio::test]
async fn openai_json_uses_only_requested_fields_and_never_resends() {
    let (server, mut s) = listener().await;
    let tts = Tts::default();
    let answer = audio::silence();
    let text = "你好，今天怎么样？";
    let params = Params {
        voice: Some("model:长标识".repeat(13)),
        speed: Some(1.2),
        volume: Some(27.),
        emotion: Some("活泼".into()),
        instructions: Some("稍微轻一些".into()),
        ..Default::default()
    };
    let (reply, (headers, body)) = tokio::join!(
        tts.synthesize("first", &s, &params, text, None, || true),
        respond(&server, &answer)
    );
    assert_eq!(reply.unwrap(), answer);
    assert!(headers.starts_with("POST /gateway/api/v1/audio/speech HTTP/1.1"));
    assert!(!headers.to_lowercase().contains("authorization"));
    assert_eq!(
        body,
        json!({"model":"test/model","input":text,"voice":params.voice,"response_format":"wav"})
    );
    s.instructions = Some(true);
    s.speed = Some(true);
    tts.prepare(
        &mut s,
        None,
        &Change {
            secret: Some("synthetic-private".into()),
            ..confirmed()
        },
    )
    .unwrap();
    let (reply, (headers, body)) = tokio::join!(
        tts.synthesize("second", &s, &params, text, None, || true),
        respond(&server, &answer)
    );
    assert_eq!(reply.unwrap(), answer);
    assert!(headers
        .to_lowercase()
        .contains("authorization: bearer synthetic-private"));
    assert_eq!(body["instructions"], "活泼，稍微轻一些");
    assert_eq!(body["speed"], 1.2);
    assert_eq!(body["input"], text);
    assert!(body.get("volume").is_none());
    assert!(tts
        .synthesize("second", &s, &params, text, None, || true)
        .await
        .is_err());
    assert!(timeout(Duration::from_millis(20), server.accept())
        .await
        .is_err());
}

#[tokio::test]
async fn custom_http_handles_binary_and_base64_with_one_pass_substitution() {
    let (server, mut s) = listener().await;
    let tts = Tts::default();
    s.kind = Kind::Http;
    s.headers = Some([("X-Region".into(), "local".into())].into());
    s.secret_header = Some("X-Api-Key".into());
    s.template=Some(r#"{"say":"{{text}}","speaker":"{{voice}}","opts":{"rate":"{{speed}}","style":"{{emotion}}","lang":"{{language}}"}}"#.into());
    let params = Params {
        voice: Some("测试音色".into()),
        speed: Some(1.2),
        emotion: Some("happy".into()),
        ..Default::default()
    };
    let phrase = "你好，\n\"引号\"\\测试 {{voice}}";
    let answer = audio::silence();
    let draft = Change {
        secret: Some("draft token".into()),
        ..confirmed()
    };
    for id in ["binary", "base64"] {
        let content = if id == "base64" {
            s.audio_path = Some("data.audio".into());
            serde_json::to_vec(&json!({"data":{"audio":STANDARD.encode(&answer)}})).unwrap()
        } else {
            answer.clone()
        };
        let (reply, (headers, body)) = tokio::join!(
            tts.synthesize(id, &s, &params, phrase, Some(&draft), || true),
            respond(&server, &content)
        );
        assert_eq!(reply.unwrap(), answer);
        assert!(headers.starts_with("POST /gateway/api/v1/// HTTP/1.1"));
        assert!(headers.to_lowercase().contains("x-api-key: draft token"));
        assert!(headers.to_lowercase().contains("x-region: local"));
        assert_eq!(
            body,
            json!({"say":phrase,"speaker":"测试音色","opts":{"rate":1.2,"style":"happy"}})
        );
        assert!(s.credential.is_none());
    }
}

#[tokio::test]
async fn unauthorized_stale_and_cancelled_requests_never_contact_the_listener() {
    let (server, mut s) = listener().await;
    let tts = Tts::default();
    let p = Params::default();
    tts.cancel("preempted");
    assert!(tts
        .synthesize("preempted", &s, &p, "sample", None, || true)
        .await
        .is_err());
    assert!(tts
        .synthesize("late", &s, &p, "sample", None, || false)
        .await
        .is_err());
    assert!(tts
        .synthesize(
            "unconfirmed",
            &s,
            &p,
            "sample",
            Some(&Change::default()),
            || true
        )
        .await
        .is_err());
    assert!(tts
        .synthesize("long", &s, &p, &"a".repeat(201), Some(&confirmed()), || {
            true
        })
        .await
        .is_err());
    s.enabled = false;
    assert!(tts
        .synthesize("disabled", &s, &p, "sample", None, || true)
        .await
        .is_err());
    s.enabled = true;
    s.credential = Some(format!("session-{}", "a".repeat(32)));
    assert_eq!(
        tts.synthesize("missing", &s, &p, "sample", None, || true)
            .await
            .unwrap_err(),
        "ttsCredential"
    );
    tts.shutdown();
    assert!(tts
        .synthesize("exiting", &s, &p, "sample", None, || true)
        .await
        .is_err());
    assert!(timeout(Duration::from_millis(20), server.accept())
        .await
        .is_err());
}

#[tokio::test]
async fn rejects_redirects_http_errors_and_fake_audio_without_echoing_or_retrying() {
    let (server, s) = listener().await;
    let (target, _) = listener().await;
    let tts = Tts::default();
    let params = Params::default();
    let draft = Change {
        secret: Some("synthetic-private".into()),
        ..confirmed()
    };
    let body = r#"{"error":"synthetic-private synthetic-text"}"#;
    for (status, code) in [
        (307, "ttsRedirect"),
        (401, "ttsAuth"),
        (429, "ttsRateLimit"),
        (503, "ttsServer"),
        (413, "ttsTooLarge"),
        (200, "ttsAudio"),
    ] {
        let reply = format!("HTTP/1.1 {status} Test\r\nLocation: http://{}/other\r\nContent-Length: {}\r\n\r\n{body}", target.local_addr().unwrap(), body.len());
        let id = format!("status-{status}");
        let (result, ()) = tokio::join!(
            tts.synthesize(&id, &s, &params, "synthetic-text", Some(&draft), || true),
            async {
                let (mut socket, _, _) = incoming(&server).await;
                socket.write_all(reply.as_bytes()).await.unwrap();
            }
        );
        assert_eq!(result.unwrap_err(), code);
    }
    assert!(timeout(Duration::from_millis(20), target.accept())
        .await
        .is_err());
    assert!(timeout(Duration::from_millis(20), server.accept())
        .await
        .is_err());
}

#[tokio::test]
async fn enforces_declared_and_streamed_size_limits() {
    let (server, s) = listener().await;
    let tts = Tts::default();
    let params = Params::default();
    for id in ["declared", "streamed"] {
        let (result, ()) = tokio::join!(
            tts.synthesize(id, &s, &params, "sample", None, || true),
            async {
                let (mut socket, _, _) = incoming(&server).await;
                if id == "declared" {
                    let head = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                        audio::MAX_AUDIO + 1
                    );
                    socket.write_all(head.as_bytes()).await.unwrap();
                } else {
                    socket
                        .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
                        .await
                        .unwrap();
                    let mut block = b"10000\r\n".to_vec();
                    block.resize(block.len() + 65536, 0);
                    block.extend(b"\r\n");
                    for _ in 0..=audio::MAX_AUDIO / 65536 {
                        socket.write_all(&block).await.unwrap();
                    }
                }
            }
        );
        assert_eq!(result.unwrap_err(), audio::TOO_LARGE);
    }
}

#[tokio::test]
async fn cancelled_and_slow_partial_responses_release_the_slot_and_discard_late_data() {
    let (server, s) = listener().await;
    let tts = Tts::default();
    let params = Params::default();
    let answer = audio::silence();
    for id in ["user", "disabled", "slow", "quit"] {
        let (result, ()) = tokio::join!(
            tts.synthesize(id, &s, &params, "sample", None, || true),
            async {
                let (mut socket, _, _) = incoming(&server).await;
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 48\r\n\r\nRIFF")
                    .await
                    .unwrap();
                tokio::task::yield_now().await;
                tts.cancel("different-id");
                tts.cancel_service("different-service");
                assert_eq!(
                    tts.synthesize("other", &s, &params, "sample", None, || true)
                        .await
                        .unwrap_err(),
                    "ttsBusy"
                );
                match id {
                    "user" => tts.cancel(id),
                    "disabled" => tts.cancel_service(&s.service_id),
                    "slow" => {
                        tokio::time::pause();
                        tokio::time::advance(Duration::from_secs(46)).await;
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                    _ => tts.shutdown(),
                }
                let _ = socket.write_all(&answer[4..]).await;
            }
        );
        if id == "slow" {
            tokio::time::resume();
            assert_eq!(result.unwrap_err(), "ttsTimeout");
        } else {
            assert_eq!(result.unwrap_err(), "ttsCancelled");
        }
        if id != "quit" {
            tts.cancel(id);
            let next = format!("after-{id}");
            let (result, _) = tokio::join!(
                tts.synthesize(&next, &s, &params, "sample", None, || true),
                respond(&server, &answer)
            );
            assert_eq!(result.unwrap(), answer);
        }
    }
}
