import { KeynoSettings, SetupProgressEvent } from '../shared/types';
import { OllamaManager } from './ollamaManager';

export interface SetupJobStoreAdapter {
  getSettings(): KeynoSettings;
  updateSettings(partial: Partial<KeynoSettings>): KeynoSettings;
}

export interface SetupJobRuntimeAdapter {
  onProgress: (ev: SetupProgressEvent) => void;
  onCommitted: (settings: KeynoSettings) => Promise<void> | void;
  onSyncRuntime?: (settings: KeynoSettings) => void;
}

interface ActiveSetupJob {
  jobId: number;
  targetModel: string;
  baseUrl: string;
  configVersion: number;
  discarded: boolean;
}

/**
 * Coordinates model setup jobs across all configuration entry points (wizard, settings, tray, cancel).
 * Guarantees:
 * - Acquires lock before starting; rejects concurrent starts without disturbing the running job.
 * - Never mutates active persisted settings until pull + model verification succeed.
 * - Any mode/model/baseUrl change from any entry point invalidates and cancels the running job.
 * - Stale progress, completion, or finally cleanup from a discarded job can never clobber newer state.
 */
export class SetupJobManager {
  private activeJob: ActiveSetupJob | null = null;
  private nextJobId = 0;
  private configVersion = 0;

  constructor(
    private readonly ollamaManager: OllamaManager,
    private readonly store: SetupJobStoreAdapter,
    private readonly runtime: SetupJobRuntimeAdapter,
  ) {}

  public isRunning(): boolean {
    return this.activeJob !== null && !this.activeJob.discarded;
  }

  public getActiveJobModel(): string | null {
    return this.activeJob && !this.activeJob.discarded ? this.activeJob.targetModel : null;
  }

  /**
   * Call whenever ANY entry point (wizard skip/complete, settings, tray, cancel)
   * changes polishingMode, ollamaModel, or ollamaBaseUrl, or explicitly cancels setup.
   */
  public invalidateActiveJob(): void {
    this.configVersion += 1;
    if (this.activeJob) {
      this.activeJob.discarded = true;
      this.ollamaManager.cancel();
    }
  }

  public async startSetup(targetModelInput: string): Promise<{ ok: boolean; error?: string }> {
    if (this.activeJob && !this.activeJob.discarded) {
      return { ok: false, error: '当前已有环境安装或模型拉取任务正在进行中' };
    }

    const currentSettings = this.store.getSettings();
    const targetModel = (targetModelInput || currentSettings.ollamaModel).trim();
    if (!targetModel) {
      return { ok: false, error: '目标模型名称不能为空' };
    }

    this.nextJobId += 1;
    const job: ActiveSetupJob = {
      jobId: this.nextJobId,
      targetModel,
      baseUrl: currentSettings.ollamaBaseUrl,
      configVersion: this.configVersion,
      discarded: false,
    };
    this.activeJob = job;

    // Ensure OllamaManager uses the exact endpoint snapshot for this job
    this.ollamaManager.updateBaseUrl(job.baseUrl);

    try {
      const result = await this.ollamaManager.setupOllamaAndModel(targetModel, (ev) => {
        if (job.discarded || this.activeJob?.jobId !== job.jobId) {
          return;
        }
        this.runtime.onProgress(ev);
      });

      if (job.discarded || this.configVersion !== job.configVersion) {
        return { ok: false, error: '安装任务已被新操作取消或取代' };
      }

      if (!result.ok) {
        return { ok: false, error: result.error };
      }

      // Commit settings atomically ONLY after verified pull + model check + still valid
      let committed: KeynoSettings;
      try {
        committed = this.store.updateSettings({
          ollamaModel: job.targetModel,
          polishingMode: 'ollama',
          onboardingCompleted: true,
        });
      } catch (writeErr) {
        const msg = writeErr instanceof Error ? writeErr.message : String(writeErr);
        this.runtime.onProgress({
          stage: 'error',
          message: `模型已就绪，但保存配置失败：${msg}`,
          percent: null,
          running: false,
          error: msg,
        });
        return { ok: false, error: `保存配置失败：${msg}` };
      }

      this.runtime.onSyncRuntime?.(committed);
      await this.runtime.onCommitted(committed);
      return { ok: true };
    } finally {
      // Never clear a newer job B when discarded job A finishes
      if (this.activeJob?.jobId === job.jobId) {
        this.activeJob = null;
      }
    }
  }
}
