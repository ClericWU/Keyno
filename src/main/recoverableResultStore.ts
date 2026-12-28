import { RecoverableResult } from '../shared/types';

export const DEFAULT_RECOVERABLE_TTL_MS = 5 * 60 * 1000; // 5 minutes

export class RecoverableResultStore {
  private current: RecoverableResult | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly setTimerFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimerFn: (handle: ReturnType<typeof setTimeout>) => void;
  private readonly nowFn: () => number;

  constructor(
    private readonly options: {
      ttlMs?: number;
      onChanged?: (current: RecoverableResult | null) => void;
      setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
      clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
      now?: () => number;
    } = {},
  ) {
    this.setTimerFn = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimerFn = options.clearTimer ?? ((h) => clearTimeout(h));
    this.nowFn = options.now ?? (() => Date.now());
  }

  public set(
    result: Omit<RecoverableResult, 'expiresAt'>,
    ttlMs = this.options.ttlMs ?? DEFAULT_RECOVERABLE_TTL_MS,
  ): RecoverableResult {
    this.clearTimer();
    const expiresAtMs = this.nowFn() + ttlMs;
    const stored: RecoverableResult = {
      ...result,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
    this.current = stored;
    this.expiryTimer = this.setTimerFn(() => {
      this.expiryTimer = null;
      if (this.current?.id === stored.id) {
        this.current = null;
        this.options.onChanged?.(null);
      }
    }, ttlMs);
    this.options.onChanged?.(stored);
    return stored;
  }

  public get(): RecoverableResult | null {
    if (!this.current) return null;
    if (Date.parse(this.current.expiresAt) <= this.nowFn()) {
      this.clear();
      return null;
    }
    return { ...this.current };
  }

  public clear(): void {
    this.clearTimer();
    if (this.current !== null) {
      this.current = null;
      this.options.onChanged?.(null);
    }
  }

  private clearTimer(): void {
    if (this.expiryTimer !== null) {
      this.clearTimerFn(this.expiryTimer);
      this.expiryTimer = null;
    }
  }
}
