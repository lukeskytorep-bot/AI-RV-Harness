# Dreaming acceptance

## Automated regression

```sh
DREAMING_ACCEPTANCE_TRACE=1 npm test -- src/dreaming/prepare.test.ts --reporter=verbose --disableConsoleIntercept
npm test -- src/dreaming/review.test.ts src/storage/dreamingRunLedger.test.ts src/features/aiCenter/DreamingPanel.dom.test.tsx src/research/fieldGuideResearch.test.ts src/research/engine.test.ts
```

The matrix generates synthetic historical reviews, exercises saved memory on
the Browser repository and traces the actual payloads passed to an injected
transport. The SQLite suite exercises the application migrations and
transactional persistence using a file-backed Node SQLite database.

## Windows and a real provider

Use an isolated test Profile or a restored test database, with one Viewer, one
language, and at least 30 eligible sessions with saved post-Reveal Viewer reviews.
Keep the same provider route and starting memory across comparable runs. For
each case use a fresh copy of the same starting data so Field Guide/Viewer Notes
updates and evidence already reviewed in earlier runs do not affect results.
Record the build commit, model, route, language, initial version IDs,
session IDs, and whether the provider reports costs and token usage.

| Sessions | Lexicon | Run ID | Dispatches | Input/output tokens | Billed cost | Elapsed | Evidence review |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 10 | Full | | | | | | |
| 10 | Concepts | | | | | | |
| 20 | Full | | | | | | |
| 20 | Concepts | | | | | | |
| 30 | Full | | | | | | |
| 30 | Concepts | | | | | | |

For each case, compare Dry Run and the exported Dreaming JSON. Record the
effective source count, batches, lexicon reads, both document statuses and
version IDs. Include retries and unsuccessful dispatches in the cost record.
If usage or cost is absent, mark it as unreported. Record elapsed time from
Start through the terminal state. A separate interrupted run can record
operator pause time separately. When three batches and synthesis use all
four review turns, no concept read should displace a required batch.

Compare the resulting documents with the source reviews. Record which
changes are supported, which useful exceptions survived, which conclusions
are explicitly tentative, and which claims lack support. Keep the
reference reviews and version IDs with the evaluation.

## Recovery and persistence

| Action | Expected evidence |
| --- | --- |
| Open Dreaming and run Dry Run | No generation before Start. |
| STOP during review or during a repair | No extra attempt while stopped. On reopen, a stored response replays without a duplicate call. An uncertain dispatch follows the explicit approval flow and the existing slot limit. |
| STOP after Field Guide settles, before Viewer Notes | On reopen Resume runs only the pending stage, using the same settled Guide. |
| Open the same saved run from two Windows instances or windows sharing the test database | A single valid owner and one settlement per document. |
| Change active memory before the next dispatch | Conflict survives reopening and appears in export. Previously settled memory and used attempts remain in the journal. A new Dry Run prepares a new run. |
| Back up the test DB after completion and restore into a separate test environment | Matching run ID, source/snapshot hashes, attempt keys, outcomes and active memory versions. Export before and after and compare the durable fields. |
| Create a new Viewer session with Notes enabled, then reopen a previously locked Research study | The new session uses the updated documents. The saved Research inputs retain their original versions and hashes. |

Save the JSON exports, run IDs and screenshots of the build/version and
history views with the acceptance record. Keep the provider dashboard or
logs used for time and billing with the same run IDs.

## V2.1 comparison and acceptance

Run the PL/EN test matrix with near-capacity memory and a near-capacity catalogue.

```sh
DREAMING_ACCEPTANCE_TRACE=1 npm test -- src/dreaming/prepare.test.ts -t 'near-limit catalogue' --disableConsoleIntercept
npm test -- src/features/aiCenter/DreamingV2Results.dom.test.tsx src/storage/dreamingRunLedger.test.ts
```

The V2 matrix uses synthetic text with representative review length. Each row
reports the rendered path, estimated input, planned output and serialized
request size for its slot, including the second-slot reserve. Use Dry Run with
the actual histories and model route before sending any live request. Compare
estimated usage to provider receipts for each attempt, including failed
attempts. Preserve unreported values as unknown in the run log.

For a controlled V1/V2 comparison, restore the same starting database for each
variant. Use the same language, Viewer, model route, settings, initial memory
and source sessions. Run matched PL and EN experiments separately. Start with
one matched pair of 10 sessions and agree on a spend limit using the route's
pricing, output allowances and any existing provider-side controls. Expand to
20 and 30 sessions and both lexicon modes after inspecting the first exports.
Keep each run's exact source IDs, initial and resulting version IDs, attempt
usage, time and model information with the export.

Evaluate both the resulting documents and the V2 hypothesis history. Trace
promoted claims to supporting reviews, check that contradicting and ambiguous
evidence remains visible and verify that repeated use of one session is counted
once as an independent source. Include a later run with deliberately
contradictory evidence to check reconsideration. Assess outcomes on separate RV
sessions with a fixed, blinded evaluation procedure. A successful Dreaming
dispatch or a longer memory document alone does not demonstrate improved RV
performance.

On Windows, start with a disposable copy of a 050 database. Open it in the new
desktop build, verify migration to 051 and check the existing profile, language,
history, document versions and provenance. Verify an export plus backup and
restore, then exercise controlled deletion on a separate copy. In two desktop
windows, verify that a second window cannot use the active lease, that ownership
can be recovered after expiry and that the previous writer cannot publish.
Check STOP before dispatch, after dispatch with an unknown outcome, after a saved
response and between document settlements. Reopen the app after each case and
check the dispatch count, the saved state and the version references. For an
unknown dispatch, check that the confirmation allows at most one available
additional attempt and that the reason is retained in history.
