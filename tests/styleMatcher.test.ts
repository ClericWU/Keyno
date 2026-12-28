import { describe, expect, it } from 'vitest';
import { resolveStyleProfile } from '../src/main/pipeline/styleMatcher';

describe('resolveStyleProfile (B09 bilingual & bundleId)', () => {
  it('detects chat apps as chat profile and editors/docs as document profile', () => {
    const settings = { autoStyleProfile: true, defaultStyleProfile: 'document' as const };
    expect(resolveStyleProfile('WeChat.exe', settings)).toBe('chat');
    expect(resolveStyleProfile('Feishu.exe', settings)).toBe('chat');
    expect(resolveStyleProfile('Discord.exe', settings)).toBe('chat');
    expect(resolveStyleProfile('Code.exe', settings)).toBe('document');
    expect(resolveStyleProfile('WINWORD.EXE', settings)).toBe('document');
  });

  it('detects macOS bundleId and Chinese localized app names (微信/飞书/信息/钉钉/企业微信)', () => {
    const settings = { autoStyleProfile: true, defaultStyleProfile: 'document' as const };
    expect(resolveStyleProfile('微信', settings)).toBe('chat');
    expect(resolveStyleProfile('飞书', settings)).toBe('chat');
    expect(resolveStyleProfile('信息', settings)).toBe('chat');
    expect(resolveStyleProfile('钉钉', settings)).toBe('chat');
    expect(resolveStyleProfile('企业微信', settings)).toBe('chat');
    expect(
      resolveStyleProfile(
        { processName: '未知本地化名', windowTitle: '', bundleId: 'com.tencent.xinWeChat' },
        settings,
      ),
    ).toBe('chat');
    expect(
      resolveStyleProfile(
        { processName: 'Lark', windowTitle: '', bundleId: 'com.electron.lark' },
        settings,
      ),
    ).toBe('chat');
    expect(
      resolveStyleProfile(
        { processName: 'Code', windowTitle: '', bundleId: 'com.microsoft.VSCode' },
        settings,
      ),
    ).toBe('document');
  });

  it('respects defaultStyleProfile when autoStyleProfile is disabled', () => {
    expect(
      resolveStyleProfile('WeChat.exe', { autoStyleProfile: false, defaultStyleProfile: 'document' }),
    ).toBe('document');
    expect(
      resolveStyleProfile('Code.exe', { autoStyleProfile: false, defaultStyleProfile: 'chat' }),
    ).toBe('chat');
  });

  it('falls back to defaultStyleProfile when processName is empty', () => {
    expect(
      resolveStyleProfile('', { autoStyleProfile: true, defaultStyleProfile: 'chat' }),
    ).toBe('chat');
  });
});
