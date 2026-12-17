import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Columns2,
  Compass,
  FileText,
  Folder,
  FolderOpen,
  History,
  Layers,
  Search,
  Star,
  X,
} from 'lucide-react';
import {
  buildDocTree,
  countFolderDocsMap,
  getBaseName,
  getParentRelPath,
  stripDocExtension,
  type DocEntry,
  type DocOrderMap,
  type DocSortBy,
  type DocTreeNode,
} from '@/domain/docs';
import { isImeComposing } from '@/hooks/useDialogA11y';
import {
  buildRootDisplayNameMap,
  makeExternalRootVirtualPath,
  parseVirtualDocPath,
  toVirtualDocPath,
} from '@/domain/docRoots';
import { useWorkbenchStore } from '@/store/workbenchStore';

type PickerTab = 'recommended' | 'open' | 'pinned' | 'tree';

const PICKER_TABS: readonly PickerTab[] = ['recommended', 'open', 'pinned', 'tree'] as const;

export interface SecondaryDocPickerProps {
  /** 'panel' = 全高内嵌选文档面板；'popover' = 顶部切换胶囊弹出的 L3 浮层 */
  variant: 'panel' | 'popover';
  docEntries: DocEntry[];
  sortBy: DocSortBy;
  docOrder: DocOrderMap;
  openTabs: string[];
  pinnedDocs: string[];
  /** 当前主文档路径（标注“主文档”，选中时自动进入只读对照防并发覆盖） */
  primaryDocPath?: string | null;
  /** 当前已打开的对照文档路径（高亮勾选） */
  currentSecondaryPath?: string | null;
  /** 本次会话最近关闭过的对照文档路径（用于在空选面板顶部提供一键继续对照入口） */
  lastClosedSecondaryPath?: string | null;
  lang: 'zh' | 'en';
  onSelect: (relPath: string) => void;
  onClose?: () => void;
}

interface PickerGroup {
  id: string;
  label: string;
  items: DocEntry[];
}

/** 格式化紧凑的文档相对更新时间（用于对照选择器行尾辅助识别） */
function formatRelativeDocTime(ts: number, zh: boolean): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return zh ? '刚刚' : 'now';
  if (mins < 60) return zh ? `${mins} 分钟前` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return zh ? `${hours} 小时前` : `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days === 1) return zh ? '昨天' : '1d';
  if (days < 7) return zh ? `${days} 天前` : `${days}d`;
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${m}-${day}`;
}

/** 安全高亮文本中与查询词匹配的片段（纯 React 节点渲染，零 XSS 风险） */
function renderHighlightedText(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const lowerText = text.toLowerCase();
  const lowerQ = q.toLowerCase();
  const idx = lowerText.indexOf(lowerQ);
  if (idx < 0) return text;
  const before = text.slice(0, idx);
  const hit = text.slice(idx, idx + q.length);
  const after = text.slice(idx + q.length);
  return (
    <>
      {before}
      <mark
        className="rounded-[3px] px-[1px]"
        style={{
          background: 'var(--accent-soft)',
          color: 'var(--accent)',
          fontWeight: 600,
        }}
      >
        {hit}
      </mark>
      {after}
    </>
  );
}

/**
 * 双文档对照标杆快速文档选择器：
 * - 支持全高内嵌面板态（首次开启对照）与 Portal 浮层态（对照栏顶部换篇）；
 * - 集成自动聚焦搜索、关键词高亮、推荐/已打开/收藏/按目录四视图、以及纯键盘 ↑↓/Enter/Tab/Esc 操控。
 */
