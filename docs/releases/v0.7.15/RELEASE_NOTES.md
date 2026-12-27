# AI RV Harness v0.7.15

[Published release](https://github.com/lukeskytorep-bot/AI-RV-Harness/releases/tag/app-v0.7.15) · 24 December 2026 · [Source](https://github.com/lukeskytorep-bot/AI-RV-Harness/tree/app-v0.7.15)

AI RV Harness v0.7.15 is available for **Windows x64** and **Linux amd64**. This release adds Dreaming, expands telepathic sessions, and gives you more control over how your AI Viewer learns from previous sessions.

## Upgrading from v0.7.14

> [!IMPORTANT]
> **Back up your database before upgrading.** The Field Guide storage format has changed. Version 0.7.15 cannot open the database created by the public v0.7.14 release.

If the app detects a v0.7.14 database, you have two options:

- **Close AI RV Harness** to leave your database in place. Open or reinstall v0.7.14 to continue using your existing profiles and history.
- **Back up and start fresh** to use v0.7.15. After confirmation, the app keeps the previous database under a separate name in the same folder and creates an empty one. You’ll need to recreate your profiles, configure providers, and enter your API keys again. Your previous conversations, sessions, and AI memories remain in the backup and are not imported into the new database.

## What’s new

- **Dreaming in AI Center.** Let your Viewer review up to 30 eligible sessions after Reveal, update its Field Guide and Viewer Notes, and keep tentative ideas in a separate Hypotheses notebook for future reviews.
- **Telepathic sessions.** Run multiple rounds with a fixed lead, follow each stage from transmission to reflection, and resume interrupted sessions from saved progress. Participants can start with an empty Field Guide and Viewer Notes.
- **Automatic RV sessions.** A green dot in the target picker marks targets already used by the current profile. You can still select them again.
- **Research.** Target Code Mode and saved research conditions give you more control over what the Viewer receives and how you compare runs.
- **Self-hosted models.** Custom OpenAI-compatible connections support optional activity, phase, and automatic run signals for compatible gateways. These signals are off by default.
- **First-launch guide.** A note from the project coordinator links to two experimental Gemma 4 31B models and a guide to LoRA-based memory. Self-hosting is optional.

## Choose a download

| Platform | File |
| --- | --- |
| Windows x64 · Setup installer | `AI.RV.Harness_0.7.15_x64-setup.exe` |
| Windows x64 · MSI installer | `AI.RV.Harness_0.7.15_x64_en-US.msi` |
| Linux amd64 · AppImage | `AI.RV.Harness_0.7.15_amd64.AppImage` |
| Linux amd64 · Debian package | `AI.RV.Harness_0.7.15_amd64.deb` |

## Verify your download

Before installation, use the GitHub CLI to verify the downloaded file. Replace `PATH_TO_ASSET` with its local path.

```sh
gh attestation verify "PATH_TO_ASSET" --repo lukeskytorep-bot/AI-RV-Harness
```

[Windows build attestation](https://github.com/lukeskytorep-bot/AI-RV-Harness/attestations/86347303) · [Linux build attestation](https://github.com/lukeskytorep-bot/AI-RV-Harness/attestations/86359496)

<details>
<summary>SHA-256 checksums</summary>

```text
ebea40cf6ffb3b94fb2cb5be1cb1cedfd61411231b49c7c47973d2f9ee9e955e  AI.RV.Harness_0.7.15_x64-setup.exe
dd0d1f22ccde6d326db8352254d042715ffab7a422592ac9082d2307c626be2b  AI.RV.Harness_0.7.15_x64_en-US.msi
1504e4fb6005fe039c2ae2d18b0845ffdef36f335b042a435c41a9a60ccbda73  AI.RV.Harness_0.7.15_amd64.AppImage
579de06255a38c61c7ad2b76e3af9c086fad9f465fa253cc98dfa3de99085978  AI.RV.Harness_0.7.15_amd64.deb
```

</details>

[User guide](https://github.com/lukeskytorep-bot/AI-RV-Harness/wiki) · [Project website](https://lukeskytorep-bot.github.io/AI-RV-Harness/) · [Changes since v0.7.14](https://github.com/lukeskytorep-bot/AI-RV-Harness/compare/app-v0.7.14...app-v0.7.15)
