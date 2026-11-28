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

The standard API documents `top_p` in the range 0.01–1.0 and defaults
`do_sample` to true. Setting `do_sample` to false disables the effect of
sampling options such as temperature and top_p. This slice leaves sampling at
its existing behavior. Model-aware `top_p` and SSE are the remaining DIRECT-4
transport work. Preserved Thinking requires exact historical reasoning
blocks and would need a separate binding and continuation contract.

Sources:

- [Chat Completion schema](https://docs.z.ai/api-reference/llm/chat-completion)
- [Thinking modes](https://docs.z.ai/guides/capabilities/thinking-mode)
- [GLM-5.3-Flash/FlashX model IDs and parameter settings](https://docs.z.ai/guides/vlm/glm-5.3-flash)
