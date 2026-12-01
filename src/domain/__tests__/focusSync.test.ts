import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FOCUS_STARTUP_GRACE_MS,
  DEFAULT_FOCUS_SYNC_COOLDOWN_MS,
  detectMacProtectedDataDir,
  shouldRunFocusExternalSync,
} from '@/domain/focusSync';

describe('shouldRunFocusExternalSync', () => {
  it('blocks focus reload when store is not ready', () => {
    expect(
      shouldRunFocusExternalSync({
        ready: false,
        readyAt: 1000,
        lastRefreshAt: 1000,
        now: 60_000,
      }),
    ).toBe(false);
  });

  it('blocks focus reload during startup grace window (prevents macOS TCC dismiss refocus cascade)', () => {
    const readyAt = 10_000;
    expect(
      shouldRunFocusExternalSync({
        ready: true,
        readyAt,
        lastRefreshAt: 0,
        now: readyAt + DEFAULT_FOCUS_STARTUP_GRACE_MS - 1,
      }),
    ).toBe(false);
  });

  it('blocks focus reload during cooldown window after a recent refresh', () => {
    const readyAt = 10_000;
    const lastRefreshAt = 20_000;
    expect(
      shouldRunFocusExternalSync({
        ready: true,
        readyAt,
        lastRefreshAt,
        now: lastRefreshAt + DEFAULT_FOCUS_SYNC_COOLDOWN_MS - 500,
      }),
    ).toBe(false);
  });

  it('allows focus reload once both startup grace and cooldown have elapsed', () => {
    const readyAt = 10_000;
    const lastRefreshAt = 10_000;
    expect(
      shouldRunFocusExternalSync({
        ready: true,
        readyAt,
        lastRefreshAt,
        now: lastRefreshAt + DEFAULT_FOCUS_SYNC_COOLDOWN_MS,
      }),
    ).toBe(true);
  });
});

describe('detectMacProtectedDataDir', () => {
  it('detects Documents, Desktop, Downloads, and iCloud Drive paths', () => {
    expect(detectMacProtectedDataDir('/Users/alice/Documents/Anchor')).toBe('Documents');
    expect(detectMacProtectedDataDir('/Users/alice/Documents/极智讯科/测试数据目录')).toBe(
      'Documents',
    );
    expect(detectMacProtectedDataDir('~/Documents')).toBe('Documents');
    expect(detectMacProtectedDataDir('/Users/alice/Desktop/notes')).toBe('Desktop');
    expect(detectMacProtectedDataDir('~/Downloads/Anchor-Git')).toBe('Downloads');
    expect(
      detectMacProtectedDataDir('/Users/alice/Library/Mobile Documents/com~apple~CloudDocs/Anchor'),
    ).toBe('iCloud');
  });

  it('returns null for unprotected folders and nested folders merely named Documents', () => {
    expect(detectMacProtectedDataDir('/Users/alice/Anchor')).toBeNull();
    expect(detectMacProtectedDataDir('/Users/alice/Anchor-Git')).toBeNull();
    expect(detectMacProtectedDataDir('~/Anchor/Documents')).toBeNull();
    expect(detectMacProtectedDataDir('C:\\Users\\alice\\Documents\\Anchor')).toBeNull();
    expect(detectMacProtectedDataDir('')).toBeNull();
  });
});
