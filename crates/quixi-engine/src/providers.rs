use std::io::BufRead;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const OPENAI_CODEX_CLIENT_ID: &str = "app_EMoamEEZ73f0CkXaXp7hrann";
const OPENAI_CODEX_TOKEN_URL: &str = "https://auth.openai.com/oauth/token";
const OPENAI_CODEX_DEVICE_USERCODE_URL: &str =
    "https://auth.openai.com/api/accounts/deviceauth/usercode";
const OPENAI_CODEX_DEVICE_TOKEN_URL: &str = "https://auth.openai.com/api/accounts/deviceauth/token";
const OPENAI_CODEX_DEVICE_VERIFICATION_URL: &str = "https://auth.openai.com/codex/device";
const OPENAI_CODEX_DEVICE_REDIRECT_URI: &str = "https://auth.openai.com/deviceauth/callback";

const XAI_OAUTH_CLIENT_ID: &str = "b1a00492-073a-47ea-816f-4c329264a828";
const XAI_OAUTH_SCOPE: &str =
    "openid profile email offline_access grok-cli:access api:access";
const XAI_OAUTH_DISCOVERY_URL: &str = "https://auth.x.ai/.well-known/openid-configuration";
const XAI_DEVICE_GRANT_TYPE: &str = "urn:ietf:params:oauth:grant-type:device_code";

