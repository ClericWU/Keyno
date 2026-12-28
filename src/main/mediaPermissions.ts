export interface MediaPermissionCheckInput {
  permission: string;
  mediaType?: string;
  url: string;
  isTrustedWindow: boolean;
}

export interface MediaPermissionRequestInput {
  permission: string;
  mediaTypes?: string[];
  url: string;
  isTrustedWindow: boolean;
}

/**
 * Audio-only policy for Electron session.setPermissionCheckHandler.
 * Explicitly denies camera/video permission checks so packaged Windows MSIX
 * builds never treat video capture as permitted.
 */
export function isAudioOnlyMediaPermissionCheck(input: MediaPermissionCheckInput): boolean {
  if (input.permission !== 'media') return false;
  if (!input.isTrustedWindow || !input.url.startsWith('file://')) return false;
  return input.mediaType === 'audio';
}

/**
 * Audio-only policy for Electron session.setPermissionRequestHandler.
 * Grants microphone access only to trusted local file:// windows and rejects
 * any request that includes video/camera.
 */
export function isAudioOnlyMediaPermissionRequest(input: MediaPermissionRequestInput): boolean {
  if (input.permission !== 'media') return false;
  if (!input.isTrustedWindow || !input.url.startsWith('file://')) return false;
  const mediaTypes = input.mediaTypes;
  return !mediaTypes || (mediaTypes.length > 0 && mediaTypes.every((t) => t === 'audio'));
}
