# Quick Start and Installation

[AI RV Harness 0.7.15](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases/tag/app-v0.7.15) was released on 24 December 2026 for Windows x64 and Linux amd64. It uses SQLite schema **058**.

Choose one Windows installer (EXE or MSI) or one Linux package (AppImage or DEB) from the release assets. On Linux, grant the AppImage execute permission or use the package manager for the DEB.

> [!IMPORTANT]
> **Upgrading from the public 0.7.14 release? Back up your database before installing.** Version 0.7.15 cannot open that database. Close the app to keep using [0.7.14](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases/tag/app-v0.7.14), or confirm **Back up and start fresh**. The old database stays under a separate name on the same device. Profiles, settings, conversations, sessions and learning history do not transfer. Recreate profiles, configure providers and enter API keys again.

## Verify the download

Compare the downloaded file with the [release checksums](../releases/v0.7.15/RELEASE_NOTES.md). With GitHub CLI installed, replace `PATH_TO_ASSET` with the local filename and run the following command.

```bash
gh attestation verify "PATH_TO_ASSET" --repo lukeskytorep-bot/AI-RV-Harness
```

Provenance is not Authenticode signing or a guarantee of correctness. Actions test artifacts do not automatically become public releases.

## First launch

The English coordinator welcome screen links to two optional Gemma 4 31B models and a LoRA memory guide. Choose **Continue to AI RV Harness**. Acknowledgement is local to the app’s WebView storage, so clearing that storage may bring the message back. You can use a hosted provider without installing a model.

To set up a new profile, create and test a provider connection, load models, explicitly select a default Viewer and create a Profile. Each new Profile receives a Conversation Workspace and an RV Workspace. Human IS-BE is an optional display name, not another provider credential. Choose **Standard** or **Clean start** at the top of the setup form. Clean start begins with Core Identity and the selected RV protocol, with the Field Guide and Viewer Notes empty and built-in Base Vocabulary disabled.

Choose Conversations for ordinary chat; RV Sessions for Manual/Automatic RV; classic Training for learning; AI–AI Training for separate read-only-learning telepathy; Research for frozen studies. New installations default to English and the Blue theme in the reviewed source; saved settings remain.

For details of the preserved database and recovery options, see [Data lifecycle and backups](Data-Lifecycle-Backup-Restore-and-Exports.md).

Records are local, but a selected AI provider receives permitted request content. Review its privacy/retention terms. For source builds use the English [Developer Guide](../development/README.md).
