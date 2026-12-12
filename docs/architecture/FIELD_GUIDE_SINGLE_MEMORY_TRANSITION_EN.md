# Field Guide Single Memory: transition bridge (FG-3B, review-only)

**Status: development candidate. NOT A PRODUCTION MIGRATION.**

The established 052 application still uses language-specific Field Guide storage. The new single-memory contract from the independently audited FG-3A candidate is staged alongside it. This bridge does not change the active UI or session behavior and deliberately does not activate schema 053.

## What this candidate adds

- `AppRepository.singleFieldGuide?: SingleFieldGuideRepository` exposes the explicit language-neutral contract without repurposing the existing PL/EN methods.
- Browser and SQLite repository implementations expose new adapters as accessors. Their methods operate on the new format only. They are **not** called from 052 workflows.
- The Browser legacy Field Guide repository fails closed whenever a format marker is present, including format `2`. This prevents a stale old writer from altering migrated Field Guide records.
- The accepted FG-3A source files are staged with their original data validation, stable migration selector, one-memory repositories, historical ID lookup, initialization helper and baseline guards. Existing Viewer Notes code is unmodified.
- `scripts/verify-field-guide-transition-guard.cjs` exercises the old browser path before migration and confirms eight old API operations refuse format 2 without altering stored data.
- The 052 `SqliteFieldGuideRepository` now verifies the durable table shape on every public legacy read/write entry point. It refuses the 053 or mixed schema, even when a repository object was created before cutover. Native named writes additionally enforce schema affinity inside their own transaction.
- `prepareSingleFieldGuideForViewer` reconciles only a documented first-initialization stale-base conflict by re-reading and cryptographically verifying the already published winner. Two simultaneous first sessions in different locales therefore do not create two memories. Quota errors, lock failures, missing winners and foreign-owner snapshots still fail closed.
- `scripts/verify-field-guide-sqlite-legacy-fence.cjs` and `scripts/verify-field-guide-first-session-race.cjs` cover these boundaries without a user database or live provider.

## Activation contract

These adapters cannot safely be used as the production Field Guide yet. Activation requires all of the following **in one coordinated release**:

1. Confirm the current repository HEAD and successful installation of 052. Preserve exact historical schemas.
2. Implement the native 053 migration coordinator with an exclusive transaction, verified historical SHA-256, full Dreaming dependent-object recreation, migration ledger checksum/registration, pre-migration backup, rollback and single startup owner. Do not mark 053 applied with a placeholder static migration.
3. Integrate the Browser format-2 migration under a cross-tab lock, after disabling all old language-specific writers; atomically publish the new envelope.
4. Replace all old `FieldGuideRepository` callers across AI Center, RV, Conversation, Training, Telepathy, Research and Dreaming V1/V2 with the single-memory interface. Distinguish session language from document identity.
5. Migrate Dreaming V1/V2 to a single frozen guide, remove selection and pins from **new** workflows, preserve historical proof and resume guards. Ensure FG and Viewer Notes checkpoint ordering remains exactly as before.
6. Run the full 34-scenario acceptance matrix, complete frontend tests, Cargo/SQLx/Tauri, Windows migration/Resume tests and an independent audit before a production `CHANGED_FILES.zip` is issued.

The old Browser API guard is intentionally strict. It will refuse calls after a manual format-2 migration rather than silently recreate PL/EN documents. That refusal is a safety mechanism, **not** a substitute for switching every caller.

## Test evidence and limitations

`NODE_PATH=$(npm root -g) node scripts/verify-field-guide-transition-guard.cjs` passed in the isolated audit environment (8/8 failures as intended, with stable storage state). TypeScript syntax transpilation passed for 724 application `.ts` files. Targeted type checking could not be completed because the historical archive has no npm dependencies installed (`npm ci --offline` failed on uncached `zwitch`), which leaves missing Tauri and Vite types. Rust was not compiled. Full integration and a production release have **not** been validated.

## Follow-on FG-3B guard and first-session race review

The transition fence and first-session race reconciliation were tested in an isolated candidate after the independently accepted FG-3A P2-01A fix. These updates do **not** register migration 053, switch all production call sites, or enable Dreaming settlement on format 2. They are a review-only delta requiring the upstream FG-3A P2-01A native route guard. The SQLite schema fence is a read/write convenience gate; the authoritative native operation gate remains in its transaction. The first-session test uses a deterministic repository stand-in rather than a live Tauri run store. Full native/CI/Windows evidence remains mandatory before installation.
