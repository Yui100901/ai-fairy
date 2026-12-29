//! Network failures never include the URL, request text, headers or response.
use super::{
    audio,
    model::{Params, Service},
    request,
};
use std::time::Duration;

fn failure(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        "ttsTimeout"
    } else {
        "ttsNetwork"
    }
}

fn status(code: u16) -> Result<(), &'static str> {
    Err(match code {
        200 => return Ok(()),
        300..=399 => "ttsRedirect",
        401 | 403 => "ttsAuth",
        408 | 504 => "ttsTimeout",
        413 => audio::TOO_LARGE,
        429 => "ttsRateLimit",
        500..=599 => "ttsServer",
        _ => "ttsInvalid",
    })
}

pub(super) async fn post(
    service: &Service,
    params: &Params,
    text: &str,
    secret: Option<&str>,
) -> Result<Vec<u8>, &'static str> {
    let url = request::endpoint(service).map_err(|_| "ttsInvalid")?;
    let headers = request::headers(service, secret).map_err(|_| "ttsCredential")?;
    let data = request::body(service, params, text).map_err(|_| "ttsInvalid")?;
    let body = serde_json::to_vec(&data).map_err(|_| "ttsInvalid")?;
    if body.len() > 128 * 1024 {
        return Err(audio::TOO_LARGE);
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .no_proxy()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(failure)?;
    let mut response = client
        .post(url)
        .headers(headers)
        .body(body)
        .send()
        .await
        .map_err(failure)?;
    status(response.status().as_u16())?;
    let path = service.audio_path.as_deref();
    let limit = if path.is_some() {
        audio::MAX_JSON
    } else {
        audio::MAX_AUDIO
    };
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err(audio::TOO_LARGE);
    }
    let mut raw = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(failure)? {
        if chunk.len() > limit - raw.len() {
            return Err(audio::TOO_LARGE);
        }
        raw.extend_from_slice(&chunk);
    }
    audio::decode(raw, service.format.as_deref().ok_or("ttsInvalid")?, path)
}
