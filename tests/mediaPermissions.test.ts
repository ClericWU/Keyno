import { describe, expect, it } from 'vitest';
import {
  isAudioOnlyMediaPermissionCheck,
  isAudioOnlyMediaPermissionRequest,
} from '../src/main/mediaPermissions';

describe('mediaPermissions (audio-only policy)', () => {
  describe('isAudioOnlyMediaPermissionCheck', () => {
    it('allows audio permission check for trusted local file:// windows', () => {
      expect(
        isAudioOnlyMediaPermissionCheck({
          permission: 'media',
          mediaType: 'audio',
          url: 'file:///C:/Program%20Files/Keyno/dashboard.html',
          isTrustedWindow: true,
        }),
      ).toBe(true);
    });

    it('denies video/camera permission checks even for trusted local windows', () => {
      expect(
        isAudioOnlyMediaPermissionCheck({
          permission: 'media',
          mediaType: 'video',
          url: 'file:///C:/Program%20Files/Keyno/dashboard.html',
          isTrustedWindow: true,
        }),
      ).toBe(false);
    });

    it('denies unspecified mediaType, non-media permissions, untrusted windows, and non-file URLs', () => {
      expect(
        isAudioOnlyMediaPermissionCheck({
          permission: 'media',
          mediaType: undefined,
          url: 'file:///C:/app/dashboard.html',
          isTrustedWindow: true,
        }),
      ).toBe(false);

      expect(
        isAudioOnlyMediaPermissionCheck({
          permission: 'notifications',
          mediaType: 'audio',
          url: 'file:///C:/app/dashboard.html',
          isTrustedWindow: true,
        }),
      ).toBe(false);

      expect(
        isAudioOnlyMediaPermissionCheck({
          permission: 'media',
          mediaType: 'audio',
          url: 'https://example.com',
          isTrustedWindow: true,
        }),
      ).toBe(false);

      expect(
        isAudioOnlyMediaPermissionCheck({
          permission: 'media',
          mediaType: 'audio',
          url: 'file:///C:/app/dashboard.html',
          isTrustedWindow: false,
        }),
      ).toBe(false);
    });
  });

  describe('isAudioOnlyMediaPermissionRequest', () => {
    it('allows audio-only requests for trusted local file:// windows', () => {
      expect(
        isAudioOnlyMediaPermissionRequest({
          permission: 'media',
          mediaTypes: ['audio'],
          url: 'file:///C:/app/hud.html',
          isTrustedWindow: true,
        }),
      ).toBe(true);
    });

    it('denies any request containing video/camera', () => {
      expect(
        isAudioOnlyMediaPermissionRequest({
          permission: 'media',
          mediaTypes: ['video'],
          url: 'file:///C:/app/dashboard.html',
          isTrustedWindow: true,
        }),
      ).toBe(false);

      expect(
        isAudioOnlyMediaPermissionRequest({
          permission: 'media',
          mediaTypes: ['audio', 'video'],
          url: 'file:///C:/app/dashboard.html',
          isTrustedWindow: true,
        }),
      ).toBe(false);
    });
  });
});
