# Keyno

**100% local, offline voice dictation and utterance polishing for Windows and macOS (Apple Silicon).**

Speak naturally with pauses, filler words, and mid-sentence self-corrections — Keyno transcribes speech locally using `SenseVoiceSmall` (CPU INT8 ONNX), optionally polishes it into clean written text via local `Ollama`, and injects the result directly at your active system cursor. No cloud APIs, no word quotas, no telemetry.

---

## Features

- **100% Local & Private**: Bundled `SenseVoiceSmall` ONNX speech recognition works completely offline out of the box. Audio and transcripts never leave your device.
- **Dual-Mode Global Hotkey**:
  - **Hold-to-Dictate**: Press and hold the trigger key while speaking; release to transcribe and paste immediately.
  - **Hands-Free Dictation**: Tap once to lock continuous recording for longer thoughts; tap again to finish. Press `Esc` anytime to cancel.
  - **Default Trigger Keys**: `Right Alt` on Windows · `Fn` (🌐 Globe) on macOS (switchable to `Right Option` or `Right Command` in Settings).
- **Local Utterance Polishing (Optional)**:
  - Guided in-app onboarding wizard to install Ollama and pull a local polishing model (`Qwen3-4B` standard or `Qwen2.5-1.5B` lightweight).
  - Removes filler words, resolves mid-sentence self-corrections, preserves code-switching and technical identifiers, and resists instruction hijacking.
  - Supports **Offline-Only Mode** (basic filler cleanup without running an LLM) for thin-and-light laptops without dedicated GPUs.
- **Context-Aware Style Profiles & Personal Lexicon**: Automatically adapts punctuation and tone between chat apps (Slack, Discord, WeChat, Feishu, Messages, etc.) and editors/documents, while respecting your custom vocabulary.
- **Zero-Idle VRAM Footprint**: Warms up the local polishing model asynchronously while you speak and automatically unloads it after 15 minutes of inactivity (configurable in the tray/dashboard).

---

## Installation

Download the latest installer from [GitHub Releases](https://github.com/ClericWU/Keyno/releases):

### Windows (x64)
1. Download `Keyno-Setup-x.x.x.exe` and run the installer.
2. On first launch, Keyno opens the setup dashboard where you can either configure local Ollama polishing with one click or skip straight to Offline-Only Mode.
3. Press `Right Alt` anywhere to start dictating.

### macOS (Apple Silicon — M1 / M2 / M3 / M4)
1. Download `Keyno-x.x.x-arm64.dmg` and drag **Keyno** into your **Applications** folder.
2. Since macOS builds are currently ad-hoc signed, remove the quarantine attribute once before first launch:
   ```bash
   xattr -cr /Applications/Keyno.app
   ```
3. Launch Keyno and follow the in-app wizard to grant **Accessibility** and **Microphone** permissions.
4. Press `Fn` (🌐) anywhere to start dictating (or switch to `Right Option` / `Right Command` in Settings).

---

## Local Development

```bash
npm install
npm run setup     # Download SenseVoiceSmall model and verify local Ollama
npm run dev       # Build TypeScript and launch Electron in dev mode
npm test          # Run unit tests
```

### Packaging

```bash
npm run dist:win  # Build Windows x64 NSIS installer (release/Keyno-Setup-*.exe)
npm run dist:mac  # Build macOS arm64 DMG on macOS (release/Keyno-*-arm64.dmg)
```

---

## Privacy Policy

Keyno is designed to operate 100% locally on your machine:

- **No Data Collection**: Keyno does not collect, store remotely, or transmit any voice audio, raw transcripts, polished text, clipboard contents, personal lexicon entries, or usage analytics.
- **Network Access**: Keyno makes zero network requests during normal dictation. Outbound requests occur only when you explicitly initiate the optional in-app Ollama installation or model download (connecting to `ollama.com` or your local Ollama daemon at `127.0.0.1:11434`).
- **Local Storage**: Settings, personal lexicon terms, and the 20 most recent dictation records are stored exclusively in your local OS application data directory and can be cleared anytime from the dashboard.

---

## Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

### Roles & Responsibilities

- **Committers & Reviewers**: Repository maintainers responsible for reviewing and approving all changes before merging into the main release branch.
- **Approvers**: Designated repository maintainers who verify build provenance from GitHub-hosted CI runners before approving SignPath signing requests for official releases.
- **Build Integrity**: Official Windows release binaries are built exclusively on GitHub-hosted runners via [`.github/workflows/release.yml`](./.github/workflows/release.yml) with auditable logs and reproducible steps.

---

## License

Released under the [MIT License](./LICENSE).
