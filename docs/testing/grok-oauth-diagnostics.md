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
   whether required device response fields were present. An incomplete response
   can still lead to local fallback codes under the current implementation.
4. `browser_launch`, if requested outside tests: whether the opener process
   spawned. This does not prove the browser loaded the verification page.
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

An unsuccessful poll ends with `poll_result: pending`; the preceding records now
explain whether that was normal waiting or a failure hidden by existing behavior.
An explicit provider connection test emits `provider_connection_test` with its
boolean result and duration. This tests provider connectivity, not model inference.

## Privacy and scope

No tokens, authorization headers, device/user codes, PKCE material, callback input,
raw response bodies, remote error descriptions, URLs, or exception strings are
included in these OAuth records. Only fixed labels, allowlisted errors, booleans,
and numeric metadata are recorded. Unknown provider IDs are normalized to `other`.

This is instrumentation, not a redesign of the OAuth flow: it does not change the
existing fallback codes, pending/authorized responses, or success indicators, nor
does it introduce an automatic live xAI API test. Detailed HTTP-stage tracing is
for xAI; shared polling/persistence outcomes also cover OpenAI.

Run regression coverage with:

```sh
cargo test -p quixi-engine oauth_tests --lib
```

Tests use loopback HTTP and temporary credential storage, including secret-like
sentinels to verify diagnostics don't echo request or response contents. They do
not establish authentication against the live xAI service. The running desktop
app must eventually load a build containing this change before a real sign-in
attempt can produce these new records; do not restart it during active work.
