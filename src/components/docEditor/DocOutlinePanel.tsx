import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Link2,
  Minimize2,
  PanelRight,
  Search,
  X,
} from 'lucide-react';
import {
  buildDocMarkdownLink,
  buildHeadingAnchorLink,
  type DocTocItem,
} from '@/domain/docs';
import { getDict } from '@/i18n';

interface DocOutlinePanelProps {
  /** 当前文档的章节目录列表 */
  tocItems: DocTocItem[];
  /** 当前文档在知识库中的相对路径，用于拼接跨文档锚点引用链接 */
  activeDocPath: string;
  /** 当前可视区高亮的章节序号（0-based） */
  activeTocIndex: number;
  /** 各章节的折叠状态映射 */
  collapsedTocIds: Record<string, boolean>;
  /** 切换单个章节或批量更新折叠状态 */
  onChangeCollapsedTocIds: (
    next:
      | Record<string, boolean>
      | ((prev: Record<string, boolean>) => Record<string, boolean>),
  ) => void;
  /** true = Notion 式零占宽悬浮迷你横杠；false = 216px 常驻轨道侧栏 */
  floating: boolean;
  /** 三栏窄屏自动保护期锁定为悬浮态（禁用固定按钮，避免反向污染持久化的 tocFloating 配置） */
  autoFloatingLocked?: boolean;
  /** 切换常驻轨道侧栏 ⇄ 悬浮迷你横杠形态 */
  onToggleFloating: () => void;
  /** 当前正文滚动阅读进度百分比（0 ~ 100） */
  scrollProgress: number;
  /** 右上角查找条是否展开（用于悬浮迷你横杠自动下移避让） */
  findBarOpen?: boolean;
  /** 查找条是否同时展开了替换行（需要更大顶部避让空间） */
  findBarReplaceOpen?: boolean;
  /** 是否开启右侧双文档并排对照面板（用于悬浮迷你横杠避让并排面板顶栏按钮） */
  secondaryPaneOpen?: boolean;
  /** 主文档栏顶部是否存在编辑/源码格式工具栏（避免悬浮横杠覆盖右上角源码切换按钮） */
  hasTopToolbar?: boolean;
  /** 应用界面语言 */
  lang: 'zh' | 'en';
  /** 点击大纲项跳转到对应章节 */
  onSelectHeading: (item: DocTocItem, idx: number) => void;
  /** 点击底部按钮平滑滚动回文档顶部 */
  onScrollToTop: () => void;
  /** 复制章节锚点链接完成后的轻提示回调 */
  onCopiedAnchor?: (inPageOnly: boolean) => void;
}

interface OutlineRowItem {
  item: DocTocItem;
  idx: number;
  normDepth: number;
  hasChildren: boolean;
}

/** 悬浮迷你横杠最大渲染条数，避免超长文档溢出视口高度 */
const MAX_MINIBAR_TICKS = 28;

/** 悬浮迷你横杠从展开态移出时的防抖回收延时（毫秒） */
const FLOAT_CLOSE_DELAY_MS = 140;

/** 悬浮迷你横杠进入热区时的意图延时（毫秒），避免鼠标掠过右缘或拖拽滚动条时误弹开 */
const FLOAT_OPEN_DELAY_MS = 135;

/** 根据归一化层级深度返回悬浮迷你横杠像素宽度（对齐设计规范 16/12/9/6/5 px 阶梯） */
function getMiniBarWidth(normDepth: number): number {
  if (normDepth <= 0) return 16;
  if (normDepth === 1) return 12;
  if (normDepth === 2) return 9;
  if (normDepth === 3) return 6;
  return 5;
}

