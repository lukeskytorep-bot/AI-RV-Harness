# Data Lifecycle, Backup, Restore and Exports

[AI RV Harness 0.7.15](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases/tag/app-v0.7.15) was released on 24 December 2026 for Windows x64 and Linux amd64. It uses SQLite schema **058**.

> [!IMPORTANT]
> **Upgrading from the public 0.7.14 release? Back up your database before installing.** Version 0.7.15 cannot open that database. Close the app to keep using [0.7.14](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases/tag/app-v0.7.14), or confirm **Back up and start fresh**. The old database stays under a separate name on the same device. Profiles, settings, conversations, sessions and learning history do not transfer. Recreate profiles, configure providers and enter API keys again.

## What happens to the old database?

The public 0.7.14 build used schema 027. Its migration 024 stored Field Guide settings by identity and language. The new schema uses identity alone. The app checks migration history and structure, so a version number alone cannot determine compatibility.

Before confirming, **Open database folder** shows where your files live. After confirmation the new database uses `rv_harness.db`. The previous file is preserved as `ai-rv-harness.legacy-v0.7.14.<timestamp>.sqlite` with a suffix if needed. Keep any matching WAL and SHM files together with it. Make an independent backup on another device. Do not overwrite the active database or edit migration records. Closing the prompt leaves the old database in place and does not reinstall the earlier application.

If the database is unrecognized, stop and retain a copy for diagnosis. Earlier development builds can have a different migration history. Schema 055 retires experimental Dreaming V2 runs and catalogues. See [Dreaming](Dreaming.md).

## Lifecycle

Supported records use **Active → Archived → Restore or Delete permanently**. Permanent deletion requires preview/explicit controlled purge. Sealed/frozen guards remain active outside that transaction. End is not Archive: ending execution retains the run, checkpoint and history while refusing later execution.

## Backup and restore

Use Settings tools and a personal backup before upgrades. Native validation checks integrity/schema; restore creates a safety backup. Native code manages database lifecycle and sidecars. Backup includes owned persisted continuation/metadata. Review the result on test copies before changing your only real database.

## Exports

Ordinary exports favor readable Markdown; Research retains reproducibility details. Provider continuation payloads, secrets and private reasoning are not ordinary transcript content.

Training export includes accepted sessions and an active interrupted checkpoint/Session, even before the first target completes. summary.md links to checkpoint transcript and learning settlements; JSON details retain exact audit/version/hash/provenance. failed_preserved and NO_CHANGE remain distinct. Unfinished work does not increase completed counts/means. Bounded final-channel learning candidates may be included for offline analysis, without private reasoning.

Telepathic history/export applies role-safe transcript projection and copies only authorized attachments. Opening or exporting history does not call a model. Exports can contain private prompts, targets and Reveals: review them before sharing.
