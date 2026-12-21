import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Pause,
  Pencil,
  Pin,
  Play,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  MAX_CLIPBOARD_TITLE_CHARS,
  classifyTextSubKind,
  evaluateCatenaryPoint,
  filterClipboardItems,
  formatClipboardRelativeTime,
  getClipboardCardHeading,
  normalizeClipboardTitle,
  normalizeColorSwatch,
  sortClipboardItems,
  type ClipboardFilter,
  type ClipboardItem,
} from '@/domain/clipboard';
import {
  DEFAULT_POETIC_SKIN,
  normalizePoeticSkinId,
  type AccentColor,
  type Lang,
  type PoeticSkinId,
  type ThemeMode,
} from '@/domain/types';
import { applyPoeticAppearanceToRoot } from '@/domain/poeticThemes';
import {
  clipboardApi,
  invalidateClipboardAssetUrl,
  isClipboardAssetCached,
} from '@/services/clipboard';
import { screenshotApi } from '@/services/screenshot';
import { isMacPlatform, isTauriRuntime, storageApi } from '@/services/storage';

const CARD_WIDTH = 200;
const CARD_HEIGHT = 204;
const CARD_GAP = 22;
const CARD_STEP = CARD_WIDTH + CARD_GAP;
const STAGE_HEIGHT = 348;

/** 将诗境皮肤、明暗模式、主题色与语言同步应用到晾衣绳窗口文档根节点 */
function applyThemeToDocument(
  theme: ThemeMode,
  accent: AccentColor,
  uiSkin: PoeticSkinId,
  lang: Lang,
) {
  const resolved = applyPoeticAppearanceToRoot(document.documentElement, {
    uiSkin,
    theme,
    uiAccent: accent,
    lang,
  });
  document.documentElement.classList.add('ap-transparent-root');
  return resolved === 'dark';
}

interface ContextMenuState {
  item: ClipboardItem;
  x: number;
  y: number;
}