export function SecondaryDocPicker({
  variant,
  docEntries,
  sortBy,
  docOrder,
  openTabs,
  pinnedDocs,
  primaryDocPath,
  currentSecondaryPath,
  lastClosedSecondaryPath,
  lang,
  onSelect,
  onClose,
}: SecondaryDocPickerProps) {
  const zh = lang !== 'en';
  const docRoots = useWorkbenchStore((s) => s.docRoots);
  const rootDisplayNames = useMemo(() => buildRootDisplayNameMap(docRoots), [docRoots]);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<PickerTab>('recommended');
  const [activeIdx, setActiveIdx] = useState(0);
  const [expandedTreeDirs, setExpandedTreeDirs] = useState<Record<string, boolean>>(() => {
    // 目录视图默认展开主文档或当前对照文档的祖先文件夹，方便就近选同目录文档
    const init: Record<string, boolean> = {};
    const seeds = [primaryDocPath, currentSecondaryPath].filter(Boolean) as string[];
    for (const p of seeds) {
      const parent = getParentRelPath(p);
      if (!parent) continue;
      const parts = parent.split('/').filter(Boolean);
      for (let i = 1; i <= parts.length; i += 1) {
        init[parts.slice(0, i).join('/')] = true;
      }
    }
    return init;
  });

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, []);

  const fileEntries = useMemo(() => docEntries.filter((e) => !e.isDir), [docEntries]);
  const fileMap = useMemo(
    () => new Map(fileEntries.map((e) => [e.relPath, e])),
    [fileEntries],
  );
  const pinnedSet = useMemo(() => new Set(pinnedDocs), [pinnedDocs]);
  const openTabSet = useMemo(() => new Set(openTabs), [openTabs]);
  const folderDocCounts = useMemo(() => countFolderDocsMap(docEntries), [docEntries]);

  const trimmedQuery = query.trim();
  const isSearching = trimmedQuery.length > 0;

  // 搜索态：按标题前缀命中 > 标题包含 > 路径包含 > 最近更新智能排序
  const searchResults = useMemo<DocEntry[]>(() => {
    if (!isSearching) return [];
    const q = trimmedQuery.toLowerCase();
    const scored: Array<{ entry: DocEntry; score: number }> = [];
    for (const entry of fileEntries) {
      const title = stripDocExtension(entry.name).toLowerCase();
      const parsed = parseVirtualDocPath(entry.relPath);
      const rootLabel = parsed.rootId ? (rootDisplayNames[parsed.rootId] ?? '') : '';
      const searchablePath = parsed.rootId
        ? `${rootLabel}/${parsed.relPath}`.toLowerCase()
        : entry.relPath.toLowerCase();
      let score = -1;
      if (title === q) score = 100;
      else if (title.startsWith(q)) score = 80;
      else if (title.includes(q)) score = 60;
      else if (searchablePath.includes(q)) score = 30;
      if (score >= 0) {
        // 非主文档略微加权，方便优先定位待对照的另一篇文档
        if (entry.relPath !== primaryDocPath) {
          score += 5;
        }
        scored.push({ entry, score });
      }
    }
    scored.sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt);
    return scored.map((s) => s.entry);
  }, [fileEntries, isSearching, primaryDocPath, rootDisplayNames, trimmedQuery]);

  // 推荐 / 已打开 / 收藏三态分组列表
  const groupedSections = useMemo<PickerGroup[]>(() => {
    if (isSearching || tab === 'tree') return [];

    if (tab === 'open') {
      const items = openTabs
        .map((p) => fileMap.get(p))
        .filter((e): e is DocEntry => Boolean(e));
      if (items.length === 0) return [];
      return [{ id: 'open', label: zh ? '当前已打开标签' : 'Open tabs', items }];
    }

    if (tab === 'pinned') {
      const items = pinnedDocs
        .map((p) => fileMap.get(p))
        .filter((e): e is DocEntry => Boolean(e));
      if (items.length === 0) return [];
      return [{ id: 'pinned', label: zh ? '收藏置顶文档' : 'Pinned documents', items }];
    }

    // 推荐首屏：去重按「已打开其他文档 -> 收藏置顶 -> 最近修改」分组呈现
    const seen = new Set<string>();
    const groups: PickerGroup[] = [];

    const openOtherItems: DocEntry[] = [];
    for (const p of openTabs) {
      if (p === primaryDocPath) continue;
      const hit = fileMap.get(p);
      if (hit && !seen.has(hit.relPath)) {
        seen.add(hit.relPath);
        openOtherItems.push(hit);
      }
    }
    if (openOtherItems.length > 0) {
      groups.push({
        id: 'rec-open',
        label: zh ? '已打开标签' : 'Open tabs',
        items: openOtherItems,
      });
    }

    const pinnedItems: DocEntry[] = [];
    for (const p of pinnedDocs) {
      if (p === primaryDocPath) continue;
      const hit = fileMap.get(p);
      if (hit && !seen.has(hit.relPath)) {
        seen.add(hit.relPath);
        pinnedItems.push(hit);
      }
    }
    if (pinnedItems.length > 0) {
      groups.push({
        id: 'rec-pinned',
        label: zh ? '收藏置顶' : 'Pinned',
        items: pinnedItems,
      });
    }

    const recentItems = [...fileEntries]
      .filter((e) => !seen.has(e.relPath))
      .sort((a, b) => {
        // 将当前主文档排在非主文档之后，避免排在首行干扰快速回车选另一篇
        const aPrimary = a.relPath === primaryDocPath ? 1 : 0;
        const bPrimary = b.relPath === primaryDocPath ? 1 : 0;
        if (aPrimary !== bPrimary) return aPrimary - bPrimary;
        return b.updatedAt - a.updatedAt;
      })
      .slice(0, 30);
    if (recentItems.length > 0) {
      groups.push({
        id: 'rec-recent',
        label: zh ? '最近修改' : 'Recently updated',
        items: recentItems,
      });
    }

    return groups;
  }, [fileEntries, fileMap, isSearching, openTabs, pinnedDocs, primaryDocPath, tab, zh]);

  const treeGroups = useMemo<Array<{ id: string; label: string; nodes: DocTreeNode[] }>>(() => {
    if (tab !== 'tree' || isSearching) return [];
    const workspaceEntries = docEntries.filter((e) => !parseVirtualDocPath(e.relPath).rootId);
    const hasExternal = docRoots.length > 0 || workspaceEntries.length !== docEntries.length;
    if (!hasExternal) {
      return [
        {
          id: 'workspace',
          label: zh ? '工作区知识库' : 'Workspace',
          nodes: buildDocTree(workspaceEntries, sortBy, docOrder),
        },
      ];
    }

    /** 将单根内相对树节点的 `relPath` 恢复为带虚拟根前缀的路径 */
    const rewrapNodes = (rootId: string, nodes: DocTreeNode[]): DocTreeNode[] =>
      nodes.map((n) => ({
        entry: { ...n.entry, relPath: toVirtualDocPath(rootId, n.entry.relPath) },
        children: rewrapNodes(rootId, n.children),
      }));

    const groups: Array<{ id: string; label: string; nodes: DocTreeNode[] }> = [];
    if (workspaceEntries.length > 0) {
      groups.push({
        id: 'workspace',
        label: zh ? '工作区知识库' : 'Workspace',
        nodes: buildDocTree(workspaceEntries, sortBy, docOrder),
      });
    }
    for (const root of docRoots) {
      const prefix = `${makeExternalRootVirtualPath(root.id)}/`;
      const stripped: DocEntry[] = [];
      for (const entry of docEntries) {
        if (!entry.relPath.startsWith(prefix)) continue;
        stripped.push({ ...entry, relPath: entry.relPath.slice(prefix.length) });
      }
      if (stripped.length === 0) continue;
      const extSort: DocSortBy = sortBy === 'manual' ? 'name' : sortBy;
      groups.push({
        id: root.id,
        label: rootDisplayNames[root.id] ?? root.name,
        nodes: rewrapNodes(root.id, buildDocTree(stripped, extSort, {})),
      });
    }
    return groups;
  }, [docEntries, docOrder, docRoots, isSearching, rootDisplayNames, sortBy, tab, zh]);

  // 可键盘上下导航的扁平文档序列（搜索态与分组态均支持纯键盘快选）
  const flatNavEntries = useMemo<DocEntry[]>(() => {
    if (isSearching) return searchResults;
    if (tab === 'tree') return [];
    const out: DocEntry[] = [];
    for (const g of groupedSections) {
      out.push(...g.items);
    }
    return out;
  }, [groupedSections, isSearching, searchResults, tab]);

  useEffect(() => {
    setActiveIdx(0);
  }, [trimmedQuery, tab]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-picker-idx="${activeIdx}"]`);
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIdx]);

  const lastClosedEntry = useMemo(() => {
    if (variant !== 'panel' || !lastClosedSecondaryPath || isSearching) return null;
    if (lastClosedSecondaryPath === primaryDocPath) return null;
    return fileMap.get(lastClosedSecondaryPath) ?? null;
  }, [fileMap, isSearching, lastClosedSecondaryPath, primaryDocPath, variant]);

  /** 渲染单条文档候选行（同时用于搜索结果与分组列表） */
  const renderDocRow = (entry: DocEntry, navIdx: number) => {
    const isSelected = Boolean(currentSecondaryPath && currentSecondaryPath === entry.relPath);
    const isPrimary = Boolean(primaryDocPath && primaryDocPath === entry.relPath);
    const isPinned = pinnedSet.has(entry.relPath);
    const isOpened = openTabSet.has(entry.relPath);
    const isActive = navIdx === activeIdx;
    const title = stripDocExtension(getBaseName(entry.relPath));
    const parsedEntry = parseVirtualDocPath(entry.relPath);
    const rootLabel = parsedEntry.rootId ? (rootDisplayNames[parsedEntry.rootId] ?? '') : '';
    const innerParent = parsedEntry.rootId
      ? getParentRelPath(parsedEntry.relPath)
      : getParentRelPath(entry.relPath);
    let parentDir = innerParent;
    if (parsedEntry.rootId) {
      parentDir = innerParent ? `${rootLabel}/${innerParent}` : rootLabel;
    }
    const timeLabel = formatRelativeDocTime(entry.updatedAt, zh);

    let rowBg = 'transparent';
    if (isActive) {
      rowBg = 'var(--accent-soft)';
    } else if (isSelected) {
      rowBg = 'var(--bg-subtle)';
    }

    let parentDirNode: React.ReactNode;
    if (parentDir) {
      parentDirNode = renderHighlightedText(parentDir, trimmedQuery);
    } else if (zh) {
      parentDirNode = '根目录';
    } else {
      parentDirNode = 'Root';
    }

    return (
      <button
        key={entry.relPath}
        type="button"
        data-picker-idx={navIdx}
        onMouseEnter={() => setActiveIdx(navIdx)}
        onClick={() => onSelect(entry.relPath)}
        className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center gap-2 text-left ap-ease"
        style={{ background: rowBg }}
      >
        <FileText
          className="w-3.5 h-3.5 shrink-0"
          style={{ color: isActive || isSelected ? 'var(--accent)' : 'var(--text-3)' }}
        />

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className="text-[12.5px] font-medium truncate"
              style={{ color: isActive ? 'var(--accent)' : 'var(--text-1)' }}
            >
              {renderHighlightedText(title, trimmedQuery)}
            </span>
            {isPinned && (
              <Star
                className="w-3 h-3 shrink-0 fill-current"
                style={{ color: 'var(--status-orange)' }}
              />
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] min-w-0" style={{ color: 'var(--text-4)' }}>
            <span className="truncate">{parentDirNode}</span>
            {timeLabel && (
              <>
                <span className="opacity-50">·</span>
                <span className="shrink-0 tabular-nums">{timeLabel}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {isPrimary && (
            <span
              className="text-[10px] px-1.5 py-[1px] rounded-[4px] font-medium"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-3)' }}
              title={zh ? '与左侧主文档相同，对照栏将以只读打开' : 'Same as primary doc (read-only)'}
            >
              {zh ? '主文档' : 'Primary'}
            </span>
          )}
          {!isPrimary && isOpened && tab !== 'open' && (
            <span
              className="text-[10px] px-1.5 py-[1px] rounded-[4px]"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-4)' }}
            >
              {zh ? '已开' : 'Open'}
            </span>
          )}
          {isSelected && <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />}
        </div>
      </button>
    );
  };

  /** 递归渲染「按目录」折叠文件夹树视图 */
  const renderDirectoryTree = (nodes: DocTreeNode[], depth: number): React.ReactNode =>
    nodes.map((node) => {
      const { entry, children } = node;
      if (entry.isDir) {
        const expanded = Boolean(expandedTreeDirs[entry.relPath]);
        const count = folderDocCounts.get(entry.relPath) ?? 0;
        let folderChildrenNode: React.ReactNode = null;
        if (expanded) {
          if (children.length > 0) {
            folderChildrenNode = <div>{renderDirectoryTree(children, depth + 1)}</div>;
          } else {
            folderChildrenNode = (
              <div>
                <div
                  className="py-1 text-[11px]"
                  style={{ paddingLeft: `${26 + (depth + 1) * 14}px`, color: 'var(--text-4)' }}
                >
                  {zh ? '空文件夹' : 'Empty folder'}
                </div>
              </div>
            );
          }
        }
        return (
          <div key={entry.relPath}>
            <button
              type="button"
              onClick={() =>
                setExpandedTreeDirs((prev) => ({ ...prev, [entry.relPath]: !prev[entry.relPath] }))
              }
              className="w-full py-1.5 pr-2 rounded-[7px] flex items-center gap-1.5 text-left hover:bg-[var(--bg-subtle)] ap-ease"
              style={{ paddingLeft: `${8 + depth * 14}px`, color: 'var(--text-2)' }}
            >
              {expanded ? (
                <ChevronDown className="w-3 h-3 shrink-0 opacity-65" />
              ) : (
                <ChevronRight className="w-3 h-3 shrink-0 opacity-65" />
              )}
              {expanded ? (
                <FolderOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
              ) : (
                <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
              )}
              <span className="text-[12.5px] font-medium truncate flex-1 min-w-0">{entry.name}</span>
              {count > 0 && (
                <span className="text-[10.5px] tabular-nums shrink-0" style={{ color: 'var(--text-4)' }}>
                  {count}
                </span>
              )}
            </button>
            {folderChildrenNode}
          </div>
        );
      }

      const isSelected = Boolean(currentSecondaryPath && currentSecondaryPath === entry.relPath);
      const isPrimary = Boolean(primaryDocPath && primaryDocPath === entry.relPath);
      const isPinned = pinnedSet.has(entry.relPath);
      const title = stripDocExtension(entry.name);
      return (
        <button
          key={entry.relPath}
          type="button"
          onClick={() => onSelect(entry.relPath)}
          className="w-full py-1.5 pr-2 rounded-[7px] flex items-center gap-1.5 text-left hover:bg-[var(--accent-soft)] ap-ease"
          style={{
            paddingLeft: `${22 + depth * 14}px`,
            background: isSelected ? 'var(--accent-soft)' : 'transparent',
            color: isSelected ? 'var(--accent)' : 'var(--text-1)',
          }}
        >
          <FileText
            className="w-3.5 h-3.5 shrink-0"
            style={{ color: isSelected ? 'var(--accent)' : 'var(--text-3)' }}
          />
          <span className="text-[12.5px] font-medium truncate flex-1 min-w-0">{title}</span>
          {isPinned && (
            <Star
              className="w-3 h-3 shrink-0 fill-current"
              style={{ color: 'var(--status-orange)' }}
            />
          )}
          {isPrimary && (
            <span
              className="text-[10px] px-1.5 py-[1px] rounded-[4px] shrink-0"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-3)' }}
            >
              {zh ? '主文档' : 'Primary'}
            </span>
          )}
          {isSelected && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />}
        </button>
      );
    });

  /** 统一键盘操控：↑/↓ 选文档、Enter 打开、Tab 切筛选分组、Esc 清搜索或关闭 */
  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;
    if (e.key === 'ArrowDown' && flatNavEntries.length > 0) {
      e.preventDefault();
      setActiveIdx((prev) => (prev + 1) % flatNavEntries.length);
      return;
    }
    if (e.key === 'ArrowUp' && flatNavEntries.length > 0) {
      e.preventDefault();
      setActiveIdx((prev) => (prev - 1 + flatNavEntries.length) % flatNavEntries.length);
      return;
    }
    if (e.key === 'Enter' && flatNavEntries.length > 0) {
      e.preventDefault();
      const target = flatNavEntries[activeIdx] ?? flatNavEntries[0];
      if (target) onSelect(target.relPath);
      return;
    }
    if (e.key === 'Tab' && !isSearching) {
      e.preventDefault();
      const curIdx = PICKER_TABS.indexOf(tab);
      const delta = e.shiftKey ? -1 : 1;
      const nextIdx = (curIdx + delta + PICKER_TABS.length) % PICKER_TABS.length;
      setTab(PICKER_TABS[nextIdx]);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (query) {
        setQuery('');
      } else {
        onClose?.();
      }
    }
  };

  const tabItems: Array<{ id: PickerTab; label: string; icon: React.ReactNode }> = [
    { id: 'recommended', label: zh ? '推荐' : 'For you', icon: <Compass className="w-3 h-3" /> },
    { id: 'open', label: zh ? '已打开' : 'Open', icon: <Layers className="w-3 h-3" /> },
    { id: 'pinned', label: zh ? '收藏' : 'Pinned', icon: <Star className="w-3 h-3" /> },
    { id: 'tree', label: zh ? '按目录' : 'Folders', icon: <Folder className="w-3 h-3" /> },
  ];

  const isPanel = variant === 'panel';

  let footerHint: string;
  if (isSearching) {
    footerHint = zh
      ? `找到 ${searchResults.length} 篇 · ↑↓ 选择 · ↵ 打开`
      : `${searchResults.length} found · ↑↓ · ↵`;
  } else if (tab === 'tree') {
    footerHint = zh
      ? '点击文件夹展开 · Tab 切分组'
      : 'Click folder to expand · Tab switch';
  } else {
    footerHint = zh
      ? '↑↓ 选择 · ↵ 打开 · Tab 切分组'
      : '↑↓ navigate · ↵ open · Tab switch';
  }

  return (
    <div
      className={
        isPanel
          ? 'h-full flex flex-col min-h-0 px-4 py-4 max-w-[540px] mx-auto w-full'
          : 'flex flex-col min-h-0 w-full'
      }
    >
      {/* 内嵌空选态顶部引导头 */}
      {isPanel && (
        <div className="mb-3 shrink-0">
          <div className="flex items-center gap-2">
            <span
              className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center shrink-0"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              <Columns2 className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[14px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {zh ? '选择对照文档' : 'Pick a Document to Compare'}
              </div>
              <div className="text-[11.5px]" style={{ color: 'var(--text-4)' }}>
                {zh
                  ? '输入标题或路径检索，或按住 Option / Alt 点击左侧目录树文档直达对照'
                  : 'Search by title or folder, or Option/Alt-click any doc in the sidebar'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 实时搜索输入框 */}
      <div className={`relative shrink-0 ${isPanel ? 'mb-2.5' : 'px-2 pt-2 pb-1.5'}`}>
        <Search
          className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 pointer-events-none"
          style={{
            left: isPanel ? '10px' : '18px',
            color: 'var(--text-4)',
          }}
        />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={zh ? '搜索文档名或所在文件夹…' : 'Search title or folder…'}
          className="ap-input w-full pl-8 pr-7 py-1.5 text-[12.5px]"
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              inputRef.current?.focus();
            }}
            className="w-4 h-4 rounded-full inline-flex items-center justify-center absolute top-1/2 -translate-y-1/2 hover:bg-[var(--bg-subtle-hover)]"
            style={{ right: isPanel ? '8px' : '16px', color: 'var(--text-4)' }}
            aria-label={zh ? '清空搜索' : 'Clear search'}
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* 4 枚快速筛选胶囊（搜索态自动隐藏以腾出列表空间） */}
      {!isSearching && (
        <div
          className={`flex items-center gap-1 shrink-0 ${isPanel ? 'pb-2.5 mb-2' : 'px-2 pb-1.5 mb-1'}`}
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          {tabItems.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className="flex-1 h-7 px-1.5 rounded-[7px] inline-flex items-center justify-center gap-1 text-[11.5px] font-medium truncate ap-ease"
                style={{
                  background: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-3)',
                }}
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* 内嵌待选态：若此前关闭过某篇对照文档，顶部呈现一键恢复条 */}
      {lastClosedEntry && (
        <button
          type="button"
          onClick={() => onSelect(lastClosedEntry.relPath)}
          className="mb-2.5 px-2.5 py-2 rounded-[9px] flex items-center gap-2 text-left shrink-0 hover:opacity-95 ap-ease"
          style={{
            background: 'var(--accent-soft)',
            border: '1px solid color-mix(in srgb, var(--accent) 22%, transparent)',
          }}
        >
          <History className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="text-[12px] font-medium shrink-0" style={{ color: 'var(--accent)' }}>
            {zh ? '继续上次对照' : 'Resume last'}
          </span>
          <span className="text-[12px] font-medium truncate flex-1 min-w-0" style={{ color: 'var(--text-1)' }}>
            {stripDocExtension(lastClosedEntry.name)}
          </span>
        </button>
      )}

      {/* 文档候选项滚动列表 */}
      <div
        ref={listRef}
        className={`flex-1 min-h-0 overflow-y-auto ${isPanel ? 'pr-0.5 space-y-3' : 'max-h-[340px] px-1.5 pb-1.5 space-y-2'}`}
      >
        {(() => {
          if (fileEntries.length === 0) {
            return (
              <div className="py-10 text-center text-[12px]" style={{ color: 'var(--text-4)' }}>
                {zh ? '当前知识库暂无文档' : 'No documents in knowledge base'}
              </div>
            );
          }

          if (isSearching) {
            if (searchResults.length === 0) {
              return (
                <div className="py-10 text-center text-[12px]" style={{ color: 'var(--text-4)' }}>
                  {zh ? '未找到匹配的对照文档' : 'No matching documents'}
                </div>
              );
            }
            return (
              <div className="space-y-0.5">
                {searchResults.map((entry, idx) => renderDocRow(entry, idx))}
              </div>
            );
          }

          if (tab === 'tree') {
            if (treeGroups.length <= 1) {
              const singleNodes = treeGroups[0]?.nodes ?? [];
              return <div className="space-y-0.5">{renderDirectoryTree(singleNodes, 0)}</div>;
            }
            return (
              <div className="space-y-2.5">
                {treeGroups.map((group) => (
                  <div key={group.id} className="space-y-0.5">
                    <div
                      className="px-2 py-0.5 text-[11px] font-medium truncate"
                      style={{ color: 'var(--text-4)' }}
                    >
                      {group.label}
                    </div>
                    {renderDirectoryTree(group.nodes, 0)}
                  </div>
                ))}
              </div>
            );
          }

          if (groupedSections.length === 0) {
            let emptyMsg = zh ? '暂无可对照文档' : 'No documents available';
            if (tab === 'open') {
              emptyMsg = zh ? '当前没有其他已打开标签' : 'No open tabs';
            } else if (tab === 'pinned') {
              emptyMsg = zh ? '尚未收藏任何置顶文档' : 'No pinned documents yet';
            }
            return (
              <div className="py-10 text-center text-[12px]" style={{ color: 'var(--text-4)' }}>
                {emptyMsg}
              </div>
            );
          }

          let runningIdx = 0;
          return groupedSections.map((group) => (
            <div key={group.id} className="space-y-0.5">
              <div
                className="px-2 py-0.5 text-[11px] font-medium flex items-center gap-1"
                style={{ color: 'var(--text-4)' }}
              >
                {group.id === 'rec-recent' && <Clock className="w-3 h-3 opacity-70" />}
                <span>{group.label}</span>
              </div>
              {group.items.map((entry) => {
                const idx = runningIdx;
                runningIdx += 1;
                return renderDocRow(entry, idx);
              })}
            </div>
          ));
        })()}
      </div>

      {/* 底部极简键盘操作提示 */}
      <div
        className={`pt-1.5 mt-1 flex items-center justify-between text-[10.5px] shrink-0 select-none ${isPanel ? '' : 'px-2 pb-1.5'}`}
        style={{ borderTop: '1px solid var(--hairline-soft)', color: 'var(--text-4)' }}
      >
        <span>{footerHint}</span>
        <span className="font-mono">Esc</span>
      </div>
    </div>
  );
}
