//! Single non-conversational round. Reuse the direct transport and decoder,
//! never Sessions or Direct::messages (no persona, memory, history or tools).
use super::{Context, Direct, Service};
use ai_fairy::session::{Driver, Event, Fault};
use serde_json::json;

pub(crate) async fn annotate(
    service: Service,
    secret: Option<String>,
    instruction: String,
    images: Vec<String>,
) -> Result<String, Fault> {
    if !service.enabled || !service.vision || !(1..=4).contains(&images.len()) {
        return Err(Fault::Restricted);
    }
    let mut driver = Direct::new(service, secret, Context::default());
    let mut content = vec![json!({"type":"text","text":instruction})];
    for png in images {
        content.push(json!({
            "type":"image_url",
            "image_url":{"url":(["data:image/png",";base64,",&png].concat())}
        }));
    }
    driver
        .submit_messages(vec![json!({"role":"user","content":content})])
        .await?;
    let mut raw = String::new();
    loop {
        match driver.next().await? {
            Event::Text(delta) if raw.len() + delta.len() <= 64 * 1024 => raw.push_str(&delta),
            Event::Done => return Ok(raw),
            _ => return Err(Fault::Protocol),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapters::chat::tests::{local, reply};

    #[tokio::test]
    async fn only_selected_images_and_instructions_use_the_bound_endpoint() {
        let (server, mut service) = local().await;
        let png = vec!["one".to_owned(), "two".to_owned()];
        assert_eq!(
            annotate(service.clone(), None, "固定指令".into(), png.clone()).await,
            Err(Fault::Restricted)
        );
        service.vision = true;
        let body = json!({"choices":[{"message":{"content":"合法回包"}}]}).to_string();
        let (result, (headers, request)) = tokio::join!(
            annotate(service, None, "固定指令".into(), png),
            reply(&server, 200, "application/json", &body)
        );
        assert_eq!(result.unwrap(), "合法回包");
        assert!(headers.starts_with("POST /api/v1/chat/completions "));
        assert_eq!(
            request,
            json!({
                "model":"local-model","stream":true,"max_tokens":300,"temperature":0.5,
                "messages":[{"role":"user","content":[
                    {"type":"text","text":"固定指令"},
                    {"type":"image_url","image_url":{"url":(["data:image/png", ";base64,", "one"].concat())}},
                    {"type":"image_url","image_url":{"url":(["data:image/png", ";base64,", "two"].concat())}}
                ]}]
            })
        );
    }
}
