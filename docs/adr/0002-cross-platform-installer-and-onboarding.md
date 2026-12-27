# Hybrid Cross-Platform Distribution (Bundled ASR + Guided Local LLM Onboarding) and Native Platform Bridges

To distribute Keyno as directly installable desktop packages for Windows (`.exe`) and macOS Apple Silicon (`.dmg`), the project adopts a **hybrid distribution model**: `SenseVoiceSmall` (INT8 ONNX, ~229 MB) is bundled inside `extraResources` so users get 100% offline **Raw Transcript** capability immediately after installation, whereas Ollama and the ~2.5 GB polishing LLM are not bundled. Instead, an in-app first-run onboarding wizard offers one-click Ollama installation and streaming model download (`Qwen3-4B` standard or `Qwen2.5-1.5B` lightweight), plus an explicit **Offline-Only Mode** (basic filler cleanup without recurring fallback warnings) for thin-and-light laptops without dedicated GPUs.

For OS-level global hotkeys and clipboard injection, Keyno defines a unified `PlatformBridge` interface over newline-delimited JSON stdin/stdout: Windows uses `koffi` in `win32BridgeWorker.js` (default trigger `RightAlt`, `Ctrl+V`), while macOS uses a compiled native `MacBridge.swift` helper (`CGEventTap`, `NSWorkspace`, `AXIsProcessTrusted`, `Cmd+V`, default trigger `Fn` Globe key with optional `Right Option` / `Right Command`). Both installers are built in parallel on GitHub-hosted runners (`windows-latest` and `macos-latest`) via GitHub Actions.

## Considered Options

- **All-in-One Offline Bundle (Bundling Ollama + Qwen3-4B, ~3 GB)**: Too large for casual sharing and risks conflicting with an existing system-level Ollama installation.
- **Thin Online Downloader (~100 MB without SenseVoiceSmall)**: First launch depends on downloading 229 MB of ASR weights; any mirror or network hiccup breaks even basic offline dictation out of the box.
- **Third-Party Native Node Hook Libraries (e.g., `uiohook-napi`) on macOS**: Fragile Electron ABI maintenance and less reliable standalone modifier (`Fn`) interception compared to a small native Swift `CGEventTap` helper.
