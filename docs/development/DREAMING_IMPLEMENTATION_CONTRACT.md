# Dreaming implementation contract

> Historical design baseline. For the current workflow see [Dreaming](../DREAMING.md) and [acceptance tests](DREAMING_ACCEPTANCE.md). New runs use the full lexicon, a separate hypotheses notebook and up to 15 dispatches. Schema 058 includes eligible Revealed sessions. Older saved runs retain their original contracts.

DREAM-0 design baseline `7509712982feb9951c96b2cd44477ee3386550ef` (`ai-rv-2`).
This contract implements the design decisions in Dreaming V1.1, revision 3.
DREAM-1 is the persistence foundation. Dreaming is manually started by the
operator from AI Identity and works with completed RV and classic Training
sessions. Training may link to the tab without starting a run.

## Source selection and snapshot

- Resolve the selected Viewer through the existing AI Identity route checks.
  Search RV workspaces belonging to its Profile, including classic Training
  targets linked through `sessionIds` or the active target checkpoint. Treat a
  session as one source regardless of how it was found. Training marks a target
  session `Completed` independently of the series. A checkpoint reference alone
  does not establish completion.
- Require a completed session, a persisted Reveal, and matching frozen Profile,
  workspace, Viewer identity, provider/model route and session language. Read
  identity evidence from the frozen Field Guide and Viewer Notes snapshots when
  present and require agreement between them. The current Profile default or
  identical model display name is insufficient to identify historical runs.
  Where historical identity evidence is insufficient, report the reason and
  exclude the source. Keep Research, Conversation, telepathic sessions, archived
  sessions and unfinished or explicitly ended work outside this selection.
- For classic Training, verify the settled Viewer review when checkpoint
  evidence exists. For an older or standalone RV session, accept the committed
  post-Reveal Viewer event from a completed session. Read nonempty
  `POST_REVEAL_ASSISTANT` events with role `assistant`, in sequence order, from
  `listSessionEvents`. A provider receipt by itself is insufficient. Report
  malformed or unassignable legacy records. If both the typed transcript and
  events are available, reject inconsistencies instead of importing text from
  another role. Monitor, Judge, user instructions, blind transcript and private
  continuation state are outside the evidence boundary.
- Filter before limiting, then sort by `completedAt` descending and session ID
  ascending on ties. Read past incompatible recent rows until 10, 20 or 30
  eligible sessions have been found or the eligible history is exhausted.
  Report the actual count and exclusions. Start requires at least one source.
- Freeze source session/event IDs, exact committed Viewer text and hashes in
  the run. Freeze the memory version IDs, hashes, capacities, route, language,
  capabilities, generation settings and resource contract. Resume reads this
  snapshot. It validates binding and authorization at the dispatch boundary and
  never silently substitutes current history, model or memory. Historical text
  is quoted as evidence. Expose `fullSessionRead: false`.

## Choosing a common Field Guide

Field Guide settings currently use `(aiIdentityId, language)`. Viewer Notes
settings use `(aiIdentityId, viewer_self_notes)`. Workspace is source
provenance. The selected identity already belongs to one Profile.

Profile and Workspace records have no standalone privacy flag. For the V1
choice, treat the operator's actively selected local Profile and its owned
Viewer as the private context. Research, imported evidence and views of other
Profiles cannot write the preference. Use the existing identity checks rather
than interpreting a Profile name or adding a new audience category.

Read both language bundles with `getExistingFieldGuideBundle`. An untouched
`clean-start` blank, or a factory/legacy version that still matches the
recognized factory baseline, is a fallback. An edited, learned, restored
non-factory, or custom linked version supplies a substantive guide. An unchanged
factory copy with different timestamps or activation IDs remains a fallback.
Compare exact content hashes to collapse identical substantive guides.
If both versions are fallbacks, use the existing language-matched active
fallback, then the other existing fallback, then existing initialization at
Start if needed. The tab and Dry Run use read-only lookups.

Before the first manual Dreaming Start, existing resolution stays in effect.
At that Start, resolve a single substantive guide automatically and record its
language key for future reuse across languages. For two distinct substantive
guides, manual Start pauses before snapshot and
dispatch. Show both originals and offer **Use PL guide** or **Use EN guide**.
Save a preference for the identity with the expected active revisions of both
language bundles. Keep the existing document IDs and history and resolve new
sessions, classic Training and Dreaming through the selected language key.
Resolution stays pinned to that key as its active version advances. Continue
to distinguish the session language from the stored guide language. Frozen
sessions, Training checkpoints and Research snapshots keep their exact recorded
versions. Cancellation preserves current state.

