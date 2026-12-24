import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  EyeOff,
  FileText,
  Pin,
  X,
} from 'lucide-react';
import { getBaseName, isPdfDocPath, stripDocExtension } from '@/domain/docs';
import { buildRootDisplayNameMap, parseVirtualDocPath } from '@/domain/docRoots';
import { isKnowledgePlanetTab } from '@/domain/knowledgeGraph';
import { getDict } from '@/i18n';
import { useWorkbenchStore } from '@/store/workbenchStore';

/** 几何行星环图标（供左侧入口、页签与知识星球画布共享，保持画布组件独立按需拆包） */
export function PlanetOrbitIcon({
  className = 'w-3.5 h-3.5',
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <svg
      className={className}
      style={style}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.95}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3.1" />
      <ellipse cx="12" cy="12" rx="9.5" ry="4" transform="rotate(-26 12 12)" />
      <circle cx="18.8" cy="8" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 星球临时浏览页签专属小星轨圆点图标 */
export function PlanetPreviewSlotIcon({
  className = 'w-3 h-3',
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <svg
      className={className}
      style={style}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.95}
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none" />
      <circle cx="12" cy="12" r="8.4" strokeDasharray="3.2 2.6" />
      <circle cx="18.2" cy="6.2" r="1.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

interface DocTabsBarProps {
  openTabs: string[];
  activeDocPath: string | null;
  secondaryDocPath: string | null;
  dirtyDocPath: string | null;
  pinnedTabs: string[];
  /** 由知识星球单击打开、尚未编辑或固定的单个临时浏览槽位路径 */
  planetPreviewTabPath?: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  lang: 'zh' | 'en';
  onSelectTab: (relPath: string) => void;
  onCloseTab: (relPath: string) => void;
  onCloseOtherTabs: (keepRelPath: string) => void;
  onCloseRightTabs: (relPath: string) => void;
  onTogglePinTab: (relPath: string) => void;
  onOpenSideBySide: (relPath: string) => void;
  /** 拖拽排序调整标签顺序回调 */
  onReorderTabs?: (nextOrder: string[]) => void;
  onGoBack: () => void;
  onGoForward: () => void;
  /** 可选折叠隐藏标签栏回调（供专注写作释放垂直空间） */
  onHideTabs?: () => void;
}

/** 知识库顶部多文档标签栏（支持历史前进后退、固定标签、右键清理与折叠隐藏；并排对照开关统一收口于主顶栏） */
export function DocTabsBar({
  openTabs,
  activeDocPath,
  secondaryDocPath,
  dirtyDocPath,
  pinnedTabs,
  planetPreviewTabPath = null,
  canGoBack,
  canGoForward,
  lang,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseRightTabs,
  onTogglePinTab,
  onOpenSideBySide,
  onReorderTabs,
  onGoBack,
  onGoForward,
  onHideTabs,
}: DocTabsBarProps) {
  const zh = lang !== 'en';
  const t = getDict(lang);
  const docRoots = useWorkbenchStore((s) => s.docRoots);
  const rootDisplayNames = useMemo(() => buildRootDisplayNameMap(docRoots), [docRoots]);
  const [ctxMenu, setCtxMenu] = useState<{ relPath: string; x: number; y: number } | null>(null);
  const [ctxMenuPos, setCtxMenuPos] = useState<{ top: number; left: number } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const [dragState, setDragState] = useState<{
    srcPath: string;
    targetIndex: number;
  } | null>(null);
  const suppressTabClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  /** 短暂屏蔽拖拽松手紧随其后的合成 click，并在下个事件循环自动归零防止移出松手吞掉下次正常点击 */
  const armSuppressTabClick = () => {
    suppressTabClickRef.current = true;
    if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
    suppressClickTimerRef.current = setTimeout(() => {
      suppressClickTimerRef.current = null;
      suppressTabClickRef.current = false;
    }, 0);
  };

  // 以原生非被动 wheel 监听把纵向滚轮转为标签横向滚动，避免 React 19 根 passive 监听导致 preventDefault 警告
  useEffect(() => {
    const el = tabsScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [openTabs.length]);

  // 切换激活文档时自动将该标签平滑滚入可视区
  useEffect(() => {
    if (!activeDocPath || !tabsScrollRef.current) return;
    const activeEl = tabsScrollRef.current.querySelector<HTMLElement>(
      `[data-tab-path="${CSS.escape(activeDocPath)}"]`,
    );
    activeEl?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }, [activeDocPath, openTabs.length]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    };
  }, []);

  /** 启动标签横向拖拽重排（横向移动超过 6px 激活，避免干扰普通点击切换与中键关闭） */
  const handleTabPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    tabPath: string,
    srcIndex: number,
  ) => {
    if (e.button !== 0 || !onReorderTabs || openTabs.length < 2) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button')) return;

    const startX = e.clientX;
    let dragging = false;
    let latestTargetIdx = srcIndex;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      document.body.style.cursor = '';
      setDragState(null);
      dragCleanupRef.current = null;
    };

    const onMove = (ev: PointerEvent) => {
      if (!dragging) {
        if (Math.abs(ev.clientX - startX) < 6) return;
        dragging = true;
        document.body.style.cursor = 'grabbing';
      }
      const container = tabsScrollRef.current;
      if (!container) return;
      const tabEls = Array.from(container.querySelectorAll<HTMLElement>('[data-tab-path]'));
      let slot = tabEls.length;
      for (let i = 0; i < tabEls.length; i += 1) {
        const rect = tabEls[i].getBoundingClientRect();
        if (ev.clientX < rect.left + rect.width / 2) {
          slot = i;
          break;
        }
      }
      latestTargetIdx = slot;
      setDragState({ srcPath: tabPath, targetIndex: slot });
    };

    const onUp = () => {
      cleanup();
      if (!dragging) return;
      armSuppressTabClick();
      if (latestTargetIdx !== srcIndex && latestTargetIdx !== srcIndex + 1) {
        const next = openTabs.filter((p) => p !== tabPath);
        const insertAt = latestTargetIdx > srcIndex ? latestTargetIdx - 1 : latestTargetIdx;
        next.splice(Math.max(0, Math.min(next.length, insertAt)), 0, tabPath);
        onReorderTabs(next);
      }
    };

    const onCancel = () => {
      cleanup();
      if (dragging) {
        armSuppressTabClick();
      }
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
  };

  // 右键菜单真实宽高测量与视口边缘防裁切钳位
  useLayoutEffect(() => {
    if (!ctxMenu) {
      setCtxMenuPos(null);
      return;
    }
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = ctxMenuRef.current?.getBoundingClientRect();
    const w = rect?.width || 176;
    const h = rect?.height || 168;
    let left = ctxMenu.x;
    if (left + w > vw - margin) {
      left = Math.max(margin, vw - w - margin);
    }
    let top = ctxMenu.y;
    if (top + h > vh - margin) {
      const flipped = ctxMenu.y - h;
      top = flipped >= margin ? flipped : Math.max(margin, vh - h - margin);
    }
    setCtxMenuPos({ top, left });
  }, [ctxMenu]);

  // 右键菜单打开时支持捕获阶段按 Escape 关闭，避免键盘无法退出
  useEffect(() => {
    if (!ctxMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCtxMenu(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [ctxMenu]);

  if (openTabs.length === 0) return null;

  return (
    <>
      <div
        className="h-[36px] px-3 flex items-center gap-1.5 shrink-0 select-none overflow-hidden"
        style={{
          borderBottom: '0.5px solid var(--hairline-soft)',
        }}
        onClick={() => setCtxMenu(null)}
      >
        {/* 前进 / 后退历史导航 */}
        <div className="flex items-center gap-0.5 shrink-0 pr-1.5" style={{ borderRight: '0.5px solid var(--hairline-soft)' }}>
          <button
            type="button"
            disabled={!canGoBack}
            onClick={onGoBack}
            title={zh ? '后退 (⌘[ / Ctrl+[)' : 'Back (⌘[ / Ctrl+[)'}
            className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-30 ap-ease"
            style={{ color: 'var(--text-2)' }}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={onGoForward}
            title={zh ? '前进 (⌘] / Ctrl+])' : 'Forward (⌘] / Ctrl+])'}
            className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-30 ap-ease"
            style={{ color: 'var(--text-2)' }}
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 可横向滚动的玻璃胶囊文档标签列表 */}
        <div className="relative flex-1 min-w-0 h-full flex items-center overflow-hidden">
          <div
            ref={tabsScrollRef}
            className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar py-1"
          >
          {openTabs.map((tabPath, tabIdx) => {
            const active = tabPath === activeDocPath;
            const isPlanet = isKnowledgePlanetTab(tabPath);
            const isSecondary =
              !isPlanet &&
              !isKnowledgePlanetTab(activeDocPath) &&
              Boolean(secondaryDocPath && tabPath === secondaryDocPath);
            const isPinned = pinnedTabs.includes(tabPath);
            const isPreviewSlot = !isPlanet && !isPinned && tabPath === planetPreviewTabPath;
            const isDirty = !isPlanet && tabPath === dirtyDocPath;
            const isPdf = !isPlanet && isPdfDocPath(tabPath);
            const label = isPlanet ? t.kbPlanetTitle : stripDocExtension(getBaseName(tabPath));
            const parsedTab = parseVirtualDocPath(tabPath);
            let tabTitle = tabPath;
            if (isPlanet) {
              tabTitle = t.kbPlanetTabTip;
            } else if (parsedTab.rootId) {
              const rootLabel = rootDisplayNames[parsedTab.rootId] ?? parsedTab.rootId;
              tabTitle = parsedTab.relPath ? `${rootLabel}/${parsedTab.relPath}` : rootLabel;
            }
            if (isPreviewSlot) {
              tabTitle = `${tabTitle}\n${t.kbPlanetPreviewSlotTip}`;
            }
            const isDraggingThis = dragState?.srcPath === tabPath;
            const showInsertBefore = dragState !== null && dragState.targetIndex === tabIdx;
            const showInsertAfterLast =
              dragState !== null &&
              tabIdx === openTabs.length - 1 &&
              dragState.targetIndex === openTabs.length;
            let tabClass =
              'relative group max-w-[190px] h-[26px] px-2.5 rounded-full inline-flex items-center gap-1.5 cursor-pointer shrink-0 ap-ease';
            if (active) {
              tabClass += ' ap-lg ap-lg-lens';
            } else {
              tabClass += ' hover:bg-[var(--bg-subtle)]';
            }
            let tabIcon: React.ReactNode;
            if (isPinned) {
              tabIcon = <Pin className="w-3 h-3 shrink-0" style={{ color: 'var(--accent)' }} />;
            } else if (isPlanet) {
              tabIcon = (
                <PlanetOrbitIcon className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
              );
            } else if (isPreviewSlot) {
              tabIcon = (
                <PlanetPreviewSlotIcon
                  className="w-3 h-3 shrink-0"
                  style={{ color: 'var(--accent)' }}
                />
              );
            } else {
              tabIcon = (
                <FileText
                  className="w-3 h-3 shrink-0 opacity-75"
                  style={isPdf ? { color: 'var(--status-red)' } : undefined}
                />
              );
            }
            return (
              <div
                key={tabPath}
                data-tab-path={tabPath}
                title={tabTitle}
                onPointerDown={(e) => handleTabPointerDown(e, tabPath, tabIdx)}
                onClick={() => {
                  if (suppressTabClickRef.current) {
                    suppressTabClickRef.current = false;
                    return;
                  }
                  onSelectTab(tabPath);
                }}
                onMouseDown={(e) => {
                  if (e.button === 1 && !isPinned) {
                    e.preventDefault();
                    onCloseTab(tabPath);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setCtxMenu({ relPath: tabPath, x: e.clientX, y: e.clientY });
                }}
                className={tabClass}
                style={{
                  color: active ? 'var(--text-1)' : 'var(--text-3)',
                  opacity: isDraggingThis ? 0.45 : 1,
                }}
              >
                {showInsertBefore && (
                  <span
                    className="pointer-events-none absolute -left-[4px] top-1 bottom-1 w-[2px] rounded-full"
                    style={{ background: 'var(--accent)' }}
                  />
                )}
                {showInsertAfterLast && (
                  <span
                    className="pointer-events-none absolute -right-[4px] top-1 bottom-1 w-[2px] rounded-full"
                    style={{ background: 'var(--accent)' }}
                  />
                )}
                {tabIcon}
                <span className={`truncate text-[12px] font-medium${isPreviewSlot ? ' italic pr-0.5' : ''}`}>
                  {label}
                </span>
                {isPdf && (
                  <span
                    className="text-[9.5px] px-1 rounded-[4px] shrink-0 font-semibold ap-din"
                    style={{ background: 'var(--status-red-soft)', color: 'var(--status-red)' }}
                  >
                    PDF
                  </span>
                )}
                {isSecondary && (
                  <span
                    className="text-[9.5px] px-1 rounded-[4px] shrink-0"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    {zh ? '对照' : '2nd'}
                  </span>
                )}
                {isDirty && (
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ background: 'var(--status-orange)' }}
                  />
                )}
                {!isPinned && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tabPath);
                    }}
                    className="w-4 h-4 rounded-full inline-flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle-hover)] shrink-0"
                    style={{ color: 'var(--text-3)' }}
                    aria-label={zh ? '关闭标签' : 'Close tab'}
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            );
          })}
          </div>
        </div>

        {/* 右侧标签栏收起按钮 */}
        {onHideTabs && (
          <div
            className="shrink-0 pl-1.5 flex items-center"
            style={{ borderLeft: '0.5px solid var(--hairline-soft)' }}
          >
            <button
              type="button"
              onClick={onHideTabs}
              title={zh ? '收起标签栏（可在视图设置中重新显示）' : 'Hide tabs bar'}
              className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] ap-ease"
              style={{ color: 'var(--text-4)' }}
            >
              <EyeOff className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>

      {ctxMenu && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setCtxMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtxMenu(null);
          }}
        >
          <div
            ref={ctxMenuRef}
            style={{
              position: 'fixed',
              top: ctxMenuPos ? ctxMenuPos.top : ctxMenu.y,
              left: ctxMenuPos ? ctxMenuPos.left : ctxMenu.x,
              visibility: ctxMenuPos ? 'visible' : 'hidden',
              zIndex: 48,
            }}
            className="w-44 py-1 rounded-[12px] ap-glass-float"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => {
                onTogglePinTab(ctxMenu.relPath);
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--bg-subtle)]"
            >
              {(() => {
                if (pinnedTabs.includes(ctxMenu.relPath)) {
                  return zh ? '取消固定标签' : 'Unpin tab';
                }
                return zh ? '固定标签' : 'Pin tab';
              })()}
            </button>
            {!isKnowledgePlanetTab(ctxMenu.relPath) && (
              <button
                type="button"
                onClick={() => {
                  onOpenSideBySide(ctxMenu.relPath);
                  setCtxMenu(null);
                }}
                className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--bg-subtle)]"
              >
                {zh ? '在右侧并排对照打开' : 'Open in side pane'}
              </button>
            )}
            <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
            <button
              type="button"
              onClick={() => {
                onCloseOtherTabs(ctxMenu.relPath);
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--bg-subtle)]"
            >
              {zh ? '关闭其他标签' : 'Close other tabs'}
            </button>
            <button
              type="button"
              onClick={() => {
                onCloseRightTabs(ctxMenu.relPath);
                setCtxMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left text-[12px] hover:bg-[var(--bg-subtle)]"
            >
              {zh ? '关闭右侧标签' : 'Close tabs to the right'}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
