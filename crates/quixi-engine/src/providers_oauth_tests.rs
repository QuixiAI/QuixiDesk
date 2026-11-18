use super::*;
use std::io::{BufRead, Write};

#[test]
fn xai_device_flow_prefers_prefilled_link_and_scopes_cancellation() {
    let root = std::env::temp_dir().join(format!("quixi-oauth-device-{}", Uuid::new_v4()));
    let manager = ProviderManager::new(&root);
    let endpoint = url::Url::parse("https://auth.example.test/token").unwrap();
    let mut device = json!({
        "verification_uri": "https://auth.example.test/device",
        "verification_uri_complete": "https://auth.example.test/device?code=SECRET_CODE",
        "user_code": "SECRET_CODE",
        "device_code": "SECRET_DEVICE",
        "interval": 3,
        "expires_in": 120,
    });
    let respond = |device, generation| {
        manager.accept_xai_device(device, endpoint.clone(), generation, oauth_now_ms(), false)
    };
    let first = manager.begin_xai_oauth();
    let prefilled = respond(device.clone(), first);
    assert_eq!(
        prefilled["verificationUrl"],
        device["verification_uri_complete"]
    );
    assert!(prefilled["userCode"].is_null());
    assert_eq!(prefilled["pollIntervalMs"], 3000);
    assert_eq!(prefilled["expiresInMs"], 120000);

    device
        .as_object_mut()
        .unwrap()
        .remove("verification_uri_complete");
    let fallback = respond(device.clone(), manager.begin_xai_oauth());
    assert_eq!(respond(device.clone(), first)["ok"], false);
    assert_eq!(fallback["verificationUrl"], device["verification_uri"]);
    assert_eq!(fallback["userCode"], "SECRET_CODE");
    let poll = |state: &Value, cancel| {
        manager
            .complete_or_poll_oauth(&json!({"providerId": "xai", "state": state, "cancel": cancel}))
    };
    poll(&prefilled["state"], true);
    assert_eq!(
        manager.pending_oauth.read()["xai"].state,
        fallback["state"].as_str().unwrap()
    );
    assert_eq!(poll(&fallback["state"], true)["status"], "cancelled");
    assert!(!manager.pending_oauth.read().contains_key("xai"));

    let expired = respond(device.clone(), manager.begin_xai_oauth());
    manager
        .pending_oauth
        .write()
        .get_mut("xai")
        .unwrap()
        .expires_at_ms = 0;
    assert_eq!(poll(&expired["state"], false)["status"], "expired");
    assert!(!manager.pending_oauth.read().contains_key("xai"));
    device["verification_uri"] = json!("http://auth.example.test/device");
    assert_eq!(respond(device, manager.begin_xai_oauth())["ok"], false);
    assert!(!manager.pending_oauth.read().contains_key("xai"));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn xai_poll_distinguishes_waiting_from_retry_and_terminal_failures() {
    for (http, body, expected) in [
        (
            400,
            Some(json!({"error":"authorization_pending"})),
            "pending",
        ),
        (400, Some(json!({"error":"slow_down"})), "slow_down"),
        (429, None, "slow_down"),
        (503, None, "retry"),
        (400, Some(json!({"error":"expired_token"})), "expired"),
        (403, Some(json!({"error":"access_denied"})), "denied"),
        (400, Some(json!({"error":"invalid_client"})), "failed"),
        (200, Some(json!({"access_token":" "})), "failed"),
    ] {
        let response = Some((reqwest::StatusCode::from_u16(http).unwrap(), body));
        assert_eq!(
            XaiPoll::parse(response).reply().unwrap()["status"],
            expected
        );
    }
    assert_eq!(XaiPoll::parse(None).reply().unwrap()["status"], "retry");
}

#[test]
fn xai_cannot_report_authorized_if_credential_save_fails() {
    let root = std::env::temp_dir().join(format!("quixi-oauth-write-{}", Uuid::new_v4()));
    let manager = ProviderManager::new(&root);
    if root.exists() {
        fs::remove_dir_all(&root).unwrap();
    }
    fs::write(&root, "not a directory").unwrap();
    let result = manager.save_xai_oauth(42, "SECRET_ACCESS".into(), String::new(), 60_000);
    assert_eq!(result["status"], "failed");
    let state = manager.state.read();
    assert!(
        !state
            .providers
            .iter()
            .find(|p| p.id == "xai")
            .unwrap()
            .configured
    );
    fs::remove_file(root).unwrap();
}

#[test]
fn oauth_diagnostics_classify_responses_without_recording_secrets() {
    let root = std::env::temp_dir().join(format!("quixi-oauth-diag-{}", Uuid::new_v4()));
    let manager = ProviderManager::new(&root);
    let cases = [
        (
            400,
            r#"{"error":"authorization_pending","error_description":"SECRET_DESCRIPTION"}"#,
            "http_error",
            Some("authorization_pending"),
        ),
        (
            403,
            r#"{"error":"access_denied","access_token":"SECRET_TOKEN"}"#,
            "http_error",
            Some("access_denied"),
        ),
        (
            400,
            r#"{"error":"expired_token"}"#,
            "http_error",
            Some("expired_token"),
        ),
        (
            400,
            r#"{"error":"SECRET_UNKNOWN_ERROR"}"#,
            "http_error",
            Some("unrecognized"),
        ),
        (200, "SECRET_INVALID_JSON", "invalid_json", None),
        (
            200,
            r#"{"access_token":"SECRET_ACCESS","refresh_token":"SECRET_REFRESH"}"#,
            "response_received",
            None,
        ),
    ];
    for (status, body, outcome, code) in cases {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/SECRET_URL", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                    break;
                }
            }
            write!(stream, "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap();
        let result =
            manager.oauth_json(42, "token_poll", client.get(url).bearer_auth("SECRET_AUTH"));
        server.join().unwrap();
        let (actual_status, json) = result.unwrap();
        assert_eq!(actual_status.as_u16(), status);
        assert_eq!(json.is_some(), outcome != "invalid_json");
        let text = fs::read_to_string(root.join("logs/provider-diagnostics.jsonl")).unwrap();
        assert!(
            !text.contains("SECRET"),
            "diagnostic leaked request/response content"
        );
        let row: Value = serde_json::from_str(text.lines().last().unwrap()).unwrap();
        assert_eq!(row["attempt"], 42);
        assert_eq!(row["details"]["outcome"], outcome);
        assert_eq!(row["details"]["httpStatus"], status);
        assert_eq!(row["details"]["oauthError"], json!(code));
    }
    // A refused connection must leave a useful category, not a URL-bearing error.
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/SECRET_URL", listener.local_addr().unwrap());
    drop(listener);
    let client = reqwest::blocking::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(2))
        .build()
        .unwrap();
    assert!(manager
        .oauth_json(42, "token_poll", client.get(url))
        .is_none());
    let text = fs::read_to_string(root.join("logs/provider-diagnostics.jsonl")).unwrap();
    let row: Value = serde_json::from_str(text.lines().last().unwrap()).unwrap();
    assert_eq!(row["details"]["outcome"], "connect");
    manager.oauth_diagnostic(
        "SECRET_PROVIDER",
        0,
        "poll",
        json!({"sessionPresent": false}),
    );
    let result = manager.complete_or_poll_oauth(&json!({"providerId":"xai"}));
    assert_eq!(result["status"], "expired");
    let text = fs::read_to_string(root.join("logs/provider-diagnostics.jsonl")).unwrap();
    assert!(!text.contains("SECRET"));
    assert!(text.contains("\"sessionPresent\":false"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(root.join("logs/provider-diagnostics.jsonl"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn oauth_authorization_logs_verified_persistence_not_api_validation() {
    let root = std::env::temp_dir().join(format!("quixi-oauth-save-{}", Uuid::new_v4()));
    let manager = ProviderManager::new(&root);
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/token", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .unwrap();
        let mut reader = std::io::BufReader::new(stream.try_clone().unwrap());
        let mut length = 0;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                break;
            }
            if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                length = value.trim().parse::<usize>().unwrap();
            }
        }
        let mut body = vec![0; length];
        std::io::Read::read_exact(&mut reader, &mut body).unwrap();
        let body = r#"{"access_token":"SECRET_ACCESS","refresh_token":"SECRET_REFRESH"}"#;
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
    });
    manager.pending_oauth.write().insert(
        "xai".into(),
        PendingOAuthSession {
            provider_id: "xai".into(),
            pkce_verifier: "SECRET_PKCE".into(),
            pkce_challenge: String::new(),
            state: "SECRET_STATE".into(),
            authorize_url: String::new(),
            verification_url: String::new(),
            user_code: "SECRET_USER_CODE".into(),
            device_id: "SECRET_DEVICE_CODE".into(),
            token_endpoint: url,
            created_at_ms: 42,
            expires_at_ms: oauth_now_ms() + 60_000,
        },
    );
    assert_eq!(
        manager.complete_or_poll_oauth(&json!({"providerId":"xai", "state":"SECRET_STATE"}))
            ["status"],
        "authorized"
    );
    server.join().unwrap();
    let text = fs::read_to_string(root.join("logs/provider-diagnostics.jsonl")).unwrap();
    assert!(!text.contains("SECRET"));
    let rows: Vec<Value> = text
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect();
    let saved = rows
        .iter()
        .find(|r| r["stage"] == "credential_persistence")
        .unwrap();
    assert_eq!(saved["details"]["outcome"], "saved");
    assert_eq!(saved["details"]["readBackVerified"], true);
    let authorized = rows.iter().find(|r| r["stage"] == "authorized").unwrap();
    assert_eq!(authorized["details"]["apiAuthenticationVerified"], false);
    let state = manager.state.read();
    assert_eq!(
        state
            .providers
            .iter()
            .find(|p| p.id == "xai")
            .unwrap()
            .last_tested_ok,
        None
    );
    assert!(!manager.pending_oauth.read().contains_key("xai"));
    fs::remove_dir_all(root).unwrap();
}