## Attempts, capacity and preflight

Reuse `outputRecovery.ts`, operation profiles, the shared request executor
and endpoint routing. Use analytical output ceilings of 32,768 and 49,152
tokens for review. Each memory proposal adds its respective document capacity
to those ceilings. Treat the requested ceilings as a preflight requirement for
Dreaming. A shared helper returning a lower usable cap is insufficient for this
workflow. On OpenRouter verify endpoint-level fit and limit provider routing
accordingly. Where fit cannot be verified, expose the reason to the operator.
Preview target/requested and resolved settings separately. Apply the existing
request timeout policy and report its effective limit in the run.

`executeLearningProposal` on this baseline has two persistent slots, calls
analytical recovery with `maximumAttempts: 1` per slot, and disables retries
inside that slot with `configuredRetries: 0`. It persists recognized final
output for replay, separate from private reasoning. Extract the attempt
persistence port from its current Session-specific implementation. Keep the
Training adapter, event names, attempt accounting and failure behavior.

| First slot outcome | Next action |
| --- | --- |
| Valid UPDATE or NO_CHANGE | Validate and settle with no extra generation. |
| Known capacity rejection | Second and final slot uses the full rejected proposal and existing capacity prompt. Target floor(0.9 × capacity) and show the measured overage. |
| Known invalid JSON or schema | Repair in the same second slot, with no later capacity slot. |
| Output limited, empty final or reasoning-only | Use the second slot with the larger recovery budget and existing recovery rules. |
| Other safely classified provider failure | Follow the shared classification within the same allowance. |
| Dispatch unknown | Reconcile durable evidence or resolve explicitly. A resume never silently resends the unknown attempt. |
| Local preflight, ownership or repository failure | Propagate/record the actual failure without treating it as invalid model output. |

An unsuccessful second slot preserves the prior document. Apply the same
two-slot allowance to each of at most four review turns. A normal READ or
DONE consumes one turn. A rejected READ also consumes its turn. The first
version therefore permits at most 12 Harness generation dispatches per run
(8 review + 2 Field Guide + 2 Viewer Notes); capability discovery is separate.
This is the chosen Dreaming limit, to be enforced durably in DREAM-1 and
tested at the dispatch boundary. Neither restart nor STOP resets it. Replay
of a stored result never consumes a new dispatch.

Bound review outputs and intermediate summaries to 2,048 estimated text tokens
per accepted result including source references and JSON. Start with one
review batch. If the full input cannot fit, use only a preflighted batch plan
covering every source within the same four turns, including synthesis. Reject
an infeasible plan before dispatch and let the operator change the selection
or route. Before the final review turn state that DONE is required. Validate
READ/DONE against bounded, versioned schemas with unique authorized IDs.
Report denied reads and repeated/no-progress turns. Finalization requires
a verified DONE and references to actual supplied evidence.

Use `fieldLexicon.ts` and its canonical language resources. Full mode sends
one copy per effective prompt. Concept mode indexes literal sections from the
existing resources and keys the index by resource, language, version, hash and
parser version. Repeated reads reuse the existing fragment; cumulative unique
text is bounded by the full resource. Record actual read IDs and denial
reasons. Preflight every materialized prompt, including worst-case read
accumulation, batch synthesis and full-candidate repairs for both documents.
Budget for the maximum permitted final output on each path. Check input +
output + the existing context reserve at preflight and immediately before
dispatch. Reject a route with unverified fit for those paths.

## Persistence and settlement

- DREAM-1 introduces versioned run, source, checkpoint, attempt and document
  settlement records. Bind records to the Profile/Viewer and version/hash
  the immutable snapshot. Reserve an attempt with a stable key
  `(run, operation, turn-or-document, slot)` before dispatch under durable
  ownership. Store bounded response evidence and validated final-channel
  payload for replay. Keep provider receipts, a monotonic ownership fence and
  the last committed checkpoint. Reuse workflow ownership and abort handling
  with native write fences. Keep keys, private reasoning and continuation out
  of Dreaming records and exports.
