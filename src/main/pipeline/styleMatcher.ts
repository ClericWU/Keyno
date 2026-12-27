import { StyleProfile, KeynoSettings } from '../../shared/types';

const CHAT_PROCESS_NAMES = new Set([
  'wechat',
  'weixin',
  'feishu',
  'lark',
  'qq',
  'tim',
  'telegram',
  'discord',
  'slack',
  'dingtalk',
  'wxwork',
  'wechatwork',
  'whatsapp',
  'teams',
  'ms-teams',
  'messages',
]);

export function resolveStyleProfile(
  processName: string,
  settings: Pick<KeynoSettings, 'autoStyleProfile' | 'defaultStyleProfile'>,
): StyleProfile {
  if (!settings.autoStyleProfile) {
    return settings.defaultStyleProfile;
  }

  const normalized = (processName || '')
    .trim()
    .toLowerCase()
    .replace(/\.(exe|app)$/i, '');

  if (!normalized) {
    return settings.defaultStyleProfile;
  }

  if (CHAT_PROCESS_NAMES.has(normalized)) {
    return 'chat';
  }

  return 'document';
}
