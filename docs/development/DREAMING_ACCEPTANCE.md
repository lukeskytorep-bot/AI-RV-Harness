# Dreaming acceptance

## Source eligibility

Compare a Revealed session with a Completed session that has a valid completion time. Both must have matching Viewer, language, route, Reveal and review evidence. Repeat with a missing review and a mismatched transcript. Verify the exclusion reasons. For a Custom retry flagged for dispatch-time checking, compare the forecast with the request containing the actual first reply.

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
| 20 | Full | | | | | | |
| 30 | Full | | | | | | |

For each case, compare Dry Run and the exported Dreaming JSON. Record the
effective source count, batches, notebook decision, both document statuses and
version IDs. Include retries and unsuccessful dispatches in the cost record.
If usage or cost is absent, mark it as unreported. Record elapsed time from
Start through the terminal state. A separate interrupted run can record
operator pause time separately. When three batches and synthesis use all
four review turns, the optional notebook correction remains available after synthesis.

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

## Notebook acceptance on schema 058

Run the full Vitest suite plus the native tests and Clippy. Check the following in a disposable desktop profile.

1. In Viewer Learning open Hypotheses for two Viewers. Change language, switch rapidly, reopen the app and check ownership. A blank Field Guide must not prevent a review.
2. With a 512-token notebook, compare proposals estimated at 512 and 513. Repeat with 1024 and 1025. Only the larger member of each pair triggers a correction. The model sees goals of 350 and 800 respectively. Compare actual provider messages with the isolated correction. Check both document retry messages for accidental inclusion of the notebook.
3. Exercise omitted, empty, whitespace-only and invalid values. A malformed correction must retain the saved notebook and permit both document stages. An uncertain correction requires acknowledgement and must never be resent.
4. Save around 780 tokens, then reduce capacity from 1024 to 512. Check the warning, exact text and timestamp after restart. A competing old run must preserve the newer state. Export both runs and compare their historical documents.
5. On separate backup copies test upgrade from 054, 055, 056 and 057 to 058, restore, source deletion and Viewer deletion. Check standard memory and Training before and after. Never downgrade a migrated database in place.
6. In a narrow desktop window inspect the three tabs, long unbroken text, keyboard navigation and warning labels in both languages. Record the platform and actual viewport.

Use controlled replies to exercise all fifteen dispatches. Four review turns with two slots each, one isolated correction and six memory attempts exhaust the budget. Historical runs without a notebook retain their original contract. A successful run demonstrates workflow completion only. Evaluate the usefulness of the resulting guidance separately.
