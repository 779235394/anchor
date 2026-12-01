export const DEFAULT_FOCUS_STARTUP_GRACE_MS = 3_000;
export const DEFAULT_FOCUS_SYNC_COOLDOWN_MS = 10_000;

export interface FocusExternalSyncParams {
  ready: boolean;
  readyAt: number;
  lastRefreshAt: number;
  now: number;
  startupGraceMs?: number;
  cooldownMs?: number;
}

/**
 * Guards `window.focus`-triggered workspace reloads so dismissing an OS permission
 * prompt (e.g. macOS TCC Documents dialog) or rapidly bouncing window focus cannot
 * trigger cascading `loadWorkspace()` + `gitStatus()` storms.
 *
 * Real external file edits are still delivered immediately via the Rust file watcher.
 */
export function shouldRunFocusExternalSync({
  ready,
  readyAt,
  lastRefreshAt,
  now,
  startupGraceMs = DEFAULT_FOCUS_STARTUP_GRACE_MS,
  cooldownMs = DEFAULT_FOCUS_SYNC_COOLDOWN_MS,
}: FocusExternalSyncParams): boolean {
  if (!ready) return false;
  if (readyAt > 0 && now - readyAt < startupGraceMs) return false;
  if (lastRefreshAt > 0 && now - lastRefreshAt < cooldownMs) return false;
  return true;
}

export type MacProtectedFolder = 'Documents' | 'Desktop' | 'Downloads' | 'iCloud';

/**
 * Detects whether a macOS workspace directory lives inside a TCC-protected user folder
 * (`~/Documents`, `~/Desktop`, `~/Downloads`, or iCloud Drive `Mobile Documents`).
 */
export function detectMacProtectedDataDir(rawPath: string): MacProtectedFolder | null {
  const normalized = rawPath.trim().replace(/\\/g, '/');
  if (!normalized) return null;

  if (/^(?:\/Users\/[^/]+|~)\/Library\/Mobile Documents(?:\/|$)/.test(normalized)) {
    return 'iCloud';
  }
  const match = normalized.match(/^(?:\/Users\/[^/]+|~)\/(Documents|Desktop|Downloads)(?:\/|$)/);
  if (match) {
    return match[1] as MacProtectedFolder;
  }
  return null;
}
