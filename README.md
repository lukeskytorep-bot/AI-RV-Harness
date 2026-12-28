# AI RV Harness

AI RV Harness is a local-first desktop application for AI conversations, blind Remote Viewing sessions, Training and controlled Research. It uses Tauri 2, React/TypeScript, Rust and SQLite. Records are stored locally; selected AI providers receive the request content needed for their work.

[Download installers](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases) · [User documentation](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki) · [Project website](https://lukeskytorep-bot.github.io/AI-RV-Harness/)

## Development branch `ai-rv-2`

This branch is for ongoing development based on [0.7.15](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases/tag/app-v0.7.15). Changes here may differ from the published installers. Start with the [Developer Guide](docs/development/README.md) and [architecture overview](docs/architecture/README.md). Publish desktop releases only from `main`.

## Source and downloads

This source tree uses application version **0.7.15** and SQLite schema **058**. The internal v0.7.13 data epoch identifies compatible data. It does not determine the installer version.

Check [GitHub Releases](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases) for published installers and available platforms. A source update on `main` can precede publication. Historical release records are in [docs/releases](docs/releases/).

> [!IMPORTANT]
> **Upgrading from the public 0.7.14 release? Back up your database before installing.** Version 0.7.15 cannot open that database. Close the app to keep using [0.7.14](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases/tag/app-v0.7.14), or confirm **Back up and start fresh**. The old database stays under a separate name on the same device. Profiles, settings, conversations, sessions and learning history do not transfer. Recreate profiles, configure providers and enter API keys again.

See the [upgrade and first-launch guide](docs/wiki/Quick-Start-and-Installation.md) and [release notes](docs/releases/v0.7.15/RELEASE_NOTES.md).

Schema 055 removes experimental Dreaming V2 runs and their hypothesis catalogues. Standard Dreaming history, Field Guide and Viewer Notes versions, and Training records are retained. [Dreaming](docs/DREAMING.md) reviews eligible sessions after Reveal and uses the full Field Perception Lexicon for new reviews.

## What you can do

- Keep ordinary Conversations separate from Manual and Automatic RV Sessions.
- Use Profiles, typed Workspaces, bundled protocols and your own targets. For supported protocols, choose whether models receive the target code in [Sessions and Protocols](docs/wiki/Sessions-and-Protocols.md#target-code-mode).
- Run classic Training with versioned Field Guides and Viewer Notes. If an optional learning update fails after its bounded attempts, previous learning is retained and Training continues; diagnostics remain available in the learning records.
- Use Dreaming in AI Center to review up to 10, 20 or 30 eligible sessions in one language. The Viewer can update its Field Guide, Viewer Notes and a free-form hypothesis notebook. Start with Dry Run to see the selected sources and capacity estimates. [Dreaming guide](docs/DREAMING.md) · [Acceptance procedure](docs/development/DREAMING_ACCEPTANCE.md).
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

Supported adapter families include OpenRouter, OpenAI, Google, Anthropic, Z.AI, DeepSeek, Mistral, Blackbox, Ollama Cloud and Custom OpenAI-compatible endpoints. DeepSeek direct Chat Completions supports model-scoped thinking and SSE for verified Flash/V4 Pro models; see the [DIRECT-5 contract](docs/development/DIRECT_DEEPSEEK.md). Available models, streaming and individual parameters depend on the selected route and its actual capabilities. A Custom endpoint must implement the API contract used by the application.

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
