# 采用混合分发策略（内置语音模型 + 应用内按需引导精修引擎）与双端原生桥接

为使 Keyno 能作为可分享给朋友的 Windows（`.exe`）与 macOS Apple Silicon（`.dmg`）安装包直接交付，项目选择**混合分发策略**：将 `SenseVoiceSmall`（INT8 ONNX，约 229 MB）直接内置于安装包 `extraResources` 中，使朋友安装后 100% 离线即可使用**原始转写**；同时不将约 2.5 GB 的 Ollama 与本地大语言模型打进安装包，而是在应用内提供图形化首次引导向导，支持一键安装 Ollama 并按设备配置拉取精修模型（`Qwen3-4B` 标准版或 `Qwen2.5-1.5B` 轻量版），并允许无独显或不想安装 Ollama 的用户一键切入「仅离线转写（基础清洗）」模式而不反复触发降级告警。

在跨平台底层能力上，抽象统一的 `PlatformBridge` 协议：Windows 保留 `koffi` + `win32BridgeWorker.js`（默认热键 `RightAlt`），macOS 采用独立编译的轻量原生 `MacBridge.swift`（`CGEventTap` + `NSWorkspace` + `Cmd+V`，默认热键对齐 Typeless Mac 官方采用 `Fn` 地球键并支持切换右 `Option` / 右 `Command`），并通过 GitHub Actions 在 `windows-latest` 与 `macos-14` 上并行产出双端安装包。

## Considered Options

- **全量离线大包（内置 Ollama + Qwen3-4B，约 3 GB）**：体积过大难以通过常见聊天工具或网盘轻量分享，且会覆盖或冲突朋友电脑上已有的系统级 Ollama 安装。
- **空壳在线下载器（安装包不内置 SenseVoiceSmall，约 100 MB）**：首次启动强依赖外网/镜像下载 229 MB 语音模型，一旦网络波动或镜像失效，朋友连最基础的离线转写都无法开箱体验。
- **在 macOS 上使用第三方 C/Node 钩子库（如 `uiohook-napi`）并在 Windows 本地交叉编译 `.dmg`**：Node 原生模块在 Electron 版本升级时易出现 ABI 兼容问题且对独立修饰键（如 `Fn`）拦截不够可靠，而 Windows 本地无法编译 macOS 原生 Swift 二进制与正确封装 Apple Silicon `.dmg`。