/// One incremental chunk of a streaming completion.
///
/// Reasoning-capable providers (DeepSeek `deepseek-flash`, Anthropic extended thinking, …)
/// stream a private chain of thought *before* the visible answer. Dropping those chunks
/// makes the UI look frozen while the model thinks, so they are surfaced separately and
/// rendered as a "Thinking" block instead of being merged into the answer text.
#[derive(Debug, Clone)]
pub enum StreamChunk {
    Text(String),
    Thinking(String),
    /// Emitted in real time via `aisdk`'s `ToolCallStart` / `ToolCallDelta` stream events
    /// while the model is generating a tool call (before `finish_reason = tool_calls`),
    /// so the UI immediately displays what action is being prepared!
    ToolCallPreparing {
        id: String,
        name: String,
        arguments_preview: String,
        total_bytes: usize,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderModelInfo {
    pub id: String,
    pub label: String,
    pub context_window: u32,
    pub supports_thinking: bool,
    pub supports_vision: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderEntry {
    pub id: String,
    pub name: String,
    pub subtitle: String,
    pub badge: String,
    pub category: String, // "priority" | "cloud" | "local"
    pub priority_rank: usize,
    pub supports_oauth: bool,
    pub oauth_label: Option<String>,
    pub auth_mode: String, // "api_key" | "oauth" | "custom" | "local"
    pub api_format: String, // "openai" | "anthropic"
    pub base_url: String,
    pub api_key_masked: String,
    #[serde(skip_serializing)]
    pub api_key_raw: String,
    #[serde(skip_serializing)]
    pub oauth_access_token: String,
    #[serde(skip_serializing)]
    pub oauth_refresh_token: String,
    pub oauth_account_label: Option<String>,
    pub oauth_expires_ms: Option<u64>,
    pub key_placeholder: String,
    pub env_var: String,
    pub docs_url: String,
    pub configured: bool,
    pub selected_model: String,
    pub models: Vec<ProviderModelInfo>,
    pub custom_models: Vec<String>,
    pub context_window: u32,
    pub last_tested_ok: Option<bool>,
    pub last_latency_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvidersStateFile {
    pub onboarding_completed: bool,
    pub active_provider: String,
    pub active_model: String,
    pub subagent_provider: String,
    pub subagent_model: String,
    #[serde(default)]
    pub subagent_model_user_selected: bool,
    pub providers: Vec<ProviderEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOAuthSession {
    pub state: String,
    pub user_code: String,
    pub device_id: String,
    pub token_endpoint: String,
    pub created_at_ms: u64,
    #[serde(default)]
    pub expires_at_ms: u64,
}

fn oauth_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn nonempty_field<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty())
}

fn oauth_seconds_ms(body: &Value, key: &str, default: u64) -> u64 {
    body.get(key)
        .and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok()))
        .filter(|n| *n > 0)
        .unwrap_or(default)
        .saturating_mul(1000)
}

fn xai_https_field(body: &Value, key: &str) -> Option<url::Url> {
    let url = url::Url::parse(body.get(key)?.as_str()?).ok()?;
    (url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

struct XaiDeviceAuthorization {
    verification_url: String,
    prefilled: bool,
    user_code: String,
    device_code: String,
    interval_ms: u64,
    expires_ms: u64,
}

impl XaiDeviceAuthorization {
    fn parse(body: &Value) -> Option<Self> {
        let complete = xai_https_field(body, "verification_uri_complete");
        let prefilled = complete.is_some();
        let verification_url = complete.or_else(|| xai_https_field(body, "verification_uri"))?;
        let nonempty = |key| {
            body.get(key)
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
        };
        let user_code = if prefilled {
            ""
        } else {
            nonempty("user_code")?
        };
        Some(Self {
            verification_url: verification_url.into(),
            prefilled,
            user_code: user_code.into(),
            device_code: nonempty("device_code")?.into(),
            interval_ms: oauth_seconds_ms(body, "interval", 5),
            expires_ms: oauth_seconds_ms(body, "expires_in", 900),
        })
    }
}

enum DevicePoll {
    Pending,
    SlowDown,
    Retry,
    Expired,
    Denied,
    Failed,
    Authorized {
        access: String,
        refresh: String,
        expires_ms: u64,
    },
}

impl DevicePoll {
    fn parse(response: Option<(reqwest::StatusCode, Option<Value>)>) -> Self {
        let Some((status, body)) = response else {
            return Self::Retry;
        };
        if status.as_u16() == 429 {
            return Self::SlowDown;
        }
        if status.is_server_error() || status.as_u16() == 408 {
            return Self::Retry;
        }
        let Some(body) = body else {
            return Self::Failed;
        };
        match body.get("error") {
            Some(error) => match error.as_str() {
                Some("authorization_pending") => Self::Pending,
                Some("slow_down") => Self::SlowDown,
                Some("expired_token") => Self::Expired,
                Some("access_denied") => Self::Denied,
                Some("server_error" | "temporarily_unavailable") => Self::Retry,
                _ => Self::Failed,
            },
            None if status.is_success() => {
                match body
                    .get("access_token")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                {
                    Some(token) => Self::Authorized {
                        access: token.into(),
                        refresh: body["refresh_token"].as_str().unwrap_or_default().into(),
                        expires_ms: oauth_seconds_ms(&body, "expires_in", 3600),
                    },
                    None => Self::Failed,
                }
            }
            None => Self::Failed,
        }
    }

    fn reply(&self, label: &str) -> Option<Value> {
        Some(match self {
            Self::Pending => json!({"status": "pending"}),
            Self::SlowDown => json!({"status": "slow_down"}),
            Self::Retry => json!({"status": "retry"}),
            Self::Expired => {
                json!({"status": "expired", "error": format!("{label} sign-in expired. Try again.")})
            }
            Self::Denied => {
                json!({"status": "denied", "error": format!("{label} sign-in was declined.")})
            }
            Self::Failed => {
                json!({"status": "failed", "error": format!("Could not complete {label} sign-in. Try again.")})
            }
            Self::Authorized { .. } => return None,
        })
    }
}

pub struct ProviderManager {
    pub config_path: PathBuf,
    credential_error: RwLock<Option<String>>,
    credential_load_failed: bool,
    persist_lock: parking_lot::Mutex<()>,
    pub state: RwLock<ProvidersStateFile>,
    pub pending_oauth: RwLock<HashMap<String, PendingOAuthSession>>,
    device_oauth_generations: parking_lot::Mutex<HashMap<String, u64>>,
}

impl ProviderManager {
    pub fn new(data_dir: &PathBuf) -> Self {
        let config_path = data_dir.join("providers.json");
        #[cfg(test)]
        assert!(
            !data_dir.starts_with(quixi_proto::paths::home_dir().join(".quixi")),
            "Tests must use an isolated provider data directory"
        );
        let default_catalog = Self::default_catalog();

        let mut credential_error = None;
        let loaded = if config_path.exists() {
            fs::read_to_string(&config_path).map_err(|e|e.to_string())
                .and_then(|s|serde_json::from_str::<Value>(&s).map_err(|e|e.to_string()))
                .map_err(|e|{credential_error=Some(format!("Provider configuration could not be loaded; existing file preserved: {e}"));}).ok()
                .and_then(|val| match crate::credentials::open(&config_path,val) {
                    Ok(val)=>Self::merge_saved_state(default_catalog.clone(), &val),
                    Err(error)=>{credential_error=Some(error);None}
                })
        } else {
            None
        };

        let state = loaded.unwrap_or(default_catalog);
        let mgr = Self {
            credential_load_failed: credential_error.is_some(),
            credential_error: RwLock::new(credential_error),
            persist_lock: parking_lot::Mutex::new(()),
            config_path,
            state: RwLock::new(state),
            pending_oauth: RwLock::new(HashMap::new()),
            device_oauth_generations: parking_lot::Mutex::new(HashMap::new()),
        };
        mgr.persist();
        mgr
    }

    fn model(
        id: &str,
        label: &str,
        context_window: u32,
        supports_thinking: bool,
        supports_vision: bool,
    ) -> ProviderModelInfo {
        ProviderModelInfo {
            id: id.to_string(),
            label: label.to_string(),
            context_window,
            supports_thinking,
            supports_vision,
        }
    }

    /// Builds the provider catalog in the exact user-requested priority order:
    /// 1. OpenRouter
    /// 2. Custom Endpoint
    /// 3. OpenAI (OAuth + API Key)
    /// 4. Grok / xAI (OAuth + API Key)
    /// 5. Anthropic (API Key)
    /// 6..20. Remaining cloud & local providers
    pub fn default_catalog() -> ProvidersStateFile {
        let providers = vec![
            // 1. OpenRouter (First on the list)
            ProviderEntry {
                id: "openrouter".to_string(),
                name: "OpenRouter".to_string(),
                subtitle: "Unified gateway to 200+ frontier models (Claude, GPT, Grok, Gemini, DeepSeek)".to_string(),
                badge: "Recommended · #1".to_string(),
                category: "priority".to_string(),
                priority_rank: 1,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://openrouter.ai/api/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "sk-or-v1-...".to_string(),
                env_var: "OPENROUTER_API_KEY".to_string(),
                docs_url: "https://openrouter.ai/keys".to_string(),
                configured: false,
                selected_model: "anthropic/claude-sonnet-4.6".to_string(),
                models: vec![
                    Self::model("anthropic/claude-sonnet-4.6", "Claude Sonnet 4.6 (via OpenRouter)", 200_000, true, true),
                    Self::model("anthropic/claude-opus-4.6", "Claude Opus 4.6 (via OpenRouter)", 200_000, true, true),
                    Self::model("openai/gpt-5.4", "GPT-5.4 (via OpenRouter)", 256_000, true, true),
                    Self::model("x-ai/grok-4", "Grok 4 (via OpenRouter)", 256_000, true, true),
                    Self::model("google/gemini-3.1-pro-preview", "Gemini 3.1 Pro (via OpenRouter)", 1_000_000, true, true),
                    Self::model("deepseek/deepseek-v4.1-flash", "DeepSeek V4.1 Flash (via OpenRouter)", 1_048_576, true, true),
                    Self::model("deepseek/deepseek-v4-pro", "DeepSeek V4 Pro (via OpenRouter)", 1_048_576, true, false),
                    Self::model("qwen/qwen3-coder-480b", "Qwen 3 Coder 480B (via OpenRouter)", 128_000, true, false),
                ],
                custom_models: vec![],
                context_window: 200_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 2. Custom Endpoint (Second on the list)
            ProviderEntry {
                id: "custom".to_string(),
                name: "Custom Endpoint".to_string(),
                subtitle: "Any OpenAI or Anthropic compatible base URL (LiteLLM, vLLM, enterprise proxy, self-hosted)".to_string(),
                badge: "Flexible URL · #2".to_string(),
                category: "priority".to_string(),
                priority_rank: 2,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "custom".to_string(),
                api_format: "openai".to_string(),
                base_url: "http://localhost:8000/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "Optional API key (sk-...)".to_string(),
                env_var: "CUSTOM_API_KEY".to_string(),
                docs_url: String::new(),
                configured: false,
                selected_model: String::new(),
                models: vec![],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 3. OpenAI (Third on the list — supports OAuth!)
            ProviderEntry {
                id: "openai".to_string(),
                name: "OpenAI".to_string(),
                subtitle: "Sign in with ChatGPT Plus/Pro subscription (Codex OAuth) or use an OpenAI Platform API key".to_string(),
                badge: "Supports OAuth".to_string(),
                category: "priority".to_string(),
                priority_rank: 3,
                supports_oauth: true,
                oauth_label: Some("Sign in with ChatGPT (OAuth)".to_string()),
                auth_mode: "oauth".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.openai.com/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "sk-proj-...".to_string(),
                env_var: "OPENAI_API_KEY".to_string(),
                docs_url: "https://platform.openai.com/api-keys".to_string(),
                configured: false,
                selected_model: "gpt-6.1-sol".to_string(),
                models: vec![
                    Self::model("gpt-6.1-sol", "GPT-6.1 Sol (Codex OAuth)", 256_000, true, true),
                    Self::model("gpt-6-astra", "GPT-6 Astra (Codex OAuth)", 256_000, true, true),
                    Self::model("gpt-6-sol", "GPT-6 Sol (Codex OAuth)", 256_000, true, true),
                    Self::model("gpt-6-luna", "GPT-6 Luna (Codex OAuth)", 256_000, true, true),
                    Self::model("gpt-5.6-sol", "GPT-5.6 Sol (Codex OAuth)", 256_000, true, true),
                    Self::model("gpt-5.6-terra", "GPT-5.6 Terra (Codex OAuth)", 256_000, true, true),
                    Self::model("gpt-5.6-luna", "GPT-5.6 Luna (Codex OAuth)", 256_000, true, true),
                    Self::model("gpt-daybreak-blue-latest", "GPT Daybreak Blue (Codex OAuth)", 256_000, true, true),
                    Self::model("gpt-5.4", "GPT-5.4 (Platform API)", 256_000, true, true),
                    Self::model("gpt-5.4-mini", "GPT-5.4 Mini (Platform API)", 256_000, true, true),
                    Self::model("o3", "OpenAI o3 Reasoning (Platform API)", 200_000, true, true),
                    Self::model("gpt-4.1", "GPT-4.1 (Platform API)", 1_000_000, false, true),
                ],
                custom_models: vec![],
                context_window: 256_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 4. Grok / xAI (Fourth on the list — supports OAuth!)
            ProviderEntry {
                id: "xai".to_string(),
                name: "Grok (xAI)".to_string(),
                subtitle: "Sign in with SuperGrok / X account (OAuth Device Flow) or use an xAI Console API key".to_string(),
                badge: "Supports OAuth".to_string(),
                category: "priority".to_string(),
                priority_rank: 4,
                supports_oauth: true,
                oauth_label: Some("Sign in with Grok / X (OAuth)".to_string()),
                auth_mode: "oauth".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.x.ai/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "xai-...".to_string(),
                env_var: "XAI_API_KEY".to_string(),
                docs_url: "https://console.x.ai/".to_string(),
                configured: false,
                selected_model: "grok-4".to_string(),
                models: vec![
                    Self::model("grok-4", "Grok 4", 256_000, true, true),
                    Self::model("grok-4-fast", "Grok 4 Fast", 256_000, true, true),
                    Self::model("grok-code-fast-1", "Grok Code Fast 1", 256_000, true, false),
                    Self::model("grok-3", "Grok 3", 131_072, true, true),
                ],
                custom_models: vec![],
                context_window: 256_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 5. Anthropic (Fifth on the list — API Key only, no OAuth)
            ProviderEntry {
                id: "anthropic".to_string(),
                name: "Anthropic".to_string(),
                subtitle: "Direct Claude API access via Anthropic Console API key (does not support OAuth)".to_string(),
                badge: "API Key Only".to_string(),
                category: "priority".to_string(),
                priority_rank: 5,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "anthropic".to_string(),
                base_url: "https://api.anthropic.com/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "sk-ant-api03-...".to_string(),
                env_var: "ANTHROPIC_API_KEY".to_string(),
                docs_url: "https://console.anthropic.com/settings/keys".to_string(),
                configured: false,
                selected_model: "claude-sonnet-4-6".to_string(),
                models: vec![
                    Self::model("claude-sonnet-4-6", "Claude Sonnet 4.6", 200_000, true, true),
                    Self::model("claude-opus-4-6", "Claude Opus 4.6", 200_000, true, true),
                    Self::model("claude-haiku-4-5-20251001", "Claude Haiku 4.5", 200_000, false, true),
                ],
                custom_models: vec![],
                context_window: 200_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 6. Google Gemini
            ProviderEntry {
                id: "gemini".to_string(),
                name: "Google Gemini".to_string(),
                subtitle: "Gemini 3.1 Pro, 2.5 Pro, and 2.5 Flash via Google AI Studio API key".to_string(),
                badge: "1M Context".to_string(),
                category: "cloud".to_string(),
                priority_rank: 6,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://generativelanguage.googleapis.com/v1beta/openai".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "AIzaSy...".to_string(),
                env_var: "GEMINI_API_KEY".to_string(),
                docs_url: "https://aistudio.google.com/app/apikey".to_string(),
                configured: false,
                selected_model: "gemini-3.1-pro-preview".to_string(),
                models: vec![
                    Self::model("gemini-3.1-pro-preview", "Gemini 3.1 Pro Preview", 1_000_000, true, true),
                    Self::model("gemini-2.5-pro", "Gemini 2.5 Pro", 1_000_000, true, true),
                    Self::model("gemini-2.5-flash", "Gemini 2.5 Flash", 1_000_000, true, true),
                ],
                custom_models: vec![],
                context_window: 1_000_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 7. DeepSeek
            ProviderEntry {
                id: "deepseek".to_string(),
                name: "DeepSeek".to_string(),
                subtitle: "DeepSeek V4.1 Flash (thinking + native vision) and V4 Pro — 1M context".to_string(),
                badge: "Reasoning".to_string(),
                category: "cloud".to_string(),
                priority_rank: 7,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.deepseek.com/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "sk-...".to_string(),
                env_var: "DEEPSEEK_API_KEY".to_string(),
                docs_url: "https://platform.deepseek.com/api_keys".to_string(),
                configured: false,
                // DeepSeek's API exposes exactly two model ids since V4:
                // "deepseek-flash" (V4.1-Flash, text+vision, thinking on by default with
                // low/high/max effort) and "deepseek-v4-pro" (V4-Pro, text only).
                // "deepseek-chat" / "deepseek-reasoner" are legacy aliases: both are served
                // by deepseek-flash today (verified against api.deepseek.com/models), and
                // the R1 naming was retired back in 2025.
                selected_model: "deepseek-flash".to_string(),
                models: vec![
                    Self::model("deepseek-flash", "DeepSeek V4.1 Flash · thinking + vision", 1_048_576, true, true),
                    Self::model("deepseek-v4-pro", "DeepSeek V4 Pro", 1_048_576, true, false),
                    Self::model("deepseek-chat", "Legacy alias · non-thinking · served by V4.1 Flash", 1_048_576, false, true),
                    Self::model("deepseek-reasoner", "Legacy alias · thinking · served by V4.1 Flash", 1_048_576, true, true),
                ],
                custom_models: vec![],
                context_window: 1_048_576,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 8. Groq
            ProviderEntry {
                id: "groq".to_string(),
                name: "Groq".to_string(),
                subtitle: "Ultra-low-latency LPU inference for Llama 3.3, Kimi K2, and Qwen".to_string(),
                badge: "Ultra-Fast".to_string(),
                category: "cloud".to_string(),
                priority_rank: 8,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.groq.com/openai/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "gsk_...".to_string(),
                env_var: "GROQ_API_KEY".to_string(),
                docs_url: "https://console.groq.com/keys".to_string(),
                configured: false,
                selected_model: "llama-3.3-70b-versatile".to_string(),
                models: vec![
                    Self::model("llama-3.3-70b-versatile", "Llama 3.3 70B Versatile", 128_000, false, false),
                    Self::model("moonshotai/kimi-k2-instruct", "Kimi K2 Instruct (Groq)", 128_000, false, false),
                    Self::model("qwen-qwq-32b", "Qwen QwQ 32B", 128_000, true, false),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 9. Mistral
            ProviderEntry {
                id: "mistral".to_string(),
                name: "Mistral AI".to_string(),
                subtitle: "Mistral Large, Codestral, and Pixtral models".to_string(),
                badge: "Cloud".to_string(),
                category: "cloud".to_string(),
                priority_rank: 9,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.mistral.ai/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "Mistral API Key".to_string(),
                env_var: "MISTRAL_API_KEY".to_string(),
                docs_url: "https://console.mistral.ai/api-keys/".to_string(),
                configured: false,
                selected_model: "mistral-large-latest".to_string(),
                models: vec![
                    Self::model("mistral-large-latest", "Mistral Large", 128_000, false, true),
                    Self::model("codestral-latest", "Codestral", 256_000, false, false),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 10. MiniMax
            ProviderEntry {
                id: "minimax".to_string(),
                name: "MiniMax".to_string(),
                subtitle: "MiniMax M2.7 and M1 long-context reasoning models".to_string(),
                badge: "Cloud".to_string(),
                category: "cloud".to_string(),
                priority_rank: 10,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.minimax.io/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "MiniMax API Key".to_string(),
                env_var: "MINIMAX_API_KEY".to_string(),
                docs_url: "https://platform.minimax.io/".to_string(),
                configured: false,
                selected_model: "MiniMax-M2.7".to_string(),
                models: vec![
                    Self::model("MiniMax-M2.7", "MiniMax M2.7", 200_000, true, true),
                    Self::model("MiniMax-M1", "MiniMax M1", 1_000_000, true, false),
                ],
                custom_models: vec![],
                context_window: 200_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 11. Zhipu / GLM
            ProviderEntry {
                id: "zai".to_string(),
                name: "Zhipu / GLM (Z.ai)".to_string(),
                subtitle: "GLM-5.1 and GLM-4.5 agentic models".to_string(),
                badge: "Cloud".to_string(),
                category: "cloud".to_string(),
                priority_rank: 11,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.z.ai/api/paas/v4".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "Z.ai API Key".to_string(),
                env_var: "ZAI_API_KEY".to_string(),
                docs_url: "https://open.bigmodel.cn/".to_string(),
                configured: false,
                selected_model: "glm-5.1".to_string(),
                models: vec![
                    Self::model("glm-5.1", "GLM-5.1", 128_000, true, true),
                    Self::model("glm-4.5", "GLM-4.5", 128_000, true, true),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 12. Moonshot / Kimi
            ProviderEntry {
                id: "moonshot".to_string(),
                name: "Moonshot / Kimi".to_string(),
                subtitle: "Kimi K2.5 and Moonshot v1 models".to_string(),
                badge: "Cloud".to_string(),
                category: "cloud".to_string(),
                priority_rank: 12,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.moonshot.ai/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "sk-...".to_string(),
                env_var: "MOONSHOT_API_KEY".to_string(),
                docs_url: "https://platform.moonshot.ai/".to_string(),
                configured: false,
                selected_model: "kimi-k2.5".to_string(),
                models: vec![
                    Self::model("kimi-k2.5", "Kimi K2.5", 256_000, true, true),
                    Self::model("moonshot-v1-128k", "Moonshot v1 128K", 128_000, false, false),
                ],
                custom_models: vec![],
                context_window: 256_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 13. Cohere
            ProviderEntry {
                id: "cohere".to_string(),
                name: "Cohere".to_string(),
                subtitle: "Command A and Command R+ enterprise RAG models".to_string(),
                badge: "Cloud".to_string(),
                category: "cloud".to_string(),
                priority_rank: 13,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.cohere.com/compatibility/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "Cohere API Key".to_string(),
                env_var: "COHERE_API_KEY".to_string(),
                docs_url: "https://dashboard.cohere.com/api-keys".to_string(),
                configured: false,
                selected_model: "command-a-03-2025".to_string(),
                models: vec![
                    Self::model("command-a-03-2025", "Command A (03-2025)", 256_000, false, false),
                    Self::model("command-r-plus-08-2024", "Command R+", 128_000, false, false),
                ],
                custom_models: vec![],
                context_window: 256_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 14. Together AI
            ProviderEntry {
                id: "together".to_string(),
                name: "Together AI".to_string(),
                subtitle: "Serverless open-weights cloud (DeepSeek, Llama, Qwen)".to_string(),
                badge: "Open Weights".to_string(),
                category: "cloud".to_string(),
                priority_rank: 14,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.together.xyz/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "Together API Key".to_string(),
                env_var: "TOGETHER_API_KEY".to_string(),
                docs_url: "https://api.together.xyz/settings/api-keys".to_string(),
                configured: false,
                selected_model: "deepseek-ai/DeepSeek-V3".to_string(),
                models: vec![
                    Self::model("deepseek-ai/DeepSeek-V3", "DeepSeek V3", 128_000, false, false),
                    Self::model("meta-llama/Llama-3.3-70B-Instruct-Turbo", "Llama 3.3 70B Turbo", 128_000, false, false),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 15. Fireworks AI
            ProviderEntry {
                id: "fireworks".to_string(),
                name: "Fireworks AI".to_string(),
                subtitle: "Fastserverless inference for DeepSeek, Llama, and Qwen".to_string(),
                badge: "Open Weights".to_string(),
                category: "cloud".to_string(),
                priority_rank: 15,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.fireworks.ai/inference/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "fw_...".to_string(),
                env_var: "FIREWORKS_API_KEY".to_string(),
                docs_url: "https://fireworks.ai/account/api-keys".to_string(),
                configured: false,
                selected_model: "accounts/fireworks/models/deepseek-v3".to_string(),
                models: vec![
                    Self::model("accounts/fireworks/models/deepseek-v3", "DeepSeek V3 (Fireworks)", 128_000, false, false),
                    Self::model("accounts/fireworks/models/llama-v3p3-70b-instruct", "Llama 3.3 70B (Fireworks)", 128_000, false, false),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 16. Ollama (Local)
            ProviderEntry {
                id: "ollama".to_string(),
                name: "Ollama (Local)".to_string(),
                subtitle: "Local models running on http://localhost:11434/v1".to_string(),
                badge: "Local · :11434".to_string(),
                category: "local".to_string(),
                priority_rank: 16,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "local".to_string(),
                api_format: "openai".to_string(),
                base_url: "http://localhost:11434/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "No API key required".to_string(),
                env_var: "OLLAMA_HOST".to_string(),
                docs_url: "https://ollama.com".to_string(),
                configured: false,
                selected_model: "qwen2.5-coder:32b".to_string(),
                models: vec![
                    Self::model("qwen2.5-coder:32b", "Qwen 2.5 Coder 32B", 128_000, false, false),
                    Self::model("llama3.3:latest", "Llama 3.3", 128_000, false, false),
                    Self::model("deepseek-r1:32b", "DeepSeek R1 32B", 128_000, true, false),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 17. LM Studio (Local)
            ProviderEntry {
                id: "lmstudio".to_string(),
                name: "LM Studio (Local)".to_string(),
                subtitle: "Local OpenAI-compatible server on http://localhost:1234/v1".to_string(),
                badge: "Local · :1234".to_string(),
                category: "local".to_string(),
                priority_rank: 17,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "local".to_string(),
                api_format: "openai".to_string(),
                base_url: "http://localhost:1234/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "lm-studio".to_string(),
                env_var: "LMSTUDIO_HOST".to_string(),
                docs_url: "https://lmstudio.ai".to_string(),
                configured: false,
                selected_model: "local-model".to_string(),
                models: vec![
                    Self::model("local-model", "Loaded LM Studio Model", 128_000, true, false),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 18. vLLM (Local)
            ProviderEntry {
                id: "vllm".to_string(),
                name: "vLLM (Local)".to_string(),
                subtitle: "High-throughput local server on http://localhost:8000/v1".to_string(),
                badge: "Local · :8000".to_string(),
                category: "local".to_string(),
                priority_rank: 18,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "local".to_string(),
                api_format: "openai".to_string(),
                base_url: "http://localhost:8000/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "Optional token".to_string(),
                env_var: "VLLM_HOST".to_string(),
                docs_url: "https://docs.vllm.ai".to_string(),
                configured: false,
                selected_model: "vllm-model".to_string(),
                models: vec![
                    Self::model("vllm-model", "Served vLLM Model", 128_000, true, false),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 19. llama.cpp (Local)
            ProviderEntry {
                id: "llamacpp".to_string(),
                name: "llama.cpp (Local)".to_string(),
                subtitle: "llama-server running on http://localhost:8080/v1".to_string(),
                badge: "Local · :8080".to_string(),
                category: "local".to_string(),
                priority_rank: 19,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "local".to_string(),
                api_format: "openai".to_string(),
                base_url: "http://localhost:8080/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "Optional key".to_string(),
                env_var: "LLAMACPP_HOST".to_string(),
                docs_url: "https://github.com/ggml-org/llama.cpp".to_string(),
                configured: false,
                selected_model: "gguf-model".to_string(),
                models: vec![
                    Self::model("gguf-model", "Loaded GGUF Model", 128_000, true, false),
                ],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
            // 20. Sybil
            ProviderEntry {
                id: "sybil".to_string(),
                name: "Sybil".to_string(),
                subtitle: "Open models through the Sybil inference API".to_string(),
                badge: "Open models".to_string(),
                category: "cloud".to_string(),
                priority_rank: 20,
                supports_oauth: false,
                oauth_label: None,
                auth_mode: "api_key".to_string(),
                api_format: "openai".to_string(),
                base_url: "https://api.sybil.com/v1".to_string(),
                api_key_masked: String::new(),
                api_key_raw: String::new(),
                oauth_access_token: String::new(),
                oauth_refresh_token: String::new(),
                oauth_account_label: None,
                oauth_expires_ms: None,
                key_placeholder: "Sybil API key".to_string(),
                env_var: "SYBIL_API_KEY".to_string(),
                docs_url: "https://sybil.com/keys".to_string(),
                configured: false,
                selected_model: String::new(),
                models: vec![],
                custom_models: vec![],
                context_window: 128_000,
                last_tested_ok: None,
                last_latency_ms: None,
            },
        ];

        ProvidersStateFile {
            onboarding_completed: false,
            active_provider: "openrouter".to_string(),
            active_model: "anthropic/claude-sonnet-4.6".to_string(),
            subagent_provider: String::new(),
            subagent_model: String::new(),
            subagent_model_user_selected: false,
            providers,
        }
    }

    fn mask_secret(secret: &str) -> String {
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        let chars: Vec<char> = trimmed.chars().collect();
        if chars.len() <= 8 {
            return "••••••••".to_string();
        }
        let prefix: String = chars.iter().take(6).collect();
        let suffix: String = chars.iter().skip(chars.len() - 4).collect();
        format!("{}••••{}", prefix, suffix)
    }

    fn merge_saved_state(mut catalog: ProvidersStateFile, saved: &Value) -> Option<ProvidersStateFile> {
        let obj = saved.as_object()?;
        if let Some(onb) = obj.get("onboardingCompleted").and_then(|v| v.as_bool()) {
            catalog.onboarding_completed = onb;
        }
        if let Some(ap) = obj.get("activeProvider").and_then(|v| v.as_str()) {
            catalog.active_provider = ap.to_string();
        }
        if let Some(am) = obj.get("activeModel").and_then(|v| v.as_str()) {
            if am == "gpt-5.3-codex" {
                catalog.active_model = "gpt-6.1-sol".to_string();
            } else {
                catalog.active_model = am.to_string();
            }
        }
        if obj
            .get("subagentModelUserSelected")
            .and_then(|v| v.as_bool())
            == Some(true)
        {
            if let Some(sp) = obj.get("subagentProvider").and_then(|v| v.as_str()) {
                catalog.subagent_provider = sp.trim().to_string();
            }
            if let Some(sm) = obj.get("subagentModel").and_then(|v| v.as_str()) {
                catalog.subagent_model = sm.trim().to_string();
            }
            catalog.subagent_model_user_selected =
                !catalog.subagent_provider.is_empty() && !catalog.subagent_model.is_empty();
            if !catalog.subagent_model_user_selected {
                catalog.subagent_provider.clear();
                catalog.subagent_model.clear();
            }
        } else {
            catalog.subagent_provider.clear();
            catalog.subagent_model.clear();
            catalog.subagent_model_user_selected = false;
        }

        if let Some(saved_list) = obj.get("providers").and_then(|v| v.as_array()) {
            for saved_p in saved_list {
                let Some(id) = saved_p.get("id").and_then(|v| v.as_str()) else {
                    continue;
                };
                if let Some(entry) = catalog.providers.iter_mut().find(|p| p.id == id) {
                    if let Some(cfg) = saved_p.get("configured").and_then(|v| v.as_bool()) {
                        entry.configured = cfg;
                    }
                    if let Some(bu) = saved_p.get("baseUrl").and_then(|v| v.as_str()) {
                        if !bu.trim().is_empty() {
                            entry.base_url = bu.to_string();
                        }
                    }
                    if let Some(af) = saved_p.get("apiFormat").and_then(|v| v.as_str()) {
                        if !af.trim().is_empty() {
                            entry.api_format = af.to_string();
                        }
                    }
                    if let Some(am) = saved_p.get("authMode").and_then(|v| v.as_str()) {
                        if !am.trim().is_empty() {
                            entry.auth_mode = am.to_string();
                        }
                    }
                    if let Some(sm) = saved_p.get("selectedModel").and_then(|v| v.as_str()) {
                        if !sm.trim().is_empty() {
                            if id == "openai" && sm.trim() == "gpt-5.3-codex" {
                                entry.selected_model = "gpt-6.1-sol".to_string();
                            } else if let Some(current) = Self::migrate_legacy_model_id(id, sm.trim()) {
                                entry.selected_model = current;
                            } else {
                                entry.selected_model = sm.to_string();
                            }
                        }
                    }
                    if let Some(raw_key) = saved_p.get("apiKeyRaw").and_then(|v| v.as_str()) {
                        entry.api_key_raw = raw_key.to_string();
                        entry.api_key_masked = Self::mask_secret(raw_key);
                    }
                    if let Some(oa) = saved_p.get("oauthAccessToken").and_then(|v| v.as_str()) {
                        entry.oauth_access_token = oa.to_string();
                    }
                    if entry.supports_oauth && entry.auth_mode == "oauth"
                        && entry.oauth_access_token.is_empty() && !entry.api_key_raw.is_empty()
                    {
                        // Older versions saved a key without changing the default OAuth mode.
                        entry.auth_mode = "api_key".into();
                    }
                    if let Some(or_tok) = saved_p.get("oauthRefreshToken").and_then(|v| v.as_str()) {
                        entry.oauth_refresh_token = or_tok.to_string();
                    }
                    if let Some(lbl) = saved_p.get("oauthAccountLabel").and_then(|v| v.as_str()) {
                        entry.oauth_account_label = Some(lbl.to_string());
                    }
                    if let Some(exp) = saved_p.get("oauthExpiresMs").and_then(|v| v.as_u64()) {
                        entry.oauth_expires_ms = Some(exp);
                    }
                    if let Some(cw) = saved_p.get("contextWindow").and_then(|v| v.as_u64()) {
                        entry.context_window = cw as u32;
                    }
                    if let Some(saved_models) = saved_p.get("models").and_then(|v| v.as_array()) {
                        for sm_val in saved_models {
                            if let Ok(pm) = serde_json::from_value::<ProviderModelInfo>(sm_val.clone())
                            {
                                if pm.id == "gpt-5.3-codex" {
                                    continue;
                                }
                                if !entry.models.iter().any(|m| m.id == pm.id) {
                                    entry.models.push(pm);
                                }
                            }
                        }
                    }
                    if let Some(cm) = saved_p.get("customModels").and_then(|v| v.as_array()) {
                        entry.custom_models = cm
                            .iter()
                            .filter_map(|x| x.as_str().map(|s| s.to_string()))
                            .collect();
                        for m_id in &entry.custom_models {
                            if !entry.models.iter().any(|m| &m.id == m_id) {
                                entry.models.push(Self::model(
                                    m_id,
                                    m_id,
                                    entry.context_window,
                                    true,
                                    true,
                                ));
                            }
                        }
                    }
                }
            }
        }
        // DeepSeek moved from R1-era ids to V4 (deepseek-flash / deepseek-v4-pro, 1M ctx).
        if let Some(ds) = catalog.providers.iter_mut().find(|p| p.id == "deepseek") {
            if let Some(current) = Self::migrate_legacy_model_id("deepseek", &ds.selected_model) {
                ds.selected_model = current;
            }
            if ds.context_window < 1_048_576 {
                ds.context_window = 1_048_576;
            }
        }
        if let Some(current) = Self::migrate_legacy_model_id("deepseek", &catalog.active_model) {
            catalog.active_model = current;
        }
        if let Some(current) = Self::migrate_legacy_model_id("deepseek", &catalog.subagent_model) {
            catalog.subagent_model = current;
        }

        Some(catalog)
    }

    /// Maps retired provider-specific model ids onto the ids the provider serves today.
    ///
    /// DeepSeek retired the R1-era aliases: `deepseek-chat` (non-thinking) and
    /// `deepseek-reasoner` (thinking) are both served by `deepseek-flash` now, so a
    /// persisted selection keeps working while showing the real model.
    pub fn migrate_legacy_model_id(provider_id: &str, model_id: &str) -> Option<String> {
        match (provider_id, model_id) {
            ("deepseek", "deepseek-chat")
            | ("deepseek", "deepseek-reasoner")
            | ("deepseek", "deepseek-v4-flash")
            | ("deepseek", "deepseek-v4-flash-0731") => Some("deepseek-flash".to_string()),
            ("deepseek", "deepseek-v4-pro-preview") => Some("deepseek-v4-pro".to_string()),
            ("openrouter", "deepseek/deepseek-r1")
            | ("openrouter", "deepseek/deepseek-r1-0528") => {
                Some("deepseek/deepseek-v4.1-flash".to_string())
            }
            _ => None,
        }
    }

    pub fn persist(&self) {
        let _writer = self.persist_lock.lock();
        if self.credential_load_failed {
            return;
        }
        let result = self.write_state(&self.state.read());
        *self.credential_error.write() = result.err();
    }

    // Call with persist_lock held; the candidate need not be published in memory yet.
    fn write_state(&self, st: &ProvidersStateFile) -> Result<(), String> {
        let mut providers_disk = Vec::new();
        for p in &st.providers {
            let mut val = serde_json::to_value(p).unwrap_or_else(|_| json!({}));
            if let Some(obj) = val.as_object_mut() {
                obj.insert("apiKeyRaw".to_string(), json!(p.api_key_raw));
                obj.insert("oauthAccessToken".to_string(), json!(p.oauth_access_token));
                obj.insert(
                    "oauthRefreshToken".to_string(),
                    json!(p.oauth_refresh_token),
                );
            }
            providers_disk.push(val);
        }
        let disk_json = json!({
            "onboardingCompleted": st.onboarding_completed,
            "activeProvider": st.active_provider,
            "activeModel": st.active_model,
            "subagentProvider": st.subagent_provider,
            "subagentModel": st.subagent_model,
            "subagentModelUserSelected": st.subagent_model_user_selected,
            "providers": providers_disk,
        });
        crate::credentials::seal(&self.config_path, disk_json).and_then(|document| {
            let bytes = serde_json::to_vec_pretty(&document).map_err(|e| e.to_string())?;
            crate::storage::atomic_write(&self.config_path, &bytes).map_err(|e| e.to_string())
        })
    }

    pub fn get_public_state(&self) -> Value {
        let resolved_model = self.resolve_connected_model(None);
        let st = self.state.read();
        let configured_count = st.providers.iter().filter(|p| p.configured).count();
        let active_provider = if configured_count > 0 {
            st.active_provider.clone()
        } else {
            String::new()
        };
        let active_model = if configured_count > 0 {
            resolved_model
        } else {
            String::new()
        };
        let (subagent_provider, subagent_model) = if st.subagent_model_user_selected {
            (st.subagent_provider.clone(), st.subagent_model.clone())
        } else {
            (String::new(), String::new())
        };
        json!({
            "credentialStorageError": self.credential_error.read().clone(),
            "onboardingCompleted": st.onboarding_completed && configured_count > 0,
            "hasConfiguredProvider": configured_count > 0,
            "configuredCount": configured_count,
            "activeProvider": active_provider,
            "activeModel": active_model,
            "subagentProvider": subagent_provider,
            "subagentModel": subagent_model,
            "subagentModelUserSelected": st.subagent_model_user_selected,
            "providers": st.providers.iter().map(|provider| {
                let mut public = json!(provider);
                public["hasApiKey"] = json!(!provider.api_key_raw.is_empty());
                public
            }).collect::<Vec<_>>(),
        })
    }

    pub fn save_provider(&self, body: &Value) -> Value {
        if self.credential_load_failed {
            return json!({"error":"Unlock the system credential store and restart QuixiDesk. Existing credentials were preserved."});
        }
        let provider_id = body
            .get("providerId")
            .or_else(|| body.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("openrouter");

        let Some(previous) = self
            .state
            .read()
            .providers
            .iter()
            .find(|p| p.id == provider_id)
            .cloned()
        else {
            return json!({"error":"Unknown provider."});
        };
        for key in ["selectedModel", "customModel"] {
            if let Some(value) = body.get(key) {
                if !value
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty() && !s.chars().any(char::is_control))
                {
                    return json!({"error":"Enter a nonempty model ID without control characters."});
                }
            }
        }
        if provider_id == "custom"
            && !previous.configured
            && ["baseUrl", "apiFormat"]
                .iter()
                .any(|key| body.get(*key).is_none())
        {
            return json!({"error":"Configure the endpoint before adding models."});
        }
        let candidate = match Self::connection_settings(previous.clone(), body) {
            Ok(candidate) => candidate,
            Err(error) => return json!({"error":error}),
        };
        let changed = !Self::same_connection(&candidate, &previous);
        let discovery = body["refreshModels"]
            .as_bool()
            .unwrap_or(false)
            .then(|| self.probe_connection(&candidate));
        if let Some(result) = &discovery {
            if result["credentialsRejected"] == true {
                return json!({"error": result["message"]});
            }
        }
        let _writer = self.persist_lock.lock();
        let mut current = self.state.write();
        let mut st = current.clone();
        let index = st
            .providers
            .iter()
            .position(|p| p.id == provider_id)
            .unwrap();
        let entry = &mut st.providers[index];
        if entry.configured != previous.configured || !Self::same_connection(entry, &previous) {
            return json!({"error":"Provider settings changed while checking the connection. Try again."});
        }
        let updated_model = {
            entry.api_key_raw = candidate.api_key_raw;
            entry.api_key_masked = candidate.api_key_masked;
            entry.auth_mode = candidate.auth_mode;
            entry.base_url = candidate.base_url;
            entry.api_format = candidate.api_format;
            if changed {
                entry.last_tested_ok = None;
                entry.last_latency_ms = None;
            }
            if let Some(cw) = body.get("contextWindow").and_then(|v| v.as_u64()) {
                if cw >= 1024 {
                    entry.context_window = cw as u32;
                }
            }
            if let Some(custom_model) = body.get("customModel").and_then(|v| v.as_str()) {
                let cm = custom_model.trim();
                if !cm.is_empty() {
                    if !entry.custom_models.contains(&cm.to_string()) {
                        entry.custom_models.push(cm.to_string());
                    }
                    if !entry.models.iter().any(|m| m.id == cm) {
                        entry
                            .models
                            .insert(0, Self::model(cm, cm, entry.context_window, true, true));
                    }
                    if body
                        .get("selectCustomModel")
                        .and_then(Value::as_bool)
                        .unwrap_or(true)
                    {
                        entry.selected_model = cm.to_string();
                    }
                }
            }
            if let Some(sel_model) = body.get("selectedModel").and_then(|v| v.as_str()) {
                let sm = sel_model.trim();
                if !sm.is_empty() {
                    if !entry.models.iter().any(|m| m.id == sm) {
                        if matches!(provider_id, "custom" | "openrouter")
                            && !entry.custom_models.iter().any(|id| id == sm)
                        {
                            entry.custom_models.push(sm.to_string());
                        }
                        entry
                            .models
                            .insert(0, Self::model(sm, sm, entry.context_window, true, true));
                    }
                    entry.selected_model = sm.to_string();
                }
            }
            entry.configured = true;
            if let Some(discovery) = &discovery {
                Self::apply_connection_result(entry, discovery);
            }
            Self::ensure_available_model(entry);
            entry.selected_model.clone()
        };
        if body["setAsActive"].as_bool().unwrap_or(true) {
            st.active_provider = provider_id.into();
        }
        if st.active_provider == provider_id {
            st.active_model = updated_model;
        }
        if body["completeOnboarding"].as_bool().unwrap_or(false) {
            st.onboarding_completed = true;
        }
        if let Err(error) = self.write_state(&st) {
            *self.credential_error.write() = Some(error);
            return json!({"error":"Provider settings could not be saved. Existing settings were kept."});
        }
        *self.credential_error.write() = None;
        *current = st;
        drop(current);
        drop(_writer);

        let mut result = self.get_public_state();
        if let Some(discovery) = discovery {
            result["modelDiscovery"] = discovery;
        }
        result
    }
    pub fn remove_provider(&self, body: &Value) -> Value {
        let provider_id = body
            .get("providerId")
            .or_else(|| body.get("id"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let mut st = self.state.write();
        if let Some(entry) = st.providers.iter_mut().find(|p| p.id == provider_id) {
            entry.configured = false;
            entry.api_key_raw.clear();
            entry.api_key_masked.clear();
            entry.oauth_access_token.clear();
            entry.oauth_refresh_token.clear();
            entry.oauth_account_label = None;
            entry.oauth_expires_ms = None;
            entry.last_tested_ok = None;
        }
        if st.subagent_provider == provider_id {
            st.subagent_provider.clear();
            st.subagent_model.clear();
            st.subagent_model_user_selected = false;
        }
        let remaining_first = st
            .providers
            .iter()
            .find(|p| p.configured)
            .map(|p| (p.id.clone(), p.selected_model.clone()));
        if let Some((pid, mid)) = remaining_first {
            if st.active_provider == provider_id {
                st.active_provider = pid;
                st.active_model = mid;
            }
        } else {
            st.onboarding_completed = false;
        }
        drop(st);
        self.persist();
        self.get_public_state()
    }

    pub fn complete_onboarding(&self, body: &Value) -> Value {
        let mut st = self.state.write();
        if let Some(ap) = body.get("activeProvider").and_then(|v| v.as_str()) {
            if !ap.is_empty() {
                st.active_provider = ap.to_string();
            }
        }
        if let Some(am) = body.get("activeModel").and_then(|v| v.as_str()) {
            if !am.is_empty() {
                st.active_model = am.to_string();
            }
        }
        if body.get("subagentModel").is_some() || body.get("subagentProvider").is_some() {
            let sm = body
                .get("subagentModel")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            let sp = body
                .get("subagentProvider")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            if sm.is_empty() {
                st.subagent_provider.clear();
                st.subagent_model.clear();
                st.subagent_model_user_selected = false;
            } else {
                if sm.chars().any(char::is_control) {
                    return json!({"error":"Enter a valid subagent model ID."});
                }
                let matched_provider = if !sp.is_empty() {
                    st.providers
                        .iter()
                        .find(|p| {
                            p.id == sp
                                && p.configured
                                && Self::supports_subagent_tools(p)
                                && (p.selected_model == sm
                                    || p.models.iter().any(|m| {
                                        m.id == sm && Self::is_model_available_for_provider(p, m)
                                    }))
                        })
                        .map(|p| p.id.clone())
                } else {
                    st.providers
                        .iter()
                        .find(|p| {
                            p.configured
                                && Self::supports_subagent_tools(p)
                                && (p.selected_model == sm
                                    || p.models.iter().any(|m| {
                                        m.id == sm && Self::is_model_available_for_provider(p, m)
                                    }))
                        })
                        .map(|p| p.id.clone())
                };
                let Some(pid) = matched_provider else {
                    return json!({"error":"Choose a tool-capable model from a configured provider."});
                };
                st.subagent_provider = pid;
                st.subagent_model = sm.to_string();
                st.subagent_model_user_selected = true;
            }
        }
        let any_configured = st.providers.iter().any(|p| p.configured);
        if any_configured {
            st.onboarding_completed = true;
        }
        drop(st);
        self.persist();
        self.get_public_state()
    }

    fn same_connection(a: &ProviderEntry, b: &ProviderEntry) -> bool {
        a.base_url == b.base_url
            && a.api_format == b.api_format
            && a.auth_mode == b.auth_mode
            && a.api_key_raw == b.api_key_raw
            && a.oauth_access_token == b.oauth_access_token
    }

    fn connection_settings(
        mut entry: ProviderEntry,
        body: &Value,
    ) -> Result<ProviderEntry, &'static str> {
        let key = body["apiKey"].as_str().unwrap_or("").trim();
        let supplied_key = !key.is_empty();
        if supplied_key {
            if !key.bytes().all(|b| b.is_ascii_graphic()) {
                return Err("Enter an API key without spaces or control characters.");
            }
            entry.api_key_raw = key.into();
        }
        let default_mode = if entry.category == "local" {
            "local"
        } else if entry.id == "custom" {
            "custom"
        } else {
            "api_key"
        };
        let mode = body["authMode"].as_str().unwrap_or(if supplied_key {
            default_mode
        } else {
            &entry.auth_mode
        });
        if mode != default_mode && !(mode == "oauth" && entry.supports_oauth) {
            return Err("Select a supported authentication method.");
        }
        entry.auth_mode = mode.into();
        if let Some(url) = body.get("baseUrl") {
            entry.base_url = url
                .as_str()
                .unwrap_or("")
                .trim()
                .trim_end_matches('/')
                .to_string();
        }
        if entry.id == "xai"
            && entry.auth_mode == "oauth"
            && body.get("baseUrl").is_some()
            && entry.base_url != "https://api.x.ai/v1"
        {
            return Err("Use an API key to connect to an alternate endpoint.");
        }
        if !reqwest::Url::parse(&entry.base_url).ok().is_some_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.host_str().is_some()
                && u.username().is_empty()
                && u.password().is_none()
                && u.query().is_none()
                && u.fragment().is_none()
        }) {
            return Err(
                "Enter an HTTP or HTTPS endpoint URL without credentials, a query, or a fragment.",
            );
        }
        if let Some(format) = body.get("apiFormat") {
            let format = format.as_str().unwrap_or("");
            if !matches!(format, "openai" | "anthropic")
                || (!matches!(entry.id.as_str(), "custom" | "deepseek")
                    && format != entry.api_format)
            {
                return Err("Select a supported API format.");
            }
            entry.api_format = format.into();
        }
        if entry.auth_mode == "oauth" {
            if entry.oauth_access_token.is_empty() {
                return Err("Sign in to the provider account first, or enter an API key instead.");
            }
        } else {
            if entry.auth_mode == "api_key" && entry.api_key_raw.is_empty() {
                return Err("Enter an API key for this provider.");
            }
            entry.api_key_masked = if entry.api_key_raw.is_empty() {
                String::new()
            } else {
                Self::mask_secret(&entry.api_key_raw)
            };
        }
        Ok(entry)
    }

    pub fn test_provider(&self, body: &Value) -> Value {
        let provider_id = body["providerId"].as_str().unwrap_or("openrouter");
        let Some(saved) = self
            .state
            .read()
            .providers
            .iter()
            .find(|p| p.id == provider_id)
            .cloned()
        else {
            return json!({"ok":false,"error":"Unknown provider."});
        };
        let settings = match Self::connection_settings(saved.clone(), body) {
            Ok(settings) => settings,
            Err(error) => return json!({"ok":false,"error":error}),
        };
        let result = self.probe_connection(&settings);
        let draft = ["baseUrl", "apiFormat", "apiKey", "authMode"]
            .iter()
            .any(|key| body.get(key).is_some());
        if !draft && saved.configured {
            let mut state = self.state.write();
            let entry = state
                .providers
                .iter_mut()
                .find(|p| p.id == provider_id)
                .unwrap();
            if entry.configured && Self::same_connection(entry, &saved) {
                Self::apply_connection_result(entry, &result);
                Self::ensure_available_model(entry);
                let selected = entry.selected_model.clone();
                if state.active_provider == provider_id {
                    state.active_model = selected;
                }
                drop(state);
                self.persist();
            }
        }
        result
    }

    fn probe_connection(&self, entry: &ProviderEntry) -> Value {
        let provider_id = entry.id.as_str();
        let api_key = if entry.auth_mode == "oauth" {
            &entry.oauth_access_token
        } else {
            &entry.api_key_raw
        };
        let api_format = entry.api_format.as_str();
        let base_url = entry.base_url.trim_end_matches('/');
        let start = Instant::now();
        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::none())
            .build();

        let mut ok = false;
        let mut message = "Could not start the connection test.".to_string();
        let mut credentials_rejected = false;
        let mut discovered_models: Vec<String> = Vec::new();

        if let Ok(http) = client {
            if provider_id == "openai" && entry.auth_mode == "oauth" {
                let codex_models = Self::fetch_codex_models(&http, api_key);
                if !codex_models.is_empty() {
                    ok = true;
                    discovered_models = codex_models;
                    message = format!(
                        "Connected to ChatGPT Codex ({} models available)",
                        discovered_models.len()
                    );
                } else {
                    message = "Could not verify the ChatGPT connection: no model catalog was returned. Try again or reconnect the account.".to_string();
                }
            } else {
                let models_url = if provider_id == "xai" && entry.auth_mode == "oauth" {
                    "https://api.x.ai/v1/models".into()
                } else {
                    format!("{base_url}/models")
                };
                let mut req = http.get(&models_url);
                if !api_key.is_empty() {
                    if api_format == "anthropic" {
                        req = req
                            .header("x-api-key", api_key)
                            .header("anthropic-version", "2023-06-01");
                    } else {
                        req = req.header("Authorization", format!("Bearer {}", api_key));
                    }
                }
                match req.send() {
                    Ok(resp) => {
                        let status = resp.status();
                        let catalog = resp.json::<Value>().ok();
                        let advertised = catalog
                            .as_ref()
                            .and_then(|j| j.get("data"))
                            .and_then(Value::as_array);
                        let models_map = catalog
                            .as_ref()
                            .and_then(|j| j.get("models"))
                            .and_then(Value::as_object);
                        if status.is_success() {
                            if let Some(arr) = advertised {
                                for item in arr {
                                    if let Some(id) = item
                                        .get("id")
                                        .and_then(Value::as_str)
                                        .map(str::trim)
                                        .filter(|id| {
                                            !id.is_empty() && !id.chars().any(char::is_control)
                                        })
                                    {
                                        if !discovered_models.iter().any(|known| known == id) {
                                            discovered_models.push(id.to_string());
                                        }
                                    }
                                }
                            } else if let Some(map) = models_map {
                                for (key, val) in map {
                                    if val.is_object()
                                        && !key.trim().is_empty()
                                        && !key.chars().any(char::is_control)
                                    {
                                        if !discovered_models.iter().any(|known| known == key) {
                                            discovered_models.push(key.clone());
                                        }
                                    }
                                }
                            }
                            ok = advertised.is_some() || models_map.is_some();
                            message = if !ok {
                                "The endpoint did not return a valid model catalog (expected a data array).".into()
                            } else if discovered_models.is_empty() {
                                "Connected, but the provider advertised no models. You can add an unadvertised model in Choose model.".into()
                            } else {
                                format!("Connected ({} models available)", discovered_models.len())
                            };
                        } else {
                            credentials_rejected = matches!(status.as_u16(), 401 | 403);
                            message = if credentials_rejected {
                                if api_key.is_empty() {
                                    "The endpoint requires credentials. Enter an API key and try again.".into()
                                } else if entry.auth_mode == "oauth" {
                                    format!("The endpoint denied account access (HTTP {}). Try signing in again.", status.as_u16())
                                } else {
                                    format!("The endpoint rejected the credential or denied model-catalog access (HTTP {}). Check the key and its permissions.", status.as_u16())
                                }
                            } else {
                                format!("The model catalog returned HTTP {}.", status.as_u16())
                            };
                        }
                    }
                    Err(err) => {
                        message = if err.is_timeout() {
                            "The model catalog request timed out."
                        } else {
                            "Could not reach the model catalog. Check the endpoint and try again."
                        }
                        .into();
                    }
                }
            }
        }

        if provider_id == "sybil" && ok {
            message = format!(
                "Sybil catalog reachable ({} models). Send a message to verify API key access.",
                discovered_models.len()
            );
        }
        let latency_ms = start.elapsed().as_millis() as u64;
        self.oauth_diagnostic(
            provider_id,
            0,
            "provider_connection_test",
            json!({
                "ok": ok, "durationMs": latency_ms,
                "scope": "provider_connection_test_not_model_inference",
            }),
        );
        json!({
            "ok": ok, "providerId": provider_id, "latencyMs": latency_ms,
            "message": message, "discoveredModels": discovered_models,
            "credentialsRejected": credentials_rejected,
        })
    }

    fn apply_connection_result(entry: &mut ProviderEntry, result: &Value) {
        entry.last_tested_ok = result["ok"].as_bool();
        entry.last_latency_ms = result["latencyMs"].as_u64();
        if let Some(models) = result["discoveredModels"].as_array() {
            for id in models.iter().filter_map(Value::as_str) {
                if !entry.models.iter().any(|model| model.id == id) {
                    // Keep discovered OpenAI account and API models separate across mode changes.
                    let label = if entry.id == "openai" {
                        let scope = if entry.auth_mode == "oauth" {
                            "Codex OAuth"
                        } else {
                            "Platform API"
                        };
                        format!("{id} ({scope})")
                    } else {
                        id.to_string()
                    };
                    entry
                        .models
                        .push(Self::model(id, &label, entry.context_window, true, true));
                }
            }
            if !models
                .iter()
                .any(|model| model.as_str() == Some(entry.selected_model.as_str()))
                && !entry.custom_models.contains(&entry.selected_model)
            {
                if let Some(first) = models.first().and_then(Value::as_str) {
                    entry.selected_model = first.into();
                }
            }
        }
    }

    fn ensure_available_model(entry: &mut ProviderEntry) {
        if entry.models.iter().any(|m| {
            m.id == entry.selected_model && !Self::is_model_available_for_provider(entry, m)
        }) {
            if let Some(first) = entry
                .models
                .iter()
                .find(|m| Self::is_model_available_for_provider(entry, m))
            {
                entry.selected_model = first.id.clone();
            }
        }
    }
    pub fn detect_local_servers(&self) -> Value {
        let targets = [
            ("ollama", "Ollama", "http://localhost:11434/v1/models"),
            ("lmstudio", "LM Studio", "http://localhost:1234/v1/models"),
            ("vllm", "vLLM", "http://localhost:8000/v1/models"),
            ("llamacpp", "llama.cpp", "http://localhost:8080/v1/models"),
        ];

        let client = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_millis(900))
            .build()
            .ok();

        let mut results = Vec::new();
        for (id, name, url) in targets {
            let mut reachable = false;
            let mut models = Vec::new();
            if let Some(ref http) = client {
                if let Ok(resp) = http.get(url).send() {
                    if resp.status().is_success() {
                        reachable = true;
                        if let Ok(val) = resp.json::<Value>() {
                            if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
                                for m in arr {
                                    if let Some(mid) = m.get("id").and_then(|v| v.as_str()) {
                                        models.push(mid.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if reachable {
                let mut st = self.state.write();
                if let Some(entry) = st.providers.iter_mut().find(|p| p.id == id) {
                    entry.configured = true;
                    entry.last_tested_ok = Some(true);
                    if let Some(first_model) = models.first() {
                        entry.selected_model = first_model.clone();
                    }
                    for mid in &models {
                        if !entry.models.iter().any(|m| &m.id == mid) {
                            entry.models.insert(
                                0,
                                Self::model(mid, mid, entry.context_window, true, false),
                            );
                        }
                    }
                }
            }
            results.push(json!({
                "id": id,
                "name": name,
                "reachable": reachable,
                "models": models,
            }));
        }
        self.persist();
        json!({
            "servers": results,
            "state": self.get_public_state(),
        })
    }

    /// Only callers' fixed labels, booleans and numeric metadata belong here; never
    /// pass request URLs, reqwest error strings, OAuth codes, or response bodies.
    fn oauth_diagnostic(&self, provider: &str, attempt: u64, stage: &str, details: Value) {
        // Provider IDs originate in an HTTP request; don't echo arbitrary input.
        let provider = match provider {
            "xai" => "xai",
            "openai" => "openai",
            _ => "other",
        };
        tracing::info!(provider, attempt, stage, details = %details, "OAuth diagnostic");
        if let Some(dir) = self.config_path.parent() {
            append_provider_diagnostic(
                dir,
                json!({
                    "event": "oauth", "provider": provider, "attempt": attempt,
                    "stage": stage, "details": details,
                }),
            );
        }
    }

    fn oauth_json(
        &self,
        provider: &str,
        attempt: u64,
        stage: &str,
        request: reqwest::blocking::RequestBuilder,
    ) -> Option<(reqwest::StatusCode, Option<Value>)> {
        let started = Instant::now();
        let response = match request.send() {
            Ok(response) => response,
            Err(error) => {
                let category = if error.is_timeout() {
                    "timeout"
                } else if error.is_connect() {
                    "connect"
                } else {
                    "transport"
                };
                self.oauth_diagnostic(
                    provider,
                    attempt,
                    stage,
                    json!({
                        "outcome": category, "durationMs": started.elapsed().as_millis() as u64,
                    }),
                );
                return None;
            }
        };
        let status = response.status();
        let parsed = response.json::<Value>();
        // OAuth error descriptions can echo codes/tokens. Retain only known codes.
        let oauth_error = match parsed
            .as_ref()
            .ok()
            .and_then(|v| v.get("error"))
            .and_then(Value::as_str)
        {
            Some(
                code @ ("authorization_pending"
                | "slow_down"
                | "access_denied"
                | "expired_token"
                | "invalid_grant"
                | "invalid_client"
                | "invalid_request"
                | "unsupported_grant_type"
                | "invalid_scope"
                | "server_error"
                | "temporarily_unavailable"),
            ) => Some(code),
            Some(_) => Some("unrecognized"),
            None => None,
        };
        self.oauth_diagnostic(provider, attempt, stage, json!({
            "outcome": if !status.is_success() { "http_error" }
                else if parsed.is_err() { "invalid_json" }
                else if oauth_error.is_some() { "oauth_error" } else { "response_received" },
            "httpStatus": status.as_u16(), "oauthError": oauth_error, "jsonValid": parsed.is_ok(),
            "durationMs": started.elapsed().as_millis() as u64,
        }));
        Some((status, parsed.ok()))
    }

    fn oauth_client() -> Option<reqwest::blocking::Client> {
        let builder = reqwest::blocking::Client::builder()
            .timeout(std::time::Duration::from_secs(6))
            .redirect(reqwest::redirect::Policy::none())
            .https_only(!cfg!(test));
        #[cfg(test)]
        let builder = builder.no_proxy();
        builder.build().ok()
    }

    fn start_xai_oauth(
        &self,
        http: Option<&reqwest::blocking::Client>,
        discovery_url: &str,
        open_browser: bool,
    ) -> Value {
        let generation = self.begin_device_oauth("xai");
        let now_ms = oauth_now_ms();
        self.oauth_diagnostic(
            "xai",
            now_ms,
            "start",
            json!({
                "clientReady": http.is_some(), "openBrowserRequested": open_browser,
            }),
        );
        let Some(http) = http else {
            return json!({"ok": false, "error": "Could not start Grok sign-in."});
        };
        let Some((_, Some(discovery))) = self
            .oauth_json("xai", now_ms, "discovery", http.get(discovery_url))
            .filter(|(status, _)| status.is_success())
        else {
            return json!({"ok": false, "error": "Could not reach Grok’s sign-in service. Try again."});
        };
        let device_endpoint = xai_https_field(&discovery, "device_authorization_endpoint");
        let token_endpoint = xai_https_field(&discovery, "token_endpoint");
        self.oauth_diagnostic(
            "xai",
            now_ms,
            "discovery_fields",
            json!({
                "deviceEndpointPresent": device_endpoint.is_some(),
                "tokenEndpointPresent": token_endpoint.is_some(),
            }),
        );
        let (Some(device_endpoint), Some(token_endpoint)) = (device_endpoint, token_endpoint)
        else {
            return json!({"ok": false, "error": "Grok returned incomplete sign-in settings. Try again."});
        };
        let Some((_, Some(device))) = self
            .oauth_json(
                "xai",
                now_ms,
                "device_authorization",
                http.post(device_endpoint).form(&[
                    ("client_id", XAI_OAUTH_CLIENT_ID),
                    ("scope", XAI_OAUTH_SCOPE),
                ]),
            )
            .filter(|(status, _)| status.is_success())
        else {
            return json!({"ok": false, "error": "Grok could not start sign-in. Try again."});
        };
        self.accept_xai_device(device, token_endpoint, generation, now_ms, open_browser)
    }

    fn begin_device_oauth(&self, provider: &str) -> u64 {
        let mut generations = self.device_oauth_generations.lock();
        let generation = generations.entry(provider.into()).or_default();
        *generation += 1;
        self.pending_oauth.write().remove(provider);
        *generation
    }

    fn register_device_oauth(
        &self,
        provider: &str,
        generation: u64,
        session: PendingOAuthSession,
    ) -> bool {
        let generations = self.device_oauth_generations.lock();
        if generations.get(provider) != Some(&generation) {
            return false;
        }
        self.pending_oauth.write().insert(provider.into(), session);
        true
    }

    fn accept_xai_device(
        &self,
        device: Value,
        token_endpoint: url::Url,
        generation: u64,
        now_ms: u64,
        open_browser: bool,
    ) -> Value {
        let Some(device) = XaiDeviceAuthorization::parse(&device) else {
            self.oauth_diagnostic(
                "xai",
                now_ms,
                "initiation_result",
                json!({"deviceResponseValid": false}),
            );
            return json!({"ok": false, "error": "Grok returned an incomplete sign-in link. Try again."});
        };
        self.oauth_diagnostic(
            "xai",
            now_ms,
            "initiation_result",
            json!({
                "deviceResponseValid": true, "prefilled": device.prefilled,
            }),
        );
        let state = Uuid::new_v4().simple().to_string();
        let expires_at_ms = oauth_now_ms().saturating_add(device.expires_ms);
        let session = PendingOAuthSession {
            state: state.clone(),
            user_code: device.user_code.clone(),
            device_id: device.device_code,
            token_endpoint: token_endpoint.to_string(),
            created_at_ms: now_ms,
            expires_at_ms,
        };
        if !self.register_device_oauth("xai", generation, session) {
            return json!({"ok": false, "error": "A newer Grok sign-in attempt has started."});
        }
        if open_browser && !cfg!(test) && std::env::var("QUIXI_E2E_TEST").is_err() {
            let spawned = std::process::Command::new("open")
                .arg(&device.verification_url)
                .spawn()
                .is_ok();
            self.oauth_diagnostic(
                "xai",
                now_ms,
                "browser_launch",
                json!({"processSpawned": spawned}),
            );
        }
        json!({
            "ok": true,
            "providerId": "xai",
            "userCode": if device.prefilled { None } else { Some(device.user_code) },
            "verificationUrl": device.verification_url,
            "authorizeUrl": device.verification_url,
            "pollIntervalMs": device.interval_ms,
            "expiresInMs": device.expires_ms,
            "state": state,
        })
    }

    /// Starts the provider's device authorization flow. The desktop owns browser launch.
    pub fn start_oauth(&self, body: &Value) -> Value {
        match body["providerId"].as_str().unwrap_or("openai") {
            "xai" => self.start_xai_oauth(
                Self::oauth_client().as_ref(),
                XAI_OAUTH_DISCOVERY_URL,
                body["openBrowser"].as_bool().unwrap_or(false),
            ),
            "openai" => self.start_openai_oauth(
                Self::oauth_client().as_ref(),
                OPENAI_CODEX_DEVICE_USERCODE_URL,
            ),
            _ => json!({"ok": false, "error": "This provider does not support account sign-in."}),
        }
    }

    fn start_openai_oauth(
        &self,
        http: Option<&reqwest::blocking::Client>,
        endpoint: &str,
    ) -> Value {
        let generation = self.begin_device_oauth("openai");
        let attempt = oauth_now_ms();
        self.oauth_diagnostic(
            "openai",
            attempt,
            "start",
            json!({"clientReady": http.is_some()}),
        );
        let Some((status, Some(body))) = http.and_then(|http| {
            self.oauth_json(
                "openai",
                attempt,
                "device_authorization",
                http.post(endpoint)
                    .json(&json!({"client_id": OPENAI_CODEX_CLIENT_ID})),
            )
        }) else {
            return json!({"ok": false, "error": "Could not reach ChatGPT sign-in. Try again."});
        };
        if !status.is_success() {
            return json!({"ok": false, "error": "Could not start ChatGPT sign-in. Make sure device code authorization is enabled in your ChatGPT security settings, then try again."});
        }
        let Some((device_id, code)) = nonempty_field(&body, "device_auth_id")
            .zip(nonempty_field(&body, "user_code").or_else(|| nonempty_field(&body, "usercode")))
        else {
            return json!({"ok": false, "error": "ChatGPT returned an incomplete sign-in response. Try again."});
        };
        let state = Uuid::new_v4().simple().to_string();
        let expires_ms = oauth_seconds_ms(&body, "expires_in", 900);
        let session = PendingOAuthSession {
            state: state.clone(),
            user_code: code.into(),
            device_id: device_id.into(),
            token_endpoint: OPENAI_CODEX_DEVICE_TOKEN_URL.into(),
            created_at_ms: attempt,
            expires_at_ms: oauth_now_ms().saturating_add(expires_ms),
        };
        if !self.register_device_oauth("openai", generation, session) {
            return json!({"ok": false, "error": "A newer ChatGPT sign-in attempt has started."});
        }
        json!({"ok": true, "providerId": "openai", "verificationUrl": OPENAI_CODEX_DEVICE_VERIFICATION_URL,
            "userCode": code, "pollIntervalMs": oauth_seconds_ms(&body, "interval", 5),
            "expiresInMs": expires_ms, "state": state})
    }

    // Codex device auth is a two-step exchange: approval returns a code and a
    // verifier, not a credential. Only /oauth/token can issue the access token.
    fn poll_openai_device(
        &self,
        http: &reqwest::blocking::Client,
        session: &PendingOAuthSession,
        exchange_endpoint: &str,
    ) -> DevicePoll {
        let attempt = session.created_at_ms;
        let response = self.oauth_json(
            "openai",
            attempt,
            "token_poll",
            http.post(&session.token_endpoint).json(&json!({
                "device_auth_id": session.device_id, "user_code": session.user_code,
            })),
        );
        let Some((status, body)) = response else {
            return DevicePoll::Retry;
        };
        if let Some(error) = body.as_ref().and_then(|body| nonempty_field(body, "error")) {
            match error {
                "access_denied" => return DevicePoll::Denied,
                "expired_token" => return DevicePoll::Expired,
                _ => {}
            }
        }
        match status.as_u16() {
            403 | 404 => return DevicePoll::Pending,
            429 => return DevicePoll::SlowDown,
            408 | 500..=599 => return DevicePoll::Retry,
            _ => {}
        }
        if !status.is_success() {
            return DevicePoll::parse(Some((status, body)));
        }
        let Some(body) = body else {
            return DevicePoll::Failed;
        };
        if body.get("error").is_some() {
            return DevicePoll::parse(Some((status, Some(body))));
        }
        let Some((code, verifier)) =
            nonempty_field(&body, "authorization_code").zip(nonempty_field(&body, "code_verifier"))
        else {
            return DevicePoll::Failed;
        };
        if session.expires_at_ms <= oauth_now_ms() {
            return DevicePoll::Expired;
        }
        let response = self.oauth_json(
            "openai",
            attempt,
            "token_exchange",
            http.post(exchange_endpoint).form(&[
                ("grant_type", "authorization_code"),
                ("client_id", OPENAI_CODEX_CLIENT_ID),
                ("code", code),
                ("code_verifier", verifier),
                ("redirect_uri", OPENAI_CODEX_DEVICE_REDIRECT_URI),
            ]),
        );
        match DevicePoll::parse(response) {
            result @ (DevicePoll::Authorized { .. } | DevicePoll::Expired | DevicePoll::Denied) => {
                result
            }
            _ => DevicePoll::Failed, // An exchange failure may have consumed the one-time code.
        }
    }

    pub fn complete_or_poll_oauth(&self, body: &Value) -> Value {
        self.poll_device_oauth(body, OPENAI_CODEX_TOKEN_URL)
    }

    fn poll_device_oauth(&self, body: &Value, codex_exchange_endpoint: &str) -> Value {
        let provider = body["providerId"].as_str().unwrap_or("openai");
        let label = match provider {
            "openai" => "ChatGPT",
            "xai" => "Grok",
            _ => {
                return json!({"status": "failed", "error": "This provider does not support account sign-in."})
            }
        };
        let requested_state = body.get("state").and_then(Value::as_str);
        let matches_request =
            |session: &PendingOAuthSession| requested_state == Some(session.state.as_str());
        if body.get("cancel").and_then(Value::as_bool) == Some(true) {
            let mut sessions = self.pending_oauth.write();
            if sessions.get(provider).is_some_and(matches_request) {
                let session = sessions.remove(provider).unwrap();
                self.oauth_diagnostic(
                    provider,
                    session.created_at_ms,
                    "poll_result",
                    json!({"outcome": "cancelled"}),
                );
            }
            return json!({"status": "cancelled"});
        }

        let session = self
            .pending_oauth
            .read()
            .get(provider)
            .filter(|s| matches_request(s))
            .cloned();
        let client = session
            .as_ref()
            .filter(|s| s.expires_at_ms > oauth_now_ms())
            .and_then(|_| Self::oauth_client());
        let attempt = session.as_ref().map_or(0, |s| s.created_at_ms);
        self.oauth_diagnostic(provider, attempt, "poll", json!({
            "sessionPresent": session.is_some(), "clientReady": client.is_some(),
            "sessionAgeMs": session.as_ref().map(|s| oauth_now_ms().saturating_sub(s.created_at_ms)),
        }));
        let Some(session) = session else {
            return self.device_poll_result(
                provider,
                attempt,
                json!({"status": "expired", "error": "Sign-in is no longer active. Try again."}),
            );
        };

        let result = if session.expires_at_ms <= oauth_now_ms() {
            DevicePoll::Expired
        } else if provider == "openai" {
            client.as_ref().map_or(DevicePoll::Retry, |http| {
                self.poll_openai_device(http, &session, codex_exchange_endpoint)
            })
        } else {
            let response = client.as_ref().and_then(|http| {
                self.oauth_json(
                    provider,
                    attempt,
                    "token_poll",
                    http.post(&session.token_endpoint).form(&[
                        ("grant_type", XAI_DEVICE_GRANT_TYPE),
                        ("client_id", XAI_OAUTH_CLIENT_ID),
                        ("device_code", session.device_id.as_str()),
                    ]),
                )
            });
            DevicePoll::parse(response)
        };

        // A new start or cancellation during the HTTP exchange invalidates its result.
        // Keep the attempt lock through a successful commit so a concurrent start or
        // cancel cannot interleave between validating the attempt and saving its token.
        let mut sessions = self.pending_oauth.write();
        if !sessions.get(provider).is_some_and(matches_request) {
            return self.device_poll_result(
                provider,
                attempt,
                json!({"status": "cancelled", "error": "Sign-in is no longer active. Try again."}),
            );
        }
        let result = if session.expires_at_ms <= oauth_now_ms() {
            DevicePoll::Expired
        } else {
            result
        };
        if !matches!(
            result,
            DevicePoll::Pending | DevicePoll::SlowDown | DevicePoll::Retry
        ) {
            sessions.remove(provider);
        }
        let reply = match result {
            DevicePoll::Authorized {
                access,
                refresh,
                expires_ms,
            } => self.save_device_oauth(provider, attempt, access, refresh, expires_ms),
            _ => result.reply(label).unwrap(),
        };
        drop(sessions);
        self.device_poll_result(provider, attempt, reply)
    }

    fn device_poll_result(&self, provider: &str, attempt: u64, reply: Value) -> Value {
        self.oauth_diagnostic(
            provider,
            attempt,
            "poll_result",
            json!({"outcome": reply["status"]}),
        );
        reply
    }

    fn save_device_oauth(
        &self,
        provider: &str,
        attempt: u64,
        access: String,
        refresh: String,
        expires_ms: u64,
    ) -> Value {
        let label = if provider == "openai" {
            "ChatGPT Plus/Pro (Codex OAuth)"
        } else {
            "SuperGrok / X Account (OAuth)"
        };
        self.oauth_diagnostic(
            provider,
            attempt,
            "token_response",
            json!({
                "accessTokenPresent": true, "refreshTokenPresent": !refresh.is_empty(),
            }),
        );
        let outcome = {
            let _writer = self.persist_lock.lock();
            let mut current = self.state.write();
            let mut candidate = current.clone();
            if self.credential_load_failed {
                "skipped_load_failed"
            } else if let Some(entry) = candidate.providers.iter_mut().find(|p| p.id == provider) {
                entry.auth_mode = "oauth".into();
                if provider == "xai" { entry.base_url = "https://api.x.ai/v1".into(); }
                Self::ensure_available_model(entry);
                entry.oauth_access_token = access.clone();
                entry.oauth_refresh_token = refresh;
                entry.oauth_account_label = Some(label.into());
                entry.oauth_expires_ms = Some(oauth_now_ms().saturating_add(expires_ms));
                entry.api_key_masked = format!("OAuth · {label}");
                entry.configured = true;
                entry.last_tested_ok = None;
                entry.last_latency_ms = None;
                candidate.active_provider = provider.into();
                if !entry.selected_model.is_empty() {
                    candidate.active_model = entry.selected_model.clone();
                }
                let error = self.write_state(&candidate).err();
                let written = error.is_none();
                *self.credential_error.write() = error;
                if !written {
                    "failed"
                } else if !self.oauth_token_saved(provider, &access) {
                    "read_back_failed"
                } else {
                    *current = candidate;
                    "saved"
                }
            } else {
                "failed"
            }
        };
        let saved = outcome == "saved";
        self.oauth_diagnostic(
            provider,
            attempt,
            "credential_persistence",
            json!({
                "outcome": outcome, "readBackVerified": saved,
            }),
        );
        if !saved {
            return json!({"status": "failed", "error": "Sign-in was approved, but QuixiDesk couldn’t verify the saved credential. Try again."});
        }
        self.oauth_diagnostic(
            provider,
            attempt,
            "authorized",
            json!({
                "tokenReceived": true, "apiAuthenticationVerified": false,
            }),
        );
        json!({"status": "authorized", "providerId": provider, "accountLabel": label, "state": self.get_public_state()})
    }
    fn oauth_token_saved(&self, provider_id: &str, access: &str) -> bool {
        fs::read(&self.config_path)
            .ok()
            .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
            .and_then(|document| crate::credentials::open(&self.config_path, document).ok())
            .and_then(|document| document.get("providers").and_then(Value::as_array).cloned())
            .is_some_and(|providers| {
                providers.iter().any(|entry| {
                    entry.get("id").and_then(Value::as_str) == Some(provider_id)
                        && entry.get("oauthAccessToken").and_then(Value::as_str) == Some(access)
                        && !access.is_empty()
                })
            })
    }

    /// Extracts `chatgpt_account_id` from an OpenAI Codex OAuth JWT access token.
    pub fn extract_chatgpt_account_id(access_token: &str) -> Option<String> {
        let parts: Vec<&str> = access_token.split('.').collect();
        if parts.len() != 3 {
            return None;
        }
        let payload_b64 = parts[1].trim_end_matches('=');
        let decoded = URL_SAFE_NO_PAD.decode(payload_b64).ok()?;
        let claims: Value = serde_json::from_slice(&decoded).ok()?;
        claims
            .get("https://api.openai.com/auth")
            .and_then(|a| a.get("chatgpt_account_id"))
            .and_then(|id| id.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
    }

    /// Queries `https://chatgpt.com/backend-api/codex/models?client_version=1.0.0` to discover
    /// the picker-visible Codex models supported by the user's ChatGPT subscription.
    pub fn fetch_codex_models(http: &reqwest::blocking::Client, access_token: &str) -> Vec<String> {
        let Some(account_id) = Self::extract_chatgpt_account_id(access_token) else {
            return Vec::new();
        };
        let Ok(resp) = http
            .get("https://chatgpt.com/backend-api/codex/models?client_version=1.0.0")
            .header("Authorization", format!("Bearer {}", access_token))
            .header("ChatGPT-Account-ID", &account_id)
            .header("Accept", "application/json")
            .header("User-Agent", "codex_cli_rs/0.1.0")
            .send()
        else {
            return Vec::new();
        };
        if !resp.status().is_success() {
            return Vec::new();
        }
        let Ok(data) = resp.json::<Value>() else {
            return Vec::new();
        };
        let Some(rows) = data.get("models").and_then(|v| v.as_array()) else {
            return Vec::new();
        };
        let mut models = Vec::new();
        for row in rows {
            let vis = row
                .get("visibility")
                .and_then(|v| v.as_str())
                .unwrap_or("list")
                .to_ascii_lowercase();
            if vis != "list" {
                continue;
            }
            if row.get("show_in_picker").and_then(|v| v.as_bool()) == Some(false)
                || row.get("supported_in_api").and_then(|v| v.as_bool()) == Some(false)
            {
                continue;
            }
            if let Some(slug) = row
                .get("slug")
                .or_else(|| row.get("id"))
                .and_then(|v| v.as_str())
            {
                if !slug.is_empty() && !models.contains(&slug.to_string()) {
                    models.push(slug.to_string());
                }
            }
        }
        models
    }

    /// Refreshes the OpenAI Codex OAuth token using the stored `oauth_refresh_token`.
    pub fn refresh_codex_token(&self, http: &reqwest::blocking::Client) -> Option<String> {
        let refresh_token = {
            let st = self.state.read();
            st.providers
                .iter()
                .find(|p| p.id == "openai")
                .map(|p| p.oauth_refresh_token.clone())
                .unwrap_or_default()
        };
        if refresh_token.is_empty() || refresh_token.starts_with("refresh_") {
            return None;
        }
        let resp = http
            .post(OPENAI_CODEX_TOKEN_URL)
            .form(&[
                ("grant_type", "refresh_token"),
                ("refresh_token", refresh_token.as_str()),
                ("client_id", OPENAI_CODEX_CLIENT_ID),
            ])
            .send()
            .ok()?;
        if !resp.status().is_success() {
            return None;
        }
        let data: Value = resp.json().ok()?;
        let new_access = data.get("access_token")?.as_str()?.to_string();
        let new_refresh = data
            .get("refresh_token")
            .and_then(|v| v.as_str())
            .unwrap_or(&refresh_token)
            .to_string();
        let expires_in = data
            .get("expires_in")
            .and_then(|v| v.as_u64())
            .unwrap_or(3600);
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        {
            let mut st = self.state.write();
            if let Some(entry) = st.providers.iter_mut().find(|p| p.id == "openai") {
                entry.oauth_access_token = new_access.clone();
                entry.oauth_refresh_token = new_refresh;
                entry.oauth_expires_ms = Some(now_ms + expires_in * 1000);
            }
        }
        self.persist();
        Some(new_access)
    }

    /// Calls `https://chatgpt.com/backend-api/codex/responses` using the OpenAI Codex Responses SSE wire protocol,
    /// streaming each token delta in real time to `on_delta`.
    fn call_codex_responses_streaming<F>(
        http: &reqwest::blocking::Client,
        access_token: &str,
        account_id: &str,
        model: &str,
        sys_prompt: &str,
        history: &[(String, String)],
        prompt: &str,
        on_delta: &mut F,
    ) -> Result<String, (u16, String)>
    where
        F: FnMut(&str),
    {
        use std::io::BufReader;

        let mut input_items = Vec::new();
        for (role, text) in history {
            if text.trim().is_empty() {
                continue;
            }
            let r = if role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            let content_type = if r == "assistant" {
                "output_text"
            } else {
                "input_text"
            };
            input_items.push(json!({
                "type": "message",
                "role": r,
                "content": [{ "type": content_type, "text": text }]
            }));
        }
        if input_items.is_empty()
            || history
                .last()
                .map(|(r, t)| r != "user" || t != prompt)
                .unwrap_or(true)
        {
            input_items.push(json!({
                "type": "message",
                "role": "user",
                "content": [{ "type": "input_text", "text": prompt }]
            }));
        }

        let payload = json!({
            "model": model,
            "instructions": sys_prompt,
            "input": input_items,
            "store": false,
            "stream": true
        });

        let resp = http
            .post("https://chatgpt.com/backend-api/codex/responses")
            .header("Authorization", format!("Bearer {}", access_token))
            .header("ChatGPT-Account-Id", account_id)
            .header("originator", "codex_cli_rs")
            .header("User-Agent", "codex_cli_rs/0.1.0")
            .header("Content-Type", "application/json")
            .header("Accept", "text/event-stream")
            .json(&payload)
            .send()
            .map_err(|e| (0u16, format!("Network error calling Codex backend: {}", e)))?;

        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            let body_text = resp.text().unwrap_or_default();
            return Err((status, body_text));
        }

        let mut delta_acc = String::new();
        let mut completed_fallback = String::new();
        let reader = BufReader::new(resp);

        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if let Some(data_str) = trimmed.strip_prefix("data:") {
                let data_str = data_str.trim();
                if data_str.is_empty() || data_str == "[DONE]" {
                    continue;
                }
                if let Ok(ev) = serde_json::from_str::<Value>(data_str) {
                    let ev_type = ev.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if ev_type == "response.output_text.delta" {
                        if let Some(d) = ev.get("delta").and_then(|v| v.as_str()) {
                            if !d.is_empty() {
                                delta_acc.push_str(d);
                                on_delta(d);
                            }
                        }
                    } else if ev_type == "response.completed" && delta_acc.is_empty() {
                        if let Some(outputs) =
                            ev.pointer("/response/output").and_then(|v| v.as_array())
                        {
                            for item in outputs {
                                if item.get("type").and_then(|v| v.as_str()) == Some("message") {
                                    if let Some(parts) =
                                        item.get("content").and_then(|v| v.as_array())
                                    {
                                        for part in parts {
                                            if let Some(t) =
                                                part.get("text").and_then(|v| v.as_str())
                                            {
                                                completed_fallback.push_str(t);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        let final_reply = if !delta_acc.trim().is_empty() {
            delta_acc
        } else {
            if !completed_fallback.is_empty() {
                on_delta(&completed_fallback);
            }
            completed_fallback
        };
        Ok(final_reply)
    }

    /// Returns whether a `ProviderModelInfo` is available for the provider's current `auth_mode`.
    fn is_model_available_for_provider(entry: &ProviderEntry, m: &ProviderModelInfo) -> bool {
        if entry.id == "openai" {
            if entry.auth_mode == "oauth" {
                return !m.label.contains("(Platform API)");
            } else {
                return !m.label.contains("(Codex OAuth)");
            }
        }
        true
    }

    /// Formats a clean display name for the model selector dropdown & composer pill.
    fn clean_model_display_name(m: &ProviderModelInfo) -> String {
        let stripped = m
            .label
            .replace(" (Codex OAuth)", "")
            .replace(" (Platform API)", "")
            .trim()
            .to_string();
        if stripped.is_empty() {
            m.id.clone()
        } else {
            stripped
        }
    }

    /// Resolves a requested model ID against the currently connected providers.
    /// Never returns an unconnected model (like `claude-sonnet-4-6` when Anthropic is not connected).
    pub fn resolve_connected_model(&self, requested: Option<&str>) -> String {
        let st = self.state.read();
        let mut connected_models: Vec<String> = Vec::new();
        for p in st.providers.iter().filter(|p| p.configured) {
            for m in &p.models {
                if Self::is_model_available_for_provider(p, m) && !connected_models.contains(&m.id)
                {
                    connected_models.push(m.id.clone());
                }
            }
            if !p.selected_model.is_empty() && !connected_models.contains(&p.selected_model) {
                connected_models.push(p.selected_model.clone());
            }
        }

        if connected_models.is_empty() {
            return requested
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| st.active_model.clone());
        }

        if let Some(req) = requested.filter(|s| !s.trim().is_empty()) {
            if connected_models.iter().any(|m| m == req) {
                return req.to_string();
            }
        }

        if connected_models.iter().any(|m| m == &st.active_model) {
            return st.active_model.clone();
        }

        if let Some(active_p) = st
            .providers
            .iter()
            .find(|p| p.id == st.active_provider && p.configured)
        {
            if !active_p.selected_model.is_empty() {
                return active_p.selected_model.clone();
            }
        }

        connected_models[0].clone()
    }

    /// Updates the active model (and its owning connected provider) when the user selects a model in the UI dropdown.
    pub fn select_model(&self, model_id: &str) -> String {
        let trimmed = model_id.trim();
        if trimmed.is_empty() {
            return self.resolve_connected_model(None);
        }
        let mut st = self.state.write();
        let mut matched_provider_id: Option<String> = None;

        // Prefer the active provider when multiple catalogs contain the same model.
        let active = st.active_provider.clone();
        if let Some(p) = st.providers.iter_mut()
            .filter(|p| p.configured && (p.selected_model == trimmed || p.models.iter().any(|m| m.id == trimmed)))
            .min_by_key(|p| p.id != active)
        {
            p.selected_model = trimmed.to_string();
            matched_provider_id = Some(p.id.clone());
        }

        // 2. If no configured provider matched, check if active_provider is configured (custom model)
        if matched_provider_id.is_none() {
            let active_id = st.active_provider.clone();
            if let Some(p) = st
                .providers
                .iter_mut()
                .find(|p| p.id == active_id && p.configured)
            {
                p.selected_model = trimmed.to_string();
                matched_provider_id = Some(p.id.clone());
            }
        }

        if let Some(pid) = matched_provider_id {
            st.active_provider = pid;
            st.active_model = trimmed.to_string();
            drop(st);
            self.persist();
            return trimmed.to_string();
        }
        drop(st);
        self.resolve_connected_model(None)
    }

    /// Dynamically builds `(model_selector_config, model_selector_state, active_model)` from all connected providers
    /// in the exact schema expected by `ion-dist` (`shared-182-BI1KJccu.js` `sH` / `vH`).
    pub fn build_model_selector_payload(&self) -> (Value, Value, String) {
        let active_model = self.resolve_connected_model(None);
        let st = self.state.read();

        let configured_providers: Vec<&ProviderEntry> =
            st.providers.iter().filter(|p| p.configured).collect();

        let providers_to_list: Vec<&ProviderEntry> = if !configured_providers.is_empty() {
            configured_providers
        } else {
            st.providers
                .iter()
                .filter(|p| p.id == st.active_provider)
                .collect()
        };

        let multi_provider = providers_to_list.len() > 1;
        let mut cowork_models = Vec::new();
        let mut code_models = Vec::new();
        let mut chat_models = Vec::new();
        let mut seen_ids = Vec::new();

        for p in &providers_to_list {
            for m in &p.models {
                if !Self::is_model_available_for_provider(p, m) {
                    continue;
                }
                if seen_ids.contains(&m.id) {
                    continue;
                }
                seen_ids.push(m.id.clone());

                let clean_name = Self::clean_model_display_name(m);
                let display_name = if multi_provider {
                    format!("{} · {}", p.name, clean_name)
                } else {
                    clean_name
                };
                let desc = format!("{} · {}K context", p.name, m.context_window / 1000);

                cowork_models.push(json!({
                    "id": m.id,
                    "name": display_name,
                    "description": desc,
                    "group": "main",
                    "badge": null,
                    "has_1m_context": m.context_window >= 1_000_000,
                    "context_window": m.context_window,
                    "Display": null,
                    "thinking": {
                        "type": "effort_and_mode",
                        "effort_options": [
                            { "effort": "low", "title": "Low", "description": "Fast responses", "badge": null, "recommended": false },
                            { "effort": "medium", "title": "Medium", "description": "Balanced speed and depth", "badge": null, "recommended": true },
                            { "effort": "high", "title": "High", "description": "Deeper reasoning", "badge": null, "recommended": false },
                            { "effort": "max", "title": "Max", "description": "Maximum reasoning effort", "badge": null, "recommended": false }
                        ],
                        "mode_options": [
                            { "mode": "adaptive", "title": "Adaptive", "description": "Thinks when needed", "badge": null, "recommended": true },
                            { "mode": "extended", "title": "Extended", "description": "Always uses extended thinking", "badge": null, "recommended": false },
                            { "mode": "off", "title": "Off", "description": null, "badge": null, "recommended": false }
                        ]
                    }
                }));

                code_models.push(json!({
                    "id": m.id,
                    "name": display_name,
                    "description": desc,
                    "group": "main",
                    "badge": null,
                    "has_1m_context": m.context_window >= 1_000_000,
                    "context_window": m.context_window,
                    "Display": null,
                    "thinking": {
                        "type": "effort",
                        "effort_options": [
                            { "effort": "low", "title": "Low", "description": null, "badge": null, "recommended": false },
                            { "effort": "medium", "title": "Medium", "description": null, "badge": null, "recommended": true },
                            { "effort": "high", "title": "High", "description": null, "badge": null, "recommended": false },
                            { "effort": "max", "title": "Max", "description": null, "badge": null, "recommended": false }
                        ]
                    }
                }));

                chat_models.push(json!({
                    "id": m.id,
                    "name": display_name,
                    "description": desc,
                    "group": "main",
                    "badge": null,
                    "has_1m_context": m.context_window >= 1_000_000,
                    "context_window": m.context_window,
                    "Display": null,
                    "thinking": {
                        "type": "effort_and_mode",
                        "effort_options": [
                            { "effort": "low", "title": "Low", "description": "Fast responses", "badge": null, "recommended": false },
                            { "effort": "medium", "title": "Medium", "description": "Balanced speed and depth", "badge": null, "recommended": true },
                            { "effort": "high", "title": "High", "description": "Deeper reasoning", "badge": null, "recommended": false },
                            { "effort": "max", "title": "Max", "description": "Maximum reasoning effort", "badge": null, "recommended": false }
                        ],
                        "mode_options": [
                            { "mode": "adaptive", "title": "Adaptive", "description": "Thinks when needed", "badge": null, "recommended": true },
                            { "mode": "extended", "title": "Extended", "description": "Always uses extended thinking", "badge": null, "recommended": false },
                            { "mode": "off", "title": "Off", "description": null, "badge": null, "recommended": false }
                        ]
                    }
                }));
            }
        }

        let config = json!([
            {
                "id": "cowork",
                "models": cowork_models,
                "default_model": active_model,
                "default_thinking": { "type": "effort", "effort": "medium" }
            },
            {
                "id": "code",
                "models": code_models,
                "default_model": active_model,
                "default_thinking": { "type": "effort", "effort": "medium" }
            },
            {
                "id": "chat",
                "models": chat_models,
                "default_model": active_model,
                "default_thinking": { "type": "effort", "effort": "medium" }
            }
        ]);

        let state = json!([
            {
                "id": "chat",
                "model": active_model,
                "selection_source": "user_setting",
                "thinking": { "type": "effort", "effort": "medium" },
                "thinking_by_model": null
            },
            {
                "id": "cowork",
                "model": active_model,
                "selection_source": "user_setting",
                "thinking": { "type": "effort", "effort": "medium" },
                "thinking_by_model": null
            },
            {
                "id": "code",
                "model": active_model,
                "selection_source": "user_setting",
                "thinking": { "type": "effort", "effort": "medium" },
                "thinking_by_model": null
            }
        ]);

        (config, state, active_model)
    }

    // Sybil, OpenRouter and custom gateways can advertise identical model IDs.
    // Prefer the selected gateway, then retain catalog order among other matches.
    fn completion_provider<'a>(st: &'a ProvidersStateFile, model: &str) -> Option<&'a ProviderEntry> {
        let mut configured = st.providers.iter().filter(|p| p.configured);
        let active = configured.clone().find(|p| p.id == st.active_provider);
        active.into_iter().chain(configured.clone()).find(|p| {
            p.selected_model == model || p.models.iter().any(|m| {
                m.id == model && Self::is_model_available_for_provider(p, m)
            })
        }).or(active).or_else(|| configured.next())
    }

    /// Attempts a live completion against the active configured provider, returning `Some((reply, provider_name, model_id))`.
    pub fn try_live_completion(
        &self,
        prompt: &str,
        cwd: &str,
        history: &[(String, String)],
    ) -> Option<(String, String, String)> {
        self.try_live_completion_streaming(prompt, cwd, history, None, |_| {})
    }

    /// Attempts a live streaming completion against the connected provider that owns `model_override` (or the active provider),
    /// invoking `on_delta` in real time as each token delta arrives.
    pub fn try_live_completion_streaming<F>(
        &self,
        prompt: &str,
        cwd: &str,
        history: &[(String, String)],
        model_override: Option<&str>,
        on_chunk: F,
    ) -> Option<(String, String, String)>
    where
        F: FnMut(StreamChunk),
    {
        self.try_live_completion_with_context(prompt, cwd, history, model_override, "", on_chunk)
    }

    pub(crate) fn try_live_completion_with_context<F>(
        &self,
        prompt: &str,
        cwd: &str,
        history: &[(String, String)],
        model_override: Option<&str>,
        context: &str,
        mut on_chunk: F,
    ) -> Option<(String, String, String)>
    where
        F: FnMut(StreamChunk),
    {
        // Adapter for the text-only SSE readers below.
        macro_rules! on_delta {
            () => {};
            ($text:expr) => {
                on_chunk(StreamChunk::Text(($text).to_string()))
            };
        }
        use std::io::BufReader;

        let resolved_model = self.resolve_connected_model(model_override);
        let (provider_id, provider_name, mut model_id, base_url, api_format, auth_mode, mut credential) = {
            let st = self.state.read();
            let entry = Self::completion_provider(&st, &resolved_model)?;

            let cred = if entry.auth_mode == "oauth" {
                entry.oauth_access_token.clone()
            } else {
                entry.api_key_raw.clone()
            };

            let chosen_model = if entry.models.iter().any(|m| m.id == resolved_model)
                || entry.selected_model == resolved_model
            {
                resolved_model
            } else {
                entry.selected_model.clone()
            };

            (
                entry.id.clone(),
                entry.name.clone(),
                chosen_model,
                entry.base_url.trim_end_matches('/').to_string(),
                entry.api_format.clone(),
                entry.auth_mode.clone(),
                cred,
            )
        };

        // NOTE: a total request timeout used to cut long answers (and DeepSeek thinking
        // turns) off mid-stream, which then fell through to the canned fallback reply.
        // Bound the connect phase and keep a generous outer cap instead.
        let http = reqwest::blocking::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(15))
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .ok()?;

        // Text-only connections must not claim filesystem or command access.
        let sys_prompt = if context.is_empty() {
            crate::prompt_context::text_only(cwd, "")
        } else {
            context.to_owned()
        };

        // 1. OpenAI Codex OAuth (`chatgpt.com/backend-api/codex/responses` SSE stream)
        if provider_id == "openai"
            && auth_mode == "oauth"
            && !credential.starts_with("oauth_")
        {
            if let Some(account_id) = Self::extract_chatgpt_account_id(&credential) {
                match Self::call_codex_responses_streaming(
                    &http,
                    &credential,
                    &account_id,
                    &model_id,
                    &sys_prompt,
                    history,
                    prompt,
                    &mut |t: &str| on_chunk(StreamChunk::Text(t.to_string())),
                ) {
                    Ok(reply) if !reply.trim().is_empty() => {
                        return Some((reply, provider_name, model_id));
                    }
                    Err((status, err_body)) => {
                        // On 401, refresh OAuth token and retry
                        if status == 401 {
                            if let Some(fresh_tok) = self.refresh_codex_token(&http) {
                                credential = fresh_tok;
                                if let Some(fresh_acct) =
                                    Self::extract_chatgpt_account_id(&credential)
                                {
                                    if let Ok(reply) = Self::call_codex_responses_streaming(
                                        &http,
                                        &credential,
                                        &fresh_acct,
                                        &model_id,
                                        &sys_prompt,
                                        history,
                                        prompt,
                                        &mut |t: &str| on_chunk(StreamChunk::Text(t.to_string())),
                                    ) {
                                        if !reply.trim().is_empty() {
                                            return Some((reply, provider_name, model_id));
                                        }
                                    }
                                }
                            }
                        }
                        // On 400 model_not_found / not supported, discover the account's live Codex models and retry immediately
                        if status == 400
                            && (err_body.contains("model_not_found")
                                || err_body.contains("not supported"))
                        {
                            let live_models = Self::fetch_codex_models(&http, &credential);
                            let fallback_model = live_models
                                .first()
                                .cloned()
                                .unwrap_or_else(|| "gpt-6.1-sol".to_string());
                            {
                                let mut st = self.state.write();
                                if let Some(entry) =
                                    st.providers.iter_mut().find(|p| p.id == "openai")
                                {
                                    for m_id in live_models.iter().rev() {
                                        if !entry.models.iter().any(|m| &m.id == m_id) {
                                            entry.models.insert(
                                                0,
                                                Self::model(
                                                    m_id,
                                                    &format!("{} (Codex OAuth)", m_id),
                                                    entry.context_window,
                                                    true,
                                                    true,
                                                ),
                                            );
                                        }
                                    }
                                    entry.selected_model = fallback_model.clone();
                                }
                                if st.active_provider == "openai" {
                                    st.active_model = fallback_model.clone();
                                }
                            }
                            self.persist();
                            model_id = fallback_model;
                            if let Ok(reply) = Self::call_codex_responses_streaming(
                                &http,
                                &credential,
                                &account_id,
                                &model_id,
                                &sys_prompt,
                                history,
                                prompt,
                                &mut |t: &str| on_chunk(StreamChunk::Text(t.to_string())),
                            ) {
                                if !reply.trim().is_empty() {
                                    return Some((reply, provider_name, model_id));
                                }
                            }
                        }
                        tracing::warn!(
                            "Codex OAuth completion error (HTTP {}): {}",
                            status,
                            err_body
                        );
                    }
                    _ => {}
                }
            }
        }

        // 2. Anthropic Messages API (`/v1/messages` with `"stream": true`)
        if api_format == "anthropic" && !credential.is_empty() && !credential.starts_with("oauth_")
        {
            let url = format!("{}/messages", base_url);
            let mut msgs = Vec::new();
            for (role, text) in history {
                if !text.trim().is_empty() {
                    msgs.push(json!({
                        "role": if role == "assistant" { "assistant" } else { "user" },
                        "content": text
                    }));
                }
            }
            if msgs.is_empty()
                || history
                    .last()
                    .map(|(r, t)| r != "user" || t != prompt)
                    .unwrap_or(true)
            {
                msgs.push(json!({ "role": "user", "content": prompt }));
            }
            let resp = http
                .post(&url)
                .header("x-api-key", &credential)
                .header("anthropic-version", "2023-06-01")
                .header("content-type", "application/json")
                .header("accept", "text/event-stream")
                .json(&json!({
                    "model": model_id,
                    "max_tokens": anthropic_output_budget(&model_id),
                    "system": sys_prompt,
                    "messages": msgs,
                    "stream": true
                }))
                .send();

            let resp = match resp {
                Ok(resp) => resp,
                Err(err) => {
                    let msg = format!(
                        "⚠️ {} request to `{}` failed before any data arrived: {}",
                        provider_name, url, err
                    );
                    tracing::warn!("{msg}");
                    return Some((msg, provider_name, model_id));
                }
            };

            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().unwrap_or_default();
                let msg = format!(
                    "⚠️ {} returned HTTP {} for model `{}`: {}",
                    provider_name,
                    status.as_u16(),
                    model_id,
                    body.chars().take(400).collect::<String>()
                );
                tracing::warn!("{msg}");
                return Some((msg, provider_name, model_id));
            }

            let turn = anthropic_stream_turn(BufReader::new(resp), &provider_name, &model_id, &mut on_chunk);
            return Some((turn.text, provider_name, model_id));
        } else if !base_url.is_empty()
            && (!credential.is_empty() || auth_mode == "local" || provider_id == "custom")
            && !credential.starts_with("oauth_")
        {
            // 3. OpenAI-Compatible Chat Completions API (`/v1/chat/completions` with `"stream": true`)
            let url = format!("{}/chat/completions", base_url);
            let mut req = http
                .post(&url)
                .header("content-type", "application/json")
                .header("accept", "text/event-stream");
            if !credential.is_empty() {
                req = req.header("Authorization", format!("Bearer {}", credential));
            }
            if provider_id == "openrouter" {
                req = req
                    .header("HTTP-Referer", "https://quixidesk.local")
                    .header("X-Title", "QuixiDesk");
            }
            let mut msgs = vec![json!({ "role": "system", "content": sys_prompt })];
            for (role, text) in history {
                if !text.trim().is_empty() {
                    msgs.push(json!({
                        "role": if role == "assistant" { "assistant" } else { "user" },
                        "content": text
                    }));
                }
            }
            if msgs.len() == 1
                || history
                    .last()
                    .map(|(r, t)| r != "user" || t != prompt)
                    .unwrap_or(true)
            {
                msgs.push(json!({ "role": "user", "content": prompt }));
            }
            let sent = req
                .json(&json!({
                    "model": model_id,
                    "messages": msgs,
                    "stream": true
                }))
                .send();

            let resp = match sent {
                Ok(resp) => resp,
                Err(err) => {
                    let msg = format!(
                        "⚠️ {} request to `{}` failed before any data arrived: {}",
                        provider_name, url, err
                    );
                    tracing::warn!("{msg}");
                    return Some((msg, provider_name, model_id));
                }
            };

            if !resp.status().is_success() {
                let status = resp.status();
                let body = resp.text().unwrap_or_default();
                let msg = format!(
                    "⚠️ {} returned HTTP {} for model `{}`: {}",
                    provider_name,
                    status.as_u16(),
                    model_id,
                    body.chars().take(400).collect::<String>()
                );
                tracing::warn!("{msg}");
                return Some((msg, provider_name, model_id));
            }

            {
                {
                    let mut acc = String::new();
                    let mut reasoning_acc = String::new();
                    let reader = BufReader::new(resp);
                    for line in reader.lines().map_while(Result::ok) {
                        let trimmed = line.trim();
                        if let Some(data_str) = trimmed.strip_prefix("data:") {
                            let data_str = data_str.trim();
                            if data_str.is_empty() || data_str == "[DONE]" {
                                continue;
                            }
                            if let Ok(ev) = serde_json::from_str::<Value>(data_str) {
                                // Reasoning models (DeepSeek deepseek-flash, o-series, …) stream
                                // their chain of thought before the answer. Forward it as a
                                // thinking chunk so the UI can show progress instead of freezing.
                                let thinking_delta = ev
                                    .pointer("/choices/0/delta/reasoning_content")
                                    .or_else(|| ev.pointer("/choices/0/delta/reasoning"))
                                    .and_then(|v| v.as_str())
                                    .filter(|s| !s.is_empty());
                                if let Some(th) = thinking_delta {
                                    reasoning_acc.push_str(th);
                                    on_chunk(StreamChunk::Thinking(th.to_string()));
                                }
                                if let Some(d) = ev
                                    .pointer("/choices/0/delta/content")
                                    .and_then(|v| v.as_str())
                                    .filter(|s| !s.is_empty())
                                {
                                    acc.push_str(d);
                                    on_delta!(d);
                                } else if let Some(t) = ev
                                    .pointer("/choices/0/message/content")
                                    .and_then(|v| v.as_str())
                                    .filter(|s| !s.is_empty())
                                {
                                    acc.push_str(t);
                                    on_delta!(t);
                                }
                            }
                        } else if trimmed.starts_with('{') {
                            if let Ok(body) = serde_json::from_str::<Value>(trimmed) {
                                if let Some(t) = body
                                    .pointer("/choices/0/message/content")
                                    .and_then(|v| v.as_str())
                                    .filter(|s| !s.is_empty())
                                {
                                    acc.push_str(t);
                                    on_delta!(t);
                                }
                            }
                        }
                    }
                    if !acc.trim().is_empty() {
                        return Some((acc, provider_name, model_id));
                    }
                    if !reasoning_acc.trim().is_empty() {
                        // Only reasoning came back (e.g. the stream ended right after thinking):
                        // surface it instead of silently falling back to the canned reply.
                        return Some((reasoning_acc, provider_name, model_id));
                    }
                }
            }
        }

        Some((String::new(), provider_name, model_id))
    }
}

/// Disjoint per-request token accounting (uncached input, output, cache hits/writes, reasoning).
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProviderTokenUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub reasoning_tokens: u64,
}

/// One tool call requested by the model.
#[derive(Debug, Clone)]
pub struct ProviderToolCall {
    pub id: String,
    pub name: String,
    pub arguments: String,
    pub extra_content: Option<Value>,
}

/// The full result of one assistant turn that was allowed to call tools.
#[derive(Debug, Clone)]
pub struct ProviderToolTurn {
    pub response_items: Vec<Value>,
    pub text: String,
    pub thinking: String,
    pub reasoning_details: Option<Value>,
    pub tool_calls: Vec<ProviderToolCall>,
    pub provider_name: String,
    pub model_id: String,
    pub stream_error: Option<String>,
    pub retry_after_ms: Option<u64>,
    pub usage: Option<ProviderTokenUsage>,
}

impl ProviderManager {
    /// Runs a streaming tool turn through the provider’s native wire adapter.
    /// OpenAI-compatible, Anthropic Messages, and Codex OAuth are supported.
    pub fn complete_turn_with_tools<F>(
        &self,
        messages: &[Value],
        tools: &Value,
        model_override: Option<&str>,
        mut on_chunk: F,
    ) -> Option<ProviderToolTurn>
    where
        F: FnMut(StreamChunk),
    {
        self.complete_turn_with_tools_for_provider_and_effort(
            messages,
            tools,
            model_override,
            None,
            None,
            &mut on_chunk,
        )
    }

    /// Application budgets are conservative envelopes, not promises about an arbitrary gateway.
    pub(crate) fn mcp_tool_budget(&self,model:&str)->crate::mcp_registry::Budget{
        let st=self.state.read();
        let provider=st.providers.iter().find(|p|p.configured&&(p.selected_model==model||p.models.iter().any(|m|m.id==model&&Self::is_model_available_for_provider(p,m))))
            .or_else(||st.providers.iter().find(|p|p.id==st.active_provider&&p.configured)).or_else(||st.providers.iter().find(|p|p.configured));
        let Some(p)=provider else{return crate::mcp_registry::Budget{enabled:false,..Default::default()}};
        let mut budget=crate::mcp_registry::Budget::default();
        if p.id=="openai" {budget.max_tools=128;budget.max_bytes=192*1024;}
        if p.context_window<=32768{budget.max_tools=32;budget.max_bytes=32*1024;}
        budget.enabled=p.api_format=="openai"||p.api_format=="anthropic";
        budget
    }

    fn supports_subagent_tools(p: &ProviderEntry) -> bool {
        p.api_format == "openai"
            || p.api_format == "anthropic"
            || (p.id == "openai" && p.auth_mode == "oauth")
    }

    pub(crate) fn find_subagent_model_provider(&self, model: &str) -> Option<(String, String)> {
        let trimmed = model.trim();
        if trimmed.is_empty() || trimmed.chars().any(char::is_control) {
            return None;
        }
        let st = self.state.read();
        // Prefer the active provider if it owns the model, then any configured tool-capable provider.
        for candidate in st
            .providers
            .iter()
            .filter(|p| p.id == st.active_provider)
            .chain(st.providers.iter().filter(|p| p.id != st.active_provider))
        {
            if candidate.configured
                && Self::supports_subagent_tools(candidate)
                && (candidate.selected_model == trimmed
                    || candidate.models.iter().any(|m| {
                        m.id == trimmed && Self::is_model_available_for_provider(candidate, m)
                    }))
            {
                return Some((trimmed.to_string(), candidate.id.clone()));
            }
        }
        None
    }

    pub(crate) fn available_subagent_models(&self) -> Vec<Value> {
        let st = self.state.read();
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for p in st
            .providers
            .iter()
            .filter(|p| p.configured && Self::supports_subagent_tools(p))
        {
            for m in &p.models {
                if Self::is_model_available_for_provider(p, m)
                    && seen.insert((p.id.clone(), m.id.clone()))
                {
                    out.push(json!({
                        "providerId": p.id,
                        "providerName": p.name,
                        "model": m.id,
                        "label": if m.label.is_empty() { m.id.clone() } else { m.label.clone() },
                    }));
                }
            }
            if !p.selected_model.is_empty()
                && seen.insert((p.id.clone(), p.selected_model.clone()))
            {
                out.push(json!({
                    "providerId": p.id,
                    "providerName": p.name,
                    "model": p.selected_model,
                    "label": p.selected_model,
                }));
            }
        }
        out
    }

    pub(crate) fn save_subagent_selection(&self, provider_id: &str, model_id: &str) -> Result<(), String> {
        let res = self.complete_onboarding(&json!({
            "subagentProvider": provider_id,
            "subagentModel": model_id,
        }));
        if let Some(err) = res.get("error").and_then(Value::as_str) {
            return Err(err.to_string());
        }
        Ok(())
    }

    pub(crate) fn subagent_selection(&self, parent_model: &str) -> (String, Option<String>) {
        let st = self.state.read();
        if st.subagent_model_user_selected {
            if let Some(p) = st.providers.iter().find(|p| {
                p.id == st.subagent_provider
                    && p.configured
                    && Self::supports_subagent_tools(p)
            }) {
                if !st.subagent_model.is_empty()
                    && (p.selected_model == st.subagent_model
                        || p.models.iter().any(|m| {
                            m.id == st.subagent_model
                                && Self::is_model_available_for_provider(p, m)
                        }))
                {
                    return (st.subagent_model.clone(), Some(p.id.clone()));
                }
            }
        }
        (parent_model.into(), None)
    }

    pub(crate) fn complete_turn_with_tools_for_provider<F>(
        &self, messages: &[Value], tools: &Value, model_override: Option<&str>, provider_override: Option<&str>, on_chunk: F,
    ) -> Option<ProviderToolTurn> where F: FnMut(StreamChunk) {
        self.complete_turn_with_tools_for_provider_and_effort(
            messages,
            tools,
            model_override,
            provider_override,
            None,
            on_chunk,
        )
    }

    pub(crate) fn complete_turn_with_tools_for_provider_and_effort<F>(
        &self,
        messages: &[Value],
        tools: &Value,
        model_override: Option<&str>,
        provider_override: Option<&str>,
        effort_override: Option<&str>,
        mut on_chunk: F,
    ) -> Option<ProviderToolTurn>
    where
        F: FnMut(StreamChunk),
    {
        let prepared = crate::tool_media::provider_messages(messages);
        let messages = prepared.as_slice();
        let resolved_model = self.resolve_connected_model(model_override);
        let (provider_id, provider_name, model_id, base_url, api_format, auth_mode, credential, supports_thinking) = {
            let st = self.state.read();
            let entry = if let Some(id) = provider_override {
                st.providers.iter().find(|p|p.configured && p.id == id)?
            } else {
                Self::completion_provider(&st, &resolved_model)?
            };

            let cred = if entry.auth_mode == "oauth" {
                entry.oauth_access_token.clone()
            } else {
                entry.api_key_raw.clone()
            };
            let chosen_model = if entry.models.iter().any(|m| m.id == resolved_model)
                || entry.selected_model == resolved_model
            {
                resolved_model
            } else {
                entry.selected_model.clone()
            };
            let model_thinks = entry
                .models
                .iter()
                .find(|m| m.id == chosen_model)
                .map(|m| m.supports_thinking)
                .unwrap_or_else(|| chosen_model.contains("deepseek-flash") || chosen_model.contains("deepseek-v4") || chosen_model.contains("reasoner"));
            (
                entry.id.clone(),
                entry.name.clone(),
                chosen_model,
                entry.base_url.trim_end_matches('/').to_string(),
                entry.api_format.clone(),
                entry.auth_mode.clone(),
                cred,
                model_thinks,
            )
        };

        if provider_id == "openai" && auth_mode == "oauth" {
            return Some(self.complete_codex_tool_turn_with_effort(messages, tools, &model_id, &credential, effort_override, &mut on_chunk));
        }
        if api_format == "anthropic" && !base_url.is_empty() {
            return Some(self.complete_anthropic_tool_turn_with_effort(messages,tools,&model_id,&base_url,&credential,&provider_name,effort_override,&mut on_chunk));
        }
        if !matches!(api_format.as_str(), "openai" | "google") {
            return Some(tool_failure(format!("Tool calling is not supported for provider format {api_format}"), &provider_name, &model_id));
        }
        // Returning None invokes a text-only fallback that misreports images as
        // unsupported. Authentication failures must remain provider errors.
        if provider_id == "xai" {
            if credential.trim().is_empty() || credential.starts_with("oauth_") {
                return Some(tool_failure(
                    "Grok authentication is missing or invalid. Reconnect Grok in Settings → Providers, or enter an xAI API key. Your message and images are preserved.".into(),
                    &provider_name,
                    &model_id,
                ));
            }
            if base_url.is_empty() {
                return Some(tool_failure(
                    "Grok has no API endpoint configured. Set its base URL in Settings → Providers. Your message and images are preserved.".into(),
                    &provider_name,
                    &model_id,
                ));
            }
        }
        if base_url.is_empty()
            || credential.starts_with("oauth_")
            || (credential.is_empty() && auth_mode != "local" && provider_id != "custom")
        {
            return None;
        }

        tracing::info!(
            provider = %provider_id,
            model = %model_id,
            messages = messages.len(),
            "agent tools: streaming tool-calling turn via aisdk"
        );

        let is_deepseek = provider_id == "deepseek" || model_id.contains("deepseek");
        let is_gemini = provider_id == "gemini" || model_id.contains("gemini");
        let is_openrouter = provider_id == "openrouter";
        let effort_norm = effort_override
            .map(|e| e.trim().to_ascii_lowercase())
            .filter(|e| !e.is_empty() && e != "default" && e != "auto");
        let thinking_disabled = effort_norm.as_deref() == Some("off") || model_id == "deepseek-chat";

        // Internal replay/error metadata belongs to adapters, never the Chat Completions wire format,
        // while provider-required reasoning fields (`reasoning_content`, `reasoning_details`, Gemini
        // `extra_content.google.thought_signature`) are preserved when continuing on compatible routes.
        let mut wire_messages: Vec<Value> = messages.iter().cloned().map(|mut message| {
            if let Some(object) = message.as_object_mut() {
                object.remove("is_error");
                object.remove("_responses_output");
                if object.get("role").and_then(Value::as_str) == Some("assistant") {
                    if is_deepseek && supports_thinking && !thinking_disabled {
                        if object.get("tool_calls").is_some() && !object.contains_key("reasoning_content") {
                            object.insert("reasoning_content".to_string(), json!(""));
                        }
                    } else if !is_deepseek {
                        object.remove("reasoning_content");
                    }
                    if !is_openrouter {
                        object.remove("reasoning_details");
                    }
                    if !is_gemini {
                        if let Some(calls) = object.get_mut("tool_calls").and_then(Value::as_array_mut) {
                            for tc in calls {
                                if let Some(tc_obj) = tc.as_object_mut() {
                                    tc_obj.remove("extra_content");
                                }
                            }
                        }
                    }
                }
            }
            message
        }).collect();

        if is_gemini {
            sanitize_gemini_unsigned_tool_history(&mut wire_messages);
        }

        let mut payload = json!({
            "model": model_id,
            "messages": wire_messages,
            "tools": tools,
            "tool_choice": "auto",
            "stream": true
        });
        if is_deepseek && thinking_disabled {
            payload["thinking"] = json!({ "type": "disabled" });
        } else if let Some(ref eff) = effort_norm {
            if supports_thinking && matches!(eff.as_str(), "low" | "medium" | "high" | "max") {
                if provider_id == "openai" || provider_id == "xai" || provider_id == "openrouter" {
                    payload["reasoning_effort"] = json!(if eff == "max" { "high" } else { eff.as_str() });
                }
            }
        }

        let mut extra_headers = HashMap::new();
        extra_headers.insert(
            "User-Agent".to_string(),
            concat!("quixi-desk/", env!("CARGO_PKG_VERSION")).to_string(),
        );
        if provider_id == "openrouter" {
            extra_headers.insert(
                "HTTP-Referer".to_string(),
                "https://quixidesk.local".to_string(),
            );
            extra_headers.insert("X-Title".to_string(), "QuixiDesk".to_string());
        }

        let data_dir_for_diag = self
            .config_path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(quixi_proto::paths::data_dir);

        // Route native Google Gemini API (`api_format == "google"` or `generativelanguage.googleapis.com` without `/openai`)
        // or OpenAI-family / DeepSeek / OpenRouter / xAI / Groq / Mistral / TogetherAI / Fireworks / Moonshot / ZhipuAI
        // through `lazy-hq/aisdk` (`v0.5.2`) `LanguageModel::stream_text`!
        Some(complete_turn_via_aisdk(
            &data_dir_for_diag,
            &provider_id,
            &provider_name,
            &model_id,
            &base_url,
            &credential,
            &payload,
            extra_headers,
            &mut on_chunk,
        ))
    }
}

const MAX_PROVIDER_DIAG_BYTES: u64 = 5 * 1024 * 1024;

#[cfg(test)]
#[path = "providers_xai_tests.rs"]
mod xai_tests;

#[cfg(test)]
#[path = "providers_oauth_tests.rs"]
mod oauth_tests;

pub fn redact_diagnostic_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(4096));
    for token in raw.chars().take(4096).collect::<String>().split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        if token.starts_with("sk-") || token.starts_with("rk-") || token.starts_with("AIza") || token.starts_with("ghp_") {
            out.push_str("[REDACTED_KEY]");
        } else {
            out.push_str(token);
        }
    }
    // Strip OpenRouter `"user_id":"..."` account identifiers if present:
    if let Some(idx) = out.find("\"user_id\":\"") {
        let start = idx + "\"user_id\":\"".len();
        if let Some(end_rel) = out[start..].find('"') {
            out.replace_range(start..start + end_rel, "redacted");
        }
    }
    out
}

fn summarize_wire_messages_for_diag(wire_payload: &Value) -> Value {
    let Some(msgs) = wire_payload.get("messages").and_then(Value::as_array) else {
        return json!([]);
    };
    let tail_start = msgs.len().saturating_sub(8);
    let rows: Vec<Value> = msgs[tail_start..]
        .iter()
        .enumerate()
        .map(|(offset, m)| {
            let role = m.get("role").and_then(Value::as_str).unwrap_or("unknown");
            let tc_ids: Vec<&str> = m
                .get("tool_calls")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|tc| tc.get("id").and_then(Value::as_str)).collect())
                .unwrap_or_default();
            let rd_types: Vec<&str> = m
                .get("reasoning_details")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|r| r.get("type").and_then(Value::as_str)).collect())
                .unwrap_or_default();
            let has_extra = m
                .get("tool_calls")
                .and_then(Value::as_array)
                .is_some_and(|a| a.iter().any(|tc| tc.get("extra_content").is_some_and(|v| !v.is_null())));
            json!({
                "idx": tail_start + offset,
                "role": role,
                "toolCallIds": tc_ids,
                "toolCallId": m.get("tool_call_id"),
                "hasReasoningContent": m.get("reasoning_content").is_some(),
                "reasoningDetailTypes": rd_types,
                "hasExtraContent": has_extra,
            })
        })
        .collect();
    json!(rows)
}

pub fn append_provider_diagnostic(data_dir: &Path, mut record: Value) {
    static DIAG_LOCK: std::sync::OnceLock<parking_lot::Mutex<()>> = std::sync::OnceLock::new();
    let lock = DIAG_LOCK.get_or_init(|| parking_lot::Mutex::new(()));
    let _guard = lock.lock();
    let logs_dir = data_dir.join("logs");
    if fs::create_dir_all(&logs_dir).is_err() {
        return;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&logs_dir, fs::Permissions::from_mode(0o700));
    }
    if let Some(obj) = record.as_object_mut() {
        obj.entry("timestamp")
            .or_insert_with(|| json!(chrono::Utc::now().to_rfc3339()));
        obj.entry("pid").or_insert_with(|| json!(std::process::id()));
        obj.entry("version")
            .or_insert_with(|| json!(env!("CARGO_PKG_VERSION")));
        if let Ok(exe) = std::env::current_exe() {
            obj.entry("exe")
                .or_insert_with(|| json!(exe.to_string_lossy()));
        }
    }
    let path = logs_dir.join("provider-diagnostics.jsonl");
    if let Ok(meta) = fs::metadata(&path) {
        if meta.len() >= MAX_PROVIDER_DIAG_BYTES {
            let _ = fs::rename(&path, logs_dir.join("provider-diagnostics.jsonl.1"));
        }
    }
    let mut opts = fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut f) = opts.open(&path) {
        if let Ok(mut line) = serde_json::to_string(&record) {
            line.push('\n');
            use std::io::Write;
            let _ = f.write_all(line.as_bytes());
        }
    }
}

fn aisdk_tokio_runtime() -> &'static tokio::runtime::Runtime {
    static RT: std::sync::OnceLock<tokio::runtime::Runtime> = std::sync::OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("aisdk tokio runtime")
    })
}

fn extract_retry_after_from_aisdk_details(details: &str) -> Option<u64> {
    let marker = "[retry-after=";
    let pos = details.find(marker)?;
    let after = &details[pos + marker.len()..];
    let end = after.find(']')?;
    after[..end].trim().parse::<u64>().ok().map(|s| s.saturating_mul(1000))
}

/// Google AI Studio (`gemini-3` / `gemini-4`, direct or via OpenRouter) rejects any historical
/// `assistant` `tool_calls` message whose `functionCall` parts lack a Gemini `thought_signature`
/// (carried either in OpenRouter `reasoning_details` `reasoning.encrypted` / `google-gemini-v1` or
/// `tool_calls[].extra_content.google.thought_signature`). When a session switches models mid-stream
/// or resumes turns recorded without signatures, degrade ONLY those unsigned historical tool turns
/// into plain text `assistant`/`user` records while keeping signed Gemini tool turns 100% native.
fn assistant_has_gemini_signature(msg: &Value) -> bool {
    if msg
        .get("reasoning_details")
        .and_then(Value::as_array)
        .is_some_and(|arr| {
            arr.iter().any(|r| {
                r.get("type").and_then(Value::as_str) == Some("reasoning.encrypted")
                    || r.get("format").and_then(Value::as_str) == Some("google-gemini-v1")
                    || r.get("signature").and_then(Value::as_str).is_some_and(|s| !s.is_empty())
            })
        })
    {
        return true;
    }
    msg.get("tool_calls")
        .and_then(Value::as_array)
        .is_some_and(|calls| {
            calls.iter().any(|tc| {
                tc.pointer("/extra_content/google/thought_signature")
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.is_empty())
            })
        })
}

pub(crate) fn sanitize_gemini_unsigned_tool_history(wire_messages: &mut Vec<Value>) {
    let mut degraded_ids: HashMap<String, String> = HashMap::new();
    for msg in wire_messages.iter_mut() {
        if msg.get("role").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let has_calls = msg
            .get("tool_calls")
            .and_then(Value::as_array)
            .is_some_and(|c| !c.is_empty());
        if !has_calls || assistant_has_gemini_signature(msg) {
            continue;
        }
        let mut lines: Vec<String> = Vec::new();
        if let Some(existing) = msg.get("content").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
            lines.push(existing.to_string());
        }
        if let Some(calls) = msg.get("tool_calls").and_then(Value::as_array) {
            for tc in calls {
                let id = tc.get("id").and_then(Value::as_str).unwrap_or("call");
                let name = tc.pointer("/function/name").and_then(Value::as_str).unwrap_or("tool");
                let args = tc.pointer("/function/arguments").and_then(Value::as_str).unwrap_or("{}");
                degraded_ids.insert(id.to_string(), name.to_string());
                lines.push(format!("[Completed tool call {name} ({id}): {args}]"));
            }
        }
        if let Some(obj) = msg.as_object_mut() {
            obj.remove("tool_calls");
            obj.remove("reasoning_details");
            obj.insert("content".to_string(), json!(lines.join("\n")));
        }
    }
    if degraded_ids.is_empty() {
        return;
    }
    let mut rebuilt: Vec<Value> = Vec::with_capacity(wire_messages.len());
    for msg in wire_messages.drain(..) {
        if msg.get("role").and_then(Value::as_str) == Some("tool") {
            let cid = msg.get("tool_call_id").and_then(Value::as_str).unwrap_or("");
            if let Some(tname) = degraded_ids.get(cid) {
                let out = msg.get("content").and_then(Value::as_str).unwrap_or("");
                let formatted = format!("[Tool output for {tname} ({cid})]:\n{out}");
                if let Some(prev) = rebuilt.last_mut().filter(|p| {
                    p.get("role").and_then(Value::as_str) == Some("user")
                        && p.get("_degraded_tool_result") == Some(&json!(true))
                }) {
                    let combined = format!("{}\n\n{formatted}", prev["content"].as_str().unwrap_or(""));
                    prev["content"] = json!(combined);
                } else {
                    rebuilt.push(json!({
                        "role": "user",
                        "content": formatted,
                        "_degraded_tool_result": true
                    }));
                }
                continue;
            }
        }
        rebuilt.push(msg);
    }
    for m in &mut rebuilt {
        if let Some(obj) = m.as_object_mut() {
            obj.remove("_degraded_tool_result");
        }
    }
    *wire_messages = rebuilt;
}

#[allow(clippy::too_many_arguments)]
fn complete_turn_via_aisdk<F: FnMut(StreamChunk)>(
    data_dir: &Path,
    provider_id: &str,
    provider_name: &str,
    model_id: &str,
    base_url: &str,
    credential: &str,
    wire_payload: &Value,
    extra_headers: HashMap<String, String>,
    on_chunk: &mut F,
) -> ProviderToolTurn {
    use aisdk::core::language_model::{
        LanguageModel, LanguageModelResponseContentType, LanguageModelStreamChunk,
        LanguageModelStreamChunkType,
    };
    use aisdk::core::{DynamicModel, LanguageModelRequest, Message};
    use futures_util::StreamExt;

    let api_key = if credential.trim().is_empty() {
        "local-keyless"
    } else {
        credential
    };

    let build_and_open_stream = async {
        // Construct options via `aisdk`'s `LanguageModelRequest::builder()` and invoke `LanguageModel::stream_text`
        // directly so QuixiDesk's Cordis `ToolsService` + `dsh-llm-retry` owns tool execution & step recovery!
        macro_rules! open_compat_stream {
            ($ProviderTy:path) => {{
                type Prov = $ProviderTy;
                let mut model = Prov::builder()
                    .provider_name(provider_name)
                    .base_url(base_url)
                    .api_key(api_key)
                    .model_name(model_id)
                    .build()
                    .map_err(|e| format!("{provider_name} configuration error: {e}"))?;
                let req = LanguageModelRequest::builder()
                    .model(model.clone())
                    .messages(vec![Message::User(String::new().into())])
                    .headers(extra_headers.clone())
                    .body(wire_payload.clone())
                    .build();
                let opts = (*req).clone();
                model
                    .stream_text(opts)
                    .await
                    .map_err(|e| format!("{provider_name} request error for model `{model_id}`: {e}"))
            }};
        }

        match provider_id {
            "deepseek" => open_compat_stream!(aisdk::providers::deepseek::Deepseek<DynamicModel>),
            "openrouter" => open_compat_stream!(aisdk::providers::openrouter::Openrouter<DynamicModel>),
            "xai" => open_compat_stream!(aisdk::providers::xai::XAI<DynamicModel>),
            "groq" => open_compat_stream!(aisdk::providers::groq::Groq<DynamicModel>),
            "mistral" => open_compat_stream!(aisdk::providers::mistral::Mistral<DynamicModel>),
            "together" | "togetherai" => {
                open_compat_stream!(aisdk::providers::togetherai::TogetherAI<DynamicModel>)
            }
            "fireworks" | "fireworks-ai" => {
                open_compat_stream!(aisdk::providers::fireworks_ai::FireworksAi<DynamicModel>)
            }
            "opencode" => open_compat_stream!(aisdk::providers::opencode::Opencode<DynamicModel>),
            "moonshot" | "kimi" => {
                open_compat_stream!(aisdk::providers::moonshotai::Moonshotai<DynamicModel>)
            }
            "siliconflow" => {
                open_compat_stream!(aisdk::providers::siliconflow::Siliconflow<DynamicModel>)
            }
            "zhipu" | "zhipuai" | "glm" => {
                open_compat_stream!(aisdk::providers::zhipuai::Zhipuai<DynamicModel>)
            }
            _ => open_compat_stream!(aisdk::providers::openai_compatible::OpenAICompatible<DynamicModel>),
        }
    };

    let rt = aisdk_tokio_runtime();
    let mut text = String::new();
    let mut thinking = String::new();
    let mut reasoning_details: Vec<Value> = Vec::new();
    let mut finalized_calls: Vec<ProviderToolCall> = Vec::new();
    let mut usage_out: Option<ProviderTokenUsage> = None;
    let mut preparing_map: HashMap<String, (String, String, usize)> = HashMap::new();
    let mut saw_done = false;

    let stream_outcome: Result<(), (String, Option<u64>)> = rt.block_on(async {
        let mut stream = build_and_open_stream.await.map_err(|e| (e, None))?;
        while let Some(batch_res) = stream.next().await {
            let chunks = batch_res.map_err(|err| {
                let msg = format!("{provider_name} returned error for model `{model_id}`: {err}");
                let ra = extract_retry_after_from_aisdk_details(&msg);
                (msg, ra)
            })?;

            for chunk in chunks {
                match chunk {
                    LanguageModelStreamChunk::Delta(delta_ty) => match delta_ty {
                        LanguageModelStreamChunkType::ReasoningDelta(th) => {
                            if !th.is_empty() {
                                thinking.push_str(&th);
                                on_chunk(StreamChunk::Thinking(th));
                            }
                        }
                        LanguageModelStreamChunkType::ReasoningDetails(details) => {
                            if let Some(arr) = details.as_array() {
                                reasoning_details.extend(arr.iter().cloned());
                            } else if !details.is_null() {
                                reasoning_details.push(details);
                            }
                        }
                        LanguageModelStreamChunkType::TextDelta(t) => {
                            if !t.is_empty() {
                                text.push_str(&t);
                                on_chunk(StreamChunk::Text(t));
                            }
                        }
                        LanguageModelStreamChunkType::ToolCallStart(details) => {
                            preparing_map
                                .insert(details.id.clone(), (details.name.clone(), String::new(), 0));
                            on_chunk(StreamChunk::ToolCallPreparing {
                                id: details.id,
                                name: details.name,
                                arguments_preview: String::new(),
                                total_bytes: 0,
                            });
                        }
                        LanguageModelStreamChunkType::ToolCallDelta { id, delta } => {
                            let entry = preparing_map
                                .entry(id.clone())
                                .or_insert_with(|| (String::new(), String::new(), 0));
                            entry.1.push_str(&delta);
                            let total_bytes = entry.1.len();
                            let prev_notified = entry.2;
                            // Notify promptly on early field names and every 96 bytes thereafter:
                            if total_bytes <= 256 || total_bytes.saturating_sub(prev_notified) >= 96 {
                                entry.2 = total_bytes;
                                let preview: String = entry.1.chars().take(512).collect();
                                on_chunk(StreamChunk::ToolCallPreparing {
                                    id,
                                    name: entry.0.clone(),
                                    arguments_preview: preview,
                                    total_bytes,
                                });
                            }
                        }
                        LanguageModelStreamChunkType::Failed(reason) => {
                            return Err((reason, None));
                        }
                        LanguageModelStreamChunkType::Incomplete(reason) => {
                            return Err((
                                format!("Provider stream did not complete (finish_reason=Some(\"{reason}\"))"),
                                None,
                            ));
                        }
                        _ => {}
                    },
                    LanguageModelStreamChunk::Done(assistant_msg) => {
                        saw_done = true;
                        if let Some(u) = assistant_msg.usage {
                            let cached = u.cached_tokens.unwrap_or(0) as u64;
                            let raw_in = u.input_tokens.unwrap_or(0) as u64;
                            usage_out = Some(ProviderTokenUsage {
                                input_tokens: raw_in.saturating_sub(cached),
                                output_tokens: u.output_tokens.unwrap_or(0) as u64,
                                cache_read_tokens: cached,
                                cache_write_tokens: 0,
                                reasoning_tokens: u.reasoning_tokens.unwrap_or(0) as u64,
                            });
                        }
                        if let LanguageModelResponseContentType::ToolCall(tc_info) =
                            assistant_msg.content
                        {
                            crate::agent_tools::validate_provider_input(
                                &tc_info.tool.name,
                                &tc_info.input,
                            )
                            .map_err(|e| (format!("Invalid tool arguments: {e}"), None))?;
                            let ext_val = (*tc_info.extensions.get::<Value>()).clone();
                            let extra_content = (!ext_val.is_null()).then_some(ext_val);
                            finalized_calls.push(ProviderToolCall {
                                id: tc_info.tool.id,
                                name: tc_info.tool.name,
                                arguments: serde_json::to_string(&tc_info.input)
                                    .unwrap_or_else(|_| "{}".to_string()),
                                extra_content,
                            });
                        }
                    }
                }
            }
        }
        if !saw_done {
            return Err((
                "Provider stream ended before finish_reason; Incomplete tool call or truncated stream.".into(),
                None,
            ));
        }
        Ok(())
    });

    let started = std::time::Instant::now();
    let msg_count = wire_payload
        .get("messages")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let tool_count = wire_payload
        .get("tools")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let wire_tail = summarize_wire_messages_for_diag(wire_payload);

    match stream_outcome {
        Ok(()) => {
            let duration_ms = started.elapsed().as_millis() as u64;
            let tc_names: Vec<&str> = finalized_calls.iter().map(|c| c.name.as_str()).collect();
            let tc_ids: Vec<&str> = finalized_calls.iter().map(|c| c.id.as_str()).collect();
            tracing::info!(
                provider = %provider_id,
                model = %model_id,
                duration_ms,
                messages = msg_count,
                tools = tool_count,
                reasoning_details = reasoning_details.len(),
                tool_calls = finalized_calls.len(),
                "provider turn completed"
            );
            append_provider_diagnostic(
                data_dir,
                json!({
                    "event": "provider_turn_ok",
                    "provider": provider_id,
                    "providerName": provider_name,
                    "model": model_id,
                    "baseUrl": base_url,
                    "durationMs": duration_ms,
                    "messageCount": msg_count,
                    "toolCount": tool_count,
                    "textChars": text.len(),
                    "thinkingChars": thinking.len(),
                    "reasoningDetailsCount": reasoning_details.len(),
                    "toolCallNames": tc_names,
                    "toolCallIds": tc_ids,
                }),
            );
            ProviderToolTurn {
                response_items: Vec::new(),
                text,
                thinking,
                reasoning_details: (!reasoning_details.is_empty()).then_some(Value::Array(reasoning_details)),
                tool_calls: finalized_calls,
                provider_name: provider_name.to_owned(),
                model_id: model_id.to_owned(),
                stream_error: None,
                retry_after_ms: None,
                usage: usage_out,
            }
        }
        Err((error, retry_after_ms)) => {
            let duration_ms = started.elapsed().as_millis() as u64;
            let clean_err = redact_diagnostic_text(&error);
            tracing::error!(
                provider = %provider_id,
                model = %model_id,
                base_url = %base_url,
                duration_ms,
                messages = msg_count,
                tools = tool_count,
                error = %clean_err,
                wire_tail = %wire_tail,
                "provider turn failed"
            );
            append_provider_diagnostic(
                data_dir,
                json!({
                    "event": "provider_turn_error",
                    "provider": provider_id,
                    "providerName": provider_name,
                    "model": model_id,
                    "baseUrl": base_url,
                    "durationMs": duration_ms,
                    "messageCount": msg_count,
                    "toolCount": tool_count,
                    "retryAfterMs": retry_after_ms,
                    "error": clean_err,
                    "wireTail": wire_tail,
                }),
            );
            ProviderToolTurn {
                response_items: Vec::new(),
                text: String::new(),
                thinking: String::new(),
                reasoning_details: None,
                tool_calls: Vec::new(),
                provider_name: provider_name.to_owned(),
                model_id: model_id.to_owned(),
                stream_error: Some(error),
                retry_after_ms,
                usage: None,
            }
        }
    }
}

#[allow(dead_code)]

fn parse_tool_stream<R: std::io::BufRead, F: FnMut(StreamChunk)>(reader: R, mut on_chunk: F)
    -> Result<(String, String, Option<Value>, Vec<ProviderToolCall>, Option<ProviderTokenUsage>), String> {
        let mut text = String::new();
        let mut thinking = String::new();
        let mut reasoning_details: Vec<Value> = Vec::new();
        let mut calls: Vec<ProviderToolCall> = Vec::new();
        let mut finish_reason = None;
        let mut usage: Option<ProviderTokenUsage> = None;
        for line in reader.lines() {
            let line = line.map_err(|error| format!("Interrupted provider stream: {error}"))?;
            let trimmed = line.trim();
            let Some(data_str) = trimmed.strip_prefix("data:") else {
                continue;
            };
            let data_str = data_str.trim();
            if data_str.is_empty() || data_str == "[DONE]" {
                continue;
            }
            let ev: Value = serde_json::from_str(data_str)
                .map_err(|error| format!("Invalid provider event: {error}"))?;
            if ev.get("error").is_some() { return Err(format!("Provider stream error: {}", ev["error"])); }
            if let Some(u) = ev.get("usage").and_then(Value::as_object) {
                let prompt_total = u.get("prompt_tokens").and_then(Value::as_u64).unwrap_or(0);
                let completion = u.get("completion_tokens").and_then(Value::as_u64).unwrap_or(0);
                let cache_hit = u
                    .get("prompt_cache_hit_tokens")
                    .and_then(Value::as_u64)
                    .or_else(|| {
                        u.get("prompt_tokens_details")
                            .and_then(|d| d.get("cached_tokens"))
                            .and_then(Value::as_u64)
                    })
                    .unwrap_or(0);
                let reasoning_tok = u
                    .get("completion_tokens_details")
                    .and_then(|d| d.get("reasoning_tokens"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                usage = Some(ProviderTokenUsage {
                    input_tokens: prompt_total.saturating_sub(cache_hit),
                    output_tokens: completion,
                    cache_read_tokens: cache_hit,
                    cache_write_tokens: 0,
                    reasoning_tokens: reasoning_tok,
                });
            }
            if let Some(reason) = ev.pointer("/choices/0/finish_reason").and_then(Value::as_str) {
                finish_reason = Some(reason.to_string());
            }
            let delta = ev.pointer("/choices/0/delta");

            if let Some(th) = delta
                .and_then(|d| d.get("reasoning_content").or_else(|| d.get("reasoning")))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                thinking.push_str(th);
                on_chunk(StreamChunk::Thinking(th.to_string()));
            }
            if let Some(details) = delta
                .and_then(|d| d.get("reasoning_details"))
                .and_then(Value::as_array)
            {
                reasoning_details.extend(details.iter().cloned());
            }
            if let Some(t) = delta
                .and_then(|d| d.get("content"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                text.push_str(t);
                on_chunk(StreamChunk::Text(t.to_string()));
            }
            if let Some(arr) = delta.and_then(|d| d.get("tool_calls")).and_then(|v| v.as_array()) {
                for (idx, tc) in arr.iter().enumerate() {
                    let index = tc
                        .get("index")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(idx as u64) as usize;
                    while calls.len() <= index {
                        calls.push(ProviderToolCall {
                            id: String::new(),
                            name: String::new(),
                            arguments: String::new(),
                            extra_content: None,
                        });
                    }
                    let slot = &mut calls[index];
                    if let Some(id) = tc.get("id").and_then(|v| v.as_str()) {
                        if !id.is_empty() {
                            slot.id = id.to_string();
                        }
                    }
                    if let Some(fname) = tc.pointer("/function/name").and_then(|v| v.as_str()) {
                        if !fname.is_empty() {
                            slot.name = fname.to_string();
                        }
                    }
                    if let Some(args) = tc.pointer("/function/arguments").and_then(|v| v.as_str()) {
                        slot.arguments.push_str(args);
                    }
                    if let Some(extra) = tc.get("extra_content") {
                        if !extra.is_null() {
                            slot.extra_content = Some(extra.clone());
                        }
                    }
                }
            }
        }

        if !matches!(finish_reason.as_deref(), Some("stop" | "tool_calls")) {
            return Err(format!(
                "Provider stream did not complete successfully (finish_reason={:?}); no tools were executed.",
                finish_reason
            ));
        }
        for call in &mut calls {
            if call.name.is_empty() {
                return Err("Incomplete tool call in provider stream.".to_string());
            }
            if call.id.is_empty() {
                call.id = format!("call_{}", &Uuid::new_v4().to_string().replace('-', "")[..16]);
            }
            if call.arguments.trim().is_empty() {
                call.arguments = "{}".to_string();
            }
            let input: Value = serde_json::from_str(&call.arguments)
                .map_err(|error| format!("Invalid tool arguments for `{}`: {error}", call.name))?;
            crate::agent_tools::validate_provider_input(&call.name, &input)?;
        }
        let tool_calls: Vec<ProviderToolCall> = calls
            .into_iter()
            .filter(|c| !c.name.is_empty())
            .collect();
        let details_opt = (!reasoning_details.is_empty()).then_some(Value::Array(reasoning_details));

        Ok((text, thinking, details_opt, tool_calls, usage))
}

#[cfg(test)]
mod provider_catalog_tests {
    use super::ProviderManager;

    fn entry(id: &str) -> super::ProviderEntry {
        ProviderManager::default_catalog()
            .providers
            .into_iter()
            .find(|p| p.id == id)
            .unwrap_or_else(|| panic!("provider {id} missing from catalog"))
    }

    /// DeepSeek retired the R1 naming in 2025. Their live API
    /// (`GET https://api.deepseek.com/models`) exposes exactly two ids:
    /// `deepseek-flash` (V4.1-Flash, 1M ctx, text+vision) and `deepseek-v4-pro`.
    /// `deepseek-chat` / `deepseek-reasoner` are legacy aliases served by `deepseek-flash`.
    #[test]
    fn deepseek_catalog_matches_live_api() {
        let ds = entry("deepseek");
        assert_eq!(ds.selected_model, "deepseek-flash");
        assert_eq!(ds.context_window, 1_048_576);

        let ids: Vec<&str> = ds.models.iter().map(|m| m.id.as_str()).collect();
        assert!(ids.contains(&"deepseek-flash"), "ids: {ids:?}");
        assert!(ids.contains(&"deepseek-v4-pro"), "ids: {ids:?}");

        let labels: Vec<&str> = ds.models.iter().map(|m| m.label.as_str()).collect();
        assert!(
            !labels.iter().any(|l| l.contains("R1")),
            "R1 is retired and must not be advertised: {labels:?}"
        );

        let flash = ds.models.iter().find(|m| m.id == "deepseek-flash").unwrap();
        assert!(flash.supports_thinking && flash.supports_vision);
        assert_eq!(flash.context_window, 1_048_576);
    }

    #[test]
    fn openrouter_deepseek_entries_are_current() {
        let or = entry("openrouter");
        let ids: Vec<&str> = or.models.iter().map(|m| m.id.as_str()).collect();
        assert!(!ids.contains(&"deepseek/deepseek-r1"), "ids: {ids:?}");
        assert!(ids.contains(&"deepseek/deepseek-v4.1-flash"), "ids: {ids:?}");
        assert!(ids.contains(&"deepseek/deepseek-v4-pro"), "ids: {ids:?}");
    }
}

#[cfg(test)]
mod legacy_model_migration_tests {
    use super::ProviderManager;

    #[test]
    fn r1_era_deepseek_ids_migrate_to_current_models() {
        assert_eq!(
            ProviderManager::migrate_legacy_model_id("deepseek", "deepseek-reasoner").as_deref(),
            Some("deepseek-flash")
        );
        assert_eq!(
            ProviderManager::migrate_legacy_model_id("deepseek", "deepseek-chat").as_deref(),
            Some("deepseek-flash")
        );
        assert_eq!(
            ProviderManager::migrate_legacy_model_id("openrouter", "deepseek/deepseek-r1")
                .as_deref(),
            Some("deepseek/deepseek-v4.1-flash")
        );
        // Current ids stay untouched.
        assert!(ProviderManager::migrate_legacy_model_id("deepseek", "deepseek-flash").is_none());
        assert!(ProviderManager::migrate_legacy_model_id("deepseek", "deepseek-v4-pro").is_none());
    }
}

#[cfg(test)]
mod streaming_chunk_tests {
    use super::{ProviderManager, StreamChunk};
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::path::PathBuf;

    /// Spins up a fake OpenAI-compatible SSE endpoint that answers every request with `body`.
    fn fake_provider(body: &'static str) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                // Consume the request headers so the client is not blocked writing the body.
                while reader.read_line(&mut line).map(|n| n > 0).unwrap_or(false) {
                    if line == "\r\n" {
                        break;
                    }
                    line.clear();
                }
                let mut stream = stream;
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{}",
                    body
                );
                let _ = stream.flush();
            }
        });
        (format!("http://127.0.0.1:{}/v1", port), handle)
    }

    #[test]
    fn sybil_discovers_models_and_keeps_the_selected_gateway_for_tool_streams() {
        use serde_json::json;

        let root = tempfile::tempdir().unwrap();
        let manager = ProviderManager::new(&root.path().to_path_buf());
        let catalog = ProviderManager::default_catalog();
        let sybil = catalog.providers.iter().find(|p| p.id == "sybil").unwrap();
        assert_eq!(sybil.base_url, "https://api.sybil.com/v1");
        assert_eq!(sybil.api_format, "openai");
        assert!(!sybil.configured);
        assert!(manager.save_provider(&json!({"providerId":"sybil"}))["error"].is_string());

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut conn, _) = listener.accept().unwrap();
            conn.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
            let mut headers = String::new();
            let mut reader = BufReader::new(&conn);
            while reader.read_line(&mut headers).unwrap() > 0 && !headers.ends_with("\r\n\r\n") {}
            assert!(headers.starts_with("GET /v1/models "));
            assert!(headers.to_lowercase().contains("authorization: bearer fixture-key"));
            let body = r#"{"data":[{"id":"openai/gpt-oss-120b"},{"id":"zai-org/GLM-5.3-Flash"}]}"#;
            write!(conn, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
        });
        let model = "openai/gpt-oss-120b";
        let custom = manager.save_provider(&json!({
            "providerId":"custom", "apiFormat":"openai", "baseUrl":"http://127.0.0.1:1/v1",
            "selectedModel":model
        }));
        assert_eq!(custom["activeProvider"], "custom");
        let saved = manager.save_provider(&json!({
            "providerId":"sybil", "apiKey":"fixture-key", "baseUrl":url, "refreshModels":true
        }));
        assert_eq!(saved["modelDiscovery"]["ok"], true);
        server.join().unwrap();
        assert!(saved["modelDiscovery"]["message"].as_str().unwrap().contains("verify API key"));
        assert_eq!(saved["activeModel"], model);
        drop(manager);
        let manager = ProviderManager::new(&root.path().to_path_buf());
        manager.select_model(model);
        assert_eq!(manager.get_public_state()["activeProvider"], "sybil");

        let (endpoint, server) = fake_provider(concat!(
            "data: {\"choices\":[{\"index\":0,\"delta\":{\"content\":\"Checking\"}}]}\n\n",
            "data: {\"choices\":[{\"index\":0,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"lookup\",\"arguments\":\"{}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n",
            "data: [DONE]\n\n"
        ));
        manager.state.write().providers.iter_mut().find(|p| p.id == "sybil").unwrap().base_url = endpoint;
        let mut text = String::new();
        let turn = manager.complete_turn_with_tools_for_provider(
            &[json!({"role":"user","content":"check"})],
            &json!([{"type":"function","function":{"name":"lookup","parameters":{"type":"object","properties":{}}}}]),
            Some(model), None,
            |chunk| if let StreamChunk::Text(t) = chunk { text.push_str(&t) },
        ).unwrap();
        assert_eq!(turn.provider_name, "Sybil");
        assert_eq!(turn.stream_error, None);
        assert_eq!(text, "Checking");
        assert_eq!(turn.tool_calls[0].name, "lookup");
        server.join().unwrap();
    }

    fn manager_pointing_at(base_url: &str) -> (ProviderManager, PathBuf) {
        let dir = std::env::temp_dir().join(format!("quixi-stream-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let state = serde_json::json!({
            "onboardingCompleted": true,
            "activeProvider": "custom",
            "activeModel": "stream-test-model",
            "providers": [{
                "id": "custom",
                "name": "Custom Endpoint",
                "configured": true,
                "baseUrl": base_url,
                "apiFormat": "openai",
                "authMode": "api_key",
                "selectedModel": "stream-test-model",
                "apiKeyRaw": "test-key"
            }]
        });
        std::fs::write(
            dir.join("providers.json"),
            serde_json::to_vec_pretty(&state).unwrap(),
        )
        .unwrap();
        (ProviderManager::new(&dir), dir)
    }

    /// Reasoning deltas must reach the UI as thinking chunks, and the visible answer must
    /// still be assembled — dropping the reasoning was what made the window look frozen
    /// while DeepSeek's `deepseek-flash` (thinking on by default) was thinking.
    #[test]
    fn reasoning_deltas_are_streamed_as_thinking_chunks() {
        let (base_url, server) = fake_provider(concat!(
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"thinking...\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hallo \"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Welt\"}}]}\n\n",
            "data: [DONE]\n\n"
        ));
        let (mgr, dir) = manager_pointing_at(&base_url);

        let mut thinking = String::new();
        let mut text = String::new();
        let out = mgr.try_live_completion_streaming(
            "hi",
            &dir.to_string_lossy(),
            &[],
            Some("stream-test-model"),
            |chunk| match chunk {
                StreamChunk::Thinking(t) => thinking.push_str(&t),
                StreamChunk::Text(t) => text.push_str(&t),
                StreamChunk::ToolCallPreparing { .. } => {}
            },
        );
        server.join().ok();
        let (reply, _, _) = out.expect("live completion should return");

        assert_eq!(thinking, "thinking...");
        assert_eq!(text, "Hallo Welt");
        assert_eq!(reply, "Hallo Welt");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A provider error must be surfaced to the user, not swallowed into the canned
    /// "Hello from QuixiDesk" fallback reply.
    #[test]
    fn provider_http_errors_are_surfaced() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).map(|n| n > 0).unwrap_or(false) {
                    if line == "\r\n" {
                        break;
                    }
                    line.clear();
                }
                let body = "{\"error\":{\"message\":\"Insufficient Balance\"}}";
                let mut stream = stream;
                let _ = write!(
                    stream,
                    "HTTP/1.1 402 Payment Required\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.flush();
            }
        });
        let (mgr, dir) = manager_pointing_at(&format!("http://127.0.0.1:{}/v1", port));

        let out = mgr.try_live_completion_streaming(
            "hi",
            &dir.to_string_lossy(),
            &[],
            Some("stream-test-model"),
            |_| {},
        );
        server.join().ok();
        let (reply, _, _) = out.expect("error must be reported, not silently dropped");
        assert!(reply.contains("402"), "reply was: {reply}");
        assert!(reply.contains("Insufficient Balance"), "reply was: {reply}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod tool_stream_regression_tests {
    use super::*;
    use std::io::{self, Cursor, Read, BufReader};
    fn stream(args: &str, finish: Option<&str>) -> String {
        let delta = json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"Bash","arguments":args}}]}}]});
        let mut output = format!("data: {delta}\n\n");
        if let Some(reason) = finish {
            output.push_str(&format!("data: {}\n\ndata: [DONE]\n\n", json!({"choices":[{"delta":{},"finish_reason":reason}]})));
        }
        output
    }
    #[test]
    fn complete_stream_returns_valid_calls() {
        let (_, _, _, calls, _) = parse_tool_stream(Cursor::new(stream(r#"{"command":"pwd"}"#, Some("tool_calls"))), |_| {}).unwrap();
        assert_eq!(calls.len(), 1);
    }
    #[test]
    fn truncated_and_invalid_turns_return_no_calls() {
        for body in [stream(r#"{"command":"pwd"}"#, None), stream(r#"{"command":"pwd"}"#, Some("length")), stream(r#"{"command":"# , Some("tool_calls")), stream("{}", Some("tool_calls"))] {
            assert!(parse_tool_stream(Cursor::new(body), |_| {}).is_err());
        }
    }
    struct BrokenStream(Cursor<Vec<u8>>);
    impl Read for BrokenStream {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            if self.0.position() as usize == self.0.get_ref().len() {
                Err(io::Error::new(io::ErrorKind::ConnectionReset, "disconnected"))
            } else { self.0.read(buf) }
        }
    }
    #[test]
    fn transport_failure_rejects_accumulated_calls() {
        let input = BrokenStream(Cursor::new(stream(r#"{"command":"pwd"}"#, None).into_bytes()));
        assert!(parse_tool_stream(BufReader::new(input), |_| {}).is_err());
    }
}

include!("provider_tool_responses.rs");
include!("provider_tool_anthropic.rs");

#[cfg(test)]
mod provider_validation_tests {
    use super::*;
    #[test]
    fn api_key_draft_uses_only_the_key_and_rejected_replacement_keeps_saved_settings() {
        use std::io::{BufRead, Write};
        let root = std::env::temp_dir().join(format!("quixi-key-validation-{}", Uuid::new_v4()));
        let manager = ProviderManager::new(&root);
        assert!(manager.save_provider(&json!({"providerId":"anthropic"}))["error"].is_string());
        assert_eq!(
            manager.test_provider(&json!({"providerId":"anthropic"}))["ok"],
            false
        );
        assert_eq!(
            manager.save_device_oauth("openai", 1, "ACCOUNT-TOKEN".into(), "".into(), 60_000)
                ["status"],
            "authorized"
        );
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for (key, status) in [
                ("good-key", "200 OK"),
                ("good-key", "200 OK"),
                ("bad-key", "401 Unauthorized"),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                    .unwrap();
                let mut reader = std::io::BufReader::new(&mut stream);
                let mut headers = String::new();
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                    headers.push_str(&line);
                }
                assert!(headers.starts_with("GET /v1/models "));
                assert!(headers.contains(&format!("Bearer {key}\r\n")));
                assert!(!headers.contains("ACCOUNT-TOKEN"));
                let body = r#"{"data":[{"id":"platform-fixture"}]}"#;
                write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            }
        });
        let mut draft = json!({"providerId":"openai","apiKey":"good-key","authMode":"api_key","baseUrl":url,"refreshModels":true});
        assert_eq!(manager.test_provider(&draft)["ok"], true);
        assert_eq!(
            manager.get_public_state()["providers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == "openai")
                .unwrap()["authMode"],
            "oauth"
        );
        assert_eq!(manager.save_provider(&draft)["modelDiscovery"]["ok"], true);
        let before = fs::read(&manager.config_path).unwrap();
        draft["apiKey"] = json!("bad-key");
        assert!(manager.save_provider(&draft)["error"]
            .as_str()
            .unwrap()
            .contains("401"));
        assert_eq!(fs::read(&manager.config_path).unwrap(), before);
        let state = manager.state.read();
        let openai = state.providers.iter().find(|p| p.id == "openai").unwrap();
        assert_eq!(openai.api_key_raw, "good-key");
        assert_eq!(openai.oauth_access_token, "ACCOUNT-TOKEN");
        assert_eq!(openai.auth_mode, "api_key");
        assert_eq!(openai.selected_model, "platform-fixture");
        drop(state);
        server.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn invalid_custom_settings_do_not_mutate_or_persist_state() {
        let root=std::env::temp_dir().join(format!("quixi-provider-validation-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let manager=ProviderManager::new(&root);
        let valid=json!({"providerId":"custom","baseUrl":"http://127.0.0.1:12345/v1","apiFormat":"openai","selectedModel":"fixture"});
        assert!(manager.save_provider(&valid).get("error").is_none());
        let before=std::fs::read(root.join("providers.json")).unwrap();
        for (key,value) in [("baseUrl","not-a-valid-url"),("baseUrl","file:///tmp"),("baseUrl","https://user:secret@example.com"),("selectedModel","  "),("apiFormat","unsupported")] {
            let mut body=valid.clone(); body[key]=json!(value);
            assert!(manager.save_provider(&body)["error"].is_string());
            assert_eq!(std::fs::read(root.join("providers.json")).unwrap(),before);
        }
        drop(manager); std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn manually_added_models_survive_restart_without_switching_selection() {
        let root=std::env::temp_dir().join(format!("quixi-manual-models-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let manager=ProviderManager::new(&root);
        for provider in ["custom", "openrouter"] {
            assert!(manager.save_provider(&json!({"providerId":provider,"baseUrl":"http://127.0.0.1:12345/v1","apiFormat":"openai","selectedModel":"advertised", "apiKey":if provider == "openrouter" {"fixture-key"} else {""}})).get("error").is_none());
            for id in ["  private/hidden:latest  ", "private/hidden:latest", "org/second@beta"] {
                assert!(manager.save_provider(&json!({"providerId":provider,"customModel":id,"selectCustomModel":false,"setAsActive":false})).get("error").is_none());
            }
            let state=manager.state.read();
            let p=state.providers.iter().find(|p|p.id==provider).unwrap();
            assert_eq!(p.selected_model,"advertised");
            assert_eq!(state.active_model,"advertised");
            assert_eq!(p.custom_models.iter().filter(|m|m.as_str()=="private/hidden:latest").count(),1);
            drop(state);
            let before=std::fs::read(root.join("providers.json")).unwrap();
            for id in ["  ", "bad\nmodel"] {
                assert!(manager.save_provider(&json!({"providerId":provider,"customModel":id}))["error"].is_string());
                assert_eq!(std::fs::read(root.join("providers.json")).unwrap(),before);
            }
            assert!(manager.save_provider(&json!({"providerId":provider,"selectedModel":"private/hidden:latest"})).get("error").is_none());
        }
        drop(manager);
        let restarted=ProviderManager::new(&root);
        let state=restarted.state.read();
        for id in ["custom","openrouter"] {
            let p=state.providers.iter().find(|p|p.id==id).unwrap();
            assert_eq!(p.selected_model,"private/hidden:latest");
            assert!(p.custom_models.iter().any(|id|id=="org/second@beta"));
            assert!(p.models.iter().any(|m|m.id=="private/hidden:latest"));
        }
        drop(state); drop(restarted); std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn connection_checks_reject_http_errors_and_offline_endpoints_even_with_a_key() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut connection, _) = listener.accept().unwrap();
            connection.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
            let mut request = [0; 4096];
            connection.read(&mut request).unwrap();
            write!(connection, "HTTP/1.1 401 Unauthorized\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}").unwrap();
        });
        let root = std::env::temp_dir().join(format!("quixi-connection-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let manager = ProviderManager::new(&root);
        let result = manager.test_provider(&json!({"providerId":"custom","baseUrl":url,"apiKey":"synthetic-test-key"}));
        assert_eq!(result["ok"], false);
        assert!(result["message"].as_str().unwrap().contains("401"));
        server.join().unwrap();
        let result = manager.test_provider(&json!({"providerId":"custom","baseUrl":url,"apiKey":"synthetic-test-key"}));
        assert_eq!(result["ok"], false);
        assert!(result["message"].as_str().unwrap().contains("Could not reach"));
        drop(manager);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn saving_provider_discovers_the_entire_catalog_without_a_model_id() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for _ in 0..3 {
                let (mut connection, _) = listener.accept().unwrap();
                connection.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
                let mut request = [0;4096];
                let count = connection.read(&mut request).unwrap();
                assert!(String::from_utf8_lossy(&request[..count]).starts_with("GET /v1/models "));
                let body = json!({"data":(0..80).map(|i|json!({"id":format!("catalog/model-{i:02}")})).collect::<Vec<_>>()}).to_string();
                write!(connection,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
            }
        });
        let root = std::env::temp_dir().join(format!("quixi-full-catalog-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let manager = ProviderManager::new(&root);
        let saved = manager.save_provider(&json!({"providerId":"custom","baseUrl":url,"apiFormat":"openai","refreshModels":true}));
        assert_eq!(saved["modelDiscovery"]["ok"], true);
        assert_eq!(saved["modelDiscovery"]["discoveredModels"].as_array().unwrap().len(), 80);
        assert_eq!(saved["activeModel"], "catalog/model-00");
        manager.save_provider(&json!({"providerId":"custom","customModel":"unadvertised/private"}));
        assert_eq!(manager.test_provider(&json!({"providerId":"custom"}))["ok"],true);
        assert_eq!(manager.get_public_state()["activeModel"],"unadvertised/private");
        assert_eq!(manager.save_provider(&json!({"providerId":"openrouter","baseUrl":url,"refreshModels":true,"apiKey":"fixture-key"}))["modelDiscovery"]["ok"],true);
        server.join().unwrap();
        drop(manager);
        let reopened = ProviderManager::new(&root);
        let st = reopened.state.read();
        for id in ["custom","openrouter"] {
            let entry = st.providers.iter().find(|p|p.id==id).unwrap();
            for i in 0..80 { assert!(entry.models.iter().any(|m|m.id==format!("catalog/model-{i:02}"))); }
        }
        let custom = st.providers.iter().find(|p|p.id=="custom").unwrap();
        assert_eq!(custom.selected_model,"unadvertised/private");
        assert!(!custom.models.iter().any(|m|m.id=="custom-model"));
        drop(st);drop(reopened);std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn discovery_keeps_unadvertised_models() {
        use std::io::{Read, Write};
        let listener=std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url=format!("http://{}/v1",listener.local_addr().unwrap());
        let server=std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut connection, _)=listener.accept().unwrap();
                connection.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
                let mut request=[0;4096]; let count=connection.read(&mut request).unwrap();
                assert!(String::from_utf8_lossy(&request[..count]).starts_with("GET /v1/models "));
                let body=r#"{"data":[{"id":"discovered-model"}]}"#;
                write!(connection,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
            }
        });
        let root=std::env::temp_dir().join(format!("quixi-discovery-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let manager=ProviderManager::new(&root);
        for provider in ["custom","openrouter"] {
            let saved = manager.save_provider(&json!({"providerId":provider,"baseUrl":url,"apiFormat":"openai","selectedModel":"hidden-only","apiKey":if provider == "openrouter" {"fixture-key"} else {""}}));
            assert!(saved.get("error").is_none());
            assert_eq!(manager.test_provider(&json!({"providerId":provider}))["ok"],true);
            let st=manager.state.read(); let entry=st.providers.iter().find(|p|p.id==provider).unwrap();
            assert!(entry.models.iter().any(|m|m.id=="hidden-only"));
            assert!(entry.models.iter().any(|m|m.id=="discovered-model"));
            assert_eq!(entry.selected_model,"hidden-only");
        }
        server.join().unwrap(); drop(manager); std::fs::remove_dir_all(root).unwrap();
    }

}

#[cfg(test)] mod credential_persistence_tests {
    use super::*;
    #[test] fn legacy_credentials_migrate_and_restart_without_plaintext(){
        let root=std::env::temp_dir().join(format!("quixi-provider-vault-{}",Uuid::new_v4()));fs::create_dir_all(&root).unwrap();let path=root.join("providers.json");fs::write(&path,json!({"providers":[{"id":"custom","configured":true,"apiKeyRaw":"test-secret-123"}]}).to_string()).unwrap();
        let manager=ProviderManager::new(&root);assert!(manager.credential_error.read().is_none());drop(manager);
        let stored=fs::read_to_string(&path).unwrap();assert!(!stored.contains("test-secret-123"));assert!(stored.contains("encryptedCredentials"));
        let manager=ProviderManager::new(&root);assert_eq!(manager.state.read().providers.iter().find(|p|p.id=="custom").unwrap().api_key_raw,"test-secret-123");drop(manager);fs::remove_dir_all(root).unwrap();
    }
    #[test] fn unreadable_or_tampered_credentials_never_overwrite_existing_file(){
        let root=std::env::temp_dir().join(format!("quixi-provider-bad-{}",Uuid::new_v4()));fs::create_dir_all(&root).unwrap();let path=root.join("providers.json");
        for raw in ["{broken".to_string(),json!({"encryptedCredentials":{"version":1,"nonce":"invalid","ciphertext":"invalid"}}).to_string()]{
            fs::write(&path,&raw).unwrap();let manager=ProviderManager::new(&root);assert!(manager.credential_error.read().is_some());assert!(manager.save_provider(&json!({"providerId":"custom","apiKey":"replacement"}))["error"].is_string());assert_eq!(fs::read_to_string(&path).unwrap(),raw);drop(manager);
        }fs::remove_dir_all(root).unwrap();
    }
}
