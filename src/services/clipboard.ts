import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  ClipboardItem,
  ClipboardStats,
  PasteClipboardResult,
} from '@/domain/clipboard';
import type { MacosPermissionsStatus } from '@/domain/screenshot';
import type {
  AccentColor,
  AppConfig,
  Lang,
  ThemeMode,
  TranslationTargetPref,
} from '@/domain/types';
import { isTauriRuntime } from './storage';

const ASSET_CACHE_MAX = 160;
const assetUrlCache = new Map<string, string>();

function cacheAssetUrl(key: string, url: string) {
  if (assetUrlCache.has(key)) {
    const old = assetUrlCache.get(key)!;
    if (old !== url) URL.revokeObjectURL(old);
    assetUrlCache.delete(key);
  }
  assetUrlCache.set(key, url);
  while (assetUrlCache.size > ASSET_CACHE_MAX) {
    const oldestKey = assetUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = assetUrlCache.get(oldestKey);
    assetUrlCache.delete(oldestKey);
    if (oldestUrl) URL.revokeObjectURL(oldestUrl);
  }
}

export function clearClipboardAssetCache() {
  for (const url of assetUrlCache.values()) {
    URL.revokeObjectURL(url);
  }
  assetUrlCache.clear();
}

/** 校验指定缓存路径当前是否仍在活跃 LRU 池中（避免已被淘汰的失效 Object URL 导致卡片破图） */
export function isClipboardAssetCached(relPath: string, expectedUrl?: string): boolean {
  const cached = assetUrlCache.get(relPath);
  if (!cached) return false;
  return expectedUrl ? cached === expectedUrl : true;
}

/** 主动失效并回收某条图片 Object URL 缓存，供图片加载失败时触发重新拉取 */
export function invalidateClipboardAssetUrl(relPath: string): void {
  const old = assetUrlCache.get(relPath);
  if (old) {
    URL.revokeObjectURL(old);
    assetUrlCache.delete(relPath);
  }
}

export interface ClipboardPrefsEvent {
  theme: ThemeMode;
  uiAccent: AccentColor;
  uiSkin?: import('@/domain/types').PoeticSkinId;
  lang: Lang;
  screenshotTranslateTargetLang?: TranslationTargetPref | null;
}

export const clipboardApi = {
  async toggleWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('toggle_clipboard_window_cmd');
  },

  async hideWindow(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('hide_clipboard_window_cmd');
  },

  async setBlurSuppressed(suppressed: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('set_clipboard_blur_suppressed_cmd', { suppressed });
  },

  async listItems(): Promise<ClipboardItem[]> {
    if (!isTauriRuntime()) return [];
    return invoke<ClipboardItem[]>('list_clipboard_items_cmd');
  },

  /** 按需读取剪贴板条目完整原文（用于外置大文本详情预览） */
  async readItemText(id: string): Promise<string> {
    if (!isTauriRuntime() || !id) return '';
    return invoke<string>('read_clipboard_item_text_cmd', { id });
  },

  async readAssetUrl(relPath: string): Promise<string | null> {
    if (!isTauriRuntime() || !relPath) return null;
    const cached = assetUrlCache.get(relPath);
    if (cached) {
      // Touch LRU order
      assetUrlCache.delete(relPath);
      assetUrlCache.set(relPath, cached);
      return cached;
    }
    try {
      const buf = await invoke<ArrayBuffer>('read_clipboard_asset_cmd', { relPath });
      if (!buf || buf.byteLength === 0) return null;
      const url = URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
      cacheAssetUrl(relPath, url);
      return url;
    } catch {
      return null;
    }
  },

  async pasteItem(id: string): Promise<PasteClipboardResult> {
    if (!isTauriRuntime()) {
      return {
        copied: true,
        autoPasted: false,
        needsAccessibilityPermission: false,
        promptedPermission: false,
      };
    }
    return invoke<PasteClipboardResult>('paste_clipboard_item_cmd', { id });
  },

  async copyItem(id: string): Promise<ClipboardItem> {
    return invoke<ClipboardItem>('copy_clipboard_item_cmd', { id });
  },

  async toggleFavorite(id: string): Promise<ClipboardItem> {
    return invoke<ClipboardItem>('toggle_clipboard_favorite_cmd', { id });
  },

  async renameItem(id: string, title: string | null): Promise<ClipboardItem> {
    return invoke<ClipboardItem>('rename_clipboard_item_cmd', { id, title });
  },

  async deleteItem(id: string): Promise<boolean> {
    return invoke<boolean>('delete_clipboard_item_cmd', { id });
  },

  async clearHistory(includeFavorites: boolean): Promise<number> {
    if (!isTauriRuntime()) return 0;
    const removed = await invoke<number>('clear_clipboard_history_cmd', { includeFavorites });
    clearClipboardAssetCache();
    return removed;
  },

  async setPaused(paused: boolean): Promise<boolean> {
    if (!isTauriRuntime()) return paused;
    return invoke<boolean>('set_clipboard_paused_cmd', { paused });
  },

  async getStats(): Promise<ClipboardStats> {
    if (!isTauriRuntime()) {
      return {
        totalCount: 0,
        favoriteCount: 0,
        totalBytes: 0,
        favoriteBytes: 0,
        paused: false,
        cacheDir: '',
        recentApps: [],
      };
    }
    return invoke<ClipboardStats>('get_clipboard_stats_cmd');
  },

  async openCacheDir(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('open_clipboard_cache_dir_cmd');
  },

  async updateShortcut(shortcut: string, enabled: boolean): Promise<AppConfig> {
    return invoke<AppConfig>('update_clipboard_shortcut_cmd', { shortcut, enabled });
  },

  async checkMacosPermissions(): Promise<MacosPermissionsStatus> {
    if (!isTauriRuntime()) {
      return { platform: 'other', screenRecording: true, accessibility: true };
    }
    return invoke<MacosPermissionsStatus>('check_macos_permissions_cmd');
  },

  async requestMacosPermission(kind: 'screen' | 'accessibility'): Promise<boolean> {
    if (!isTauriRuntime()) return true;
    return invoke<boolean>('request_macos_permission_cmd', { kind });
  },

  async openMacosPrivacySettings(kind: 'screen' | 'accessibility'): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('open_macos_privacy_settings_cmd', { kind });
  },

  async resetMacosPermission(kind: 'screen' | 'accessibility' | 'all'): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('reset_macos_permission_cmd', { kind });
  },

  async onShown(cb: (payload: { paused: boolean }) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<{ paused: boolean }>('clipboard://shown', (e) => cb(e.payload));
  },

  /** 监听晾衣绳浮窗隐藏事件（用于立即停帧、停定时器并进入零空转休眠） */
  async onHidden(cb: () => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen('clipboard://hidden', () => cb());
  },

  async onUpdated(cb: (stats: ClipboardStats) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<ClipboardStats>('clipboard://updated', (e) => cb(e.payload));
  },

  async onPrefsChanged(cb: (prefs: ClipboardPrefsEvent) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<ClipboardPrefsEvent>('clipboard://prefs-changed', (e) => cb(e.payload));
  },

  async onPermissionRequired(
    cb: (payload: { kind: 'screen' | 'accessibility' }) => void,
  ): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<{ kind: 'screen' | 'accessibility' }>('macos://permission-required', (e) =>
      cb(e.payload),
    );
  },
};
