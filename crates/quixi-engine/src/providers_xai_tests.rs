//! xAI wire contract verified against the installed Grok CLI via a loopback capture.
//! Chat Completions images use image_url.url with a MIME-qualified base64 data URL.
use super::*;
use std::io::{BufRead, Read, Write};

const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAb0lEQVR4nO3PAQkAAAyEwO9feoshgnABdLep8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3I8QUNyPEFDcjxBQ3IPanc8OLDQitxAAAAAElFTkSuQmCC";

#[test]
fn xai_images_reach_chat_completions_for_api_key_and_oauth() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let (tx, rx) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        for _ in 0..2 {
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(e)
                        if e.kind() == std::io::ErrorKind::WouldBlock
                            && std::time::Instant::now() < deadline =>
                    {
                        std::thread::sleep(std::time::Duration::from_millis(10));
                    }
                    Err(e) => panic!("xAI fixture did not receive request: {e}"),
                }
            };
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
            let mut first = String::new();
            reader.read_line(&mut first).unwrap();
            let mut length = 0;
            let mut authorization = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse().unwrap();
                }
                if line.to_ascii_lowercase().starts_with("authorization:") {
                    authorization = line.trim().to_string();
                }
            }
            let mut bytes = vec![0; length];
            reader.read_exact(&mut bytes).unwrap();
            tx.send((
                first,
                authorization,
                serde_json::from_slice::<Value>(&bytes).unwrap(),
            ))
            .unwrap();
            let body = "data: {\"choices\":[{\"delta\":{\"content\":\"Red square\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
        }
    });
    let root = std::env::temp_dir().join(format!("quixi-xai-wire-{}", Uuid::new_v4()));
    let manager = ProviderManager::new(&root);
    let data_url = format!("data:image/png;base64,{PNG}");
    let history = crate::turns::provider_history(&[json!({
        "type":"user", "message":{"content":[
            {"type":"text","text":"Describe this"},
            {"type":"image_url","image_url":{"url":data_url},"attachment":{"name":"red.png","mimeType":"image/png"}}
        ]}
    })]);
    for mode in ["api_key", "oauth"] {
        {
            let mut state = manager.state.write();
            let entry = state.providers.iter_mut().find(|p| p.id == "xai").unwrap();
            entry.configured = true;
            entry.base_url = url.clone();
            entry.auth_mode = mode.into();
            entry.api_key_raw = "fixture-api-key".into();
            entry.oauth_access_token = "fixture-oauth-token".into();
        }
        let turn = manager
            .complete_turn_with_tools_for_provider_and_effort(
                &history,
                &json!([]),
                Some("grok-4"),
                Some("xai"),
                None,
                |_| {},
            )
            .expect("Grok images must not enter the text-only fallback");
        assert_eq!(turn.stream_error, None);
        assert_eq!(turn.text, "Red square");
        let (path, auth, request) = rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
        assert!(path.starts_with("POST /v1/chat/completions "), "{path}");
        assert!(auth.ends_with(if mode == "oauth" {
            "Bearer fixture-oauth-token"
        } else {
            "Bearer fixture-api-key"
        }));
        assert_eq!(request["model"], "grok-4");
        assert_eq!(
            request["messages"],
            json!([{"role":"user","content":[
                {"type":"text","text":"Describe this"},
                {"type":"image_url","image_url":{"url":data_url}}
            ]}])
        );
    }
    server.join().unwrap();
    drop(manager);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn xai_missing_credentials_report_authentication_not_attachment_support() {
    let root = std::env::temp_dir().join(format!("quixi-xai-auth-{}", Uuid::new_v4()));
    let manager = ProviderManager::new(&root);
    for credential in ["", "oauth_xai_placeholder"] {
        {
            let mut state = manager.state.write();
            let entry = state.providers.iter_mut().find(|p| p.id == "xai").unwrap();
            entry.configured = true;
            entry.auth_mode = "oauth".into();
            entry.oauth_access_token = credential.into();
        }
        let turn = manager.complete_turn_with_tools_for_provider_and_effort(
            &[json!({"role":"user","content":[{"type":"image_url","image_url":{"url":format!("data:image/png;base64,{PNG}")}}]})],
            &json!([]), Some("grok-4"), Some("xai"), None, |_| {},
        ).expect("authentication failures must not enter the text-only fallback");
        assert!(turn.stream_error.unwrap().contains("Grok authentication"));
        assert!(turn.text.is_empty());
    }
    drop(manager);
    std::fs::remove_dir_all(root).unwrap();
}
