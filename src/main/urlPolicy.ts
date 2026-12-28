export const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434';

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function validateLoopbackBaseUrl(raw: unknown): { ok: true; url: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'URL 不能为空' };
  }
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:') {
      return { ok: false, error: '仅支持本机 http:// 回环端点' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: '本机端点不允许包含认证信息' };
    }
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
      return { ok: false, error: `仅允许回环地址（127.0.0.1 / localhost / [::1]），已拒绝 ${host}` };
    }
    const port = parsed.port ? Number(parsed.port) : 80;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: '端口号无效' };
    }
    const normalized = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');
    return { ok: true, url: normalized };
  } catch {
    return { ok: false, error: 'URL 格式无效' };
  }
}

export function normalizeLoopbackBaseUrl(
  raw: unknown,
  fallback = DEFAULT_OLLAMA_BASE_URL,
): string {
  const res = validateLoopbackBaseUrl(raw);
  return res.ok ? res.url : fallback;
}

/**
 * Wraps fetch to guarantee every Ollama request targets a validated loopback URL
 * and refuses any 3xx redirect (preventing SSRF or accidental redirection off-host).
 */
export function createLoopbackFetch(baseFetch: typeof fetch = fetch): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const check = validateLoopbackBaseUrl(urlStr);
    if (!check.ok) {
      throw new Error(`Blocked non-loopback Ollama request: ${check.error}`);
    }

    const res = await baseFetch(input, {
      ...init,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      throw new Error(`Blocked HTTP ${res.status} redirect from local Ollama endpoint`);
    }

    return res;
  };
}