- The SQLite Field Guide repository already inserts version and activation and
  changes the pointer in a transaction. Its current pointer update is
  unconditional and reads its base outside that transaction. Viewer Notes
  already has a stale-base path for Notes. Dreaming needs one guarded
  repository operation per document, including the outcome and checkpoint in
  the same transaction. Use an expected-version comparison inside the commit,
  including an expected missing version. Guard the run fence and durable
  unique settlement key. On mismatch roll back the mutation and settle the
  conflict without touching active memory. Allocate version order inside the
  same write boundary and use explicit Dreaming provenance.
- Browser must enforce the same contract across windows. Use a single
  transactional store for Dreaming settlements **and the affected memory
  pointers and versions**, with existing reads and competing writes observing
  that state. An ordinary localStorage update across independent keys or an
  in-process lock cannot provide this guarantee. Prove commit acknowledgement
  loss, restart and competing Training/restore writers before activation.
- A Field Guide settlement verifies the expected active Field Guide even on
  NO_CHANGE. Resolve Viewer Notes against that exact resulting version and
  their own expected active version. A failed, preserved Field Guide may feed
  Notes only under the explicit preserve-and-continue policy and with the
  exact preserved version recorded. A successful Field Guide remains active
  on Notes failure. STOP prevents any new stage. Resume reads the durable
  settlement before running a provider operation and resumes the pending stage.
  Lost acknowledgement after commit becomes an ordinary read of that result.
- Add a migration after schema 040 and extend backup, restore, purge and export
  with validated Dreaming provenance and owned references. Cover the existing
  Field Guide activation-source constraint and immutable-version triggers.
  Preserve historical Training provenance. Update the migration registry,
  schema gate, whitelisted native operations and data lifecycle tests in
  the same implementation stage.

## Delivery order

1. DREAM-1: records, fenced reservation and atomic settlement in both
   repositories, migration and data lifecycle. Verify conflicts, rollback,
   cross-window races, backup, restore, idempotency and isolation.
2. DREAM-2: read-only selection and Dry Run, PL/EN choice, frozen Start
   contract, navigation and help. Prepare performs no generation.
3. DREAM-3: lexicon modes, bounded review and source coverage.
4. DREAM-4: shared proposal execution and both document commits, including
   NO_CHANGE, partial and conflict.
5. DREAM-5: STOP, Resume, cancellation and history.
6. DREAM-6: measure representative data, both lexicon modes and route fit,
   run CI, native Windows and live-provider acceptance.

The baseline source tests establish existing behavior. The proposed Dreaming
behavior requires tests in its implementation stages.

## DREAM-2 preparation boundary

AI Center → Dreaming offers a read-only Dry Run for the selected Viewer.
Start repeats preflight and compares the resulting snapshot with the preview.
It atomically saves the paused run and its shared Field Guide language.
Preparation may read OpenRouter endpoint metadata. Neither navigation,
help, Dry Run nor Start performs generation.

A missing Guide uses the same initial factory or clean-start content in the
prepared input and retains a null expected version. This keeps preview and
Start free of memory document writes. The frozen capacity participates in
settlement conflict detection. The shared Guide language is scoped to the
Viewer and applies to newly prepared RV prompts. A stored session or
Training checkpoint keeps its captured snapshot and its session language.
SQLite schema 044 stores the shared Guide preference independently of the
source-backed run and cascades it when the Viewer identity is removed.

Preflight retains exact post-Reveal evidence. It estimates the largest
materialized path, including the full lexicon bound in concept mode, bounded
review history, synthesis and a full first-slot candidate in the repair slot.
For OpenRouter it freezes a list of compatible endpoints for each path.
The later dispatch controller must verify current binding, ownership and the
actual assembled request before spending an attempt.

The SQLite backup regression exercises the settled run, both memory versions,
and removal of the source-linked records. Native desktop backup/restore
acceptance is included in the DREAM-6 procedure.

## DREAM-2 audit follow-up

When a newly prepared session uses a shared Field Guide in another language,
its snapshot binds the session and document languages. Training uses the
session language for the evidence and lexicon, instructs the model to write
the replacement in the document language, and keeps version lookup and
commit in that document's namespace. Resume uses that frozen binding.
Same-language packets retain their original format and hash inputs.
Research retains its existing read-only Field Guide selection and locks.

