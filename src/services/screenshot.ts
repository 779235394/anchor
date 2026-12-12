import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  LogicalRect,
  ScreenPinMeta,
  ScreenshotMonitorSession,
} from '@/domain/screenshot';
import type { AppConfig } from '@/domain/types';
import { isTauriRuntime } from './storage';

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

  /** 通过原生二进制 IPC 将截图 PNG 写入系统剪贴板与历史记录 */
  async completeCopy(pngBytes: Uint8Array, _width?: number, _height?: number): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('complete_screenshot_copy_cmd', pngBytes);
  },

  async copyColor(hexColor: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('copy_screenshot_color_cmd', { hexColor });
  },

  /** 通过原生二进制 IPC 保存截图 PNG 至磁盘 */
  async saveFile(pngBytes: Uint8Array): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('save_screenshot_file_cmd', pngBytes);
  },

  /** 通过原生二进制 IPC 创建置顶屏幕贴图窗口 */
  async pinScreenshot(
    pngBytes: Uint8Array,
    width: number,
    height: number,
    rect: LogicalRect,
  ): Promise<ScreenPinMeta> {
    return invoke<ScreenPinMeta>('pin_screenshot_cmd', pngBytes, {
      headers: {
        'x-width': String(width),
        'x-height': String(height),
        'x-rect': encodeURIComponent(JSON.stringify(rect)),
      },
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

  /** 为指定屏幕贴图弹出原生系统右键菜单 */
  async showPinContextMenu(pinId: string, opacity: number, lang: string): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('show_pin_context_menu_cmd', { pinId, opacity, lang });
  },

  /** 监听原生屏幕贴图右键菜单触发的动作事件 */
  async onPinMenuAction(cb: (action: string) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<string>('screenshot-pin://menu-action', (e) => cb(e.payload));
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
