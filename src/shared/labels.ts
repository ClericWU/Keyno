import { KeynoSettings, MacTriggerKey, PlatformId } from './types';

export function formatMacTriggerLabel(key: MacTriggerKey): string {
  if (key === 'rightOption') return '右 Option (⌥)';
  if (key === 'rightCommand') return '右 Command (⌘)';
  return 'Fn (🌐)';
}

export function getTriggerLabel(
  platform: PlatformId,
  settings: Pick<KeynoSettings, 'macTriggerKey'>,
): string {
  return platform === 'darwin'
    ? formatMacTriggerLabel(settings.macTriggerKey)
    : 'RightAlt';
}

export function getModelShortLabel(modelId: string): string {
  const lower = (modelId || '').toLowerCase();
  if (lower.includes('qwen3')) return 'Qwen3-4B';
  if (lower.includes('qwen2.5:1.5b') || lower.includes('qwen2.5')) return 'Qwen2.5-1.5B';
  const trimmed = (modelId || '').trim();
  if (!trimmed) return 'Ollama';
  return trimmed.split(':')[0] || trimmed;
}
