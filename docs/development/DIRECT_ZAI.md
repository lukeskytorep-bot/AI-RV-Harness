# DIRECT-4 — Z.AI direct reasoning controls

The existing Z.AI connection uses the standard Chat Completions endpoint at
`https://api.z.ai/api/paas/v4/chat/completions`. This stage uses the exact
model IDs already returned by discovery or present in the local model cache.
The public contract was reviewed on 28 November 2026. Availability on an
individual account and the existing model discovery endpoint need a live check.

| Exact API IDs | Explicit controls |
| --- | --- |
| `glm-4.6`, `glm-4.7`, `glm-5`, `glm-5.1` | Thinking on or off. On lets the model apply its documented thinking behavior. |
| `glm-5.2` | Thinking off, high, or max. Native requests also accept archived aliases documented by Z.AI: minimal → off, low and medium → high, xhigh → max. |
| `glm-5.3`, `glm-5.3-flash`, `glm-5.3-flashx`, `glm-5.3-flashx-legal` | Low, high, or max. These models require thinking. |
| Any other ID | Auto. |

The UI and the native builder read the same bundled model contract.
Auto leaves the request's thinking fields unset. The native builder derives
`thinking.type` and any `reasoning_effort` from the selected option. It
rejects an explicit unsupported option before sending the request. The
OpenRouter registry continues to govern OpenRouter routes independently.

GLM-5.2 aliases resolve to the same canonical option for profile defaults,
new requests and frozen settings. Resolution retains the requested value
for provenance. IPC normalizes an archived effective alias without changing
the stored snapshot. A frozen request that already lost the effective alias
is rejected before dispatch. Native validation also rejects transport-only
reasoning selections.

The profile and Research controls enable `top_p` for the exact models
above. Manual values must be within 0.01–1.0, and Auto omits the field.
Z.AI uses its documented default for `do_sample`. The native adapter
rejects manual `top_k` and `seed` for this route.

For the same model IDs the native adapter sends `stream: true` and reads
SSE through the shared timeout and cancellation transport. A complete
stream requires `[DONE]`. Visible deltas stay separate from reasoning,
and usage is collected when supplied. Unlisted model IDs use the existing
non-streaming path. Preserved Thinking requires exact historical reasoning
blocks and remains a separate continuation contract.

Sources:

- [Chat Completion schema](https://docs.z.ai/api-reference/llm/chat-completion)
- [Thinking modes](https://docs.z.ai/guides/capabilities/thinking-mode)
- [GLM-5.3-Flash/FlashX model IDs and parameter settings](https://docs.z.ai/guides/vlm/glm-5.3-flash)
