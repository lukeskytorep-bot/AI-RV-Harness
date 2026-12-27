# Research and AI Judge

Research freezes comparisons: configuration, target/condition assignments, Viewer inputs, learning snapshots, policies and blinding. Resume uses those exact inputs and the linked Session, not today's defaults or a replacement paid Session. Research never writes Field Guide or Viewer Notes.

Viewer Notes and Field Guide have independent OFF/CURRENT controls. Viewer Notes Impact holds one common Field Guide setting across conditions. Prompt Research can compare manual prompts or 2–4 selections from the six recent exact-identity/language Guide versions. Lock captures full content, version and hash.
Existing Research templates now inherit the base Viewer Profile's enabled manual OpenRouter `top_p`, `top_k`, and `seed` as one common controlled configuration. Auto/disabled values remain omitted and explicit zero remains manual. Profile/model comparisons use the base Profile's sampling configuration across every compared Viewer route; Preflight fails if any required route reports the manual parameter as unsupported or unknown. Dry Run and Experiment Lock show the frozen values. Resume uses the locked condition/snapshot and never reloads later Profile sampling edits. Research sampling applies only to the tested Viewer role, not to AI Judge or Monitor roles.

Judge receives an allowlisted sealed-evidence/Reveal packet, uses fixed **3+3+2+2** scoring and separates confirmed correspondence from unverified plausible context. General plausibility is not a confirmed hit. Scores freeze before unblinding; later software/rubric changes do not silently recalculate accepted scores.

New Research normally freezes Viewer 16,384 → 32,768 and current Judge analytical policy v2 32,768 → 49,152, within model/context capacity. A frozen Judge v1 remains 16,384 → 32,768. Legacy lock without a Judge policy keeps 8,192 → 16,384 for missing work. Saved Viewer/telepathic policies keep their recorded values.

Stop retains completed work and requires explicit continuation. End records a protected terminal marker outside frozen Research config; it refuses later execution without rewriting the study. Uncertain paid dispatch requires resolution, not automatic resend. Export retains configuration, provenance, hashes and frozen inputs/results.


## Compare existing Viewer context blocks

In **Context & Instructions**, choose **Selected Blocks Only** for a condition and check the existing Field Guide, Viewer Notes, Viewer Identity or Base Vocabulary blocks you want to include. The selection is frozen at Experiment Lock. Enable Field Guide and Viewer Notes in the baseline before selecting those blocks. An empty selection adds no Viewer context blocks and retains the RV protocol. Dry Run shows the effective blocks for each condition.

## Target Code Mode in Research

In supported RV Lite Extended and Full RCP studies, Experiment Lock freezes each condition's mode. Later changes to the Profile do not change the study. In a Target Code Presence experiment, the explicitly configured With-code and Without-code conditions determine the mode. The condition and mode remain available in local Research records and exports. Blind Judge requests omit condition metadata and are checked for the protected identifier in Without-code sessions.

## Sampling configurations Research

The `Sampling configurations` template compares OpenRouter Viewer sampling settings without introducing a second execution engine. `top_p`, `top_k`, and `seed` can each be fixed or varied; at least one axis must be varied. The design expands deterministically to the full Cartesian product, so 3 top-p values × 2 top-k values × 2 seeds creates 12 ordinary Research conditions. The existing planner then creates condition × target × repetition assignments and preserves the same matched `pairKey` semantics.

Fixed Auto is represented by omission, not zero. Manual zero remains a real value. The locked `samplingDesign`, generated conditions, structural `samplingValues`, Viewer control and requested/effective settings must agree; Planner and Preflight reject tampered or incomplete payloads. Sampling Research requires an explicit `viewerControl.sampling` record and cannot use the legacy missing-viewer-control exception. A condition instruction must be absent everywhere or be the same frozen snapshot in every condition, so the sampler is not confounded by a hidden prompt change.

The current plan limits a grid to 125 configurations and 10,000 planned sessions. Counts are computed before Lock and never silently truncated. Pairwise statistics use an indexed condition/pair representation and the UI renders only the first 100 pairwise rows while the full set remains available in results/export.

After Unblind, results expose structural `top_p`, `top_k`, `seed`, temperature, reasoning, model/route and available execution provenance. Viewer response events retain provider-reported actual provider/model, request/generation identifiers, usage, cost and duration when available. Missing provider evidence is shown as `unknown`; the configured OpenRouter route is never relabeled as a confirmed actual provider.

For `save_only`, configuration tables are retained under `private_master/configuration/condition_parameters.json/.csv`. The shareable `external_evaluation` folder remains blind and contains no sampling values, condition mapping, profile/model identity or configured route. Normal post-Unblind exports include structural condition/session tables and the complete pairwise result set.

## Judge recovery

Each selected Judge position and each request in its analytical/formatting/language flow has its own fingerprint and journal. Two Judges using the same model route remain independent. One frozen score cannot mark both positions complete or hide exhaustion of the second Judge.

A recognized transient transport failure may use one saved retry for that request. The grant is saved before dispatch and survives restart. It does not reset analytical output limits, buy the first completed score again or allow repeated retries after exhaustion. An unknown historical outcome may already have been processed remotely; a permitted retry can incur another charge.

Once a response arrives, receipt persistence is separate from transport. If local storage fails, the existing judging action may finish from a matching saved receipt or the stable repository's RAM buffer, even when the transport retry is exhausted. No new API request is needed for that local completion. Closing the application can lose a RAM-only response.

The same availability decision is used by the engine and interface. Permanent failures, exhausted requests with no recoverable response, conflicting fingerprints/bodies and exhausted validation remain blocked. Validation blocks are scoped to the Judge position; old markers without an index are handled conservatively. Ordinary validators still parse and freeze the score; recovery never invents a score or exposes the Blinding Key. No new recovery button or timer is introduced.
