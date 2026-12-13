# AI RV Harness

AI RV Harness is a local-first desktop application for AI conversations, blind Remote Viewing sessions, Training and controlled Research. It uses Tauri 2, React/TypeScript, Rust and SQLite. Records are stored locally; selected AI providers receive the request content needed for their work.

[Download installers](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases) · [User documentation](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki) · [Project website](https://lukeskytorep-bot.github.io/AI-RV-Harness/)

## Development branch: ai-rv-2

This is the working source branch, using application version **0.7.15** and SQLite schema **053**. It includes Target Code Mode for supported workflows and frozen Research conditions. Native CI, desktop acceptance and publication are separate checks; this README does not certify a release. The retained v0.7.13 internal data epoch is a compatibility identifier.

FIX5 for Dreaming V2 safely combines multiple observations of the same event within one hypothesis after validating every citation. It preserves conflicting stances for a bounded repair, keeps repeated sessions from counting as independent sources, and leaves historical frozen runs on their original normalization path.

Use the Wiki links for user guides. Wiki publication is independent of this branch and may lag newer source changes. When merging into `main`, retain the public-facing README supplied for `main`; do not replace it with this branch-status introduction or with the `docs/README.md` documentation index.


## What you can do

- Keep ordinary Conversations separate from Manual and Automatic RV Sessions.
- Use Profiles, typed Workspaces, bundled protocols and your own targets. For supported protocols, choose whether models receive the target code in [Sessions and Protocols](docs/wiki/Sessions-and-Protocols.md#target-code-mode).
- Run classic Training with versioned Field Guides and Viewer Notes. If an optional learning update fails after its bounded attempts, previous learning is retained and Training continues; diagnostics remain available in the learning records.
- Use Dreaming in AI Center to review up to 10, 20, or 30 eligible sessions for a Viewer in one language, using the full field lexicon or selected sections. V1 can update the Field Guide and Viewer Notes from saved post-Reveal Viewer reviews. V2 also keeps a scoped catalogue of hypotheses, revisits them against evidence and can consolidate supported findings into those documents. Both variants provide a Dry Run and allow saved runs to be reopened and exported as JSON. See the [acceptance and comparison procedure](docs/development/DREAMING_ACCEPTANCE.md).
- Use Telepathic exchange in Conversations for Human + AI or AI ↔ AI with a fixed lead, round progress and shared history layout.
- Design frozen Research studies, including sampling comparisons, with blind session assignments and optional independent AI Judges.
- Inspect and export partial Research judgments, complete missing judgments, or create a separate evaluation panel without rerunning the Viewer sessions or overwriting the original study results.
- Review token, cost and timing information, archive records, export data and manage backups.

The application records model outputs and evaluations; it does not establish their accuracy or the scientific validity of Remote Viewing.

## User guides

| Topic | Documentation |
| --- | --- |
| Install and create your first Profile | [Quick Start and Installation](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Quick-Start-and-Installation) |
| Conversations, RV and AI–AI sessions | [Sessions and Protocols](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Sessions-and-Protocols) |
| Targets and classic Training | [Targets and Training](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Targets-and-Training) |
| Field Guides, Viewer Notes and identities | [AI Center and Viewer Learning](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/AI-Center-and-Viewer-Learning) |
| Research and evaluation | [Research and AI Judge](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Research-and-AI-Judge) |
| Providers, reasoning and sampling | [Providers, Models and AI Monitor](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Providers-Models-and-AI-Monitor) |
| Archive, backup, restore and export | [Data Lifecycle, Backup, Restore and Exports](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Data-Lifecycle-Backup-Restore-and-Exports) |
| Problems and recovery | [Troubleshooting](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Troubleshooting) |

Supported adapter families include OpenRouter, OpenAI, Google, Anthropic, Z.AI, DeepSeek, Mistral, Blackbox and Custom OpenAI-compatible endpoints. DeepSeek direct Chat Completions supports model-scoped thinking and SSE for verified Flash/V4 Pro models; see the [DIRECT-5 contract](docs/development/DIRECT_DEEPSEEK.md). Available models, streaming and individual parameters depend on the selected route and its actual capabilities. A Custom endpoint must implement the API contract used by the application.

## Development

Start with [Development Architecture and Contributing](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Development-Architecture-and-Contributing), [Engineering Decisions and Integrity Safeguards](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Engineering-Design-and-Integrity-Safeguards), and [Source and Release Status](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Development-Status). The repository also keeps its contributor documentation in [docs/development/README.md](docs/development/README.md), and its documentation index in [docs/README.md](docs/README.md).

Install the Node.js version used by the repository CI, npm, and the platform prerequisites for Tauri 2. Desktop development also requires Rust and the platform build tools. From the repository root:

```bash
npm ci
npm run typecheck
npm test
npm run build
npm run tauri dev
```

The browser preview uses a development-only repository; the desktop application uses SQLite and the operating-system credential store. Frontend checks do not replace native Rust tests or Windows/Linux runtime acceptance. Follow the repository's CI and release checks before publication.

## Privacy and evidence  

API keys are stored through the native operating-system credential store. Local records and exports can contain sensitive session content; review them before sharing. Research freezes its design and learning snapshots before execution, keeps target disclosure outside blind Viewer evidence, and separates later evaluation panels from original experimental results.

Read [Privacy, Security and Evidence Integrity](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki/Privacy-Security-and-Evidence-Integrity). Report security issues according to [SECURITY.md](SECURITY.md).

## Credits and licences  

AI RV Harness is a human-directed project developed with Human and AI collaborators. See [CREDITS.md](CREDITS.md) and [CITATION.cff](CITATION.cff).

Source code is licensed under [MIT](LICENSE). Eligible documentation, protocols, prompts, training content and other non-code assets are licensed under [CC BY 4.0](CONTENT_LICENSE_CC_BY_4.0.md), unless a resource states otherwise. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md).
