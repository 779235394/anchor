import {
  DEFAULT_POETIC_SKIN,
  isAccentColor,
  normalizePoeticSkinId,
  type AccentColor,
  type Lang,
  type PoeticSkinId,
  type ThemeMode,
} from '@/domain/types';
import { isWebsiteDemoMode } from '@/services/demoMode';

/** 本地持久化外观与开场动画偏好的存储键（供 index.html 首帧同步读取防暗色闪白） */
export const BOOT_VISUAL_STORAGE_KEY = 'anchor_boot_visual_v2';
const LEGACY_BOOT_VISUAL_STORAGE_KEY = 'anchor_boot_visual_v1';

export interface BootVisualSnapshot {
  theme: ThemeMode;
  uiAccent: AccentColor;
  uiSkin: PoeticSkinId;
  lang: Lang;
  startupAnimation: boolean;
}

const DEFAULT_SNAPSHOT: BootVisualSnapshot = {
  theme: 'system',
  uiAccent: 'brass',
  uiSkin: DEFAULT_POETIC_SKIN,
  lang: 'zh',
  startupAnimation: true,
};

let workbenchReadyFlag = false;
const readyListeners = new Set<() => void>();
const replayListeners = new Set<() => void>();
const prefListeners = new Set<(enabled: boolean) => void>();

/** 读取本地缓存的外观与开场动画快照（零异步延迟） */
export function readBootVisualSnapshot(): BootVisualSnapshot {
  if (typeof window === 'undefined') return { ...DEFAULT_SNAPSHOT };
  try {
    window.localStorage.removeItem(LEGACY_BOOT_VISUAL_STORAGE_KEY);
    const raw = window.localStorage.getItem(BOOT_VISUAL_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SNAPSHOT };
    const parsed = JSON.parse(raw) as Partial<BootVisualSnapshot>;
    let theme: ThemeMode = DEFAULT_SNAPSHOT.theme;
    if (parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system') {
      theme = parsed.theme;
    }
    const uiAccent: AccentColor = isAccentColor(parsed.uiAccent)
      ? parsed.uiAccent
      : DEFAULT_SNAPSHOT.uiAccent;
    const uiSkin: PoeticSkinId = normalizePoeticSkinId(parsed.uiSkin);
    const lang: Lang = parsed.lang === 'en' ? 'en' : 'zh';
    const startupAnimation =
      typeof parsed.startupAnimation === 'boolean'
        ? parsed.startupAnimation
        : DEFAULT_SNAPSHOT.startupAnimation;
    return { theme, uiAccent, uiSkin, lang, startupAnimation };
  } catch {
    return { ...DEFAULT_SNAPSHOT };
  }
}

/** 合并写入外观与开场动画快照，确保下次冷启动首帧零闪白 */
export function saveBootVisualSnapshot(patch: Partial<BootVisualSnapshot>): void {
  if (typeof window === 'undefined') return;
  try {
    const next: BootVisualSnapshot = {
      ...readBootVisualSnapshot(),
      ...patch,
    };
    window.localStorage.setItem(BOOT_VISUAL_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 忽略受限存储模式下的写入异常
  }
}

/** 读取当前是否启用了主窗口冷启动开场动画 */
export function isStartupAnimationEnabled(): boolean {
  return readBootVisualSnapshot().startupAnimation;
}

/** 更新启动开场动画开关偏好并广播给订阅组件 */
export function setStartupAnimationEnabled(enabled: boolean): void {
  saveBootVisualSnapshot({ startupAnimation: enabled });
  for (const fn of prefListeners) {
    fn(enabled);
  }
}

/** 订阅启动开场动画开关变更（用于设置页即时同步） */
export function subscribeStartupAnimationPref(listener: (enabled: boolean) => void): () => void {
  prefListeners.add(listener);
  return () => {
    prefListeners.delete(listener);
  };
}

/** 判断当前冷启动是否应自动播放开场动画（严格排除官网演示 iframe 与用户关闭态） */
export function shouldAutoPlayStartupSplash(): boolean {
  if (isWebsiteDemoMode()) return false;
  return isStartupAnimationEnabled();
}

/** 查询主工作台是否已完成数据初始化并完成首帧绘制 */
export function isWorkbenchReady(): boolean {
  return workbenchReadyFlag;
}

/** 通知开场动画主工作台已就绪，允许进入中心破界揭幕阶段 */
export function markWorkbenchReady(): void {
  if (workbenchReadyFlag) return;
  workbenchReadyFlag = true;
  for (const fn of readyListeners) {
    fn();
  }
  readyListeners.clear();
}

/** 订阅主工作台就绪事件（若已就绪则不重复挂起） */
export function subscribeWorkbenchReady(listener: () => void): () => void {
  if (workbenchReadyFlag) {
    return () => {};
  }
  readyListeners.add(listener);
  return () => {
    readyListeners.delete(listener);
  };
}

/** 触发一次即时开场动画预览重播（供设置页「预览开场」按钮调用） */
export function triggerStartupSplashReplay(): void {
  for (const fn of replayListeners) {
    fn();
  }
}

/** 订阅设置页触发的开场重播请求 */
export function subscribeStartupSplashReplay(listener: () => void): () => void {
  replayListeners.add(listener);
  return () => {
    replayListeners.delete(listener);
  };
}
