# Grok image transport investigation

## Observed CLI wire contract

The installed `grok` executable was run against a loopback HTTP capture server with a dummy `XAI_API_KEY` and these process-local endpoint overrides:

- `GROK_CLI_CHAT_PROXY_BASE_URL`
- `GROK_MODELS_BASE_URL`
- `GROK_XAI_API_BASE_URL`
- `XAI_API_BASE_URL`

No real credential was sent to the capture server and no persistent endpoint configuration was changed. The server intentionally returned HTTP 400 to terminate inference. A valid generated 64×64 red PNG was supplied using:

```text
grok --cwd /tmp --prompt-json '[{"type":"text","text":"What color is this pixel? Do not use tools."},{"type":"image","data":"<base64 PNG>","mimeType":"image/png"}]' --max-turns 1 --tools '' --no-subagents --disable-web-search --verbatim
```

The CLI attempted `/v1/responses`, then fell back to `/v1/chat/completions` following the intentional error. The captured Chat Completions request included the image as:

```json
{
  "model": "grok-4",
  "messages": [{
    "role": "user",
    "content": [
      {"type": "text", "text": "<prompt>"},
      {"type": "image_url", "image_url": {
        "url": "data:image/png;base64,<base64 PNG>"
      }}
    ]
  }],
  "stream": true
}
```

The captured Responses attempt did not contain an image block, so it is not evidence for a Responses image contract. The Chat Completions request is direct evidence for the format QuixiDesk uses.

## QuixiDesk path

`chat_workflows::prepare_content` creates `image_url` blocks. `turns::provider_history` retains the data URL while removing UI attachment metadata. `providers::complete_turn_with_tools_for_provider_and_effort` supplies the complete JSON payload as the vendored SDK's raw-body override. This override preserves the content array, bypassing the SDK's text-only typed message representation.

No image encoding change was necessary for this path.

## Misleading rejection

Previously, a configured xAI provider with no usable credential returned `None`. The engine interpreted that as a reason to enter the legacy text-only path, and rejected attachments before contacting xAI with the message “This provider connection cannot accept attachments through the supported chat protocol.”

The xAI adapter now returns an explicit authentication or missing-endpoint failure instead. It does not remove images, downgrade the request to text, or imply that Grok lacks image support.

The inspected saved connection was configured for OAuth but had neither an xAI API key nor an OAuth access/refresh token in its encrypted credential entry. The installed CLI also reported that it was not signed in before a dummy key was provided for the local capture. Credentials were not printed or persisted by the probe.

## Regression coverage

`crates/quixi-engine/src/providers_xai_tests.rs` captures actual HTTP requests through the xAI SDK adapter and verifies:

- `/v1/chat/completions` route and exact multimodal content/data URL;
- API-key and OAuth credential selection (dummy tokens, local server only);
- attachment metadata is omitted;
- streamed response parsing;
- missing or placeholder credentials return an authentication failure rather than text-only fallback.

```sh
cargo test -p quixi-engine xai_
cargo test -p quixi-engine --lib
```

The engine suite passed all 159 tests on rerun. The initial full run had a failure in the unrelated steering test `active_agent_steering_precedes_queued_followup_on_openai_wire`; the rerun passed it. The new xAI tests passed independently and in the complete rerun.

## Remaining live verification

This validates CLI encoding and QuixiDesk's outgoing HTTP payload locally, not authenticated xAI service acceptance. Live verification requires a valid xAI connection. OAuth service routing/acceptance was not established by the dummy-token test. The running dogfooding app was not restarted, and its saved provider settings were not changed.
