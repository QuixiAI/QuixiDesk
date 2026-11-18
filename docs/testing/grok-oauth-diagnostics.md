# Grok OAuth diagnostics

OAuth instrumentation writes `event: "oauth"` records to
`<data-dir>/logs/provider-diagnostics.jsonl` and emits `OAuth diagnostic` tracing
events. With the normal data directory, this is
`~/.quixi/logs/provider-diagnostics.jsonl`. Existing diagnostic rotation and private
file/directory permissions apply.

## Reading an attempt

The `attempt` field is the pending session's creation timestamp in milliseconds;
use it together with `pid` and `provider` to correlate records. `attempt: 0`
means no pending session, or an independent provider connection test.

For xAI, expect:

1. `start`: HTTP client availability and whether browser opening was requested.
2. `discovery`, `discovery_fields`: HTTP/transport/JSON outcome and presence of
   discovery endpoints (the endpoint URLs themselves are not logged).
3. `device_authorization`, `initiation_result`: remote response outcome and
   whether the device response was usable and the link was prefilled. An
   incomplete response fails the attempt; QuixiDesk never fabricates a code.
4. The desktop opens the verification page through its native browser opener.
   `browser_launch` is recorded only when the engine itself is asked to open the
   browser. Spawning an opener does not prove the page loaded.
5. `poll`: pending-session/client availability and session age.
6. `token_poll`: HTTP status, duration, JSON validity, transport category, and
   allowlisted OAuth error code. `authorization_pending` and `slow_down` are
   distinguishable from `access_denied`, `expired_token`, and `invalid_client`.
   Unrecognized remote error codes become `unrecognized`.
7. `token_response`: access/refresh token presence only.
8. `credential_persistence`: `saved`, `failed`, `skipped_load_failed`, or
   `read_back_failed`. `readBackVerified` means the saved document was reopened,
   decrypted, and its provider access token matched the received nonempty token.
9. `authorized`: token received, with `apiAuthenticationVerified: false`.
   OAuth completion does not perform a model API request.

The desktop opens the prefilled link when available; otherwise it shows the
provider-issued code beside the waiting status. It polls automatically at the
provider's interval. `poll_result` distinguishes `pending`, `slow_down` (adds
five seconds), and `retry` (backs off) from `expired`, `denied`, `failed`,
`cancelled`, and `authorized`. Closing the dialog cancels its attempt. The
dialog reports success only after the received credential is saved and read back.
An explicit provider connection test emits `provider_connection_test` with its
boolean result and duration. This tests provider connectivity, not model inference.

## Privacy and scope

No tokens, authorization headers, device/user codes, PKCE material, callback input,
raw response bodies, remote error descriptions, URLs, or exception strings are
included in these OAuth records. Only fixed labels, allowlisted errors, booleans,
and numeric metadata are recorded. Unknown provider IDs are normalized to `other`.

OAuth does not run a live xAI model API test. Detailed HTTP-stage tracing is for
xAI; shared persistence outcomes also cover OpenAI, whose sign-in UI is unchanged.

Run regression coverage with:

```sh
cargo test -p quixi-engine oauth_tests --lib
```

Tests use loopback HTTP and temporary credential storage, including secret-like
sentinels to verify diagnostics don't echo request or response contents. They do
not establish authentication against the live xAI service. The running desktop
app must eventually load a build containing this change before a real sign-in
attempt can produce these new records; do not restart it during active work.

The same allowlisted diagnostics apply to ChatGPT device sign-in (`provider: openai`). ChatGPT first polls for approval (`token_poll`); HTTP 403/404 from that endpoint can mean approval is still pending. Approval then requires a successful `token_exchange` before `credential_persistence` and `authorized`. The authorization code and verifier are never logged or stored as credentials. Use **Test connection** separately to check model-catalog access.
