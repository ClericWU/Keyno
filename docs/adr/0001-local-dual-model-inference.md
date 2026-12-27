# Local CPU Speech Recognition Paired with a GPU Non-Thinking Small LLM

To eliminate subscription word quotas and guarantee that spoken audio and transcripts never leave the user's machine, Keyno avoids cloud APIs and performs all inference locally: `SenseVoiceSmall` (INT8 ONNX) runs on the CPU for **Raw Transcript** generation, while a non-thinking `Qwen3-4B-Instruct-2507` model hosted by local Ollama runs on an 8GB-class consumer GPU (or Apple Silicon Unified Memory) for **Utterance Polishing**. Pressing the trigger key asynchronously warms up the polishing model while the user speaks, and idle sessions automatically unload VRAM after 15 minutes. This balances sub-second end-to-end paste latency (0.5–0.8s after key release) with zero idle VRAM usage on laptops.

## Considered Options

- **Free/Low-Cost Cloud APIs (BYOK)**: Zero local VRAM footprint, but requires internet connectivity, depends on third-party rate limits and pricing changes, and sends private voice transcripts off-device.
- **Co-resident GPU Whisper + Thinking LLM**: Two GPU models compete for 8GB VRAM, and chain-of-thought (`<think>`) reasoning pushes end-to-end paste latency past 3 seconds, breaking dictation flow.
