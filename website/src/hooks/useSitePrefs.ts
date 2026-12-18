import { useEffect, useState, type MouseEvent } from 'react';
import type { AccentKey, Lang, ThemeMode } from '@/i18n/copy';

const THEME_KEY = 'anchor_site_theme';
const ACCENT_KEY = 'anchor_site_accent_v2';
const LEGACY_ACCENT_KEY = 'anchor_site_accent';
const LANG_KEY = 'anchor_site_lang';

const VALID_ACCENTS: AccentKey[] = ['brass', 'blue', 'chart', 'green', 'graphite'];

/** 读取初始主题：优先恢复本地缓存，否则跟随系统浅色偏好或默认深色 */
function getInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // 忽略无痕模式存储限制
  }
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches) {
    return 'light';
  }
  return 'dark';
}

/** 读取官网主题配色偏好并清理旧版缓存键 */
function getInitialAccent(): AccentKey {
  try {
    localStorage.removeItem(LEGACY_ACCENT_KEY);
    const saved = localStorage.getItem(ACCENT_KEY) as AccentKey | null;
    if (saved && VALID_ACCENTS.includes(saved)) return saved;
  } catch {
    // 忽略无痕模式存储限制
  }
  return 'brass';
}

/** 读取初始语言偏好：优先恢复本地缓存，否则按浏览器语言选择 */
function getInitialLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {
    // 忽略无痕模式存储限制
  }
  if (typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('en')) {
    return 'en';
  }
  return 'zh';
}

/** 官网深浅主题、五档强调色与双语偏好钩子（支持水波扩散切换） */
export function useSitePrefs() {
  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [accent, setAccent] = useState<AccentKey>(getInitialAccent);
  const [lang, setLang] = useState<Lang>(getInitialLang);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-accent', accent);
    root.lang = lang === 'zh' ? 'zh-CN' : 'en';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'light' ? '#E9F0F1' : '#151E26');
    }
    try {
      localStorage.setItem(THEME_KEY, theme);
      localStorage.setItem(ACCENT_KEY, accent);
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // 忽略无痕模式存储限制
    }
  }, [theme, accent, lang]);

  /** 切换深浅双模式，支持 View Transitions 过渡动效 */
  function toggleTheme(event?: MouseEvent<HTMLButtonElement>) {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const docWithVT = document as Document & {
      startViewTransition?: (cb: () => void) => { ready: Promise<void> };
    };

    if (!docWithVT.startViewTransition || reduced) {
      setTheme(next);
      return;
    }

    const rect = event?.currentTarget.getBoundingClientRect();
    const cx = rect ? rect.left + rect.width * 0.5 : window.innerWidth * 0.85;
    const cy = rect ? rect.top + rect.height * 0.5 : 32;
    const rad = Math.hypot(
      Math.max(cx, window.innerWidth - cx),
      Math.max(cy, window.innerHeight - cy),
    );

    const vt = docWithVT.startViewTransition(() => {
      document.documentElement.setAttribute('data-theme', next);
      setTheme(next);
    });
    vt.ready
      .then(() => {
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${cx}px ${cy}px)`,
              `circle(${rad}px at ${cx}px ${cy}px)`,
            ],
          },
          {
            duration: 520,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            pseudoElement: '::view-transition-new(root)',
          },
        );
      })
      .catch(() => {});
  }

  return {
    theme,
    setTheme,
    toggleTheme,
    accent,
    setAccent,
    lang,
    setLang,
    toggleLang: () => setLang((prev) => (prev === 'zh' ? 'en' : 'zh')),
  };
}
