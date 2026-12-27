import { describe, expect, it } from 'vitest';
import { resolveStyleProfile } from '../src/main/pipeline/styleMatcher';

describe('resolveStyleProfile', () => {
  it('maps IM apps to chat profile on both Windows and macOS', () => {
    const settings = { autoStyleProfile: true, defaultStyleProfile: 'document' as const };
    expect(resolveStyleProfile('WeChat.exe', settings)).toBe('chat');
    expect(resolveStyleProfile('Weixin.exe', settings)).toBe('chat');
    expect(resolveStyleProfile('Feishu.exe', settings)).toBe('chat');
    expect(resolveStyleProfile('Discord.exe', settings)).toBe('chat');
    expect(resolveStyleProfile('QQ.exe', settings)).toBe('chat');
    expect(resolveStyleProfile('WeChat', settings)).toBe('chat');
    expect(resolveStyleProfile('Feishu.app', settings)).toBe('chat');
    expect(resolveStyleProfile('Messages', settings)).toBe('chat');
  });

  it('maps editors, browsers, and unknown apps to document profile', () => {
    const settings = { autoStyleProfile: true, defaultStyleProfile: 'document' as const };
    expect(resolveStyleProfile('Code.exe', settings)).toBe('document');
    expect(resolveStyleProfile('chrome.exe', settings)).toBe('document');
    expect(resolveStyleProfile('Obsidian.exe', settings)).toBe('document');
    expect(resolveStyleProfile('', settings)).toBe('document');
  });

  it('respects defaultStyleProfile when autoStyleProfile is disabled', () => {
    expect(
      resolveStyleProfile('WeChat.exe', {
        autoStyleProfile: false,
        defaultStyleProfile: 'document',
      }),
    ).toBe('document');
    expect(
      resolveStyleProfile('Code.exe', {
        autoStyleProfile: false,
        defaultStyleProfile: 'chat',
      }),
    ).toBe('chat');
  });
});
