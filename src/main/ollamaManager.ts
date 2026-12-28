import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SetupProgressEvent } from '../shared/types';
import { createLoopbackFetch, normalizeLoopbackBaseUrl } from './urlPolicy';

export interface OllamaPullChunk {
  status?: string;
  completed?: number;
  total?: number;
  error?: string;
}

export function parseOllamaPullLine(line: string): {
  status: string;
  percent: number | null;
  error: string | null;
} | null {
  const trimmed = (line || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as OllamaPullChunk;
    if (parsed.error) {
      return { status: 'error', percent: null, error: parsed.error };
    }
    const status = parsed.status || '正在下载模型…';
    let percent: number | null = null;
    if (
      typeof parsed.completed === 'number' &&
      typeof parsed.total === 'number' &&
      parsed.total > 0
    ) {
      percent = Math.min(100, Math.max(0, Math.round((parsed.completed / parsed.total) * 100)));
    }
    return { status, percent, error: null };
  } catch {
    return null;
  }
}

export class OllamaManager {
  private baseUrl: string;
  private readonly rawFetchFn: typeof fetch;
  private readonly loopbackFetchFn: typeof fetch;
  private activeAbort: AbortController | null = null;
  private running = false;

  constructor(options?: { baseUrl?: string; fetchFn?: typeof fetch }) {
    this.baseUrl = normalizeLoopbackBaseUrl(options?.baseUrl);
    this.rawFetchFn = options?.fetchFn ?? fetch;
    this.loopbackFetchFn = createLoopbackFetch(this.rawFetchFn);
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public updateBaseUrl(baseUrl: string): void {
    this.baseUrl = normalizeLoopbackBaseUrl(baseUrl, this.baseUrl);
  }

  public isSetupRunning(): boolean {
    return this.running;
  }

  public cancel(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
  }

  public findOllamaBinary(platform: NodeJS.Platform = process.platform): string | null {
    if (platform === 'win32') {
      const probe = spawnSync('where', ['ollama'], { encoding: 'utf8', windowsHide: true });
      if (probe.status === 0 && probe.stdout.trim()) {
        return probe.stdout.trim().split(/\r?\n/)[0].trim();
      }
      const localAppData = process.env.LOCALAPPDATA || '';
      const candidate = path.join(localAppData, 'Programs', 'Ollama', 'ollama.exe');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
      return null;
    }

    if (platform === 'darwin') {
      const probe = spawnSync('which', ['ollama'], { encoding: 'utf8' });
      if (probe.status === 0 && probe.stdout.trim()) {
        return probe.stdout.trim().split(/\r?\n/)[0].trim();
      }
      const candidates = [
        '/usr/local/bin/ollama',
        '/opt/homebrew/bin/ollama',
        '/Applications/Ollama.app/Contents/Resources/ollama',
        path.join(os.homedir(), 'Applications', 'Ollama.app', 'Contents', 'Resources', 'ollama'),
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) return c;
      }
      return null;
    }

    return null;
  }