export const ClipboardClotheslineWindow: React.FC = () => {
  const [items, setItems] = useState<ClipboardItem[]>([]);
  const [filter, setFilter] = useState<ClipboardFilter>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [lang, setLang] = useState<Lang>('zh');
  const [themePref, setThemePref] = useState<ThemeMode>('system');
  const [accentPref, setAccentPref] = useState<AccentColor>('brass');
  const [skinPref, setSkinPref] = useState<PoeticSkinId>(DEFAULT_POETIC_SKIN);
  const [isDark, setIsDark] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [assetUrls, setAssetUrls] = useState<Record<string, string>>({});
  const [previewItem, setPreviewItem] = useState<ClipboardItem | null>(null);
  const [previewFullUrl, setPreviewFullUrl] = useState<string | null>(null);
  const [previewFullText, setPreviewFullText] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [editingTitle, setEditingTitle] = useState<{ id: string; value: string } | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [clearIncludeFavorites, setClearIncludeFavorites] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [stageWidth, setStageWidth] = useState(() =>
    typeof window !== 'undefined' ? Math.max(window.innerWidth, 640) : 1280,
  );
  // 桌面端预热隐藏态默认从不可见（opacity: 0）起势，避免呼出首帧闪出旧画面后再跌回 0
  const [entered, setEntered] = useState(() => !isTauriRuntime());
  const [scrollBucket, setScrollBucket] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const isComposingRef = useRef(false);
  const renameComposingRef = useRef(false);
  const blurReleaseTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const nowTickTimerRef = useRef<number | null>(null);
  const enterRafRef = useRef<number>(0);
  const focusTimerRef = useRef<number | null>(null);
  const visibleRef = useRef<boolean>(!isTauriRuntime());
  const visibilityEventSeenRef = useRef<boolean>(false);
  const dirtyWhileHiddenRef = useRef<boolean>(false);
  const hasLoadedOnceRef = useRef<boolean>(false);

  // 悬链线平滑物理状态（仅在需求驱动 rAF 中直接更新 DOM，不触发 React 逐帧重渲染）
  const scrollXRef = useRef(0);
  const targetScrollXRef = useRef(0);
  const swayRef = useRef(0);
  const scrollBucketRef = useRef(0);
  const rafIdRef = useRef(0);
  const stageWidthRef = useRef(stageWidth);
  stageWidthRef.current = stageWidth;
  const draggingRef = useRef({ active: false, moved: false, startX: 0, startScroll: 0 });
  const cardWrapperRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const cardBodyRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const hoveredIdRef = useRef<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);

  const isEn = lang === 'en';
  const isMac = isMacPlatform();

  const showToast = useCallback((msg: string, durationMs = 2200) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), durationMs);
  }, []);

  const syncStageWidth = useCallback(() => {
    const measured = Math.max(stageRef.current?.clientWidth || 0, window.innerWidth || 0);
    if (measured >= 320) {
      setStageWidth((prev) => (Math.abs(prev - measured) >= 1 ? measured : prev));
    }
  }, []);

  const filteredItems = useMemo(
    () => filterClipboardItems(sortClipboardItems(items), filter, query),
    [items, filter, query],
  );
  const filteredRef = useRef<ClipboardItem[]>(filteredItems);
  filteredRef.current = filteredItems;
  hoveredIdRef.current = hoveredId;
  selectedIdRef.current = selectedId;

  // 水平视口切片区间：只挂载视口内与左右各 4 张缓冲卡片；当列表缩短时同步把起始桶夹紧到合法区间避免白屏断层
  const { sliceStart, sliceEnd, visibleSlice } = useMemo(() => {
    const visibleSlots = Math.ceil(stageWidth / CARD_STEP) + 2;
    const overscan = 4;
    const maxValidBucket = Math.max(0, filteredItems.length - 1);
    const clampedBucket = Math.min(scrollBucket, maxValidBucket);
    const start = Math.max(0, clampedBucket - overscan);
    const end = Math.min(filteredItems.length, clampedBucket + visibleSlots + overscan);
    return {
      sliceStart: start,
      sliceEnd: end,
      visibleSlice: filteredItems.slice(start, end),
    };
  }, [filteredItems, scrollBucket, stageWidth]);

  const getMaxScroll = useCallback((count: number, w: number) => {
    const total = count * CARD_STEP + 96;
    return Math.max(0, total - w);
  }, []);

  /** 停止相对时间定时刷新（窗口隐藏时调用以实现零后台空转） */
  const stopNowTicker = useCallback(() => {
    if (nowTickTimerRef.current !== null) {
      window.clearInterval(nowTickTimerRef.current);
      nowTickTimerRef.current = null;
    }
  }, []);

  /** 启动 30 秒相对时间刷新定时器（仅在浮窗可见期间运行） */
  const startNowTicker = useCallback(() => {
    if (nowTickTimerRef.current !== null) return;
    nowTickTimerRef.current = window.setInterval(() => {
      if (visibleRef.current) {
        setNowMs(Date.now());
      }
    }, 30_000);
  }, []);

  /** 立即取消正在运行的 rAF 物理动画循环 */
  const stopLoop = useCallback(() => {
    if (rafIdRef.current !== 0) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
    }
  }, []);

  /** 执行单帧悬链线物理定位并在静止或隐藏时自动停帧 */
  const paintCardsFrame = useCallback(() => {
    const W = Math.max(stageRef.current?.clientWidth || 0, window.innerWidth || stageWidthRef.current);
    const list = filteredRef.current;
    const prev = scrollXRef.current;
    const diff = targetScrollXRef.current - prev;
    scrollXRef.current = Math.abs(diff) < 0.08 ? targetScrollXRef.current : prev + diff * 0.17;
    const delta = scrollXRef.current - prev;
    const targetSway = Math.max(-7, Math.min(7, -delta * 0.42));
    swayRef.current += (targetSway - swayRef.current) * 0.18;

    const nextBucket = Math.max(0, Math.floor(scrollXRef.current / CARD_STEP));
    if (nextBucket !== scrollBucketRef.current) {
      scrollBucketRef.current = nextBucket;
      setScrollBucket(nextBucket);
    }

    const totalContentW = list.length * CARD_STEP - CARD_GAP;
    const startX = totalContentW < W - 96 ? (W - totalContentW) / 2 : 52;

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const wrap = cardWrapperRefs.current.get(item.id);
      const body = cardBodyRefs.current.get(item.id);
      if (!wrap || !body) continue;

      const centerX = startX + i * CARD_STEP + CARD_WIDTH / 2 - scrollXRef.current;
      const pt = evaluateCatenaryPoint(centerX, W);
      const isHovered = hoveredIdRef.current === item.id;
      const isSelected = selectedIdRef.current === item.id;

      const angle = isHovered ? 0 : pt.tiltDeg + swayRef.current * 0.78;
      const scale = isHovered ? 1.045 : 1;
      const liftY = isHovered ? -5 : 0;

      wrap.style.transform = `translate3d(${(centerX - CARD_WIDTH / 2).toFixed(1)}px, ${(pt.y + liftY).toFixed(1)}px, 0)`;
      let zIndexStr = String(10 + (i % 10));
      if (isHovered) zIndexStr = '35';
      else if (isSelected) zIndexStr = '24';
      wrap.style.zIndex = zIndexStr;
      wrap.style.opacity = centerX < -90 || centerX > W + 90 ? '0' : '1';
      body.style.transform = `rotate(${angle.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
    }

    const settled =
      Math.abs(targetScrollXRef.current - scrollXRef.current) < 0.08 &&
      Math.abs(swayRef.current) < 0.03 &&
      !draggingRef.current.active;
    if (settled) {
      scrollXRef.current = targetScrollXRef.current;
      swayRef.current = 0;
    }
    return !settled;
  }, []);

  /** 幂等唤醒需求驱动的 rAF 动画循环（隐藏态直接忽略，静止后自动停帧） */
  const wakeLoop = useCallback(() => {
    if (!visibleRef.current || rafIdRef.current !== 0) return;
    const tick = () => {
      rafIdRef.current = 0;
      if (!visibleRef.current) return;
      const shouldContinue = paintCardsFrame();
      if (shouldContinue && visibleRef.current) {
        rafIdRef.current = requestAnimationFrame(tick);
      }
    };
    rafIdRef.current = requestAnimationFrame(tick);
  }, [paintCardsFrame]);

  const refreshItems = useCallback(async () => {
    const [list, stats] = await Promise.all([
      clipboardApi.listItems(),
      clipboardApi.getStats(),
    ]);
    hasLoadedOnceRef.current = true;
    dirtyWhileHiddenRef.current = false;
    setItems(list);
    setPaused(stats.paused);
    setNowMs(Date.now());
  }, []);

  /** 取消挂起的入场揭幕帧与搜索框延时聚焦，防止快速开关窗竞态 */
  const cancelPendingEnter = useCallback(() => {
    if (enterRafRef.current !== 0) {
      cancelAnimationFrame(enterRafRef.current);
      enterRafRef.current = 0;
    }
    if (focusTimerRef.current !== null) {
      window.clearTimeout(focusTimerRef.current);
      focusTimerRef.current = null;
    }
  }, []);

  /** 在窗口宽度与卡片几何坐标全部同步就位后，单向平滑揭幕至可见态（严禁从 1 回落到 0 引起闪动） */
  const scheduleEnterReveal = useCallback(() => {
    if (enterRafRef.current !== 0) {
      cancelAnimationFrame(enterRafRef.current);
      enterRafRef.current = 0;
    }
    syncStageWidth();
    paintCardsFrame();
    enterRafRef.current = requestAnimationFrame(() => {
      enterRafRef.current = 0;
      if (!visibleRef.current) return;
      syncStageWidth();
      paintCardsFrame();
      setEntered(true);
      wakeLoop();
    });
  }, [paintCardsFrame, syncStageWidth, wakeLoop]);

  // 加载初始配置并订阅后端窗口事件（预热隐藏态零空转、零多余拉取，同时严防异步竞态与监听泄漏）
  useEffect(() => {
    let disposed = false;
    let unlistenShown: (() => void) | null = null;
    let unlistenHidden: (() => void) | null = null;
    let unlistenUpdated: (() => void) | null = null;
    let unlistenPrefs: (() => void) | null = null;

    storageApi.getAppConfig().then((cfg) => {
      if (disposed) return;
      const nextSkin = normalizePoeticSkinId(cfg.uiSkin);
      setLang(cfg.lang);
      setThemePref(cfg.theme);
      setAccentPref(cfg.uiAccent);
      setSkinPref(nextSkin);
      setIsDark(applyThemeToDocument(cfg.theme, cfg.uiAccent, nextSkin, cfg.lang));
    });

    // 探测当前窗口初始可见性：若期间已收到 shown/hidden 事件则不再用过期探测结果覆写
    if (isTauriRuntime()) {
      void getCurrentWebviewWindow()
        .isVisible()
        .then((vis) => {
          if (disposed || visibilityEventSeenRef.current) return;
          visibleRef.current = vis;
          if (vis) {
            startNowTicker();
            void refreshItems()
              .catch(() => {})
              .finally(() => {
                if (!disposed && visibleRef.current) {
                  scheduleEnterReveal();
                }
              });
          }
        })
        .catch(() => {
          if (disposed || visibilityEventSeenRef.current) return;
          visibleRef.current = false;
        });
    } else {
      visibleRef.current = true;
      startNowTicker();
      void refreshItems().then(() => {
        if (!disposed) wakeLoop();
      });
    }

    clipboardApi.onShown((payload) => {
      if (disposed) return;
      visibilityEventSeenRef.current = true;
      visibleRef.current = true;
      cancelPendingEnter();
      setPaused(payload.paused);
      setPreviewItem(null);
      setPreviewFullText(null);
      setContextMenu(null);
      setEditingTitle(null);
      setClearConfirmOpen(false);
      setClearIncludeFavorites(false);
      setQuery('');
      setFilter('all');
      scrollXRef.current = 0;
      targetScrollXRef.current = 0;
      scrollBucketRef.current = 0;
      setScrollBucket(0);
      swayRef.current = 4.5;
      startNowTicker();
      if (!hasLoadedOnceRef.current || dirtyWhileHiddenRef.current) {
        // 首次呼出或隐藏期间剪贴板有新条目时，先等本地列表就位再单向滑入，杜绝空绳/旧卡片首帧跳变
        void refreshItems()
          .catch(() => {})
          .finally(() => {
            if (!disposed && visibleRef.current) {
              scheduleEnterReveal();
            }
          });
      } else {
        setNowMs(Date.now());
        scheduleEnterReveal();
      }
      focusTimerRef.current = window.setTimeout(() => {
        focusTimerRef.current = null;
        if (disposed || !visibleRef.current) return;
        syncStageWidth();
        searchInputRef.current?.focus();
        wakeLoop();
      }, 50);
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlistenShown = fn;
    });

    clipboardApi.onHidden(() => {
      if (disposed) return;
      visibilityEventSeenRef.current = true;
      visibleRef.current = false;
      cancelPendingEnter();
      stopLoop();
      stopNowTicker();
      // 隐藏瞬间零过渡复位至不可见起势并归零滚动/筛选，杜绝下次呼出首帧闪出上次旧画面
      setEntered(false);
      setPreviewItem(null);
      setPreviewFullText(null);
      setContextMenu(null);
      setEditingTitle(null);
      setClearConfirmOpen(false);
      setClearIncludeFavorites(false);
      setQuery('');
      setFilter('all');
      scrollXRef.current = 0;
      targetScrollXRef.current = 0;
      scrollBucketRef.current = 0;
      setScrollBucket(0);
      swayRef.current = 0;
      paintCardsFrame();
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlistenHidden = fn;
    });

    clipboardApi.onUpdated((stats) => {
      if (disposed) return;
      setPaused(stats.paused);
      if (!visibleRef.current) {
        // 隐藏期间仅记录脏标，待下次呼出时合并拉取，杜绝后台每次复制触发无效 IPC 与重绘
        dirtyWhileHiddenRef.current = true;
        return;
      }
      void clipboardApi.listItems().then((list) => {
        if (disposed) return;
        if (!visibleRef.current) {
          // 请求返回前窗口恰好隐藏，置脏标确保下次呼出补拉最新列表不丢条目
          dirtyWhileHiddenRef.current = true;
          return;
        }
        hasLoadedOnceRef.current = true;
        dirtyWhileHiddenRef.current = false;
        setItems(list);
        setNowMs(Date.now());
        wakeLoop();
      });
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlistenUpdated = fn;
    });

    clipboardApi.onPrefsChanged((prefs) => {
      if (disposed) return;
      const nextSkin = normalizePoeticSkinId(prefs.uiSkin);
      setLang(prefs.lang);
      setThemePref(prefs.theme);
      setAccentPref(prefs.uiAccent);
      setSkinPref(nextSkin);
      setIsDark(applyThemeToDocument(prefs.theme, prefs.uiAccent, nextSkin, prefs.lang));
    }).then((fn) => {
      if (disposed) {
        fn();
        return;
      }
      unlistenPrefs = fn;
    });

    return () => {
      disposed = true;
      cancelPendingEnter();
      stopLoop();
      stopNowTicker();
      unlistenShown?.();
      unlistenHidden?.();
      unlistenUpdated?.();
      unlistenPrefs?.();
    };
  }, [
    cancelPendingEnter,
    paintCardsFrame,
    refreshItems,
    scheduleEnterReveal,
    startNowTicker,
    stopLoop,
    stopNowTicker,
    syncStageWidth,
    wakeLoop,
  ]);

  // 晾衣绳浮窗仅在原生「海月潮生」跟随系统外观时监听 OS 深浅色变化实时更新
  useEffect(() => {
    if (skinPref !== 'nautical' || themePref !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setIsDark(applyThemeToDocument('system', accentPref, skinPref, lang));
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [skinPref, themePref, accentPref, lang]);

  // Suppress blur-hide using a primitive boolean so typing in `editingTitle` NEVER flaps
  // `setBlurSuppressed(false -> true)` per keystroke, with a brief grace period on release.
  const isBlurSuppressed = Boolean(contextMenu || clearConfirmOpen || editingTitle);
  useEffect(() => {
    if (blurReleaseTimerRef.current) {
      window.clearTimeout(blurReleaseTimerRef.current);
      blurReleaseTimerRef.current = null;
    }
    if (isBlurSuppressed) {
      void clipboardApi.setBlurSuppressed(true);
    } else {
      blurReleaseTimerRef.current = window.setTimeout(() => {
        blurReleaseTimerRef.current = null;
        void clipboardApi.setBlurSuppressed(false);
      }, 180);
    }
    return () => {
      if (blurReleaseTimerRef.current) {
        window.clearTimeout(blurReleaseTimerRef.current);
        blurReleaseTimerRef.current = null;
      }
    };
  }, [isBlurSuppressed]);

  // 筛选结果变化时保持选中项有效，并同步夹紧当前与目标滚动偏移及视口桶，避免列表骤减产生白屏断层
  useEffect(() => {
    if (filteredItems.length === 0) {
      setSelectedId(null);
      scrollXRef.current = 0;
      targetScrollXRef.current = 0;
      if (scrollBucketRef.current !== 0) {
        scrollBucketRef.current = 0;
        setScrollBucket(0);
      }
      return;
    }
    if (!selectedId || !filteredItems.some((it) => it.id === selectedId)) {
      setSelectedId(filteredItems[0].id);
    }
    const maxS = getMaxScroll(filteredItems.length, stageWidth);
    targetScrollXRef.current = Math.max(0, Math.min(maxS, targetScrollXRef.current));
    if (scrollXRef.current > maxS) {
      scrollXRef.current = maxS;
      const nextBucket = Math.max(0, Math.floor(scrollXRef.current / CARD_STEP));
      if (nextBucket !== scrollBucketRef.current) {
        scrollBucketRef.current = nextBucket;
        setScrollBucket(nextBucket);
      }
    }
    wakeLoop();
  }, [filteredItems, selectedId, stageWidth, getMaxScroll, wakeLoop]);

  const assetUrlsRef = useRef<Record<string, string>>(assetUrls);
  assetUrlsRef.current = assetUrls;
  const retriedAssetsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    retriedAssetsRef.current.clear();
  }, [items]);

  /** 卡片缩略图或图标因缓存淘汰加载失败时失效旧 URL 并自动重新拉取一次（单路径最多重试一次防死循环） */
  const reloadEvictedAsset = useCallback((relPath: string) => {
    if (retriedAssetsRef.current.has(relPath)) return;
    retriedAssetsRef.current.add(relPath);
    invalidateClipboardAssetUrl(relPath);
    void clipboardApi.readAssetUrl(relPath).then((url) => {
      if (!url) return;
      setAssetUrls((prev) => (prev[relPath] === url ? prev : { ...prev, [relPath]: url }));
    });
  }, []);

  // 按当前筛选结果与选中视口范围按需懒加载缩略图与来源图标；单次需求量严格小于 LRU 上限且不依赖 assetUrls，杜绝缓存淘汰循环抖动
  useEffect(() => {
    let cancelled = false;
    const MAX_BATCH_ASSETS = 120;
    const needed = new Set<string>();
    const currentUrls = assetUrlsRef.current;
    const selIdx = selectedId ? filteredItems.findIndex((it) => it.id === selectedId) : 0;
    const centerIdx = selIdx >= 0 ? selIdx : 0;
    const winStart = Math.max(0, centerIdx - 20);
    const winEnd = Math.min(filteredItems.length, centerIdx + 28);
    const candidates = [
      ...filteredItems.slice(sliceStart, sliceEnd),
      ...filteredItems.slice(winStart, winEnd),
      ...filteredItems.slice(0, 16),
    ];

    for (const item of candidates) {
      if (needed.size >= MAX_BATCH_ASSETS) break;
      if (item.thumbRelPath) {
        const curUrl = currentUrls[item.thumbRelPath];
        if (!curUrl || !isClipboardAssetCached(item.thumbRelPath, curUrl)) {
          needed.add(item.thumbRelPath);
        }
      }
      if (needed.size >= MAX_BATCH_ASSETS) break;
      if (item.sourceAppIconRelPath) {
        const curIcon = currentUrls[item.sourceAppIconRelPath];
        if (!curIcon || !isClipboardAssetCached(item.sourceAppIconRelPath, curIcon)) {
          needed.add(item.sourceAppIconRelPath);
        }
      }
    }
    if (needed.size === 0) return;
    Promise.all(
      Array.from(needed).map(async (rel) => {
        const url = await clipboardApi.readAssetUrl(rel);
        return [rel, url] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      setAssetUrls((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const [rel, url] of entries) {
          if (url && next[rel] !== url) {
            next[rel] = url;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [filteredItems, selectedId, sliceStart, sliceEnd]);

  // 预览弹窗打开时按需加载原图或超过 16 KB 的外置完整文本（仅依赖条目标识与路径，避免收藏或重命名引起闪烁重拉）
  const previewItemId = previewItem?.id ?? null;
  const previewItemKind = previewItem?.kind ?? null;
  const previewImageRelPath = previewItem?.imageRelPath ?? null;
  const previewTextRelPath = previewItem?.textRelPath ?? null;
  useEffect(() => {
    let cancelled = false;
    if (!previewItemId || !previewItemKind) {
      setPreviewFullUrl(null);
      setPreviewFullText(null);
      return;
    }
    if (previewItemKind === 'image') {
      setPreviewFullText(null);
      if (!previewImageRelPath) {
        setPreviewFullUrl(null);
        return;
      }
      clipboardApi.readAssetUrl(previewImageRelPath).then((url) => {
        if (!cancelled) setPreviewFullUrl(url);
      });
      return () => {
        cancelled = true;
      };
    }
    setPreviewFullUrl(null);
    if (!previewTextRelPath) {
      setPreviewFullText(null);
      return;
    }
    setPreviewFullText(null);
    clipboardApi
      .readItemText(previewItemId)
      .then((fullText) => {
        if (!cancelled) setPreviewFullText(fullText);
      })
      .catch(() => {
        if (!cancelled) {
          showToast(
            isEn
              ? 'Full text cache file is missing; showing truncated preview only.'
              : '原文本缓存文件已丢失，当前仅展示前 2000 字预览',
            3200,
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewItemId, previewItemKind, previewImageRelPath, previewTextRelPath, isEn, showToast]);

  // Permanent ResizeObserver + window resize listener on the stable (never-remounted) stageRef
  useEffect(() => {
    syncStageWidth();
    const el = stageRef.current;
    const ro = el ? new ResizeObserver(syncStageWidth) : null;
    if (el && ro) ro.observe(el);
    window.addEventListener('resize', syncStageWidth);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', syncStageWidth);
    };
  }, [syncStageWidth]);

  // 切片区间、卡片数据、悬停或选中变化时立即同步新挂载卡片位置并按需唤醒一帧绘制
  useLayoutEffect(() => {
    if (!visibleRef.current) return;
    paintCardsFrame();
    wakeLoop();
  }, [visibleSlice, hoveredId, selectedId, stageWidth, paintCardsFrame, wakeLoop]);

  const centerCardByIndex = useCallback(
    (idx: number, count: number, snapBucket = false) => {
      const W = Math.max(stageRef.current?.clientWidth || 0, window.innerWidth || stageWidth);
      const maxS = getMaxScroll(count, W);
      const desired = idx * CARD_STEP + CARD_WIDTH / 2 + 52 - W / 2;
      const clamped = Math.max(0, Math.min(maxS, desired));
      targetScrollXRef.current = clamped;
      if (snapBucket) {
        scrollXRef.current = clamped;
        const nextBucket = Math.max(0, Math.floor(clamped / CARD_STEP));
        if (nextBucket !== scrollBucketRef.current) {
          scrollBucketRef.current = nextBucket;
          setScrollBucket(nextBucket);
        }
      }
      wakeLoop();
    },
    [stageWidth, getMaxScroll, wakeLoop],
  );

  // Actions
  const handleDirectPaste = useCallback(
    async (item: ClipboardItem) => {
      setContextMenu(null);
      setPreviewItem(null);
      try {
        const res = await clipboardApi.pasteItem(item.id);
        if (res.copied && !res.autoPasted && res.needsAccessibilityPermission) {
          const pasteKey = isMac ? '⌘V' : 'Ctrl+V';
          showToast(
            isEn
              ? `Copied! Press ${pasteKey} to paste (grant Accessibility to auto-paste).`
              : `已写入剪贴板，请按 ${pasteKey} 粘贴（授权辅助功能后即可点击直贴）`,
            3200,
          );
        }
      } catch (err) {
        showToast(String(err));
      }
    },
    [isEn, showToast],
  );

  const handleCopyOnly = useCallback(
    async (item: ClipboardItem) => {
      setContextMenu(null);
      try {
        await clipboardApi.copyItem(item.id);
        await clipboardApi.hideWindow();
      } catch (err) {
        showToast(String(err));
      }
    },
    [showToast],
  );

  const handleToggleFavorite = useCallback(
    async (item: ClipboardItem) => {
      setContextMenu(null);
      try {
        const updated = await clipboardApi.toggleFavorite(item.id);
        setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
        if (previewItem?.id === updated.id) setPreviewItem(updated);
        showToast(
          updated.favorite
            ? isEn
              ? 'Starred (exempt from auto-expiration)'
              : '已收藏（免自动过期清理）'
            : isEn
              ? 'Removed from Favorites'
              : '已取消收藏',
        );
      } catch (err) {
        showToast(String(err));
      }
    },
    [isEn, previewItem, showToast],
  );

  const handleDeleteItem = useCallback(
    async (item: ClipboardItem) => {
      setContextMenu(null);
      if (editingTitle?.id === item.id) setEditingTitle(null);
      try {
        await clipboardApi.deleteItem(item.id);
        setItems((prev) => prev.filter((x) => x.id !== item.id));
        if (previewItem?.id === item.id) setPreviewItem(null);
      } catch (err) {
        showToast(String(err));
      }
    },
    [editingTitle, previewItem, showToast],
  );

  const startRenameItem = useCallback(
    (item: ClipboardItem) => {
      void clipboardApi.setBlurSuppressed(true);
      setContextMenu(null);
      setSelectedId(item.id);
      const idx = filteredRef.current.findIndex((it) => it.id === item.id);
      if (idx >= 0) {
        centerCardByIndex(idx, filteredRef.current.length, true);
      }
      renameComposingRef.current = false;
      setEditingTitle({ id: item.id, value: item.title ?? '' });
      window.setTimeout(() => {
        const input = renameInputRef.current;
        if (input) {
          input.focus();
          input.select();
        }
      }, 24);
    },
    [centerCardByIndex],
  );

  const cancelRename = useCallback(() => {
    setEditingTitle(null);
    window.setTimeout(() => {
      if (!previewItem) searchInputRef.current?.focus();
    }, 30);
  }, [previewItem]);

  const commitRename = useCallback(async () => {
    if (!editingTitle) return;
    const { id, value } = editingTitle;
    const prevItem = items.find((it) => it.id === id);
    const prevNormalized = normalizeClipboardTitle(prevItem?.title);
    const nextNormalized = normalizeClipboardTitle(value);

    setEditingTitle(null);

    if (prevNormalized === nextNormalized) {
      if (!previewItem) searchInputRef.current?.focus();
      return;
    }

    try {
      const updated = await clipboardApi.renameItem(id, nextNormalized ?? null);
      setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
      if (previewItem?.id === updated.id) setPreviewItem(updated);
      showToast(
        nextNormalized
          ? isEn
            ? `Renamed to "${nextNormalized}"`
            : `已命名为「${nextNormalized}」`
          : isEn
            ? 'Reset to default name'
            : '已恢复默认名称',
      );
    } catch (err) {
      showToast(String(err));
    } finally {
      if (!previewItem) {
        window.setTimeout(() => searchInputRef.current?.focus(), 20);
      }
    }
  }, [editingTitle, items, previewItem, isEn, showToast]);

  const handleScreenPinImage = useCallback(
    async (item: ClipboardItem) => {
      if (item.kind !== 'image') return;
      setContextMenu(null);
      setPreviewItem(null);
      try {
        await screenshotApi.pinClipboardImage(item.id);
      } catch (err) {
        showToast(String(err), 3000);
      }
    },
    [showToast],
  );

  const handleTogglePause = useCallback(async () => {
    const next = !paused;
    await clipboardApi.setPaused(next);
    setPaused(next);
    showToast(
      next
        ? isEn
          ? 'Clipboard recording paused'
          : '已暂停剪贴板记录'
        : isEn
          ? 'Clipboard recording resumed'
          : '已恢复剪贴板记录',
    );
  }, [paused, isEn, showToast]);

  const handleConfirmClear = useCallback(async () => {
    try {
      const removed = await clipboardApi.clearHistory(clearIncludeFavorites);
      setClearConfirmOpen(false);
      setClearIncludeFavorites(false);
      await refreshItems();
      showToast(
        isEn ? `Cleared ${removed} cached items` : `已清理 ${removed} 条剪贴板缓存`,
      );
    } catch (err) {
      showToast(String(err));
    }
  }, [clearIncludeFavorites, isEn, refreshItems, showToast]);

  // Global keyboard shortcuts inside the clothesline window
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (editingTitle) return;
      if (isComposingRef.current || e.isComposing) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      const list = filteredRef.current;
      const idx = list.findIndex((it) => it.id === selectedIdRef.current);
      const activeItem = idx >= 0 ? list[idx] : list[0] ?? null;
      const inSearch = document.activeElement === searchInputRef.current;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (previewItem) {
          setPreviewItem(null);
        } else if (contextMenu) {
          setContextMenu(null);
        } else if (clearConfirmOpen) {
          setClearConfirmOpen(false);
        } else if (query) {
          setQuery('');
        } else {
          void clipboardApi.hideWindow();
        }
        return;
      }

      if (clearConfirmOpen) return;

      if ((e.key === 'F2' || (mod && (e.key === 'r' || e.key === 'R'))) && activeItem) {
        e.preventDefault();
        startRenameItem(previewItem ?? activeItem);
        return;
      }

      if (mod && e.key >= '1' && e.key <= '9') {
        const target = list[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          void handleDirectPaste(target);
        }
        return;
      }

      if (mod && (e.key === 'p' || e.key === 'P')) {
        if (activeItem && activeItem.kind === 'image') {
          e.preventDefault();
          void handleScreenPinImage(activeItem);
        }
        return;
      }

      if (e.code === 'Space' && (mod || !inSearch || query.length === 0)) {
        if (activeItem) {
          e.preventDefault();
          setPreviewItem((cur) => (cur?.id === activeItem.id ? null : activeItem));
        }
        return;
      }

      if (e.key === 'Enter' && activeItem) {
        e.preventDefault();
        void handleDirectPaste(activeItem);
        return;
      }

      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && list.length > 0) {
        if (!inSearch || query.length === 0 || mod) {
          e.preventDefault();
          const curIdx = idx >= 0 ? idx : 0;
          const nextIdx =
            e.key === 'ArrowRight'
              ? Math.min(list.length - 1, curIdx + 1)
              : Math.max(0, curIdx - 1);
          const nextItem = list[nextIdx];
          setSelectedId(nextItem.id);
          centerCardByIndex(nextIdx, list.length);
          if (previewItem) setPreviewItem(nextItem);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isMac,
    editingTitle,
    previewItem,
    contextMenu,
    clearConfirmOpen,
    query,
    handleDirectPaste,
    handleScreenPinImage,
    startRenameItem,
    centerCardByIndex,
  ]);

  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      if (previewItem || clearConfirmOpen) return;
      const W = Math.max(stageRef.current?.clientWidth || 0, window.innerWidth || stageWidth);
      const maxS = getMaxScroll(filteredRef.current.length, W);
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      targetScrollXRef.current = Math.max(0, Math.min(maxS, targetScrollXRef.current + delta * 1.1));
      wakeLoop();
    },
    [previewItem, clearConfirmOpen, stageWidth, getMaxScroll, wakeLoop],
  );

  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button') || target.closest('input') || target.closest('[data-interactive]')) {
      return;
    }
    draggingRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startScroll: targetScrollXRef.current,
    };
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current.active) return;
      const dx = e.clientX - draggingRef.current.startX;
      if (Math.abs(dx) > 5) draggingRef.current.moved = true;
      const W = Math.max(stageRef.current?.clientWidth || 0, window.innerWidth || stageWidth);
      const maxS = getMaxScroll(filteredRef.current.length, W);
      targetScrollXRef.current = Math.max(
        0,
        Math.min(maxS, draggingRef.current.startScroll - dx),
      );
      wakeLoop();
    };
    const onUp = () => {
      if (!draggingRef.current.active) return;
      draggingRef.current.active = false;
      wakeLoop();
      window.setTimeout(() => {
        draggingRef.current.moved = false;
      }, 30);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [stageWidth, getMaxScroll, wakeLoop]);

  // Exact full-monitor SVG catenary rope geometry synced 1:1 with `evaluateCatenaryPoint`
  const ropePath = useMemo(() => {
    const pt = evaluateCatenaryPoint(stageWidth / 2, stageWidth);
    return `M 0 ${pt.yEdge} Q ${stageWidth / 2} ${pt.yCtrl} ${stageWidth} ${pt.yEdge}`;
  }, [stageWidth]);

  const filterOptions: Array<{ key: ClipboardFilter; label: string }> = [
    { key: 'all', label: isEn ? 'All' : '全部' },
    { key: 'text', label: isEn ? 'Text' : '文本' },
    { key: 'image', label: isEn ? 'Image' : '图片' },
    { key: 'favorite', label: isEn ? '★ Starred' : '★ 收藏' },
  ];

  const renderCardTypeLabel = (item: ClipboardItem): string => {
    if (item.kind === 'image') return isEn ? 'Image' : '图片';
    const sub = item.subKind || classifyTextSubKind(item.text || '');
    if (sub === 'url') return isEn ? 'Link' : '链接';
    if (sub === 'color') return isEn ? 'Color' : '色值';
    return isEn ? 'Text' : '文本';
  };

  return (
    <div
      ref={stageRef}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onClick={(e) => {
        const target = e.target as HTMLElement;
        if (editingTitle) {
          if (!target.closest('[data-rename-editor]')) {
            void commitRename();
          }
          return;
        }
        if (contextMenu) {
          setContextMenu(null);
          return;
        }
        if (
          !draggingRef.current.moved &&
          !target.closest('[data-clip-card]') &&
          !target.closest('[data-interactive]')
        ) {
          void clipboardApi.hideWindow();
        }
      }}
      className="relative w-screen h-screen overflow-hidden select-none"
      style={{
        background: 'transparent',
      }}
    >
      {/* Animated Inner Stage (keeps stageRef permanently mounted for ResizeObserver!) */}
      <div
        className="relative w-full h-full"
        style={{
          transform: entered ? 'translateY(0)' : 'translateY(-10px)',
          opacity: entered ? 1 : 0,
          transition: entered
            ? 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 150ms ease-out'
            : 'none',
          willChange: 'transform, opacity',
        }}
      >
        {/* Top Center Floating Control Capsule（G3 液态玻璃 + 镜头筛选分段） */}
        <div className="absolute inset-x-0 top-2.5 z-40 flex justify-center px-4 pointer-events-none">
          <div
            data-interactive
            className="pointer-events-auto ap-lg ap-lg-thick flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-xs"
            style={{
              color: 'var(--text-1)',
              boxShadow: 'var(--shadow-float)',
            }}
          >
            {/* Search Box（G2 浅槽） */}
            <div
              className="flex items-center gap-1.5 pl-2 pr-2 py-0.5 rounded-full"
              style={{
                background: 'var(--field)',
                border: '0.5px solid var(--hairline-soft)',
              }}
            >
              <Search className="w-3.5 h-3.5 opacity-55 shrink-0" />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  scrollXRef.current = 0;
                  targetScrollXRef.current = 0;
                  if (scrollBucketRef.current !== 0) {
                    scrollBucketRef.current = 0;
                    setScrollBucket(0);
                  }
                  wakeLoop();
                }}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false;
                }}
                placeholder={isEn ? 'Search name, text, or app...' : '搜索名称、文本或来源...'}
                className="bg-transparent outline-none w-32 sm:w-40 text-xs"
                style={{ color: 'inherit' }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  className="opacity-55 hover:opacity-100 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* 4 Lightweight Filter Pills: All / Text / Image / Starred */}
            <div
              className="flex items-center gap-0.5 p-0.5 rounded-full"
              style={{ background: 'var(--field)' }}
            >
              {filterOptions.map((opt) => {
                const active = filter === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => {
                      setFilter(opt.key);
                      scrollXRef.current = 0;
                      targetScrollXRef.current = 0;
                      if (scrollBucketRef.current !== 0) {
                        scrollBucketRef.current = 0;
                        setScrollBucket(0);
                      }
                      wakeLoop();
                      searchInputRef.current?.focus();
                    }}
                    className={`px-2.5 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                      active ? 'ap-lg ap-lg-lens' : ''
                    }`}
                    style={{
                      color: active ? 'var(--accent)' : 'var(--text-2)',
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {/* Right Controls: Pause Toggle & One-Click Clear */}
            <div
              className="flex items-center gap-1 pl-2 border-l"
              style={{ borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.10)' }}
            >
              <button
                type="button"
                onClick={() => void handleTogglePause()}
                title={
                  paused
                    ? isEn
                      ? 'Resume recording'
                      : '恢复记录'
                    : isEn
                      ? 'Pause recording'
                      : '暂停记录'
                }
                className="px-2 py-1 rounded-full hover:bg-black/8 dark:hover:bg-white/10 transition-colors cursor-pointer flex items-center gap-1"
              >
                <span
                  className="w-1.5 h-1.5 rounded-full"
                  style={{ background: paused ? '#f59e0b' : '#10b981' }}
                />
                {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                <span className="hidden sm:inline">
                  {paused
                    ? isEn
                      ? 'Paused'
                      : '已暂停'
                    : isEn
                      ? 'Recording'
                      : '记录中'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setClearIncludeFavorites(false);
                  setClearConfirmOpen(true);
                }}
                title={isEn ? 'Clear clipboard cache' : '一键清理剪贴板缓存'}
                className="p-1.5 rounded-full hover:bg-rose-500/15 hover:text-rose-500 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Full-Width Natural Catenary SVG Clothesline Rope (high-contrast on any desktop wallpaper) */}
        <svg
          width={stageWidth}
          height={STAGE_HEIGHT}
          viewBox={`0 0 ${stageWidth} ${STAGE_HEIGHT}`}
          className="absolute top-0 left-0 pointer-events-none z-10 overflow-visible"
        >
          <defs>
            <linearGradient id="anchorRopeGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#b08457" stopOpacity="0.82" />
              <stop offset="18%" stopColor="#d8ab7e" stopOpacity="0.98" />
              <stop offset="50%" stopColor="#ecc79c" stopOpacity="1" />
              <stop offset="82%" stopColor="#d8ab7e" stopOpacity="0.98" />
              <stop offset="100%" stopColor="#b08457" stopOpacity="0.82" />
            </linearGradient>
            <filter id="anchorRopeShadow" x="-5%" y="-40%" width="110%" height="220%">
              <feDropShadow dx="0" dy="2.5" stdDeviation="2.2" floodColor="#000000" floodOpacity="0.45" />
            </filter>
          </defs>
          {/* Subtle dark under-stroke guarantees rope clarity over bright white windows */}
          <path
            d={ropePath}
            fill="none"
            stroke="rgba(30, 20, 10, 0.42)"
            strokeWidth="5.2"
            strokeLinecap="round"
          />
          {/* Main warm woven clothesline cord */}
          <path
            d={ropePath}
            fill="none"
            stroke="url(#anchorRopeGrad)"
            strokeWidth="3.6"
            strokeLinecap="round"
            filter="url(#anchorRopeShadow)"
          />
          {/* Braided twine specular highlight */}
          <path
            d={ropePath}
            fill="none"
            stroke="rgba(255, 250, 240, 0.62)"
            strokeWidth="1.2"
            strokeDasharray="5 5"
            strokeLinecap="round"
          />
        </svg>

        {/* 悬挂卡片层（围绕当前滚动桶进行水平视口切片渲染） */}
        <div className="absolute inset-0 z-20 overflow-hidden">
          {visibleSlice.map((item, localIdx) => {
            const idx = sliceStart + localIdx;
            const isSelected = item.id === selectedId;
            const isImage = item.kind === 'image';
            const thumbUrl = item.thumbRelPath ? assetUrls[item.thumbRelPath] : undefined;
            const iconUrl = item.sourceAppIconRelPath
              ? assetUrls[item.sourceAppIconRelPath]
              : undefined;
            const subKind = item.subKind || (item.text ? classifyTextSubKind(item.text) : 'plain');
            const swatch = subKind === 'color' && item.text ? normalizeColorSwatch(item.text) : null;
            const relTime = formatClipboardRelativeTime(item.updatedAt, nowMs, lang);
            const footerLabel = isImage
              ? `${item.imageWidth ?? 0} × ${item.imageHeight ?? 0}`
              : isEn
                ? `${item.charCount ?? 0} chars`
                : `${item.charCount ?? 0} 个字符`;
            let cardBorder = '1.5px solid rgba(15,23,42,0.12)';
            if (isSelected) {
              cardBorder = '2px solid var(--accent)';
            } else if (isDark) {
              cardBorder = '1.5px solid rgba(176,212,235,0.18)';
            }

            return (
              <div
                key={item.id}
                data-clip-card
                ref={(el) => {
                  if (el) cardWrapperRefs.current.set(item.id, el);
                  else cardWrapperRefs.current.delete(item.id);
                }}
                onMouseEnter={() => setHoveredId(item.id)}
                onMouseLeave={() => setHoveredId((cur) => (cur === item.id ? null : cur))}
                onClick={(e) => {
                  e.stopPropagation();
                  if (draggingRef.current.moved) return;
                  if (editingTitle) {
                    if (editingTitle.id !== item.id) {
                      void commitRename();
                    }
                    return;
                  }
                  setSelectedId(item.id);
                  void handleDirectPaste(item);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelectedId(item.id);
                  setContextMenu({
                    item,
                    x: Math.min(e.clientX, stageWidth - 180),
                    y: Math.min(e.clientY, 175),
                  });
                }}
                className="absolute top-0 left-0 will-change-transform"
              >
                <div className="flex flex-col items-center">
                  {/* Wooden Clothespin (Warm Gold when Starred) */}
                  <div
                    className="relative z-20 pointer-events-none"
                    style={{
                      width: 15,
                      height: 28,
                      marginTop: -12,
                      borderRadius: '4px 4px 2.5px 2.5px',
                      background: item.favorite
                        ? 'linear-gradient(90deg, #d97706 0%, #fbbf24 46%, #f59e0b 78%, #b45309 100%)'
                        : 'linear-gradient(90deg, #c69362 0%, #ecc698 44%, #d4a16e 74%, #a87547 100%)',
                      border: item.favorite
                        ? '1px solid rgba(146, 64, 14, 0.65)'
                        : '1px solid rgba(92, 57, 24, 0.45)',
                      boxShadow:
                        '0 4px 8px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.50)',
                    }}
                  >
                    <div
                      style={{
                        position: 'absolute',
                        left: 2,
                        right: 2,
                        top: 11,
                        height: 3,
                        borderRadius: 99,
                        background: 'linear-gradient(90deg, #94a3b8, #f1f5f9, #64748b)',
                      }}
                    />
                  </div>

                  {/* Paste-Style Card Body */}
                  <div
                    ref={(el) => {
                      if (el) cardBodyRefs.current.set(item.id, el);
                      else cardBodyRefs.current.delete(item.id);
                    }}
                    className="group relative flex flex-col overflow-hidden cursor-pointer transition-[transform,box-shadow,border-color] duration-200"
                    style={{
                      width: CARD_WIDTH,
                      height: CARD_HEIGHT,
                      marginTop: -6,
                      borderRadius: 14,
                      transformOrigin: '50% 0%',
                      background: isDark ? 'rgba(31, 42, 53, 0.96)' : 'rgba(255, 255, 255, 0.97)',
                      color: isDark ? '#EDF3F7' : '#0f172a',
                      border: cardBorder,
                      boxShadow: isSelected
                        ? '0 0 0 2.5px rgba(0, 122, 255, 0.34), 0 18px 34px -8px rgba(0, 0, 0, 0.42)'
                        : '0 14px 30px -8px rgba(0, 0, 0, 0.35), 0 2px 8px rgba(0, 0, 0, 0.14)',
                    }}
                  >
                    {/* Colored Header Banner */}
                    <div
                      className="h-12 px-2.5 flex items-center justify-between text-white shrink-0 relative"
                      style={{ background: item.sourceAppColor || '#64748B' }}
                    >
                      {editingTitle?.id === item.id && !previewItem ? (
                        <div
                          data-interactive
                          data-rename-editor
                          className="flex-1 min-w-0 flex items-center gap-1"
                          onClick={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                          onContextMenu={(e) => e.stopPropagation()}
                        >
                          <input
                            ref={renameInputRef}
                            type="text"
                            maxLength={MAX_CLIPBOARD_TITLE_CHARS}
                            value={editingTitle.value}
                            onChange={(e) =>
                              setEditingTitle({ id: item.id, value: e.target.value })
                            }
                            onCompositionStart={() => {
                              renameComposingRef.current = true;
                            }}
                            onCompositionEnd={() => {
                              renameComposingRef.current = false;
                            }}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (renameComposingRef.current || e.nativeEvent.isComposing) return;
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void commitRename();
                              } else if (e.key === 'Escape') {
                                e.preventDefault();
                                cancelRename();
                              }
                            }}
                            placeholder={isEn ? 'Card name...' : '输入名称...'}
                            className="flex-1 min-w-0 px-1.5 py-0.5 rounded-md bg-black/38 border border-white/65 text-white placeholder:text-white/65 text-[12px] font-semibold outline-none"
                          />
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              e.stopPropagation();
                              void commitRename();
                            }}
                            title={isEn ? 'Save (Enter)' : '保存名称 (Enter)'}
                            className="w-6 h-6 rounded-md bg-emerald-500 hover:bg-emerald-400 text-white flex items-center justify-center shrink-0 shadow cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={(e) => {
                              e.stopPropagation();
                              cancelRename();
                            }}
                            title={isEn ? 'Cancel (Esc)' : '取消 (Esc)'}
                            className="w-6 h-6 rounded-md bg-black/35 hover:bg-black/55 text-white/90 flex items-center justify-center shrink-0 cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <>
                          <div className="min-w-0 flex-1 pr-1.5 pl-0.5">
                            <div
                              className="text-[13px] font-semibold leading-tight flex items-center gap-1 min-w-0"
                              title={getClipboardCardHeading(item, renderCardTypeLabel(item))}
                            >
                              <span className="truncate">
                                {getClipboardCardHeading(item, renderCardTypeLabel(item))}
                              </span>
                              {item.favorite && (
                                <span
                                  className="text-amber-200 text-[11px] shrink-0"
                                  title={isEn ? 'Starred' : '已收藏'}
                                >
                                  ★
                                </span>
                              )}
                              {idx < 9 && (
                                <span className="text-[10px] opacity-70 font-mono ml-0.5 shrink-0">
                                  {isMac ? `⌘${idx + 1}` : `^${idx + 1}`}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-white/85 leading-tight mt-0.5 truncate">
                              {item.title
                                ? `${renderCardTypeLabel(item)} · ${relTime} · ${item.sourceAppName}`
                                : `${relTime} · ${item.sourceAppName}`}
                            </div>
                          </div>

                          {/* Source App Icon */}
                          <div className="w-8 h-8 rounded-lg bg-white/18 flex items-center justify-center shrink-0 overflow-hidden">
                            {iconUrl ? (
                              <img
                                src={iconUrl}
                                alt={item.sourceAppName}
                                className="w-7 h-7 object-contain"
                                draggable={false}
                                onError={() => {
                                  if (item.sourceAppIconRelPath) {
                                    reloadEvictedAsset(item.sourceAppIconRelPath);
                                  }
                                }}
                              />
                            ) : item.sourceAppId === 'anchor.screenshot' ? (
                              <Camera className="w-4 h-4 text-white" />
                            ) : (
                              <span className="text-[11px] font-bold uppercase text-white">
                                {(item.sourceAppName || 'A').slice(0, 2)}
                              </span>
                            )}
                          </div>
                        </>
                      )}

                      {/* Hover Quick Actions */}
                      {editingTitle?.id !== item.id && (
                        <div
                          data-interactive
                          className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 absolute top-1.5 right-1.5 flex items-center gap-0.5 bg-black/62 backdrop-blur-md rounded-lg p-0.5"
                        >
                          {isImage && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleScreenPinImage(item);
                              }}
                              title={(() => {
                                const pinKey = isMac ? '⌘P' : 'Ctrl+P';
                                if (isEn) return `Pin to Screen (${pinKey})`;
                                return `屏幕贴图（置顶对照 · ${pinKey}）`;
                              })()}
                              className="w-6 h-6 rounded-md hover:bg-blue-500/80 flex items-center justify-center text-white cursor-pointer"
                            >
                              <Pin className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              startRenameItem(item);
                            }}
                            title={
                              isEn
                                ? `Rename (${isMac ? '⌘R' : 'Ctrl+R'} / F2)`
                                : `重命名卡片 (${isMac ? '⌘R' : 'Ctrl+R'} / F2)`
                            }
                            className="w-6 h-6 rounded-md hover:bg-white/20 flex items-center justify-center text-white cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPreviewItem(item);
                            }}
                            title={isEn ? 'Quick Preview (Space)' : '快速预览'}
                            className="w-6 h-6 rounded-md hover:bg-white/20 flex items-center justify-center text-white cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleFavorite(item);
                            }}
                            title={
                              item.favorite
                                ? isEn
                                  ? 'Unstar'
                                  : '取消收藏'
                                : isEn
                                  ? 'Star (keep forever)'
                                  : '收藏（免过期）'
                            }
                            className="w-6 h-6 rounded-md hover:bg-white/20 flex items-center justify-center cursor-pointer"
                            style={{ color: item.favorite ? '#fcd34d' : '#ffffff' }}
                          >
                            <Star
                              className="w-3.5 h-3.5"
                              fill={item.favorite ? 'currentColor' : 'none'}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteItem(item);
                            }}
                            title={isEn ? 'Delete' : '删除此条'}
                            className="w-6 h-6 rounded-md hover:bg-rose-500/80 flex items-center justify-center text-white cursor-pointer"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Card Body Preview */}
                    {isImage ? (
                      <div className="flex-1 p-2 overflow-hidden flex items-center justify-center">
                        {thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt="clipboard preview"
                            className="max-w-full max-h-full rounded-lg object-contain"
                            draggable={false}
                            onError={() => {
                              if (item.thumbRelPath) reloadEvictedAsset(item.thumbRelPath);
                            }}
                          />
                        ) : (
                          <div className="text-xs opacity-45">{isEn ? 'Loading...' : '加载中...'}</div>
                        )}
                      </div>
                    ) : swatch ? (
                      <div className="flex-1 p-3 flex flex-col items-center justify-center gap-2">
                        <div
                          className="w-full h-14 rounded-xl border border-black/10 shadow-inner"
                          style={{ background: swatch }}
                        />
                        <span className="font-mono text-xs font-semibold">{item.text?.trim()}</span>
                      </div>
                    ) : (
                      <div className="flex-1 px-3 py-2.5 overflow-hidden">
                        <div
                          className={`text-[12.5px] leading-relaxed break-all ${
                            subKind === 'url' ? 'text-blue-500 underline decoration-blue-400/60' : ''
                          }`}
                          style={{
                            display: '-webkit-box',
                            WebkitLineClamp: 5,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {item.text}
                        </div>
                      </div>
                    )}

                    {/* Footer Metadata */}
                    <div className="h-7 px-2 flex items-center justify-center shrink-0">
                      <span
                        className="text-[11px] ap-din"
                        style={
                          isImage
                            ? {
                                padding: '1px 8px',
                                borderRadius: 6,
                                background: isDark ? 'rgba(49, 66, 82, 0.85)' : 'rgba(226,232,240,0.85)',
                                color: isDark ? '#C9D6E0' : '#475569',
                              }
                            : { opacity: 0.55 }
                        }
                      >
                        {footerLabel}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Empty State */}
          {filteredItems.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none pt-14">
              <div
                className="px-4 py-2 rounded-full text-xs font-medium border shadow-lg"
                style={{
                  background: isDark ? 'rgba(27, 38, 49, 0.94)' : 'rgba(255,255,255,0.94)',
                  borderColor: isDark ? 'rgba(176,212,235,0.18)' : 'rgba(15,23,42,0.10)',
                  color: isDark ? '#ABBBC8' : '#475569',
                }}
              >
                {query || filter !== 'all'
                  ? isEn
                    ? 'No matching clipboard items'
                    : '当前筛选条件下暂无剪贴板卡片'
                  : isEn
                    ? 'Clipboard history is empty — copy any text or image to hang it here'
                    : '剪贴板晾衣绳空空如也 — 在任意应用中复制文本或截图即可自动挂上'}
              </div>
            </div>
          )}
        </div>

        {/* Left / Right Scroll Chevrons */}
        {filteredItems.length > 4 && (
          <>
            <button
              type="button"
              data-interactive
              onClick={() => {
                targetScrollXRef.current = Math.max(0, targetScrollXRef.current - CARD_STEP * 1.5);
                wakeLoop();
              }}
              className="absolute left-3 top-[170px] z-30 w-8 h-8 rounded-full border shadow-lg flex items-center justify-center cursor-pointer hover:scale-105 transition-transform"
              style={{
                background: isDark ? 'rgba(35, 48, 60, 0.94)' : 'rgba(255,255,255,0.94)',
                borderColor: isDark ? 'rgba(176,212,235,0.20)' : 'rgba(15,23,42,0.12)',
                color: isDark ? '#EDF3F7' : '#334155',
              }}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              data-interactive
              onClick={() => {
                const maxS = getMaxScroll(filteredItems.length, stageWidth);
                targetScrollXRef.current = Math.min(maxS, targetScrollXRef.current + CARD_STEP * 1.5);
                wakeLoop();
              }}
              className="absolute right-3 top-[170px] z-30 w-8 h-8 rounded-full border shadow-lg flex items-center justify-center cursor-pointer hover:scale-105 transition-transform"
              style={{
                background: isDark ? 'rgba(35, 48, 60, 0.94)' : 'rgba(255,255,255,0.94)',
                borderColor: isDark ? 'rgba(176,212,235,0.20)' : 'rgba(15,23,42,0.12)',
                color: isDark ? '#EDF3F7' : '#334155',
              }}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </>
        )}

        {/* Inline Quick Preview Overlay (Q11: Proportionally Scaled Inside Clothesline W×H) */}
        {previewItem && (
          <div
            data-interactive
            onClick={(e) => {
              if (editingTitle) {
                if (!(e.target as HTMLElement).closest('[data-rename-editor]')) {
                  e.stopPropagation();
                  void commitRename();
                }
                return;
              }
              if (e.target === e.currentTarget) setPreviewItem(null);
            }}
            className="absolute inset-0 z-50 flex items-center justify-center p-3"
          >
            <div
              className="relative w-full h-full max-w-[1040px] rounded-2xl border shadow-2xl flex flex-col overflow-hidden"
              style={{
                background: isDark ? 'rgba(31, 42, 53, 0.96)' : 'rgba(255, 255, 255, 0.97)',
                borderColor: isDark ? 'rgba(176,212,235,0.20)' : 'rgba(15,23,42,0.12)',
                color: isDark ? '#EDF3F7' : '#0f172a',
              }}
            >
              {/* Preview Top Header */}
              <div
                className="h-10 px-4 flex items-center justify-between border-b shrink-0 text-xs"
                style={{ borderColor: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.08)' }}
              >
                <div className="flex items-center gap-2 min-w-0 flex-1 pr-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ background: previewItem.sourceAppColor }}
                  />
                  {editingTitle?.id === previewItem.id ? (
                    <div
                      data-rename-editor
                      className="flex items-center gap-1.5 min-w-0"
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <input
                        ref={renameInputRef}
                        type="text"
                        maxLength={MAX_CLIPBOARD_TITLE_CHARS}
                        value={editingTitle.value}
                        onChange={(e) =>
                          setEditingTitle({ id: previewItem.id, value: e.target.value })
                        }
                        onCompositionStart={() => {
                          renameComposingRef.current = true;
                        }}
                        onCompositionEnd={() => {
                          renameComposingRef.current = false;
                        }}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (renameComposingRef.current || e.nativeEvent.isComposing) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void commitRename();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            cancelRename();
                          }
                        }}
                        placeholder={
                          isEn ? 'Name this card...' : '输入自定义名称（留空恢复默认）'
                        }
                        className="w-56 max-w-full px-2 py-0.5 rounded-md border border-blue-500 bg-transparent text-xs font-semibold outline-none"
                      />
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          void commitRename();
                        }}
                        className="px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-medium flex items-center gap-0.5 cursor-pointer shrink-0"
                      >
                        <Check className="w-3 h-3" />
                        <span>{isEn ? 'Save' : '保存'}</span>
                      </button>
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          cancelRename();
                        }}
                        className="px-1.5 py-0.5 rounded-md border hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer shrink-0"
                        style={{ borderColor: isDark ? 'rgba(255,255,255,0.18)' : 'rgba(15,23,42,0.16)' }}
                      >
                        {isEn ? 'Cancel' : '取消'}
                      </button>
                    </div>
                  ) : (
                    <>
                      <span className="font-semibold truncate">
                        {getClipboardCardHeading(previewItem, previewItem.sourceAppName)}
                      </span>
                      {previewItem.title && (
                        <span className="opacity-55 truncate shrink-0">
                          {previewItem.sourceAppName}
                        </span>
                      )}
                    </>
                  )}
                  <span className="opacity-55 tabular-nums shrink-0">
                    {previewItem.kind === 'image'
                      ? `${previewItem.imageWidth ?? 0} × ${previewItem.imageHeight ?? 0}`
                      : `${previewItem.charCount ?? 0} ${isEn ? 'chars' : '个字符'}`}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleDirectPaste(previewItem)}
                    className="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-medium hover:bg-blue-500 cursor-pointer"
                  >
                    {isEn ? 'Paste (Enter)' : '直接粘贴'}
                  </button>
                  {previewItem.kind === 'image' && (
                    <button
                      type="button"
                      onClick={() => void handleScreenPinImage(previewItem)}
                      className="px-2.5 py-1 rounded-lg border font-medium hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer flex items-center gap-1"
                      style={{ borderColor: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.14)' }}
                    >
                      <Pin className="w-3 h-3" />
                      <span>{isEn ? 'Screen Pin' : '屏幕贴图'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => startRenameItem(previewItem)}
                    title={(() => {
                      const renameKey = isMac ? '⌘R' : 'Ctrl+R';
                      if (isEn) return `Rename (${renameKey} / F2)`;
                      return `重命名 (${renameKey} / F2)`;
                    })()}
                    className="px-2 py-1 rounded-lg border hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer flex items-center gap-1"
                    style={{ borderColor: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.14)' }}
                  >
                    <Pencil className="w-3 h-3" />
                    <span>{isEn ? 'Rename' : '重命名'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleToggleFavorite(previewItem)}
                    className="px-2 py-1 rounded-lg border hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
                    style={{
                      borderColor: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.14)',
                      color: previewItem.favorite ? '#f59e0b' : 'inherit',
                    }}
                  >
                    ★
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewItem(null)}
                    className="p-1 rounded-lg hover:bg-black/8 dark:hover:bg-white/10 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* Preview Body — Image scales proportionally inside clothesline W×H */}
              <div className="flex-1 min-h-0 p-3 flex items-center justify-center overflow-auto">
                {previewItem.kind === 'image' ? (
                  <img
                    src={
                      previewFullUrl ||
                      (previewItem.thumbRelPath ? assetUrls[previewItem.thumbRelPath] : '')
                    }
                    alt="full preview"
                    className="max-w-full max-h-full object-contain rounded-lg"
                    draggable={false}
                  />
                ) : (
                  <pre className="w-full h-full overflow-auto text-xs leading-relaxed font-mono whitespace-pre-wrap break-words m-0 p-1">
                    {previewFullText ?? previewItem.text}
                  </pre>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Card Right-Click Context Menu */}
        {contextMenu && (
          <div
            data-interactive
            className="fixed z-50 w-44 py-1 rounded-xl border shadow-2xl text-xs"
            style={{
              left: contextMenu.x,
              top: contextMenu.y,
              background: isDark ? 'rgba(35, 48, 60, 0.97)' : 'rgba(255, 255, 255, 0.97)',
              borderColor: isDark ? 'rgba(176,212,235,0.18)' : 'rgba(15,23,42,0.12)',
              color: isDark ? '#EDF3F7' : '#0f172a',
            }}
          >
            <button
              type="button"
              onClick={() => void handleDirectPaste(contextMenu.item)}
              className="w-full px-3 py-1.5 text-left hover:bg-blue-500/15 flex items-center gap-2 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>{isEn ? 'Paste Now' : '直接粘贴'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleCopyOnly(contextMenu.item)}
              className="w-full px-3 py-1.5 text-left hover:bg-blue-500/15 flex items-center gap-2 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 opacity-60" />
              <span>{isEn ? 'Copy Only' : '仅复制到剪贴板'}</span>
            </button>
            {contextMenu.item.kind === 'image' && (
              <button
                type="button"
                onClick={() => void handleScreenPinImage(contextMenu.item)}
                className="w-full px-3 py-1.5 text-left hover:bg-blue-500/15 flex items-center gap-2 cursor-pointer"
              >
                <Pin className="w-3.5 h-3.5 text-blue-500" />
                <span>{isEn ? 'Pin to Screen' : '屏幕贴图'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => startRenameItem(contextMenu.item)}
              className="w-full px-3 py-1.5 text-left hover:bg-blue-500/15 flex items-center gap-2 cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5 opacity-80" />
              <span>{isEn ? 'Rename' : '重命名'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleToggleFavorite(contextMenu.item)}
              className="w-full px-3 py-1.5 text-left hover:bg-blue-500/15 flex items-center gap-2 cursor-pointer"
            >
              <Star
                className="w-3.5 h-3.5"
                style={{ color: contextMenu.item.favorite ? '#f59e0b' : 'currentColor' }}
              />
              <span>
                {contextMenu.item.favorite
                  ? isEn
                    ? 'Remove Star'
                    : '取消收藏'
                  : isEn
                    ? 'Star Item'
                    : '收藏（免过期）'}
              </span>
            </button>
            <div
              className="my-1 h-px"
              style={{ background: isDark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.08)' }}
            />
            <button
              type="button"
              onClick={() => void handleDeleteItem(contextMenu.item)}
              className="w-full px-3 py-1.5 text-left text-rose-500 hover:bg-rose-500/12 flex items-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{isEn ? 'Delete Item' : '删除此条'}</span>
            </button>
          </div>
        )}

        {/* One-Click Clear Confirmation Modal */}
        {clearConfirmOpen && (
          <div
            data-interactive
            className="absolute inset-0 z-50 flex items-center justify-center"
          >
            <div
              className="w-[360px] rounded-2xl border p-4 shadow-2xl space-y-3"
              style={{
                background: isDark ? 'rgba(35, 48, 60, 0.98)' : 'rgba(255, 255, 255, 0.98)',
                borderColor: isDark ? 'rgba(176,212,235,0.18)' : 'rgba(15,23,42,0.12)',
                color: isDark ? '#EDF3F7' : '#0f172a',
              }}
            >
              <div className="text-sm font-semibold">
                {isEn ? 'Clear Clipboard Cache?' : '一键清理剪贴板缓存？'}
              </div>
              <p className="text-xs opacity-75 leading-relaxed">
                {isEn
                  ? 'Deletes cached text and images from the local cache directory. Starred items are preserved by default.'
                  : '将清空本机缓存目录中的剪贴板历史记录（不影响工作区与 Git）。默认保留「已收藏」卡片。'}
              </p>
              <label className="flex items-center gap-2 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={clearIncludeFavorites}
                  onChange={(e) => setClearIncludeFavorites(e.target.checked)}
                  className="accent-rose-500"
                />
                <span>
                  {isEn ? 'Also clear starred items' : '连同「已收藏」卡片一并清空'}
                </span>
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setClearConfirmOpen(false)}
                  className="px-3 py-1.5 rounded-lg text-xs border cursor-pointer"
                  style={{ borderColor: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.14)' }}
                >
                  {isEn ? 'Cancel' : '取消'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmClear()}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-600 text-white hover:bg-rose-500 cursor-pointer"
                >
                  {isEn ? 'Clear Now' : '立即清理'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Subtle Bottom Toast */}
        {toast && (
          <div
            className="pointer-events-none fixed bottom-2.5 left-1/2 -translate-x-1/2 z-[60] px-3.5 py-1.5 rounded-full text-xs font-medium shadow-xl"
            style={{ background: 'rgba(15, 23, 42, 0.92)', color: '#ffffff' }}
          >
            {toast}
          </div>
        )}
      </div>
    </div>
  );
};
