//! Only explicit service configuration selects the endpoint and headers.
//! Message and voice values are substituted into JSON once, as typed data.
use super::{
    audio,
    model::{Kind, Params, Service},
    vault,
};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE},
    Url,
};
use serde_json::{json, Value};

pub(super) fn endpoint(service: &Service) -> Result<Url, &'static str> {
    const INVALID: &str = "请填写固定 HTTP(S) 地址，不含凭据、查询或片段。";
    let raw = service.url.as_deref().ok_or(INVALID)?;
    let (_, rest) = raw.split_once("://").ok_or(INVALID)?;
    let host = rest.split('/').next().ok_or(INVALID)?;
    if host.is_empty()
        || host.contains('@')
        || raw.chars().count() > 2048
        || raw.contains(['?', '#', '{', '}', '\\'])
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(INVALID);
    }
    let url = Url::parse(raw).map_err(|_| INVALID)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port() == Some(0)
    {
        return Err(INVALID);
    }
    match service.kind {
        Kind::Openai => {
            if url
                .path()
                .trim_end_matches('/')
                .to_ascii_lowercase()
                .ends_with("/audio/speech")
            {
                return Err("请只填 API 前缀，移除末尾的 /audio/speech。");
            }
            Url::parse(&format!(
                "{}/audio/speech",
                url.as_str().trim_end_matches('/')
            ))
            .map_err(|_| INVALID)
        }
        Kind::Http => Ok(url),
        Kind::System => Err(INVALID),
    }
}

fn header_name(name: &str, secret: bool) -> Result<HeaderName, &'static str> {
    const INVALID: &str = "请求头不合法或已由客户端管理。";
    let key = HeaderName::from_bytes(name.as_bytes()).map_err(|_| INVALID)?;
    let lower = key.as_str();
    if name.len() > 128
        || matches!(
            lower,
            "host"
                | "connection"
                | "transfer-encoding"
                | "upgrade"
                | "content-length"
                | "content-type"
                | "content-encoding"
                | "accept-encoding"
                | "expect"
                | "te"
                | "trailer"
                | "keep-alive"
                | "cookie"
                | "set-cookie"
                | "origin"
                | "referer"
                | "forwarded"
                | "x-http-method-override"
                | "x-original-url"
                | "x-rewrite-url"
        )
        || lower.starts_with("proxy-")
        || lower.starts_with("x-forwarded-")
        || lower.starts_with("sec-")
    {
        return Err(INVALID);
    }
    if !secret
        && [
            "auth",
            "token",
            "key",
            "secret",
            "pass",
            "credential",
            "signature",
            "cookie",
        ]
        .iter()
        .any(|s| lower.contains(s))
    {
        return Err("请将敏感请求头移至独立的密钥设置。");
    }
    Ok(key)
}

pub(super) fn headers(service: &Service, secret: Option<&str>) -> Result<HeaderMap, &'static str> {
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    if let Some(custom) = &service.headers {
        if custom.len() > 16 {
            return Err("普通请求头最多 16 个。");
        }
        for (name, value) in custom {
            let name = header_name(name, false)?;
            if headers.contains_key(&name)
                || value.len() > 1024
                || value.contains("{{")
                || value.contains("}}")
                || !value.bytes().all(|b| (32..=126).contains(&b))
            {
                return Err("普通请求头重复、含占位符或值无效。");
            }
            headers.insert(
                name,
                HeaderValue::from_str(value).map_err(|_| "请求头值无效。")?,
            );
        }
    }
    let key = match service.kind {
        Kind::Openai => Some(AUTHORIZATION),
        _ => service
            .secret_header
            .as_deref()
            .map(|name| header_name(name, true))
            .transpose()?,
    };
    if key.as_ref().is_some_and(|k| headers.contains_key(k)) {
        return Err("密钥请求头与普通请求头重复。");
    }
    if let Some(value) = secret {
        if !vault::valid_secret(service, value) {
            return Err("ttsCredential");
        }
        let mut auth = if service.kind == Kind::Openai {
            HeaderValue::from_str(&format!("Bearer {value}"))
        } else {
            HeaderValue::from_str(value)
        }
        .map_err(|_| "ttsCredential")?;
        auth.set_sensitive(true);
        headers.insert(key.ok_or("ttsCredential")?, auth);
    }
    Ok(headers)
}

struct Template<'a> {
    params: &'a Params,
    model: Option<&'a str>,
    text: &'a str,
    has_text: bool,
}

