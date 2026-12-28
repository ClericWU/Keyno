import { TargetContext } from '../shared/types';

/**
 * Compares two foreground target contexts according to Q3:
 * - Requires valid non-empty PID and top-level Window ID to match strictly.
 * - Compares focusControlId only when BOTH start and end provide a non-empty native control ID.
 * - Intentionally ignores pure windowTitle changes (unread badges, unsaved indicators, etc.).
 */
export function isSameTarget(
  expected: TargetContext | null | undefined,
  actual: TargetContext | null | undefined,
): boolean {
  if (!expected || !actual) return false;
  if (!expected.pid || !actual.pid) return false;
  if (!expected.windowId || !actual.windowId) return false;

  if (expected.pid !== actual.pid) return false;
  if (expected.windowId !== actual.windowId) return false;

  if (expected.focusControlId && actual.focusControlId) {
    if (expected.focusControlId !== actual.focusControlId) {
      return false;
    }
  }

  return true;
}
