# Keyno

100% 本地离线语音口述与口语精修输入工具（支持 Windows x64 与 macOS Apple Silicon）。

按下全局热键自然开口表达，Keyno 在本地通过 `SenseVoiceSmall` 完成离线语音转写，并可配合本地 `Ollama`（`Qwen3-4B` / `Qwen2.5-1.5B`）剔除口水词、消解中途改口、保留中英混输与代码标识符、按当前焦点软件自动切换聊天/文档排版风格，最后无感注入当前光标位置。

## 核心特性

- **100% 本地离线推理**：内置 `SenseVoiceSmall` INT8 ONNX 语音识别模型，音频与文本均不上传云端。
- **双模触发体验**：
  - **Windows**：默认 `RightAlt`（长按说话松手即发 / 轻按免提长录 / `Esc` 取消）
  - **macOS**：默认 `Fn`（🌐 地球键，可在设置切换为 `右 Option (⌥)` 或 `右 Command (⌘)`）
- **智能口语精修（可选）**：应用内一键引导安装 Ollama 与精修模型；无独显设备也支持「仅离线转写（基础清洗）」模式。
- **个人术语词典与场景风格档位**：自动识别微信/飞书/Discord 等聊天软件与代码编辑器/文档软件，切换标点与书面化程度。

## 下载与安装

前往 [GitHub Releases](../../releases) 下载对应平台安装包：

- **Windows (x64)**：下载 `Keyno-Setup-x.x.x.exe` 双击安装。
- **macOS (Apple Silicon M1/M2/M3/M4)**：下载 `Keyno-x.x.x-arm64.dmg` 拖入「应用程序」，首次打开前如遇 Gatekeeper 提示请在终端运行：
  ```bash
  xattr -cr /Applications/Keyno.app
  ```
  打开后按应用内向导授予「辅助功能」与「麦克风」权限即可使用。

## 本地开发

```bash
npm install
npm run setup     # 下载 SenseVoiceSmall 模型并检查本地 Ollama
npm run dev       # 编译并启动开发版
npm test          # 运行单元测试
npm run dist:win  # 构建 Windows NSIS 安装包
```

## Privacy Policy（隐私政策）

Keyno 是一款 100% 本地运行的桌面软件：
- 不会收集、上传或遥测任何用户语音、转写文本、剪贴板内容或使用统计数据。
- 仅在用户主动点击应用内「一键安装 Ollama / 拉取模型」时连接 `ollama.com` 或本地 `127.0.0.1:11434`。
- 所有设置、个人术语词典与最近 20 条历史记录均仅保存在本机用户数据目录中。

## Code Signing Policy

Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

### Roles & Responsibilities

- **Committers & Reviewers**: Repository maintainers responsible for reviewing and approving all pull requests before merging into the release branch.
- **Approvers**: Designated repository maintainers who verify build provenance from GitHub-hosted CI runners before approving SignPath signing requests for official releases.
- **Build Integrity**: All signed release artifacts are built exclusively on GitHub-hosted runners via `.github/workflows/release.yml` with reproducible steps and auditable logs.

## License

[MIT](./LICENSE)
