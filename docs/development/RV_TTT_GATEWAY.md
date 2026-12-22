# Custom OpenAI-compatible Gateway

Enable **RV Activity Headers** only for a trusted Custom OpenAI-compatible connection. The switch defaults to off and controls both features below. All examples assume a base URL ending in `/v1`. Append paths to the configured base exactly once. The native transport uses the bound Bearer credential and disables redirects.

## Activity and sleep recovery (TTT-1)

Generation requests can include `X-RV-Activity` with `chat`, `rv`, `telepathy`, `training` or `dreaming`. RV and telepathy can also include `X-RV-Phase` with `blind`, `reveal` or `post_chat`. Research uses the underlying operation. Monitor and Judge omit activity and phase. The Gateway controls learning, memory and sleep. Harness sends no LoRA scale.

When sleeping, reject the generation before any output with HTTP 503 and JSON:
```json
{"error":{"code":"SLEEPING"}}
```
Harness waits 30 seconds before each authenticated `GET /v1/ttt/status`. Return HTTP 200 and one of these JSON bodies.

| Body | Meaning |
| --- | --- |
| `{"status":"sleeping"}` | Keep waiting. |
| `{"status":"ready"}` | Retry the same generation once the Retry-After minimum has elapsed. |

Each GET has a 15-second timeout. The wait budget is ten minutes from the first sleeping response, including repeated sleep cycles. STOP interrupts waiting. Invalid status responses end the wait. Other 503 errors and failures after semantic output do not trigger this sleep recovery.

## Automatic runs (TTT-2)

Every generation in an automatic run carries `X-RV-Run-State: busy`, including retried requests, automatic Monitor and Judge calls, and any final memory steps. This covers Training, Research sessions and evaluation, automatic RV, telepathy and Dreaming. Manual sessions and ordinary chat omit this header and do not initiate an idle notification.

Keep the Gateway busy between requests. On completion, failure or STOP/Cancel, once the loop unwinds, Harness sends one authenticated, empty `POST /v1/rv/idle` per participating base URL. A 204 response is sufficient. The POST has no activity or busy headers. It is best effort with a three-second HTTP timeout and no retry. Failure does not invalidate saved work. A quick restart waits for an outstanding notification to that URL.

The same app window groups overlapping runs by normalized base URL from their first automatic request. Only the last one releases that URL. No notification is sent for an unused connection. Separate processes and different URL aliases do not share counters. The Gateway should expire stale busy state after a crash or lost notification.

## Joint checks before merge

1. With the switch off, check that a normal generation produces no RV headers or idle POST. Enable it and check manual chat and manual RV for activity only (plus phase when applicable).
2. Run ten training sessions with final Field Guide and Viewer Notes. Check busy on every generation, no intermediate idle and one final empty POST. Repeat for Research sessions, scoring, automated RV, telepathy and Dreaming.
3. Return the sleeping response before the first token. Respond sleeping then ready. Check the polling interval and that the repeated generation still has busy. Stop during another wait and verify that polling ends and idle is attempted.
4. Overlap two runs on the same base. Stop one, finish the other and count one POST. Repeat on distinct bases and count one per base. Simulate an unavailable idle endpoint and verify that the completed results remain available.
