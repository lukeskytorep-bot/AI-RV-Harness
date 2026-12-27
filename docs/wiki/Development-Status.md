# Current development status

[AI RV Harness 0.7.15](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases/tag/app-v0.7.15) was released on 24 December 2026 for Windows x64 and Linux amd64. It uses SQLite schema **058**. Migration 039 introduced Clean start and kept existing Profiles on Standard. See [Viewer Learning](AI-Center-and-Viewer-Learning.md) and [Dreaming](../DREAMING.md).

The source includes separate Conversations/RV Sessions, typed Workspaces, 94 factory targets/eight categories, fixed-lead telepathic exchange/Training, durable Stop/Resume/End, frozen Research, paged telepathic history, native classic workflow heartbeat and Training Continuity T1–T5.

Classic Training can complete with failed optional memory updates: previous memory/absence stays intact, the real failure remains in expandable details and export, and each memory kind has a durable maximum of two dispatched requests per session/packet. Essential stages and genuine execution failures retain their own stricter rules.

Training now shows neutral module context, the saved run Profile/model and an exportable active interrupted checkpoint. It cannot silently use a newly selected Profile/model when resuming an existing run.

[Source commit 06c80315](https://github.com/lukeskytorep-bot/AI-RV-Harness/commit/06c80315adb5aaf2b11695de31bf943b27f03044) is shared by the release tag and the main branch checked on 27 December. [CI](https://github.com/lukeskytorep-bot/AI-RV-Harness/actions/runs/51579463303), [Windows](https://github.com/lukeskytorep-bot/AI-RV-Harness/actions/runs/51581859784) and [Linux](https://github.com/lukeskytorep-bot/AI-RV-Harness/actions/runs/51588567064) completed successfully. These checks do not certify every model or hardware configuration.

The historical [public v0.7.13 status](Development-Status-v0.7.13.md) retains its original schema-27 release scope. Legacy database classification remains mandatory.


## Target Code Mode acceptance

[Target Code Mode](Sessions-and-Protocols.md#target-code-mode) is implemented. CODE-7 WIRE 1 added tests at the frontend invocation boundary and separate Rust request serialization tests against a loopback HTTP server. The independent audit accepted the test patch. End-to-end acceptance still requires current CI, repeatable DOM STOP/Resume, native Windows IPC and credential storage, and a live provider run. The cause of the earlier isolated DOM assertion failure remains unconfirmed.

## OpenRouter additional sampling parameters

The application includes optional Viewer-only OpenRouter controls for `top_p`, `top_k`, and `seed`. The section is disabled by default, Auto means the field is omitted from the provider request, and existing temperature remains an independent setting. Manual values are frozen into Session/Research generation settings and survive Resume; later profile edits do not rewrite a running or locked experiment.

Manual sampling uses fail-closed endpoint capability qualification, including small requests that would otherwise skip capacity discovery. A request is dispatched only when sampling support is confirmed and existing capacity/routing constraints still fit. OpenRouter `provider.require_parameters` is used as an additional wire safeguard, not as a replacement for local endpoint qualification. Optional classic-Training learning continues to follow Training Continuity T5.

See [OpenRouter Sampling Parameters](../architecture/OPENROUTER_SAMPLING_PARAMETERS_v0.7.14_EN.md) for the contract, caveats and runtime acceptance checklist.
