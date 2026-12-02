import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  LogicalRect,
  ScreenPinMeta,
  ScreenshotMonitorSession,
} from '@/domain/screenshot';
import type { AppConfig } from '@/domain/types';
import { isTauriRuntime } from './storage';

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export const screenshotApi = {
  async startScreenshot(): Promise<ScreenshotMonitorSession | null> {
    if (!isTauriRuntime()) return null;
    return invoke<ScreenshotMonitorSession | null>('start_screenshot_cmd');
  },

  async getSession(): Promise<ScreenshotMonitorSession | null> {
    if (!isTauriRuntime()) return null;
    return invoke<ScreenshotMonitorSession | null>('get_screenshot_session_cmd');
  },

  async readFrameRgba(sessionId: string): Promise<ArrayBuffer | null> {
    if (!isTauriRuntime()) return null;
    const buf = await invoke<ArrayBuffer>('read_screenshot_frame_cmd', { sessionId });
    if (!buf || buf.byteLength === 0) return null;
    return buf;
  },

  async revealOverlay(sessionId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('reveal_screenshot_overlay_cmd', { sessionId });
  },

  async cancelScreenshot(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('cancel_screenshot_cmd');
  },

  async completeCopy(pngBytes: Uint8Array, width: number, height: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('complete_screenshot_copy_cmd', {
      pngBase64: uint8ArrayToBase64(pngBytes),
      width,
      height,
    });
  },

  async copyColor(hexColor: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('copy_screenshot_color_cmd', { hexColor });
  },

  async saveFile(pngBytes: Uint8Array): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('save_screenshot_file_cmd', {
      pngBase64: uint8ArrayToBase64(pngBytes),
    });
  },

  async pinScreenshot(
    pngBytes: Uint8Array,
    width: number,
    height: number,
    rect: LogicalRect,
  ): Promise<ScreenPinMeta> {
    return invoke<ScreenPinMeta>('pin_screenshot_cmd', {
      pngBase64: uint8ArrayToBase64(pngBytes),
      width,
      height,
      rect,
    });
  },

  async pinClipboardImage(itemId: string): Promise<ScreenPinMeta> {
    return invoke<ScreenPinMeta>('pin_clipboard_image_cmd', { itemId });
  },

  async readPinImageBlobUrl(pinId: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const buf = await invoke<ArrayBuffer>('read_pin_image_cmd', { pinId });
    if (!buf || buf.byteLength === 0) return null;
    return URL.createObjectURL(new Blob([buf], { type: 'image/png' }));
  },

  async getPinMeta(pinId: string): Promise<ScreenPinMeta | null> {
    if (!isTauriRuntime()) return null;
    return invoke<ScreenPinMeta | null>('get_pin_meta_cmd', { pinId });
  },

  async setPinOpacity(pinId: string, opacity: number): Promise<number> {
    if (!isTauriRuntime()) return opacity;
    return invoke<number>('set_pin_opacity_cmd', { pinId, opacity });
  },

  async closePinWindow(pinId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('close_pin_window_cmd', { pinId });
  },

  async closeAllPinWindows(): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('close_all_pin_windows_cmd');
  },

  async copyPinImage(pinId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('copy_pin_image_cmd', { pinId });
  },

  async savePinImage(pinId: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('save_pin_image_cmd', { pinId });
  },

  async updateShortcut(shortcut: string, enabled: boolean): Promise<AppConfig> {
    return invoke<AppConfig>('update_screenshot_shortcut_cmd', { shortcut, enabled });
  },

  async onReady(cb: (session: ScreenshotMonitorSession) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<ScreenshotMonitorSession>('screenshot://ready', (e) => cb(e.payload));
  },

  async onCleared(cb: () => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen('screenshot://cleared', () => cb());
  },
};