The comparison stays in Dreaming. Both originals are visible together at
desktop width, and stack at narrow widths. Start revalidates the IDs and
content hashes for both versions. After a conflict, Dry Run presents a
fresh comparison whenever the current pair still requires an explicit choice.

## DREAM-3 review

Start creates a run and executes the review on that run. Dry Run and opening
the tab perform zero generation dispatches. Review progress is derived from
durable receipts. A receipt awaiting validation is validated after reloading.
An uncertain dispatch stops the review until the operator can resolve it.
The active review view provides STOP and can continue a known resumable state.
Full run history and the uncertainty resolution UI belong to DREAM-5.

The review protocol is versioned. READ returns exact fragments of the frozen
PL or EN lexicon, indexed by its ID, language, version and hash. One READ turn
can request eight distinct IDs and return up to 4096 estimated tokens of new
fragment text. The next request includes explicit outcomes and the cumulative
distinct fragments. The full mode includes the exact lexicon once per request.
The controller requires DONE on the final available turn, validates the
required session IDs against the active batch, and reserves a synthesis turn
when there are multiple batches. An accepted DONE is required before either
memory stage runs.

Source history compares the current event ID and content hash with the most
recent prior run containing evidence of a finished provider response for the batch
that supplied that event. This includes confirmed output-limit failures. The
ledger preserves reported usage and request IDs on such failures, leaving
unreported token counts absent. Preparation alone supplies no review evidence. Repeated and
changed sources stay in the selected scope and are shown in Dry Run and the
review payload. Before each dispatch, the controller revalidates the frozen
Viewer binding and quoted payload capacity. OpenRouter uses fresh discovery and
restricts selection to endpoints in the frozen, verified allowlist. The shared
executor runs at most one physical generation per durable slot, with explicit
output allowances of 32768 and 49152. A lost lease blocks future dispatches.

Field Guide runs first and Viewer Notes receives the exact version settled by
that run, including the verified frozen version for NO_CHANGE. Each proposal
must use the accepted review's source IDs. The stages share Training's
document validators, output allowance, and capacity repair instructions. Each
has two durable slots. A completed response is recorded before validation and
atomic settlement, so Resume can finish local work without another generation.
Exhausted failures preserve the previous document. A preserved document and a
successfully settled document yield a partial run. A conflict with newer
memory stops further writes. Unknown dispatch outcomes stop automatic retries.

For new preparations, the SHA-256 of each active language guide is verified.
The selected and unselected guide IDs and hashes are frozen. Exact texts used
for this check are also compared atomically with the database records at
creation. The unselected full text is transient and is absent from the Dreaming
snapshot. Existing preparations retain their historical insertion contract.

## DREAM-5 run history and recovery

AI Center → Dreaming lists runs for the selected Viewer and Profile. Opening
history or exporting a run reads only saved records. A live lease blocks
actions from another window. STOP releases local execution and the UI reloads
the saved state. Cancel is available for unfinished and blocked runs and
retains receipts, outcomes, and any document already committed.

An unknown first dispatch can use the second slot after the operator records
a reason and explicitly approves the risk of another billable request. That
action saves the decision and does not make a provider request. Resume starts
the authorized slot. If the second dispatch is uncertain, the run can still
be inspected, exported or cancelled. No additional slot is created.

If the active memory differs before reservation, the run stores the affected
stage, timestamp, and the expected and observed versions or capacities.
The checkpoint uses the run's existing lease and revision. It is not a
provider receipt and does not reserve a slot. The history blocks Resume for
this conflict. A request accepted before a concurrent memory change still
uses the existing atomic settlement checks. A previously settled Field Guide
remains committed in either case. A fresh Dry Run prepares an independent
run. The conflicted run retains its original snapshot and ledger. This is the
accepted V1 conflict policy for DREAM5-01.

The standalone JSON export includes the source packet, frozen memory and
resource contract, lexicon reads, review result, attempt evidence and
document outcomes. The original snapshot hash identifies the stored
snapshot. Connection IDs, endpoint, credential fingerprint and ownership
token are omitted from the export projection. Unreported usage is absent.

## DREAM-6 acceptance

The [acceptance procedure](DREAMING_ACCEPTANCE.md) covers Windows, native
backup and restore, cross-window execution and the six live-provider cases.
The automated matrix exercises all six cases against a controlled transport.
It records estimated input size and observed dispatches. Native timing,
billed cost and the quality of model-written memory are measured during
desktop acceptance.