impl Template<'_> {
    fn replace(&mut self, value: Value) -> Result<Option<Value>, &'static str> {
        let p = self.params;
        let value = match value {
            Value::Object(map) => {
                let mut result = serde_json::Map::new();
                for (key, value) in map {
                    if key.contains("{{") || key.contains("}}") {
                        return Err("模板字段名不能使用占位符。");
                    }
                    if let Some(v) = self.replace(value)? {
                        result.insert(key, v);
                    }
                }
                Value::Object(result)
            }
            Value::Array(items) => {
                let mut output = Vec::new();
                for item in items {
                    if let Some(v) = self.replace(item)? {
                        output.push(v);
                    }
                }
                Value::Array(output)
            }
            Value::String(s) if s.contains("{{") || s.contains("}}") => {
                let value = match s.as_str() {
                    "{{text}}" => {
                        self.has_text = true;
                        json!(self.text)
                    }
                    "{{model}}" => json!(self.model),
                    "{{voice}}" => json!(p.voice),
                    "{{language}}" => json!(p.language),
                    "{{emotion}}" => json!(p.emotion),
                    "{{instructions}}" => json!(p.instructions),
                    "{{pitch}}" => json!(p.pitch),
                    "{{speed}}" => json!(p.speed),
                    "{{volume}}" => json!(p.volume),
                    _ => return Err("模板须使用完整、已知的占位符。"),
                };
                if value.is_null() || value == "" {
                    return Ok(None);
                }
                value
            }
            other => other,
        };
        Ok(Some(value))
    }
}

pub(super) fn body(service: &Service, params: &Params, text: &str) -> Result<Value, &'static str> {
    match service.kind {
        Kind::Openai => {
            let voice = params
                .voice
                .as_deref()
                .filter(|s| !s.is_empty())
                .or(service.defaults.voice.as_deref());
            let mut data = json!({"model":service.model, "input":text, "voice":voice, "response_format":service.format});
            if service.speed == Some(true) {
                data["speed"] = json!(params.speed.unwrap_or(1.0));
            }
            if service.instructions == Some(true) {
                let instructions = [params.emotion.as_deref(), params.instructions.as_deref()]
                    .into_iter()
                    .flatten()
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join("，");
                if !instructions.is_empty() {
                    data["instructions"] = instructions.into();
                }
            }
            Ok(data)
        }
        Kind::Http => {
            let template = service.template.as_deref().ok_or("请填写请求模板。")?;
            if template.chars().count() > 8192 {
                return Err("模板最多 8192 个字符。");
            }
            let json: Value =
                serde_json::from_str(template).map_err(|_| "请求模板必须是有效 JSON。")?;
            if !json.is_object() {
                return Err("模板顶层须为 JSON 对象。");
            }
            let mut render = Template {
                params,
                text,
                model: service.model.as_deref(),
                has_text: false,
            };
            let result = render.replace(json)?.ok_or("模板无效。")?;
            if !render.has_text {
                return Err("模板需要 {{text}} 作为完整字段值。");
            }
            Ok(result)
        }
        Kind::System => Err("系统服务不支持远程请求。"),
    }
}

pub fn validate(service: &Service) -> Result<(), String> {
    if service.kind == Kind::System {
        return Ok(());
    }
    endpoint(service)?;
    if service
        .credential
        .as_deref()
        .is_some_and(|key| !vault::valid_ref(key))
    {
        return Err("密钥引用无效，请重新输入。".into());
    }
    if !matches!(service.format.as_deref(), Some("wav" | "mp3")) {
        return Err("请选择 WAV 或 MP3 音频。".into());
    }
    if service.model.as_deref().is_some_and(|s| {
        s.chars().count() > 256 || s.trim() != s || s.chars().any(char::is_control)
    }) {
        return Err("模型 ID 最多 256 个可见字符，首尾不留空白。".into());
    }
    if service.kind == Kind::Openai {
        if service.model.as_deref().is_none_or(str::is_empty)
            || service
                .defaults
                .voice
                .as_deref()
                .is_none_or(|v| v.trim().is_empty())
        {
            return Err("请填写模型和默认音色 ID。".into());
        }
        if service.headers.is_some()
            || service.secret_header.is_some()
            || service.template.is_some()
            || service.audio_path.is_some()
        {
            return Err("OpenAI 兼容服务使用固定请求格式。".into());
        }
    } else {
        if service
            .audio_path
            .as_deref()
            .is_some_and(|p| !audio::valid_path(p))
        {
            return Err("请填写有效的音频字段路径，如 data.audio。".into());
        }
        let min = service.min_speed.unwrap_or(0.25);
        let max = service.max_speed.unwrap_or(4.);
        if !(0.1..=10.).contains(&min) || !(min..=10.).contains(&max) {
            return Err("请检查语速范围，最小值与最大值应位于 0.1 至 10。".into());
        }
    }
    headers(service, None)?;
    body(service, &service.defaults, "示例")?;
    Ok(())
}

pub fn same_target(a: &Service, b: &Service) -> bool {
    a.service_id == b.service_id
        && a.kind == b.kind
        && a.url == b.url
        && a.secret_header == b.secret_header
}