  public async isServerRunning(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    try {
      const res = await this.loopbackFetchFn(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) return false;
      // Drain/parse body under the same timeout guard
      await res.text();
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  public async verifyModelPresent(modelName: string, signal?: AbortSignal): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await this.loopbackFetchFn(`${this.baseUrl}/api/tags`, {
        method: 'GET',
        signal: controller.signal,
      });
      if (!res.ok) return false;
      const data = (await res.json()) as { models?: Array<{ name?: string }> };
      const models = data.models ?? [];
      return models.some((m) => m.name === modelName || m.name === `${modelName}:latest`);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  public async ensureOllamaStarted(
    onProgress?: (ev: SetupProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (await this.isServerRunning()) {
      return true;
    }

    const bin = this.findOllamaBinary();
    if (!bin) return false;

    onProgress?.({
      stage: 'starting_ollama',
      message: '正在后台启动 Ollama 本地推理服务…',
      percent: null,
      running: true,
    });

    if (process.platform === 'darwin') {
      const appPath = fs.existsSync('/Applications/Ollama.app')
        ? '/Applications/Ollama.app'
        : path.join(os.homedir(), 'Applications', 'Ollama.app');
      if (fs.existsSync(appPath)) {
        const opener = spawn('open', ['-a', appPath], { detached: true, stdio: 'ignore' });
        opener.unref();
      } else {
        const child = spawn(bin, ['serve'], { detached: true, stdio: 'ignore' });
        child.unref();
      }
    } else {
      const child = spawn(bin, ['serve'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    }

    for (let i = 0; i < 24; i++) {
      if (signal?.aborted) return false;
      await new Promise((r) => setTimeout(r, 500));
      if (await this.isServerRunning()) {
        return true;
      }
    }
    return false;
  }

  public async installOllama(
    onProgress: (ev: SetupProgressEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.findOllamaBinary()) {
      return;
    }

    if (process.platform === 'win32') {
      await this.installOllamaWindows(onProgress, signal);
      return;
    }

    if (process.platform === 'darwin') {
      await this.installOllamaMac(onProgress, signal);
      return;
    }

    throw new Error('当前操作系统暂不支持自动安装 Ollama，请前往 https://ollama.com 手动安装');
  }

  public async pullModel(
    modelName: string,
    onProgress: (ev: SetupProgressEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    onProgress({
      stage: 'pulling_model',
      message: `正在拉取精修模型 ${modelName}…`,
      percent: 0,
      running: true,
    });

    const res = await this.loopbackFetchFn(`${this.baseUrl}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelName, stream: true }),
      signal,
    });

    if (!res.ok || !res.body) {
      throw new Error(`拉取模型请求失败（HTTP ${res.status}）`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let validLines = 0;
    let sawSuccess = false;

    const processLine = (line: string) => {
      const parsed = parseOllamaPullLine(line);
      if (!parsed) return;
      validLines += 1;
      if (parsed.error) {
        throw new Error(parsed.error);
      }
      if (parsed.status.trim().toLowerCase() === 'success') {
        sawSuccess = true;
      }
      const pctLabel = parsed.percent !== null ? ` (${parsed.percent}%)` : '';
      onProgress({
        stage: 'pulling_model',
        message: `正在拉取 ${modelName}：${parsed.status}${pctLabel}`,
        percent: parsed.percent,
        running: true,
      });
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        processLine(line);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      processLine(buffer);
    }

    if (validLines === 0) {
      throw new Error('拉取模型响应为空或格式无效，请重试');
    }
    if (!sawSuccess) {
      throw new Error('模型拉取未收到完成确认（连接可能已中断），请重试');
    }
  }

  public async setupOllamaAndModel(
    modelName: string,
    onProgress: (ev: SetupProgressEvent) => void,
  ): Promise<{ ok: boolean; error?: string }> {
    if (this.running) {
      return { ok: false, error: '当前已有环境安装或模型拉取任务正在进行中' };
    }

    this.running = true;
    this.activeAbort = new AbortController();
    const { signal } = this.activeAbort;

    try {
      if (!this.findOllamaBinary()) {
        await this.installOllama(onProgress, signal);
      }

      const started = await this.ensureOllamaStarted(onProgress, signal);
      if (!started) {
        throw new Error('Ollama 服务未能在预期时间内启动，请手动打开一次 Ollama 后重试');
      }

      await this.pullModel(modelName, onProgress, signal);

      const verified = await this.verifyModelPresent(modelName, signal);
      if (!verified) {
        throw new Error(`模型 ${modelName} 拉取完成后未在本地模型列表中找到，请重试`);
      }

      onProgress({
        stage: 'done',
        message: `本地精修引擎已就绪（${modelName}）`,
        percent: 100,
        running: false,
      });
      return { ok: true };
    } catch (err) {
      if (signal.aborted) {
        onProgress({
          stage: 'cancelled',
          message: '已取消安装/模型拉取',
          percent: null,
          running: false,
        });
        return { ok: false, error: '已取消' };
      }
      const msg = err instanceof Error ? err.message : String(err);
      onProgress({
        stage: 'error',
        message: `配置失败：${msg}`,
        percent: null,
        running: false,
        error: msg,
      });
      return { ok: false, error: msg };
    } finally {
      this.running = false;
      this.activeAbort = null;
    }
  }

  private async installOllamaWindows(
    onProgress: (ev: SetupProgressEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const wingetCheck = spawnSync('where', ['winget'], { encoding: 'utf8', windowsHide: true });
    if (wingetCheck.status === 0) {
      onProgress({
        stage: 'installing_ollama',
        message: '正在通过 Windows Winget 安装 Ollama（可能需要 1–3 分钟）…',
        percent: null,
        running: true,
      });
      const exitCode = await this.runCommandAsync(
        'winget',
        [
          'install',
          '--id',
          'Ollama.Ollama',
          '-e',
          '--accept-source-agreements',
          '--accept-package-agreements',
        ],
        signal,
      );
      if (exitCode === 0 && this.findOllamaBinary('win32')) {
        return;
      }
    }

    const installerPath = path.join(os.tmpdir(), 'Keyno-OllamaSetup.exe');
    await this.downloadFile(
      'https://ollama.com/download/OllamaSetup.exe',
      installerPath,
      '正在下载 Ollama 官方安装程序…',
      onProgress,
      signal,
    );

    onProgress({
      stage: 'installing_ollama',
      message: '已下载完成，正在启动 Ollama 安装向导，请在弹出窗口中点击安装…',
      percent: 100,
      running: true,
    });

    await this.runCommandAsync(installerPath, ['/VERYSILENT', '/NORESTART'], signal);
    if (!this.findOllamaBinary('win32')) {
      throw new Error('未检测到安装后的 Ollama，请手动完成安装后点击“刷新状态”');
    }
  }

  private async installOllamaMac(
    onProgress: (ev: SetupProgressEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const zipPath = path.join(os.tmpdir(), 'Keyno-Ollama-darwin.zip');
    await this.downloadFile(
      'https://ollama.com/download/Ollama-darwin.zip',
      zipPath,
      '正在下载 Ollama macOS 客户端…',
      onProgress,
      signal,
    );

    onProgress({
      stage: 'installing_ollama',
      message: '正在解压安装 Ollama.app…',
      percent: null,
      running: true,
    });

    let targetAppsDir = '/Applications';
    try {
      fs.accessSync(targetAppsDir, fs.constants.W_OK);
    } catch {
      targetAppsDir = path.join(os.homedir(), 'Applications');
      fs.mkdirSync(targetAppsDir, { recursive: true });
    }

    const unzipCode = await this.runCommandAsync(
      'unzip',
      ['-o', '-q', zipPath, '-d', targetAppsDir],
      signal,
    );
    try {
      fs.unlinkSync(zipPath);
    } catch {
      // Ignore cleanup errors
    }

    if (unzipCode !== 0) {
      throw new Error('解压 Ollama-darwin.zip 失败，请前往 https://ollama.com 手动下载安装');
    }
  }

  private async downloadFile(
    url: string,
    destPath: string,
    label: string,
    onProgress: (ev: SetupProgressEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    onProgress({
      stage: 'installing_ollama',
      message: label,
      percent: 0,
      running: true,
    });

    const res = await this.rawFetchFn(url, { redirect: 'follow', signal });
    if (!res.ok || !res.body) {
      throw new Error(`下载失败（HTTP ${res.status}）`);
    }

    const total = Number(res.headers.get('content-length') || 0);
    const out = fs.createWriteStream(destPath);
    const reader = res.body.getReader();
    let downloaded = 0;
    let lastReport = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        out.write(Buffer.from(value));
        downloaded += value.byteLength;
        const now = Date.now();
        if (now - lastReport > 400) {
          lastReport = now;
          const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
          const mb = (downloaded / 1024 / 1024).toFixed(1);
          onProgress({
            stage: 'installing_ollama',
            message: `${label} (${mb} MB${pct !== null ? ` · ${pct}%` : ''})`,
            percent: pct,
            running: true,
          });
        }
      }
      await new Promise<void>((resolve, reject) => {
        out.end(() => resolve());
        out.on('error', reject);
      });
    } catch (err) {
      out.destroy();
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private runCommandAsync(
    command: string,
    args: string[],
    signal: AbortSignal,
  ): Promise<number> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        stdio: 'ignore',
        windowsHide: true,
      });

      const onAbort = () => {
        if (!child.killed) child.kill();
        reject(new Error('Aborted'));
      };
      signal.addEventListener('abort', onAbort, { once: true });

      child.on('error', (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      });

      child.on('exit', (code) => {
        signal.removeEventListener('abort', onAbort);
        resolve(code ?? 1);
      });
    });
  }
}
