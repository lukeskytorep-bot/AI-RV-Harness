# DIRECT-5: DeepSeek direct Chat Completions

Source basis: user-supplied `ai-rv-2` archive, inspected 7 December 2026. **Implementation candidate.** CI, Cargo/native Windows and paid provider requests were not executed here. Do not label it production accepted without those checks.

## Supported direct model IDs

- `deepseek-flash` (DeepSeek V4.1 Flash)
- `deepseek-v4-pro` (DeepSeek V4 Pro)

These IDs are exact and scoped to the `deepseek` adapter. OpenRouter `deepseek/...` models retain their independent registry/transport. Older saved aliases, including `deepseek-chat` and `deepseek-reasoner`, are never silently renamed. Unknown direct model IDs retain provider-default operation only, with no fabricated manual controls. Refresh the model catalog after upgrading.

## Thinking and sampling

The provider default is **thinking ON/high**, including the Harness **Auto** selection. Auto omits `thinking` and `reasoning_effort`; it must never be serialized as OFF. Explicit OFF sends `thinking: {type:"disabled"}` and no `reasoning_effort`. Explicit LOW/HIGH/MAX send `thinking: {type:"enabled"}` plus `reasoning_effort` with the selected value. Unsupported labels `minimal`, `medium`, `xhigh` are not silently mapped in direct mode.

| Direct model/mode | Manual temperature | Manual top_p | top_k / seed |
| --- | --- | --- | --- |
| Flash, OFF | 0–2 | Not effective, rejected | Not supported |
| Flash, ON | Not effective, rejected | 0.95–1.0 (no silent clamp) | Not supported |
| V4 Pro, OFF | 0–2 | Above 0 through 1 | Not supported |
| V4 Pro, ON | Not effective, rejected | Not effective, rejected | Not supported |

Explicit invalid settings are rejected before IPC and again in the Rust request builder. Stored profile settings remain stored even if unsupported after a mode/model change; the application must not silently erase them. Existing profile previews can still show old values so they can be corrected; new dispatch requires a valid contract. A blank temperature is provider-default, not an implicit 0.9. The general output-token budget is unchanged and covers thinking plus final text. No standalone reasoning-token budget is invented.

## Transport, final evidence, and bounds

The existing native Chat Completions request builder sends `max_tokens` and `stream: true` for the verified direct IDs. Stream transport uses the bounded byte-oriented shared SSE decoder, with DeepSeek-specific accumulation: `delta.reasoning_content` is separate from the visible `delta.content`. The private reasoning is not appended to the final assistant text or streaming preview. The final normal chunk may contain `usage`; `[DONE]` terminates the stream. EOF without `[DONE]`, invalid framing, missing normal `stop`, `length`, `content_filter` and other incomplete finishes cannot be recorded as accepted final replies. Existing STOP/unknown-dispatch and replay policies remain unchanged.

The current Chat Completions adapter does **not** expose tools in the request, so tool-call-specific preservation of previous `reasoning_content` is not implemented by DIRECT-5. Do not claim generic DeepSeek tool/reasoning replay support. A future tool-calling stage must preserve the entire provider-required continuation chain (or select another verified API contract).

## Code and safety map

- Direct model contract: `src/providers/deepseekDirect.ts`, integrated at discovery, capability registry, settings resolution and pre-IPC validation.
- Profile controls: `src/features/profiles/*`, `src/profileViewerDefaults.ts`, `src/providers/openRouterSamplingSettings.ts`, with precise model/mode top_p support.
- Native wire: `src-tauri/src/providers/request_builders.rs`, `validation.rs`.
- Native SSE: `src-tauri/src/providers.rs` and `src-tauri/src/providers/streaming.rs`, reusing the existing accumulator and stream safety bounds.
- Regression fixtures: `src/providers/deepseekDirect.test.ts`, `src-tauri/src/providers/tests.rs`.

No SQLite migration, provider key migration or new global UI switch is introduced.

## Remaining acceptance

1. `npm ci`, TypeScript typecheck, complete Vitest, architecture/source/UX gates and frontend build on the final commit.
2. Full Cargo tests and clippy for the native Rust/IPC boundary.
3. Native Windows/WebView2 smoke, full STOP/Resume and two concurrent window sessions.
4. User-authorized DeepSeek API smoke on Flash and Pro with thinking OFF/ON, SSE and usage, documenting HTTP/final receipts with all credentials and private session content redacted. Do not run these paid calls in CI.

Official contract references (verified December 2026):

- https://api-docs.deepseek.com/quick_start/pricing/
- https://api-docs.deepseek.com/guides/thinking_mode/
- https://api-docs.deepseek.com/api/create-chat-completion/
