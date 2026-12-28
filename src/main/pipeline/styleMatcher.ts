import { ForegroundAppInfo, KeynoSettings, StyleProfile } from '../../shared/types';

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
  // Chinese localized app names (macOS / Windows)
  '微信',
  '飞书',
  '企业微信',
  '钉钉',
  '信息',
  '腾讯qq',
]);

const CHAT_BUNDLE_IDS = new Set([
  'com.tencent.xinwechat',
  'com.tencent.weworkmac',
  'com.tencent.qq',
  'com.electron.lark',
  'com.bytedance.feishu',
  'com.alibaba.dingtalkmac',
  'com.apple.mobilesms',
  'com.tinyspeck.slackmacgap',
  'com.hnc.discord',
  'ru.keepcoder.telegram',
  'net.whatsapp.whatsapp',
  'com.microsoft.teams2',
]);

export function resolveStyleProfile(
  appOrProcessName: string | ForegroundAppInfo,
  settings: Pick<KeynoSettings, 'autoStyleProfile' | 'defaultStyleProfile'>,
): StyleProfile {
  if (!settings.autoStyleProfile) {
    return settings.defaultStyleProfile;
  }

  const bundleId =
    typeof appOrProcessName === 'object' && appOrProcessName?.bundleId
      ? appOrProcessName.bundleId.trim().toLowerCase()
      : '';

  if (bundleId && CHAT_BUNDLE_IDS.has(bundleId)) {
    return 'chat';
  }

  const rawName =
    typeof appOrProcessName === 'string'
      ? appOrProcessName
      : appOrProcessName?.processName ?? '';

  const normalized = rawName
    .trim()
    .toLowerCase()
    .replace(/\.(exe|app)$/i, '');

  if (!normalized && !bundleId) {
    return settings.defaultStyleProfile;
  }

  if (normalized && CHAT_PROCESS_NAMES.has(normalized)) {
    return 'chat';
  }

  return 'document';
}
