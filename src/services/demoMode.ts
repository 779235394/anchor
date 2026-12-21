import {
  DEFAULT_POETIC_SKIN,
  isAccentColor,
  normalizePoeticSkinId,
  type AccentColor,
  type Lang,
  type PoeticSkinId,
  type ThemeMode,
  type ViewKey,
} from '@/domain/types';

/**
 * 判断当前是否处于官网交互演示模式（严格排除桌面运行时，仅浏览器携带 `?demo=1` 时生效）。
 */
export function isWebsiteDemoMode(): boolean {
  if (typeof window === 'undefined' || '__TAURI_INTERNALS__' in window) return false;
  try {
    return new URLSearchParams(window.location.search).get('demo') === '1';
  } catch {
    return false;
  }
}

/**
 * 解析官网演示模式的初始查询参数（主题、诗境皮肤、强调色、语言与首屏视图）。
 */
export function getDemoQueryParams(): {
  theme: ThemeMode;
  uiAccent: AccentColor;
  uiSkin: PoeticSkinId;
  lang: Lang;
  view: ViewKey | null;
} {
  if (typeof window === 'undefined') {
    return {
      theme: 'dark',
      uiAccent: 'brass',
      uiSkin: DEFAULT_POETIC_SKIN,
      lang: 'zh',
      view: null,
    };
  }
  const params = new URLSearchParams(window.location.search);
  const rawTheme = params.get('theme');
  let theme: ThemeMode = 'dark';
  if (rawTheme === 'light' || rawTheme === 'dark') {
    theme = rawTheme;
  }

  const rawAccent = params.get('accent');
  const uiAccent: AccentColor = isAccentColor(rawAccent) ? rawAccent : 'brass';
  const uiSkin: PoeticSkinId = normalizePoeticSkinId(params.get('skin'));

  const lang: Lang = params.get('lang') === 'en' ? 'en' : 'zh';
  const rawView = params.get('view') as ViewKey | null;
  const validViews: ViewKey[] = [
    'tasks',
    'kanban',
    'schedule',
    'projects',
    'knowledge',
    'notes',
    'stickies',
    'review',
    'settings',
  ];
  const view = rawView && validViews.includes(rawView) ? rawView : null;
  return { theme, uiAccent, uiSkin, lang, view };
}
