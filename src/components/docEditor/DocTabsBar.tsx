import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  EyeOff,
  FileText,
  Pin,
  X,
} from 'lucide-react';
import { getBaseName, isPdfDocPath, stripDocExtension } from '@/domain/docs';

interface DocTabsBarProps {
  openTabs: string[];
  activeDocPath: string | null;
  secondaryDocPath: string | null;
  dirtyDocPath: string | null;
  pinnedTabs: string[];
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
  const [ctxMenu, setCtxMenu] = useState<{ relPath: string; x: number; y: number } | null>(null);
  const [ctxMenuPos, setCtxMenuPos] = useState<{ top: number; left: number } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const tabsScrollRef = useRef<HTMLDivElement | null>(null);
  const [overflowLeft, setOverflowLeft] = useState(false);
  const [overflowRight, setOverflowRight] = useState(false);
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

  /** 刷新标签列表左右溢出渐隐提示状态 */
  const syncOverflowIndicators = () => {
    const el = tabsScrollRef.current;
    if (!el) {
      setOverflowLeft(false);
      setOverflowRight(false);
      return;
    }
    setOverflowLeft(el.scrollLeft > 4);
    setOverflowRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  };

  useEffect(() => {
    syncOverflowIndicators();
    const el = tabsScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => syncOverflowIndicators());
    ro.observe(el);
    return () => ro.disconnect();
  }, [openTabs, activeDocPath]);

  // 以原生非被动 wheel 监听把纵向滚轮转为标签横向滚动，避免 React 19 根 passive 监听导致 preventDefault 警告
  useEffect(() => {
    const el = tabsScrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
        syncOverflowIndicators();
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
    requestAnimationFrame(syncOverflowIndicators);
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
        className="h-[34px] px-2.5 flex items-center gap-1 shrink-0 select-none overflow-hidden"
        style={{
          background: 'color-mix(in srgb, var(--bg-subtle) 50%, var(--bg-card))',
          borderBottom: '1px solid var(--hairline-soft)',
        }}
        onClick={() => setCtxMenu(null)}
      >
        {/* 前进 / 后退历史导航 */}
        <div className="flex items-center gap-0.5 shrink-0 pr-1" style={{ borderRight: '1px solid var(--hairline-soft)' }}>
          <button
            type="button"
            disabled={!canGoBack}
            onClick={onGoBack}
            title={zh ? '后退 (⌘[ / Ctrl+[)' : 'Back (⌘[ / Ctrl+[)'}
            className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-30"
            style={{ color: 'var(--text-2)' }}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canGoForward}
            onClick={onGoForward}
            title={zh ? '前进 (⌘] / Ctrl+])' : 'Forward (⌘] / Ctrl+])'}
            className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-30"
            style={{ color: 'var(--text-2)' }}
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 可横向滚动的文档标签列表（支持滚轮横滑、溢出渐隐提示、激活项自动入视口与拖拽排序） */}
        <div className="relative flex-1 min-w-0 h-full flex items-center overflow-hidden">
          {overflowLeft && (
            <div
              className="pointer-events-none absolute left-0 top-0 bottom-0 w-5 z-10"
              style={{
                background:
                  'linear-gradient(to right, color-mix(in srgb, var(--bg-subtle) 65%, var(--bg-card)), transparent)',
              }}
            />
          )}
          <div
            ref={tabsScrollRef}
            onScroll={syncOverflowIndicators}
            className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar py-1"
          >
          {openTabs.map((tabPath, tabIdx) => {
            const active = tabPath === activeDocPath;
            const isSecondary = Boolean(secondaryDocPath && tabPath === secondaryDocPath);
            const isPinned = pinnedTabs.includes(tabPath);
            const isDirty = tabPath === dirtyDocPath;
            const isPdf = isPdfDocPath(tabPath);
            const label = stripDocExtension(getBaseName(tabPath));
            const isDraggingThis = dragState?.srcPath === tabPath;
            const showInsertBefore = dragState !== null && dragState.targetIndex === tabIdx;
            const showInsertAfterLast =
              dragState !== null &&
              tabIdx === openTabs.length - 1 &&
              dragState.targetIndex === openTabs.length;
            return (
              <div
                key={tabPath}
                data-tab-path={tabPath}
                title={tabPath}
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
                className="relative group max-w-[180px] h-[26px] px-2 rounded-[7px] inline-flex items-center gap-1.5 cursor-pointer shrink-0 ap-ease"
                style={{
                  background: active ? 'var(--bg-card)' : 'transparent',
                  color: active ? 'var(--text-1)' : 'var(--text-3)',
                  border: active ? '1px solid var(--hairline)' : '1px solid transparent',
                  boxShadow: active ? 'var(--seg-active-shadow)' : 'none',
                  opacity: isDraggingThis ? 0.45 : 1,
                }}
              >
                {showInsertBefore && (
                  <span
                    className="pointer-events-none absolute -left-[3px] top-1 bottom-1 w-[2px] rounded-full"
                    style={{ background: 'var(--accent)' }}
                  />
                )}
                {showInsertAfterLast && (
                  <span
                    className="pointer-events-none absolute -right-[3px] top-1 bottom-1 w-[2px] rounded-full"
                    style={{ background: 'var(--accent)' }}
                  />
                )}
                {isPinned ? (
                  <Pin className="w-3 h-3 shrink-0" style={{ color: 'var(--accent)' }} />
                ) : (
                  <FileText
                    className="w-3 h-3 shrink-0 opacity-75"
                    style={isPdf ? { color: 'var(--status-red)' } : undefined}
                  />
                )}
                <span className="truncate text-[12px] font-medium">{label}</span>
                {isPdf && (
                  <span
                    className="text-[9px] px-1 rounded-[4px] shrink-0 font-semibold uppercase"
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
                    className="w-4 h-4 rounded-[4px] inline-flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle-hover)] shrink-0"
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
          {overflowRight && (
            <div
              className="pointer-events-none absolute right-0 top-0 bottom-0 w-5 z-10"
              style={{
                background:
                  'linear-gradient(to left, color-mix(in srgb, var(--bg-subtle) 65%, var(--bg-card)), transparent)',
              }}
            />
          )}
        </div>

        {/* 右侧标签栏收起按钮 */}
        {onHideTabs && (
          <div
            className="shrink-0 pl-1 flex items-center"
            style={{ borderLeft: '1px solid var(--hairline-soft)' }}
          >
            <button
              type="button"
              onClick={onHideTabs}
              title={zh ? '收起标签栏（可在视图设置中重新显示）' : 'Hide tabs bar'}
              className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] ap-ease"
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
            className="w-44 py-1 rounded-[10px] ap-glass-float"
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