/** 知识库右侧双形态智能大纲组件（支持最高层级 0 基准归一化、连贯轨道常驻侧栏 ⇄ 零占宽悬浮迷你横杠、章节筛选、阅读进度回顶与复制 `#章节锚点`） */
export function DocOutlinePanel({
  tocItems,
  activeDocPath,
  activeTocIndex,
  collapsedTocIds,
  onChangeCollapsedTocIds,
  floating,
  autoFloatingLocked = false,
  onToggleFloating,
  scrollProgress,
  findBarOpen = false,
  findBarReplaceOpen = false,
  secondaryPaneOpen = false,
  hasTopToolbar = false,
  lang,
  onSelectHeading,
  onScrollToTop,
  onCopiedAnchor,
}: DocOutlinePanelProps) {
  const t = getDict(lang);
  const zh = lang !== 'en';
  const [filterQuery, setFilterQuery] = useState('');
  const [filterToggleOpen, setFilterToggleOpen] = useState(false);
  const [filterFocused, setFilterFocused] = useState(false);
  const [floatHovered, setFloatHovered] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const pointerInsideRef = useRef(false);
  const floatOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const floatCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);

  // 切换文档时重置章节筛选词
  useEffect(() => {
    setFilterQuery('');
    setFilterToggleOpen(false);
  }, [activeDocPath]);

  // 卸载时清理全部延时定时器
  useEffect(() => {
    return () => {
      if (floatOpenTimerRef.current) clearTimeout(floatOpenTimerRef.current);
      if (floatCloseTimerRef.current) clearTimeout(floatCloseTimerRef.current);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
    };
  }, []);

  // 计算全文最高标题层级作为 0 缩进基准，以及每个标题是否拥有子章节
  const { minLevel, hasChildSet } = useMemo(() => {
    const childSet = new Set<string>();
    let minLv = 6;
    for (let i = 0; i < tocItems.length; i += 1) {
      if (tocItems[i].level < minLv) {
        minLv = tocItems[i].level;
      }
      if (i < tocItems.length - 1 && tocItems[i + 1].level > tocItems[i].level) {
        childSet.add(tocItems[i].id);
      }
    }
    if (tocItems.length === 0) {
      minLv = 1;
    }
    return { minLevel: minLv, hasChildSet: childSet };
  }, [tocItems]);

  const hasAnyCollapsed = useMemo(
    () => Object.values(collapsedTocIds).some(Boolean),
    [collapsedTocIds],
  );

  const trimmedFilter = filterQuery.trim().toLowerCase();
  const showFilterInput = tocItems.length >= 8 || filterToggleOpen || trimmedFilter.length > 0;

  // 根据折叠状态与关键词筛选计算可见大纲行
  const visibleRows = useMemo<OutlineRowItem[]>(() => {
    const rows: OutlineRowItem[] = [];
    if (trimmedFilter.length > 0) {
      for (let i = 0; i < tocItems.length; i += 1) {
        const item = tocItems[i];
        if (!item.text.toLowerCase().includes(trimmedFilter)) continue;
        rows.push({
          item,
          idx: i,
          normDepth: Math.min(4, Math.max(0, item.level - minLevel)),
          hasChildren: hasChildSet.has(item.id),
        });
      }
      return rows;
    }

    let hiddenUntilLevel: number | null = null;
    for (let i = 0; i < tocItems.length; i += 1) {
      const item = tocItems[i];
      if (hiddenUntilLevel !== null && item.level <= hiddenUntilLevel) {
        hiddenUntilLevel = null;
      }
      if (hiddenUntilLevel !== null) continue;
      const hasChildren = hasChildSet.has(item.id);
      rows.push({
        item,
        idx: i,
        normDepth: Math.min(4, Math.max(0, item.level - minLevel)),
        hasChildren,
      });
      if (hasChildren && collapsedTocIds[item.id]) {
        hiddenUntilLevel = item.level;
      }
    }
    return rows;
  }, [collapsedTocIds, hasChildSet, minLevel, tocItems, trimmedFilter]);

  // 正文滚动切换当前激活章节时，自动将对应大纲项保持在大纲列表可视区内
  useEffect(() => {
    if (floating && !floatHovered) return;
    const container = listScrollRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[data-toc-active="1"]');
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [activeTocIndex, floating, floatHovered]);

  /** 悬浮形态进入热区时增加意图延时展开，拖动滚动条（按住鼠标键）期间绝不误弹开 */
  const handleFloatEnter = (e: MouseEvent<HTMLDivElement>) => {
    if (e.buttons !== 0) return;
    pointerInsideRef.current = true;
    if (floatCloseTimerRef.current) {
      clearTimeout(floatCloseTimerRef.current);
      floatCloseTimerRef.current = null;
    }
    if (floatHovered) return;
    if (floatOpenTimerRef.current) {
      clearTimeout(floatOpenTimerRef.current);
    }
    floatOpenTimerRef.current = setTimeout(() => {
      floatOpenTimerRef.current = null;
      if (pointerInsideRef.current) {
        setFloatHovered(true);
      }
    }, FLOAT_OPEN_DELAY_MS);
  };

  /** 延迟 140ms 收拢悬浮大纲卡片回迷你横杠 */
  const scheduleFloatClose = () => {
    if (floatOpenTimerRef.current) {
      clearTimeout(floatOpenTimerRef.current);
      floatOpenTimerRef.current = null;
    }
    if (floatCloseTimerRef.current) {
      clearTimeout(floatCloseTimerRef.current);
    }
    floatCloseTimerRef.current = setTimeout(() => {
      floatCloseTimerRef.current = null;
      setFloatHovered(false);
    }, FLOAT_CLOSE_DELAY_MS);
  };

  /** 悬浮形态移出热区后延迟 140ms 收拢回迷你横杠，筛选框聚焦时保持展开防打断输入 */
  const handleFloatLeave = () => {
    pointerInsideRef.current = false;
    if (filterFocused) return;
    scheduleFloatClose();
  };

  /** 一键折叠或展开全部拥有子标题的大纲节点 */
  const handleToggleAllFold = () => {
    if (hasAnyCollapsed) {
      onChangeCollapsedTocIds({});
      return;
    }
    const next: Record<string, boolean> = {};
    hasChildSet.forEach((id) => {
      next[id] = true;
    });
    onChangeCollapsedTocIds(next);
  };

  /** 复制章节引用链接（单击复制跨文档完整相对锚点，按住 Alt/Option 复制页内锚点） */
  const handleCopyAnchor = (e: MouseEvent<HTMLButtonElement>, item: DocTocItem) => {
    e.stopPropagation();
    const inPageOnly = e.altKey;
    const linkText = inPageOnly
      ? buildHeadingAnchorLink(item.text)
      : buildDocMarkdownLink(activeDocPath, activeDocPath, item.text);
    if (!linkText) return;
    void navigator.clipboard?.writeText(linkText).then(() => {
      setCopiedId(item.id);
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopiedId(null);
      }, 1500);
      onCopiedAnchor?.(inPageOnly);
    });
  };

  // 为悬浮迷你横杠计算最多 28 条均匀抽样的短杠列表（确保当前激活章节始终精准映亮）
  const miniBarTicks = useMemo(() => {
    if (tocItems.length <= MAX_MINIBAR_TICKS) {
      return tocItems.map((item, idx) => ({
        id: item.id,
        idx,
        normDepth: Math.min(4, Math.max(0, item.level - minLevel)),
        active: idx === activeTocIndex,
      }));
    }
    const step = (tocItems.length - 1) / (MAX_MINIBAR_TICKS - 1);
    const sampled: Array<{ id: string; idx: number; normDepth: number; active: boolean }> = [];
    let bestTick = 0;
    let bestDist = Number.POSITIVE_INFINITY;
    for (let slot = 0; slot < MAX_MINIBAR_TICKS; slot += 1) {
      const idx = Math.round(slot * step);
      const item = tocItems[idx];
      const dist = Math.abs(idx - activeTocIndex);
      if (dist < bestDist) {
        bestDist = dist;
        bestTick = slot;
      }
      sampled.push({
        id: `${item.id}-${slot}`,
        idx,
        normDepth: Math.min(4, Math.max(0, item.level - minLevel)),
        active: false,
      });
    }
    if (sampled[bestTick]) {
      sampled[bestTick].active = true;
    }
    return sampled;
  }, [activeTocIndex, minLevel, tocItems]);

  const clampedPercent = Math.min(100, Math.max(0, Math.round(scrollProgress)));

  /** 渲染大纲主体内容（常驻轨道侧栏与悬浮毛玻璃卡片复用同一套高内聚结构） */
  const renderOutlineBody = (isFloatingCard: boolean) => {
    let foldBtnLabel = zh ? '折叠' : 'Fold';
    if (hasAnyCollapsed) {
      foldBtnLabel = zh ? '展开' : 'Expand';
    }
    let modeSwitchTitle: string = isFloatingCard ? t.kbTocDockBtn : t.kbTocFloatBtn;
    const dockDisabled = isFloatingCard && autoFloatingLocked;
    if (dockDisabled) {
      modeSwitchTitle = zh
        ? '三栏窄屏模式下自动收起为悬浮大纲（拉宽窗口或关闭对照后自动恢复）'
        : 'Auto-floating in narrow 3-pane layout';
    }

    return (
      <div className="flex flex-col h-full min-h-0">
        {/* 顶栏：大纲标题、章节计数、筛选开关、折叠开关与双形态切换按钮 */}
        <div className="flex items-center justify-between gap-1.5 px-3 pt-3 pb-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="text-[11px] font-semibold uppercase tracking-[0.06em] truncate"
              style={{ color: 'var(--text-4)' }}
            >
              {t.kbTocTitle}
            </span>
            {tocItems.length > 0 && (
              <span
                className="text-[10px] font-medium px-1.5 py-[1px] rounded-full tabular-nums"
                style={{
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-3)',
                }}
              >
                {tocItems.length}
              </span>
            )}
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {tocItems.length > 0 && tocItems.length < 8 && (
              <button
                type="button"
                title={t.kbTocFilterPh}
                onClick={() => {
                  const next = !filterToggleOpen;
                  setFilterToggleOpen(next);
                  if (next) {
                    requestAnimationFrame(() => filterInputRef.current?.focus());
                  } else {
                    setFilterQuery('');
                  }
                }}
                className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)] ap-ease"
                style={{
                  color: filterToggleOpen ? 'var(--accent)' : 'var(--text-3)',
                  background: filterToggleOpen ? 'var(--accent-soft)' : 'transparent',
                }}
              >
                <Search className="w-3 h-3" />
              </button>
            )}
            {hasChildSet.size > 0 && trimmedFilter.length === 0 && (
              <button
                type="button"
                onClick={handleToggleAllFold}
                className="text-[10.5px] px-1.5 py-0.5 rounded-[5px] hover:bg-[var(--bg-subtle)] ap-ease"
                style={{ color: 'var(--text-3)' }}
              >
                {foldBtnLabel}
              </button>
            )}
            <button
              type="button"
              disabled={dockDisabled}
              title={modeSwitchTitle}
              onClick={() => {
                if (dockDisabled) return;
                setFloatHovered(false);
                setFilterFocused(false);
                onToggleFloating();
              }}
              className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)] disabled:opacity-40 disabled:cursor-not-allowed ap-ease"
              style={{ color: 'var(--text-3)' }}
            >
              {isFloatingCard ? (
                <PanelRight className="w-3.5 h-3.5" />
              ) : (
                <Minimize2 className="w-3 h-3" />
              )}
            </button>
          </div>
        </div>

        {/* 章节关键词筛选输入框（章节 >= 8 时默认展示） */}
        {showFilterInput && (
          <div className="px-3 pb-2 shrink-0">
            <div className="relative">
              <Search
                className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--text-4)' }}
              />
              <input
                ref={filterInputRef}
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                onFocus={() => setFilterFocused(true)}
                onBlur={() => {
                  setFilterFocused(false);
                  if (floating && !pointerInsideRef.current) {
                    scheduleFloatClose();
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    if (filterQuery) {
                      setFilterQuery('');
                    } else {
                      filterInputRef.current?.blur();
                      setFilterFocused(false);
                      setFloatHovered(false);
                    }
                  }
                }}
                placeholder={t.kbTocFilterPh}
                className="ap-input w-full pl-6 pr-6 py-1 text-[11.5px]"
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  className="w-4 h-4 rounded-full inline-flex items-center justify-center absolute right-1.5 top-1/2 -translate-y-1/2 hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--text-4)' }}
                  aria-label={zh ? '清空筛选' : 'Clear filter'}
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* 连贯进度轨道章节列表 */}
        <div ref={listScrollRef} className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-2">
          {(() => {
            if (tocItems.length === 0) {
              return (
                <p className="text-[12px] px-1 pt-1" style={{ color: 'var(--text-4)' }}>
                  {t.kbTocEmpty}
                </p>
              );
            }
            if (visibleRows.length === 0) {
              return (
                <p className="text-[11.5px] px-1 pt-2" style={{ color: 'var(--text-4)' }}>
                  {t.kbTocNoMatch}
                </p>
              );
            }
            return (
              <div className="ap-toc-rail space-y-0.5">
                {visibleRows.map(({ item, idx, normDepth, hasChildren }) => {
                  const isActiveHeading = idx === activeTocIndex;
                  const isFolded = Boolean(collapsedTocIds[item.id]);
                  const isCopied = copiedId === item.id;

                  let headingColor = 'var(--text-2)';
                  if (isActiveHeading) {
                    headingColor = 'var(--accent)';
                  } else if (normDepth === 0) {
                    headingColor = 'var(--text-1)';
                  }

                  let rowFontWeight = 400;
                  if (isActiveHeading || normDepth === 0) {
                    rowFontWeight = 600;
                  }

                  let foldToggleControl = <span className="w-3 shrink-0" />;
                  if (hasChildren && trimmedFilter.length === 0) {
                    const foldAriaLabel = zh ? '折叠或展开子章节' : 'Fold or unfold subheadings';
                    foldToggleControl = (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onChangeCollapsedTocIds((prev) => ({
                            ...prev,
                            [item.id]: !prev[item.id],
                          }));
                        }}
                        className="w-4 h-4 inline-flex items-center justify-center rounded-[4px] shrink-0 hover:bg-[var(--bg-subtle-hover)]"
                        style={{ color: 'var(--text-4)' }}
                        aria-label={foldAriaLabel}
                      >
                        {isFolded ? (
                          <ChevronRight className="w-3 h-3" />
                        ) : (
                          <ChevronDown className="w-3 h-3" />
                        )}
                      </button>
                    );
                  }

                  return (
                    <div
                      key={item.id}
                      data-toc-active={isActiveHeading ? '1' : '0'}
                      className={`ap-toc-row group ${isActiveHeading ? 'ap-toc-row-active' : ''}`}
                      style={{
                        paddingLeft: `${normDepth * 10 + 8}px`,
                      }}
                    >
                      {foldToggleControl}

                      <button
                        type="button"
                        title={item.text}
                        onClick={() => onSelectHeading(item, idx)}
                        className="flex-1 min-w-0 text-left text-[12px] py-1 truncate"
                        style={{
                          color: headingColor,
                          fontWeight: rowFontWeight,
                        }}
                      >
                        {item.text}
                      </button>

                      <button
                        type="button"
                        title={t.kbTocCopyAnchorTip}
                        onClick={(e) => handleCopyAnchor(e, item)}
                        className={`w-5 h-5 rounded-[5px] inline-flex items-center justify-center shrink-0 hover:bg-[var(--bg-subtle-hover)] ap-ease ${
                          isCopied ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                        }`}
                        style={{
                          color: isCopied ? 'var(--status-green)' : 'var(--text-4)',
                        }}
                        aria-label={t.kbTocCopyAnchorTip}
                      >
                        {isCopied ? (
                          <Check className="w-3 h-3" />
                        ) : (
                          <Link2 className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>

        {/* 底部常驻阅读进度条与一键回到顶部 */}
        <div
          className="px-3 py-2 shrink-0 flex items-center gap-2"
          style={{ borderTop: '1px solid var(--hairline-soft)' }}
        >
          <div className="flex-1 min-w-0 flex items-center gap-2">
            <div
              className="flex-1 h-[3px] rounded-full overflow-hidden"
              style={{ background: 'var(--bg-subtle)' }}
            >
              <div
                className="h-full rounded-full transition-[width] duration-150"
                style={{
                  width: `${clampedPercent}%`,
                  background: 'var(--accent)',
                }}
              />
            </div>
            <span
              className="text-[10.5px] font-medium tabular-nums shrink-0 w-8 text-right"
              style={{ color: 'var(--text-3)' }}
            >
              {clampedPercent}%
            </span>
          </div>
          <button
            type="button"
            title={t.kbTocScrollTop}
            onClick={onScrollToTop}
            className="px-1.5 py-0.5 rounded-[5px] inline-flex items-center gap-0.5 text-[10.5px] font-medium hover:bg-[var(--bg-subtle)] shrink-0 ap-ease"
            style={{ color: 'var(--text-3)' }}
          >
            <ArrowUp className="w-3 h-3" />
            <span>{t.kbTocScrollTopShort}</span>
          </button>
        </div>
      </div>
    );
  };

  // 形态 A：216px 常驻轨道侧栏
  if (!floating) {
    return (
      <aside
        className="w-[216px] shrink-0 h-full overflow-hidden ap-glass-l1 flex flex-col"
        style={{
          borderLeft: '1px solid var(--hairline)',
        }}
      >
        {renderOutlineBody(false)}
      </aside>
    );
  }

  // 形态 B：Notion / Outline 式零占宽悬浮迷你横杠（悬停展开 244px L3 毛玻璃卡片）
  let topOffset = 16;
  if (findBarOpen && findBarReplaceOpen) {
    topOffset = 104;
  } else if (findBarOpen) {
    topOffset = 76;
  } else if (secondaryPaneOpen) {
    topOffset = 52;
  } else if (hasTopToolbar) {
    topOffset = 48;
  }
  let miniBarContent: React.ReactNode = (
    <span
      className="block rounded-full"
      style={{
        width: '14px',
        height: '2px',
        background: 'var(--text-4)',
        opacity: 0.45,
      }}
    />
  );
  if (miniBarTicks.length > 0) {
    miniBarContent = miniBarTicks.map((tick) => (
      <span
        key={tick.id}
        className="ap-toc-minibar-tick"
        style={{
          width: `${getMiniBarWidth(tick.normDepth)}px`,
          height: tick.active ? '3px' : '2px',
          background: tick.active ? 'var(--accent)' : 'var(--text-4)',
          opacity: tick.active ? 1 : 0.42,
        }}
      />
    ));
  }

  return (
    <div
      className="ap-toc-float-anchor"
      style={{ top: `${topOffset}px` }}
      onMouseEnter={handleFloatEnter}
      onMouseLeave={handleFloatLeave}
    >
      {/* 极简阶梯迷你横杠触发条 */}
      <button
        type="button"
        title={t.kbTocTitle}
        onClick={() => setFloatHovered((v) => !v)}
        className="ap-toc-minibars"
        aria-label={t.kbTocTitle}
      >
        {miniBarContent}
        <span className="ap-toc-minibar-pct">{clampedPercent}%</span>
      </button>

      {/* 悬停滑出的 244px L3 毛玻璃完整大纲卡片 */}
      {floatHovered && (
        <div
          className="ap-toc-float-card ap-glass-float"
          onClick={(e) => e.stopPropagation()}
        >
          {renderOutlineBody(true)}
        </div>
      )}
    </div>
  );
}
