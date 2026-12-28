# Sessions and Protocols

## Choose the right surface

Conversations is ordinary chat. RV Sessions contains Manual RV and controlled Automatic RV. Manual RV reuses the chat engine with its own Viewer policy; it does not become an automatic phase controller. Training and Research coordinate saved Sessions with their own checkpoint/frozen-state rules.

Supported automatic paths include Full RCP, RV Lite Core/Extended and compatible versioned custom protocols. RV Lite uses four Viewer calls; its bundled Prompt 3 includes Deepening and Prompt 4 covers Functional Sketches. Supported Monitor work remains separate from Viewer evidence.

## Target Code Mode

In Profile settings, enable **Run sessions without target code** to omit the assigned identifier from protected model requests. Existing profiles default to sending the code. The identifier remains in local records and still links the session to its Reveal.

This setting applies to supported automatic RV Lite Core and Extended, Full RCP, and Telepathic Protocol sessions. Supported Training runs freeze the setting when created. In AI–AI Telepathic Training it applies per participant to round identifiers. Custom Protocols do not support new sessions in this mode.

Resuming uses the saved mode. If a protected request contains the assigned identifier, Harness stops that request before sending it. See [Research and AI Judge](Research-and-AI-Judge.md) for the separate Experiment Lock rules.

## Full RCP Monitor phases and historical sessions

New monitored Full RCP blind sessions call the Viewer in Phases 1–6, and the AI Monitor only after Phases **2, 3, 4 and 5**. Phase 6 belongs to the Viewer; the Monitor may still review the result after Reveal through the separate post-Reveal workflow. The existing limit of five deepening questions per monitored phase, STOP and replay guards remain in place. The locked Monitor instruction is versioned, and the newer Phase 6 Viewer instruction omits the former sentence about using Reveal knowledge. The blind/reveal data boundary remains enforced by the controller.

New target-code RCP sessions freeze the `rcp-target-code-v2` prompt matrix; the previous `rcp-target-code-v1` matrix and hash remain available for saved sessions and locked research. A resumed legacy session without the new Monitor phase marker continues with its original Monitor schedule, saved effective prompt and frozen route. There is no migration of historical transcripts.

In automatic **AI Monitor** setup, the model selector shows **Profiles** first and then **Models**. Selecting a profile uses only its default model and the corresponding credential-bound provider connection; it does not borrow that profile’s Viewer persona, Field Guide or Viewer Notes. Ambiguous, archived or disabled routes are unavailable. New sessions and batches freeze the selected Monitor route; Resume must use the exact saved connection rather than falling back to another one.

The live blind transcript now uses one scroll viewport for committed evidence and streaming preview. It follows new content at the bottom, but preserves an intentionally scrolled-up reading position. The accepted transcript remains the source of truth; provisional streaming text must not be recorded as accepted evidence.

## Evidence and Reveal

The blind record is sealed before Reveal. Viewer Review, Monitor Review, Judge and later operator discussion cannot rewrite it. Sessions freeze identity, prompt, learning, route and allowed generation policy. Partial stream text is provisional; it cannot advance a phase just because it is visible.

Stop cancels active work and prevents later dispatch. Resume uses shared step/fingerprint/attempt decisions and replays accepted results before the first missing call. Known rejected finished output differs from unknown dispatch; uncertainty needs explicit resolution. End is a permanent execution decision, not successful completion or deletion.

Manual RV prefers 32,768 → 49,152; ordinary automatic blind Viewer prefers 16,384 → 32,768. Model/endpoint/context capacity applies. Older frozen Research or telepathic policies are not silently updated.

## Telepathic exchange

New fixed-lead series freeze participants, a selected lead and per-round geography. Each round locks its own target before blind descriptions. Up to three lead-guided cycles may precede Reveal/reflections. Receivers do not receive the hidden target/geography or others' blind answers before Reveal. The operator has a broader observer view. New decisions use `fixed_lead_guidance_v2`: one separately addressed `individual` instruction per active Viewer, or an explicit finish for that Viewer. The whole round can end with an empty instruction list. Identical questions must be repeated as separate addressed entries. Saved v1 decisions and requests keep their original contract, including accepted broadcasts. Legacy series retain their protocol and saved policy.

Open **Conversations → Telepathic exchange** and choose **Human + AI** or **AI ↔ AI**. Both use the same setup, round progress, participant cards and history layout. Confirm the participants and lead before starting. Human + AI history follows the current Conversation Workspace. AI ↔ AI history includes exchanges across RV Workspaces, and the plan shows which RV Workspace will own the new series.

A round card shows authorized instructions and responses, with a separate target panel after Reveal. You can inspect earlier rounds without changing where execution resumes. The current human task appears in the human participant’s card. Final reflections are grouped once per series.

Provider reasoning/continuation is kept outside visible blind evidence. Markdown records are isolated so malformed formatting in one response cannot consume the next. See [Providers](Providers-Models-and-AI-Monitor.md) and [Troubleshooting](Troubleshooting.md).

## Empty memory and recovery

A fixed-lead telepathic exchange accepts a participant with empty Field Guide or Viewer Notes. No preliminary Training is required. Empty documents are omitted from the model request. The app still checks ownership and integrity.

Use **Resume** after an interruption when available. Completed stages are recovered from saved records. If a request may already have reached the provider, check its history before authorizing another paid call. See [Troubleshooting](Troubleshooting.md).
