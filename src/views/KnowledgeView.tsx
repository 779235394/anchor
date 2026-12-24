import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  AlertTriangle,
  AlignLeft,
  Anchor,
  ArrowUpDown,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Columns2,
  Command,
  Copy,
  CopyPlus,
  Download,
  FileCode2,
  FilePlus,
  FileText,
  FoldVertical,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  History,
  Image as ImageIcon,
  Keyboard,
  Link2,
  ListTree,
  Loader2,
  LocateFixed,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  UnfoldVertical,
  Upload,
  X,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/Dialogs';
import { DocMarkdownEditor, type DocMarkdownEditorHandle } from '@/components/DocMarkdownEditor';
import { DocMarkdownViewer } from '@/components/DocMarkdownViewer';
import {
  DocFindReplaceBar,
  type DocFindReplaceState,
} from '@/components/docEditor/DocFindReplaceBar';
import {
  DocTabsBar,
  PlanetOrbitIcon,
  PlanetPreviewSlotIcon,
} from '@/components/docEditor/DocTabsBar';
import type { PlanetViewMemory } from '@/components/KnowledgePlanetView';
import { DocHistoryModal } from '@/components/docEditor/DocHistoryModal';
import { DocOutlinePanel } from '@/components/docEditor/DocOutlinePanel';
import { DocCommandPalette, type DocCommandItem } from '@/components/docEditor/DocCommandPalette';
import { DocShortcutsModal } from '@/components/docEditor/DocShortcutsModal';
import {
  formatShortcutLabel,
  isMacShortcutPlatform,
  isModPressed,
  normalizePhysicalCode,
  withShortcutTitle,
} from '@/components/docEditor/docShortcuts';
import {
  SecondaryDocPane,
  type SecondaryPaneScrollHandle,
} from '@/components/docEditor/SecondaryDocPane';
import type { DocCodeMirrorHandle } from '@/components/DocCodeMirrorEditor';
import { EmptyState } from '@/components/EmptyState';
import { GlassSelect } from '@/components/GlassSelect';
import { SegmentedControl } from '@/components/SegmentedControl';
import { todayStr } from '@/domain/date';
import {
  buildDocMarkdownLink,
  buildDocTemplate,
  buildDocTree,
  clampDocsSidebarWidth,
  computeAttachmentRelPath,
  countDetailedDocStats,
  countFolderDocsMap,
  DEFAULT_DOCS_SIDEBAR_WIDTH,
  ensureDocFileName,
  ensureExternalDocFileName,
  ensureMdFileName,
  extractExternalMarkdownAssets,
  extractToc,
  extractWorkspaceAttachmentRelPath,
  flattenVisibleTreeNodes,
  getBaseName,
  getParentRelPath,
  isPdfDocPath,
  joinDocRelPath,
  listCustomTemplateEntries,
  matchHeadingByAnchor,
  pruneDocOrderOnDelete,
  prunePinnedDocsOnDelete,
  remapDocOrderOnRename,
  remapPinnedDocsOnRename,
  renderDocTemplateVariables,
  reorderDocSiblings,
  resolveDocRelativeLink,
  resolveDuplicateDocRelPath,
  resolveUniqueDocRelPath,
  sanitizeEntryName,
  shouldFlushDocEditor,
  stripDocExtension,
  stripMdExtension,
  type DocEntry,
  type DocOrderMap,
  type DocSearchHit,
  type DocSortBy,
  type DocTemplateKind,
  type DocTocItem,
  type DocTreeNode,
  type ExternalDocAssetRef,
} from '@/domain/docs';
import {
  buildEnhancedDocHtml,
  renderDocToLongPngBytes,
  type ExportPngLayout,
} from '@/domain/docExport';
import { normalizePoeticSkinId, type PoeticSkinId } from '@/domain/types';
import {
  POETIC_THEMES,
  getPoeticThemeName,
  getPoeticThemePreset,
} from '@/domain/poeticThemes';
import {
  buildExternalAssetCacheKey,
  buildRootDisplayNameMap,
  classifyDocAssetRef,
  getDocRootId,
  isExternalVirtualPath,
  isSameDocRoot,
  makeExternalRootVirtualPath,
  parseVirtualDocPath,
  resolveExternalDropIntent,
  toVirtualDocPath,
  type DocRootInfo,
  type ExternalDropIntent,
  type ExternalDropSection,
} from '@/domain/docRoots';
import {
  KNOWLEDGE_PLANET_TAB_PATH,
  applyPlanetDocOpenTransition,
  applySecondaryDocOpenTransition,
  isKnowledgePlanetTab,
  prunePlanetPreviewPath,
  remapPlanetPreviewPath,
  type KnowledgeGraphPayload,
} from '@/domain/knowledgeGraph';
import { formatMarkdownDocument } from '@/domain/markdownFormat';
import {
  extractMarkdownImageTargets,
  toggleMarkdownTaskItem,
} from '@/domain/markdown';
import { resolveCurrentThemeMode } from '@/services/mermaidRender';
import { getDict } from '@/i18n';
import { isWebsiteDemoMode } from '@/services/demoMode';
import {
  isTauriRuntime,
  registerNativeDropZone,
  storageApi,
  type NativeDropPoint,
} from '@/services/storage';
import {
  clearWorkspaceImageFailedKeys,
  workspaceImageCache,
} from '@/services/boundedImageCache';
import {
  readKnowledgeWorkspaceSession,
  registerBeforeFlushHook,
  useWorkbenchStore,
  writeKnowledgeWorkspaceSession,
  type KnowledgeViewModeKey,
} from '@/store/workbenchStore';
import { hasOpenDialog, isImeComposing, useDialogA11y } from '@/hooks/useDialogA11y';

/** 仅在切换到源码或分屏模式时才动态加载精简 CodeMirror 6 独立分包 */
const LazyDocCodeMirrorEditor = lazy(() => import('@/components/DocCodeMirrorEditor'));
const LazyDocPdfViewer = lazy(() => import('@/components/DocPdfViewer'));
/** 统一「排版与导出预览」弹窗按需独立拆包，不增加主窗首屏包体积 */
const LazyDocThemeExportModal = lazy(() =>
  import('@/components/docEditor/DocThemeExportModal').then((m) => ({
    default: m.DocThemeExportModal,
  })),
);
/** 知识星球三维天体引用图谱独立懒加载拆包（未打开页签时零字节预加载） */
const LazyKnowledgePlanetView = lazy(() => import('@/components/KnowledgePlanetView'));

type DocDisplayMode = KnowledgeViewModeKey;
type SaveIndicator = 'saved' | 'dirty' | 'saving';

interface InlineTreeEditState {
  mode: 'new-doc' | 'new-folder' | 'rename';
  parentDir: string;
  targetEntry?: DocEntry;
  templateContent?: string;
  value: string;
  errorMsg: string | null;
}

/** 将全文搜索摘要片段按关键词大小写不敏感切分为带高亮标记的 React 节点数组 */
function renderHighlightedSnippet(snippet: string, query: string) {
  const cleanQuery = query.trim();
  if (!cleanQuery || !snippet) return snippet;
  const escaped = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escaped})`, 'gi');
  const parts = snippet.split(re);
  if (parts.length <= 1) return snippet;
  const lowerQuery = cleanQuery.toLowerCase();
  return parts.map((part, idx) => {
    if (part.toLowerCase() === lowerQuery) {
      return (
        <mark key={idx} className="ap-kb-search-mark">
          {part}
        </mark>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

interface ContextMenuState {
  entry: DocEntry;
  x: number;
  y: number;
}

interface RootContextMenuState {
  root: DocRootInfo;
  x: number;
  y: number;
}

/** 左侧「锚点工作区」与「外部工作区」分区头及空白处右键/更多图标菜单状态 */
interface SectionMenuState {
  section: 'workspace' | 'external';
  x: number;
  y: number;
}

const DEFAULT_EXT_SECTION_HEIGHT = 220;
const MIN_EXT_SECTION_HEIGHT = 110;

interface MoveAssetsPromptState {
  docName: string;
}

interface ExternalAssetNoticeState {
  assets: ExternalDocAssetRef[];
  /** 若导入发生在外部挂载根，记录首个导入文档虚拟路径以便底部按钮直达所在文件夹 */
  revealPath?: string;
}

interface TreePointerDragState {
  srcRelPath: string;
  srcName: string;
  srcIsDir: boolean;
  curX: number;
  curY: number;
}

type TreeDropIntent =
  | { kind: 'inside'; dirRelPath: string }
  | { kind: 'before'; targetRelPath: string; parentDir: string }
  | { kind: 'after'; targetRelPath: string; parentDir: string };

const SORT_CYCLE: readonly DocSortBy[] = ['manual', 'name', 'updated'] as const;

/** 生成包含存储模式、工作区目录与文档路径的复合归属键，隔离切库后同名同内容文档的图片解析状态 */
function buildDocScopeKey(
  storageMode: string,
  dataDir: string,
  relPath: string | null,
): string | null {
  if (!relPath) return null;
  return `${storageMode}:${dataDir}:${relPath}`;
}

/** 挂载至 document.body 的锚定浮层传送门（支持左/右对齐，脱离毛玻璃与 overflow-hidden 裁切并严格低于 z-50 模态框） */
function HeaderAnchoredPortal({
  open,
  anchorRef,
  width,
  align = 'right',
  className,
  children,
}: {
  open: boolean;
  anchorRef: React.RefObject<HTMLElement | null>;
  width: number;
  align?: 'left' | 'right';
  className: string;
  children: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number; maxHeight: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) {
      setCoords(null);
      return;
    }
    const compute = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const margin = 10;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const panelW = panelRef.current?.offsetWidth || width;
      const panelH = panelRef.current?.offsetHeight || 280;

      let left = align === 'left' ? rect.left : rect.right - panelW;
      if (left < margin) left = margin;
      if (left + panelW > vw - margin) {
        left = Math.max(margin, vw - panelW - margin);
      }

      const spaceBelow = vh - rect.bottom - 8 - margin;
      const spaceAbove = rect.top - 8 - margin;
      let top = rect.bottom + 8;
      let maxHeight = Math.max(160, spaceBelow);
      if (panelH > spaceBelow && spaceAbove > spaceBelow) {
        top = Math.max(margin, rect.top - Math.min(panelH, spaceAbove) - 8);
        maxHeight = Math.max(160, spaceAbove);
      }
      setCoords({ top, left, maxHeight });
    };
    compute();
    window.addEventListener('resize', compute);
    return () => window.removeEventListener('resize', compute);
  }, [open, anchorRef, width, align]);

  if (!open) return null;
  return createPortal(
    <div
      ref={panelRef}
      data-kb-popover="1"
      data-tauri-drag-region="false"
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'fixed',
        top: coords ? coords.top : -9999,
        left: coords ? coords.left : -9999,
        maxHeight: coords ? `${coords.maxHeight}px` : undefined,
        visibility: coords ? 'visible' : 'hidden',
        zIndex: 48,
      }}
      className={`${className} overflow-y-auto`}
    >
      {children}
    </div>,
    document.body,
  );
}

/** 知识库顶栏 4 个平级镜头模式键（映射到既有 displayMode + editSourceMode，零数据变更） */
type KbModeKey = 'read' | 'edit' | 'source' | 'split';

/** 会话级格式工具条展开记忆（D4 / D8 真机修订：默认展开，点击顶栏 Aa 可在当前会话按需收起，不落盘） */
let kbFormatBarSessionOpen = true;

/** 窗口重新聚焦触发外部目录树复查的最小冷却时长（毫秒），避免频繁切屏反复扫盘 */
const FOCUS_TREE_REFRESH_COOLDOWN_MS = 5000;

/** 比较两份目录条目数组在展示与排序维度是否完全等价，用于短路无变化的 React 重渲染 */
function areDocEntriesEqual(a: DocEntry[], b: DocEntry[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.relPath !== y.relPath ||
      x.name !== y.name ||
      x.isDir !== y.isDir ||
      x.updatedAt !== y.updatedAt ||
      x.size !== y.size ||
      x.hasAssets !== y.hasAssets
    ) {
      return false;
    }
  }
  return true;
}

/** 局部替换目录树中单个根（工作区或指定外部根）对应的连续分区，保持其余根条目与整体顺序不变 */
function replaceRootEntriesInList(
  prev: DocEntry[],
  rootId: string | null,
  nextRootEntries: DocEntry[],
  pendingSessionEmpty: Record<string, DocEntry>,
): DocEntry[] {
  const existingSet = new Set(nextRootEntries.map((e) => e.relPath));
  const patchedRootEntries: DocEntry[] = [...nextRootEntries];
  if (rootId) {
    for (const [vPath, dirEntry] of Object.entries(pendingSessionEmpty)) {
      if (getDocRootId(vPath) === rootId && !existingSet.has(vPath)) {
        existingSet.add(vPath);
        patchedRootEntries.push(dirEntry);
      }
    }
  }

  if (rootId === null) {
    const keptExternal = prev.filter((e) => isExternalVirtualPath(e.relPath));
    return [...patchedRootEntries, ...keptExternal];
  }

  const prefix = `${makeExternalRootVirtualPath(rootId)}/`;
  let firstIdx = -1;
  const result: DocEntry[] = [];
  for (let i = 0; i < prev.length; i += 1) {
    const item = prev[i];
    if (item.relPath.startsWith(prefix)) {
      if (firstIdx < 0) {
        firstIdx = result.length;
        result.push(...patchedRootEntries);
      }
      continue;
    }
    result.push(item);
  }
  if (firstIdx < 0) {
    result.push(...patchedRootEntries);
  }
  return result;
}

export function KnowledgeView() {
  const {
    lang,
    uiSkin,
    uiAccent,
    pinnedDocsRaw,
    docsSortBy,
    docsSidebarWidth,
    dataDir,
    storageMode,
    autoMoveDocAssetsOnRename,
    docOrderRaw,
    activeDocPath,
    docRoots,
    focusedDocDirPath,
    focusedDocDirSeq,
    commandPaletteOpen,
    mobileModalOpen,
    updateModalOpen,
    knowledgeViewState,
    patchViewState,
    setActiveDocPath,
    refreshDocRoots,
    clearFocusedDocDir,
    migrateAbsorbedDocRoots,
    togglePinDoc,
    setDocOrder,
    updateConfig,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      lang: s.config.lang,
      uiSkin: s.config.uiSkin,
      uiAccent: s.config.uiAccent,
      pinnedDocsRaw: s.config.pinnedDocs,
      docsSortBy: s.config.docsSortBy,
      docsSidebarWidth: s.config.docsSidebarWidth,
      dataDir: s.config.dataDir,
      storageMode: s.config.storageMode,
      autoMoveDocAssetsOnRename: Boolean(s.config.autoMoveDocAssetsOnRename),
      docOrderRaw: s.data.meta.docOrder,
      activeDocPath: s.activeDocPath,
      docRoots: s.docRoots,
      focusedDocDirPath: s.focusedDocDirPath,
      focusedDocDirSeq: s.focusedDocDirSeq,
      commandPaletteOpen: s.commandPaletteOpen,
      mobileModalOpen: s.mobileModalOpen,
      updateModalOpen: s.updateModalOpen,
      knowledgeViewState: s.viewState.knowledge,
      patchViewState: s.patchViewState,
      setActiveDocPath: s.setActiveDocPath,
      refreshDocRoots: s.refreshDocRoots,
      clearFocusedDocDir: s.clearFocusedDocDir,
      migrateAbsorbedDocRoots: s.migrateAbsorbedDocRoots,
      togglePinDoc: s.togglePinDoc,
      setDocOrder: s.setDocOrder,
      updateConfig: s.updateConfig,
      pushToast: s.pushToast,
    })),
  );
  const t = getDict(lang);
  const activeSkin = normalizePoeticSkinId(uiSkin);
  const activeSkinPreset = getPoeticThemePreset(activeSkin);
  const pinnedDocs = pinnedDocsRaw ?? [];
  const pinnedDocsRef = useRef<string[]>(pinnedDocs);
  pinnedDocsRef.current = pinnedDocs;
  const docRootsRef = useRef<DocRootInfo[]>(docRoots);
  docRootsRef.current = docRoots;
  const docRootsMap = useMemo(() => new Map(docRoots.map((r) => [r.id, r])), [docRoots]);
  const rootDisplayNames = useMemo(() => buildRootDisplayNameMap(docRoots), [docRoots]);
  const docRootsSig = useMemo(
    () => docRoots.map((r) => `${r.id}:${r.path}:${r.available ? 1 : 0}`).join('|'),
    [docRoots],
  );
  const autoMoveAssetsRef = useRef(autoMoveDocAssetsOnRename);
  autoMoveAssetsRef.current = autoMoveDocAssetsOnRename;
  const docOrder: DocOrderMap = useMemo(() => docOrderRaw ?? {}, [docOrderRaw]);
  const sortBy: DocSortBy = docsSortBy ?? 'manual';

  const workspaceSessionKey = `${storageMode}:${dataDir}`;
  const [entries, setEntries] = useState<DocEntry[]>([]);
  const [loadingTree, setLoadingTree] = useState(true);
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>(
    () => readKnowledgeWorkspaceSession(`${storageMode}:${dataDir}`)?.expandedDirs ?? {},
  );
  const sessionHydratedKeyRef = useRef<string | null>(null);
  const searchQuery = knowledgeViewState.treeQuery;
  const setSearchQuery = useCallback(
    (next: string) => patchViewState('knowledge', { treeQuery: next }),
    [patchViewState],
  );

  const [sidebarWidth, setSidebarWidth] = useState<number>(() =>
    clampDocsSidebarWidth(
      docsSidebarWidth,
      typeof window !== 'undefined' ? window.innerWidth : undefined,
    ),
  );
  const [resizingSidebar, setResizingSidebar] = useState(false);

  const [content, setContent] = useState('');
  /** 标识当前 `content` 状态归属的「工作区 + 文档路径」复合键，防止切文档或切库期间图片解析错配或漏刷新 */
  const [contentDocKey, setContentDocKey] = useState<string | null>(null);
  const activeDocScopeKey = buildDocScopeKey(storageMode, dataDir, activeDocPath);
  const workspaceScopeRef = useRef({ storageMode, dataDir });
  workspaceScopeRef.current = { storageMode, dataDir };
  const [diskContent, setDiskContent] = useState('');
  const [saveState, setSaveState] = useState<SaveIndicator>('saved');
  const [externalConflict, setExternalConflict] = useState(false);

  const displayMode = knowledgeViewState.viewMode;
  const editSourceMode = knowledgeViewState.editSourceMode;
  const focusMode = knowledgeViewState.sidebarCollapsed;
  const showToc = knowledgeViewState.tocOpen;
  const tocFloating = knowledgeViewState.tocFloating;
  const openTabs = knowledgeViewState.openTabs;
  const pinnedTabs = knowledgeViewState.pinnedTabs;
  const secondaryDocPath = knowledgeViewState.secondaryDocPath;
  /** 右侧双文档对照面板是否处于打开状态（含 `''` 待选文档空态与已加载文档态） */
  const isSecondaryPaneOpen = secondaryDocPath !== null;
  const [lastClosedSecondaryPath, setLastClosedSecondaryPath] = useState<string | null>(null);
  const wideWidth = knowledgeViewState.wideWidth;
  const showLineNumbers = knowledgeViewState.showLineNumbers;
  const tabsHidden = knowledgeViewState.tabsHidden;
  const formatSpaceCjkLatin = knowledgeViewState.formatSpaceCjkLatin;
  const zh = lang !== 'en';
  const isActivePlanet = isKnowledgePlanetTab(activeDocPath);
  const isActivePdf = !isActivePlanet && isPdfDocPath(activeDocPath);
  const [pdfRefreshTick, setPdfRefreshTick] = useState(0);
  /** 知识星球临时浏览复用页签状态（编辑正文或固定标签即自动转正为常规页签） */
  const [planetPreviewTabPath, setPlanetPreviewTabPath] = useState<string | null>(null);
  const planetPreviewTabPathRef = useRef<string | null>(null);
  planetPreviewTabPathRef.current = planetPreviewTabPath;
  /** 知识星球图谱数据快照、加载状态、脏版本号与跨页签会话视口记忆 */
  const [planetGraph, setPlanetGraph] = useState<KnowledgeGraphPayload | null>(null);
  const planetGraphRef = useRef<KnowledgeGraphPayload | null>(null);
  planetGraphRef.current = planetGraph;
  const [planetGraphLoading, setPlanetGraphLoading] = useState(false);
  const [planetGraphError, setPlanetGraphError] = useState<string | null>(null);
  const [planetRefreshTick, setPlanetRefreshTick] = useState(0);
  const planetDataVersionRef = useRef(0);
  const planetFetchedKeyRef = useRef<string | null>(null);
  /** 标记文档或目录树变更；非星图激活态仅递增版本号零重渲染，激活态立即触发静默增量刷新 */
  const markPlanetGraphDirty = useCallback(() => {
    planetDataVersionRef.current += 1;
    if (activePathRef.current === KNOWLEDGE_PLANET_TAB_PATH) {
      setPlanetRefreshTick((n) => n + 1);
    }
  }, []);
  const planetMemoryRef = useRef<PlanetViewMemory>({
    camera: null,
    nodes: new Map(),
    hideOrphans: false,
    ambientMotion: null,
    selectedPath: null,
  });
  /** 当前文档读盘失败原因（如非 UTF-8 编码或无权限，期间强制只读禁写并收起编辑/分屏栏） */
  const [docReadError, setDocReadError] = useState<string | null>(null);
  const docReadErrorRef = useRef<string | null>(null);
  docReadErrorRef.current = docReadError;
  const [docReloadTick, setDocReloadTick] = useState(0);
  const isEditableDocBlocked = isActivePlanet || isActivePdf || Boolean(docReadError);
  const isVisualEdit = !isEditableDocBlocked && displayMode === 'edit' && !editSourceMode;
  const isSourceEdit = !isEditableDocBlocked && displayMode === 'edit' && editSourceMode;
  const isPreviewMode = !isEditableDocBlocked && displayMode === 'preview';
  /** 当前主编辑区（单栏编辑或预览左栏）是否挂载所见即所得可视化编辑器 */
  const hasVisualEditor =
    !isEditableDocBlocked && (displayMode === 'edit' || isPreviewMode) && !editSourceMode;
  /** 当前预览模式左栏是否切换为 CodeMirror 6 源码子态 */
  const isPreviewSource = isPreviewMode && editSourceMode;
  const isThreePane = isPreviewMode && isSecondaryPaneOpen;
  /** 同时开启分屏与双文档对照（1:1:1 三栏）时，水深计大纲自动收为 0px 占宽悬浮迷你横杠 */
  const autoFloatingLocked = isThreePane;
  const effectiveTocFloating = tocFloating || autoFloatingLocked;

  // 会话级格式工具条开关、源码光标行列、PDF 底栏状态与分屏黄铜航线坐标
  const [formatBarOpen, setFormatBarOpen] = useState(kbFormatBarSessionOpen);
  const [cursorPos, setCursorPos] = useState<{ line: number; col: number }>({ line: 1, col: 1 });
  const [pdfStatus, setPdfStatus] = useState<{
    currentPage: number;
    pageCount: number;
    scalePercent: number;
  }>({ currentPage: 1, pageCount: 0, scalePercent: 100 });
  const [canvasWidth, setCanvasWidth] = useState<number>(1200);
  const [splitCourseTick, setSplitCourseTick] = useState(0);
  const splitCourseSvgRef = useRef<SVGSVGElement | null>(null);
  const [splitCourseGeom, setSplitCourseGeom] = useState<{
    y1: number;
    y2: number;
    width: number;
    height: number;
  } | null>(null);

  /** 切换会话级常驻格式工具条（Aa）展开态 */
  const toggleFormatBarOpen = useCallback(() => {
    setFormatBarOpen((prev) => {
      const next = !prev;
      kbFormatBarSessionOpen = next;
      return next;
    });
  }, []);

  /** 计算顶栏 4 个平级镜头入口当前激活值 */
  let activeKbMode: KbModeKey = 'read';
  if (displayMode === 'preview') {
    activeKbMode = 'split';
  } else if (displayMode === 'edit' && editSourceMode) {
    activeKbMode = 'source';
  } else if (displayMode === 'edit') {
    activeKbMode = 'edit';
  }

  const setFocusMode = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved =
        typeof next === 'function'
          ? next(useWorkbenchStore.getState().viewState.knowledge.sidebarCollapsed)
          : next;
      patchViewState('knowledge', { sidebarCollapsed: resolved });
    },
    [patchViewState],
  );
  const setShowToc = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved =
        typeof next === 'function'
          ? next(useWorkbenchStore.getState().viewState.knowledge.tocOpen)
          : next;
      patchViewState('knowledge', { tocOpen: resolved });
    },
    [patchViewState],
  );
  const toggleTocFloating = useCallback(() => {
    if (autoFloatingLocked) return;
    const cur = useWorkbenchStore.getState().viewState.knowledge.tocFloating;
    patchViewState('knowledge', { tocFloating: !cur });
  }, [autoFloatingLocked, patchViewState]);

  const [titleDraft, setTitleDraft] = useState('');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [editorPrefsOpen, setEditorPrefsOpen] = useState(false);
  const [statsPopoverOpen, setStatsPopoverOpen] = useState(false);
  const [skinPopoverOpen, setSkinPopoverOpen] = useState(false);
  const statsBtnRef = useRef<HTMLButtonElement | null>(null);
  const prefsBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [exportPreviewOpen, setExportPreviewOpen] = useState(false);
  const [exportPreviewSnapshot, setExportPreviewSnapshot] = useState<{
    title: string;
    markdown: string;
  } | null>(null);
  const [exportingAsset, setExportingAsset] = useState(false);
  const [exportingAssetLabel, setExportingAssetLabel] = useState<string | null>(null);
  const [selectedText, setSelectedText] = useState('');
  /** 预览双栏 / 双文档对照双栏的左栏占比（0.25 ~ 0.75，双击分隔条复位 0.5） */
  const [splitPaneRatio, setSplitPaneRatio] = useState(0.5);
  /** 预览 + 双文档对照三栏模式下的三栏占比（双击分隔条复位等分） */
  const [threePaneRatios, setThreePaneRatios] = useState<[number, number, number]>([
    1 / 3,
    1 / 3,
    1 / 3,
  ]);
  const [resizingPaneIdx, setResizingPaneIdx] = useState<number | null>(null);
  /** 双文档对照栏是否开启与主文档按比例双向同步滚动 */
  const [secondarySyncScroll, setSecondarySyncScroll] = useState(false);
  /** 快捷键速查浮窗开关 */
  const [shortcutsModalOpen, setShortcutsModalOpen] = useState(false);
  /** 知识库专属命令面板开关（Cmd/Ctrl+Shift+P） */
  const [docCommandPaletteOpen, setDocCommandPaletteOpen] = useState(false);
  /** 目录树多选路径集合（支持 Cmd/Ctrl+点击 与 Shift+点击连选批量移动/删除） */
  const [selectedTreePaths, setSelectedTreePaths] = useState<string[]>([]);
  const [batchMoveTargetDir, setBatchMoveTargetDir] = useState('');
  const [batchDeletePaths, setBatchDeletePaths] = useState<string[] | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [activeTocIndex, setActiveTocIndex] = useState(0);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [collapsedTocIds, setCollapsedTocIds] = useState<Record<string, boolean>>({});
  const [findState, setFindState] = useState<DocFindReplaceState>({
    open: false,
    showReplace: false,
    query: '',
    replacement: '',
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    activeIndex: 0,
  });
  const [findMatchCount, setFindMatchCount] = useState(0);
  const [findFocusSeq, setFindFocusSeq] = useState(0);
  const [findFocusTarget, setFindFocusTarget] = useState<'find' | 'replace'>('find');
  const [secondaryRefreshTick, setSecondaryRefreshTick] = useState(0);
  /** 记录本篇文档是否已挂载过源码编辑器，用于同篇「可视化 ⇄ 源码」隐藏保活不丢撤销栈 */
  const [sourceMountedScopeKey, setSourceMountedScopeKey] = useState<string | null>(null);
  /** 从左侧全文检索点击摘要跳转时静默激活的文内高亮词（按 Esc 可随时清除） */
  const [silentFindQuery, setSilentFindQuery] = useState<string | null>(null);
  const pendingFullTextQueryRef = useRef<{ docPath: string; query: string } | null>(null);
  const [contentSearchHits, setContentSearchHits] = useState<DocSearchHit[]>([]);
  const [contentSearching, setContentSearching] = useState(false);
  const contentSearchSeqRef = useRef(0);
  const [navHistoryState, setNavHistoryState] = useState<{ stack: string[]; idx: number }>({
    stack: [],
    idx: -1,
  });
  const skipHistoryPushRef = useRef(false);
  const pendingAnchorRef = useRef<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [rootContextMenu, setRootContextMenu] = useState<RootContextMenuState | null>(null);
  const [sectionMenu, setSectionMenu] = useState<SectionMenuState | null>(null);
  const [templateMenuExpanded, setTemplateMenuExpanded] = useState(false);
  const [collapsedRoots, setCollapsedRoots] = useState<Record<string, boolean>>(
    () => readKnowledgeWorkspaceSession(`${storageMode}:${dataDir}`)?.collapsedRoots ?? {},
  );
  const [externalSectionHeight, setExternalSectionHeight] = useState<number>(
    () =>
      readKnowledgeWorkspaceSession(`${storageMode}:${dataDir}`)?.externalSectionHeight ??
      DEFAULT_EXT_SECTION_HEIGHT,
  );
  const [resizingExtSection, setResizingExtSection] = useState(false);
  /** 外部根中在本次会话内新建但尚无文档的空文件夹（仅本次会话可见，不落盘） */
  const [sessionEmptyDirs, setSessionEmptyDirs] = useState<Record<string, DocEntry>>({});
  const sessionEmptyDirsRef = useRef<Record<string, DocEntry>>(sessionEmptyDirs);
  sessionEmptyDirsRef.current = sessionEmptyDirs;
  /** 同步更新会话级外部空目录状态与 Ref，确保紧随其后的 `refreshTree()` 立即感知新目录 */
  const updateSessionEmptyDirs = useCallback(
    (
      updater:
        | Record<string, DocEntry>
        | ((prev: Record<string, DocEntry>) => Record<string, DocEntry>),
    ) => {
      const next =
        typeof updater === 'function' ? updater(sessionEmptyDirsRef.current) : updater;
      sessionEmptyDirsRef.current = next;
      setSessionEmptyDirs(next);
    },
    [],
  );
  /** 判断虚拟路径是否归属于「已挂载但当前不可用」的外部根（用于保护离线根标签不被误清） */
  const isUnavailableExternalPath = useCallback(
    (virtualPath: string | null | undefined, roots: DocRootInfo[]): boolean => {
      const rid = getDocRootId(virtualPath);
      if (!rid) return false;
      const matched = roots.find((r) => r.id === rid);
      return Boolean(matched && !matched.available);
    },
    [],
  );
  /** 移动/重命名含同名 .assets 文件夹的外部文档时的确认弹窗状态 */
  const [moveAssetsPrompt, setMoveAssetsPrompt] = useState<MoveAssetsPromptState | null>(null);
  const [moveAssetsRemember, setMoveAssetsRemember] = useState(false);
  const moveAssetsResolveRef = useRef<((choice: 'move' | 'only-doc' | 'cancel') => void) | null>(
    null,
  );
  const [inlineEdit, setInlineEdit] = useState<InlineTreeEditState | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const inlineSubmittingRef = useRef(false);
  const [focusedTreePath, setFocusedTreePath] = useState<string | null>(null);
  const [locatedFlashPath, setLocatedFlashPath] = useState<string | null>(null);
  const locatedFlashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DocEntry | null>(null);
  const [assetNotice, setAssetNotice] = useState<ExternalAssetNoticeState | null>(null);

  const [pointerDrag, setPointerDrag] = useState<TreePointerDragState | null>(null);
  const [dropIntent, setDropIntent] = useState<TreeDropIntent | null>(null);
  const [externalDropIntent, setExternalDropIntent] = useState<ExternalDropIntent | null>(null);
  const [canvasDropHover, setCanvasDropHover] = useState(false);
  const [imageDataMap, setImageDataMap] = useState<Record<string, string>>({});
  const [exportingPdf, setExportingPdf] = useState(false);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const docDirtyRef = useRef(false);
  const contentRef = useRef(content);
  const diskContentRef = useRef(diskContent);
  const activePathRef = useRef(activeDocPath);
  const entriesRef = useRef(entries);
  const docOrderRef = useRef(docOrder);
  const sortByRef = useRef(sortBy);
  const expandedDirsRef = useRef(expandedDirs);
  const justDraggedRef = useRef(false);
  const autoExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoExpandTargetRef = useRef<string | null>(null);
  const treeAsideRef = useRef<HTMLElement | null>(null);
  const treeScrollRef = useRef<HTMLDivElement | null>(null);
  const mainCanvasRef = useRef<HTMLDivElement | null>(null);
  const treeSearchInputRef = useRef<HTMLInputElement | null>(null);
  const lastTreeAnchorPathRef = useRef<string | null>(null);
  const multiPaneHostRef = useRef<HTMLDivElement | null>(null);
  const paneSplitterCleanupRef = useRef<(() => void) | null>(null);
  const secondaryScrollRef = useRef<SecondaryPaneScrollHandle | null>(null);
  const secondarySyncScrollRef = useRef(false);
  secondarySyncScrollRef.current = secondarySyncScroll;
  const secondaryScrollLockRef = useRef<'primary' | 'secondary' | null>(null);
  const secondaryScrollRafRef = useRef<number | null>(null);
  const viewerScrollRef = useRef<HTMLDivElement | null>(null);
  const activeCmRef = useRef<DocCodeMirrorHandle | null>(null);
  const splitPreviewRef = useRef<HTMLDivElement | null>(null);
  const splitScrollLockRef = useRef<'editor' | 'preview' | null>(null);
  const splitScrollRafRef = useRef<number | null>(null);
  /** 模式切换前采集的滚动比例，待目标视图首帧布局就绪后自动恢复 */
  const pendingModeScrollRatioRef = useRef<number | null>(null);
  /** 新建文档后待内容加载完成自动聚焦正文的相对路径 */
  const pendingFocusNewDocRef = useRef<string | null>(null);
  /** 顶栏标题按 Esc 取消改名标记，防止失焦后误提交重命名 */
  const titleRenameCanceledRef = useRef(false);
  /** 顶栏标题按 Enter 确认改名后是否将键盘焦点自动归还编辑器 */
  const titleRenameRefocusRef = useRef(false);
  const selectedTextRef = useRef('');
  selectedTextRef.current = selectedText;
  /** 最近关闭的文档标签栈（最多保留 10 条，供 Cmd/Ctrl+Shift+T 撤销关闭） */
  const recentlyClosedTabsRef = useRef<string[]>([]);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const [contextMenuPos, setContextMenuPos] = useState<{ top: number; left: number } | null>(null);
  const rootContextMenuRef = useRef<HTMLDivElement | null>(null);
  const [rootContextMenuPos, setRootContextMenuPos] = useState<{ top: number; left: number } | null>(
    null,
  );
  const sectionMenuRef = useRef<HTMLDivElement | null>(null);
  const [sectionMenuPos, setSectionMenuPos] = useState<{ top: number; left: number } | null>(null);
  const editorControlRef = useRef<DocMarkdownEditorHandle | null>(null);

  useDialogA11y(!!assetNotice, () => setAssetNotice(null));
  useDialogA11y(!!moveAssetsPrompt, () => {
    const resolver = moveAssetsResolveRef.current;
    moveAssetsResolveRef.current = null;
    setMoveAssetsPrompt(null);
    setMoveAssetsRemember(false);
    resolver?.('cancel');
  });

  /** 将 0 ~ 1 滚动比例归一化为整数百分比并仅在变化时刷新阅读进度状态 */
  const updateScrollProgress = useCallback((ratio: number) => {
    const pct = Math.min(100, Math.max(0, Math.round(ratio * 100)));
    setScrollProgress((prev) => (prev === pct ? prev : pct));
  }, []);

  // 实测右键菜单真实宽高，靠近视口底部自动向上翻转并钳位至安全视口范围
  useLayoutEffect(() => {
    if (!contextMenu) {
      setContextMenuPos(null);
      return;
    }
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = contextMenuRef.current?.getBoundingClientRect();
    const menuW = rect?.width || 184;
    const menuH = rect?.height || 240;

    let left = contextMenu.x;
    if (left + menuW > vw - margin) {
      left = Math.max(margin, vw - menuW - margin);
    }
    let top = contextMenu.y;
    if (top + menuH > vh - margin) {
      const flippedTop = contextMenu.y - menuH;
      top = flippedTop >= margin ? flippedTop : Math.max(margin, vh - menuH - margin);
    }
    setContextMenuPos({ top, left });
  }, [contextMenu, templateMenuExpanded]);

  // 实测外部根右键菜单真实宽高并钳位至安全视口范围
  useLayoutEffect(() => {
    if (!rootContextMenu) {
      setRootContextMenuPos(null);
      return;
    }
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = rootContextMenuRef.current?.getBoundingClientRect();
    const menuW = rect?.width || 184;
    const menuH = rect?.height || 180;

    let left = rootContextMenu.x;
    if (left + menuW > vw - margin) {
      left = Math.max(margin, vw - menuW - margin);
    }
    let top = rootContextMenu.y;
    if (top + menuH > vh - margin) {
      const flippedTop = rootContextMenu.y - menuH;
      top = flippedTop >= margin ? flippedTop : Math.max(margin, vh - menuH - margin);
    }
    setRootContextMenuPos({ top, left });
  }, [rootContextMenu, templateMenuExpanded]);

  // 实测工作区分区菜单真实宽高并钳位至安全视口范围
  useLayoutEffect(() => {
    if (!sectionMenu) {
      setSectionMenuPos(null);
      return;
    }
    const margin = 8;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = sectionMenuRef.current?.getBoundingClientRect();
    const menuW = rect?.width || 200;
    const menuH = rect?.height || 220;

    let left = sectionMenu.x;
    if (left + menuW > vw - margin) {
      left = Math.max(margin, vw - menuW - margin);
    }
    let top = sectionMenu.y;
    if (top + menuH > vh - margin) {
      const flippedTop = sectionMenu.y - menuH;
      top = flippedTop >= margin ? flippedTop : Math.max(margin, vh - menuH - margin);
    }
    setSectionMenuPos({ top, left });
  }, [sectionMenu, templateMenuExpanded]);

  contentRef.current = content;
  diskContentRef.current = diskContent;
  activePathRef.current = activeDocPath;
  entriesRef.current = entries;
  docOrderRef.current = docOrder;
  sortByRef.current = sortBy;
  expandedDirsRef.current = expandedDirs;

  /** 按工作区与外部根拆分逻辑挑出回退首篇文档路径，避免虚拟 `.ext` 路径误导 `buildDocTree` */
  const pickFallbackFirstDoc = useCallback((list: DocEntry[]): string | null => {
    const wsList = list.filter((e) => !isExternalVirtualPath(e.relPath));
    const orderedWs = buildDocTree(wsList, sortByRef.current, docOrderRef.current);
    const firstWsDoc = orderedWs.find((n) => !n.entry.isDir)?.entry.relPath ?? null;
    if (firstWsDoc) return firstWsDoc;
    const firstAny = list.find((e) => !e.isDir)?.relPath ?? null;
    return firstAny;
  }, []);

  /** 目录树全量刷新单调序号，防止较慢的旧扫描结果回写覆盖最新目录树 */
  const refreshTreeSeqRef = useRef(0);
  /** 单根局部刷新按根隔离的单调序号，避免并发单根刷新乱序回写 */
  const rootRefreshSeqRef = useRef<Record<string, number>>({});
  /** 最近一次完成目录树刷新的时间戳（毫秒），供窗口回切焦点冷却节流 */
  const lastTreeRefreshAtRef = useRef(0);

  /** 并发刷新工作区知识库与全部可用外部挂载根的目录树，无实质变更时短路跳过重渲染 */
  const refreshTree = useCallback(
    async (overrideRoots?: DocRootInfo[]) => {
      const seq = ++refreshTreeSeqRef.current;
      try {
        const roots = overrideRoots ?? docRootsRef.current;
        const canUseRoots = isTauriRuntime() || isWebsiteDemoMode();
        const availableRoots = canUseRoots ? roots.filter((r) => r.available) : [];
        const [wsList, ...extLists] = await Promise.all([
          storageApi.listDocsTree(),
          ...availableRoots.map((r) => storageApi.listDocsTree(r.id).catch(() => [] as DocEntry[])),
        ]);
        const merged: DocEntry[] = [...wsList];
        const existingSet = new Set(wsList.map((e) => e.relPath));
        for (const extList of extLists) {
          for (const item of extList) {
            if (!existingSet.has(item.relPath)) {
              existingSet.add(item.relPath);
              merged.push(item);
            }
          }
        }
        const availRootIds = new Set(availableRoots.map((r) => r.id));
        const pendingSessionEmpty = sessionEmptyDirsRef.current;
        for (const [vPath, dirEntry] of Object.entries(pendingSessionEmpty)) {
          const rid = getDocRootId(vPath);
          if (rid && availRootIds.has(rid) && !existingSet.has(vPath)) {
            existingSet.add(vPath);
            merged.push(dirEntry);
          }
        }
        if (seq === refreshTreeSeqRef.current) {
          lastTreeRefreshAtRef.current = Date.now();
          const hasTreeDiff = !areDocEntriesEqual(entriesRef.current, merged);
          setEntries((prev) => (areDocEntriesEqual(prev, merged) ? prev : merged));
          if (hasTreeDiff) {
            markPlanetGraphDirty();
          }
        }
        return merged;
      } catch (err) {
        if (seq === refreshTreeSeqRef.current) {
          pushToast(err instanceof Error ? err.message : String(err), 'err');
        }
        return [];
      } finally {
        if (seq === refreshTreeSeqRef.current) {
          setLoadingTree(false);
        }
      }
    },
    [markPlanetGraphDirty, pushToast],
  );

  /** 仅局部重扫单个根（工作区传 `null`，外部根传 `rootId`），原位合并并保持其余外部根零磁盘扫描 */
  const refreshSingleRootTree = useCallback(async (rootId: string | null): Promise<DocEntry[] | null> => {
    const rootKey = rootId ?? '__workspace__';
    const startFullSeq = refreshTreeSeqRef.current;
    const myRootSeq = (rootRefreshSeqRef.current[rootKey] ?? 0) + 1;
    rootRefreshSeqRef.current[rootKey] = myRootSeq;

    const rootEntries = rootId ? await storageApi.listDocsTree(rootId) : await storageApi.listDocsTree();
    if (
      rootRefreshSeqRef.current[rootKey] !== myRootSeq ||
      refreshTreeSeqRef.current > startFullSeq
    ) {
      return null;
    }
    const pendingSessionEmpty = sessionEmptyDirsRef.current;
    let latestMerged = replaceRootEntriesInList(
      entriesRef.current,
      rootId,
      rootEntries,
      pendingSessionEmpty,
    );
    lastTreeRefreshAtRef.current = Date.now();
    setEntries((prev) => {
      const next = replaceRootEntriesInList(prev, rootId, rootEntries, pendingSessionEmpty);
      latestMerged = next;
      return areDocEntriesEqual(prev, next) ? prev : next;
    });
    markPlanetGraphDirty();
    return latestMerged;
  }, [markPlanetGraphDirty]);

  const prevWorkspaceKeyRef = useRef(workspaceSessionKey);
  const prevDocRootsSigRef = useRef(docRootsSig);

  // 初始化与切换工作区时加载外部根与目录树，并严格恢复本工作区会话（首次无记录默认全折叠，绝不按码点盲撑开子目录）
  useEffect(() => {
    let mounted = true;
    const nextWsKey = `${storageMode}:${dataDir}`;
    sessionHydratedKeyRef.current = null;
    if (prevWorkspaceKeyRef.current !== nextWsKey) {
      prevWorkspaceKeyRef.current = nextWsKey;
      setExpandedDirs({});
      setCollapsedRoots({});
      updateSessionEmptyDirs({});
      setActiveDocPath(null);
      setSelectedText('');
      setLastClosedSecondaryPath(null);
      recentlyClosedTabsRef.current = [];
      planetPreviewTabPathRef.current = null;
      setPlanetPreviewTabPath(null);
      planetFetchedKeyRef.current = null;
      setPlanetGraph(null);
      setPlanetGraphError(null);
      planetMemoryRef.current = {
        camera: null,
        nodes: new Map(),
        hideOrphans: false,
        ambientMotion: null,
        selectedPath: null,
      };
      setSelectedTreePaths([]);
      setBatchDeletePaths(null);
      patchViewState('knowledge', {
        openTabs: [],
        pinnedTabs: [],
        secondaryDocPath: null,
      });
      setNavHistoryState({ stack: [], idx: -1 });
    }
    const loadAll = async () => {
      const canUseRoots = isTauriRuntime() || isWebsiteDemoMode();
      const roots = canUseRoots ? await refreshDocRoots() : [];
      if (!mounted) return;
      const list = await refreshTree(roots);
      if (!mounted) return;
      const validFiles = new Set(list.filter((e) => !e.isDir).map((e) => e.relPath));
      const validDirs = new Set(list.filter((e) => e.isDir).map((e) => e.relPath));
      const savedSession = readKnowledgeWorkspaceSession(nextWsKey);

      if (savedSession) {
        // 严格恢复上次折叠/展开态与多标签/对照会话，100% 尊重用户收起状态；保留 `.planet` 页签与离线外部根标签
        const canKeepDoc = (p: string) =>
          isKnowledgePlanetTab(p) || validFiles.has(p) || isUnavailableExternalPath(p, roots);
        const canKeepDir = (p: string) =>
          validDirs.has(p) || isUnavailableExternalPath(p, roots);
        const nextExpanded: Record<string, boolean> = {};
        for (const [dirPath, isOpen] of Object.entries(savedSession.expandedDirs)) {
          if (isOpen && canKeepDir(dirPath)) {
            nextExpanded[dirPath] = true;
          }
        }
        setExpandedDirs(nextExpanded);

        const validRootIds = new Set<string>([
          '__workspace__',
          '__external_section__',
          ...roots.map((r) => r.id),
        ]);
        const nextCollapsedRoots: Record<string, boolean> = {};
        if (savedSession.collapsedRoots) {
          for (const [rootKey, isCollapsed] of Object.entries(savedSession.collapsedRoots)) {
            if (isCollapsed && validRootIds.has(rootKey)) {
              nextCollapsedRoots[rootKey] = true;
            }
          }
        }
        setCollapsedRoots(nextCollapsedRoots);
        setExternalSectionHeight(
          savedSession.externalSectionHeight ?? DEFAULT_EXT_SECTION_HEIGHT,
        );

        const restoredTabs = savedSession.openTabs.filter(canKeepDoc);
        const restoredPinned = savedSession.pinnedTabs.filter(canKeepDoc);
        const restoredSecondary =
          savedSession.secondaryDocPath && canKeepDoc(savedSession.secondaryDocPath)
            ? savedSession.secondaryDocPath
            : null;

        // 若外部跳转（如全局搜索/复盘/灵感 openDoc）在树加载前已指定目标文档，确保并入标签栏防被旧会话抹除
        const cur = activePathRef.current;
        if (cur && canKeepDoc(cur) && !restoredTabs.includes(cur)) {
          restoredTabs.push(cur);
          while (restoredTabs.length > 24) {
            const dropIdx = restoredTabs.findIndex(
              (p) => p !== cur && !isKnowledgePlanetTab(p) && !restoredPinned.includes(p),
            );
            if (dropIdx < 0) break;
            restoredTabs.splice(dropIdx, 1);
          }
        }

        const restoredPreviewTab =
          savedSession.planetPreviewTabPath &&
          !isKnowledgePlanetTab(savedSession.planetPreviewTabPath) &&
          restoredTabs.includes(savedSession.planetPreviewTabPath) &&
          !restoredPinned.includes(savedSession.planetPreviewTabPath)
            ? savedSession.planetPreviewTabPath
            : null;
        planetPreviewTabPathRef.current = restoredPreviewTab;
        setPlanetPreviewTabPath(restoredPreviewTab);

        patchViewState('knowledge', {
          openTabs: restoredTabs,
          pinnedTabs: restoredPinned,
          secondaryDocPath: restoredSecondary,
        });

        if (!cur || !canKeepDoc(cur)) {
          if (savedSession.lastActiveDocPath && canKeepDoc(savedSession.lastActiveDocPath)) {
            setActiveDocPath(savedSession.lastActiveDocPath);
          } else if (restoredTabs.length > 0) {
            setActiveDocPath(restoredTabs[0]);
          } else {
            setActiveDocPath(null);
          }
        }
      } else {
        // 全新工作区首次进入：文件夹默认保持整洁折叠态，按界面展示顺序优先选已存在置顶文档或根目录顶层文档，否则呈现起始概览页
        setExpandedDirs({});
        const cur = activePathRef.current;
        if (!cur || !validFiles.has(cur)) {
          const firstPinnedDoc = pinnedDocsRef.current.find((p) => validFiles.has(p)) ?? null;
          if (firstPinnedDoc) {
            setActiveDocPath(firstPinnedDoc);
          } else {
            setActiveDocPath(pickFallbackFirstDoc(list));
          }
        }
      }
      sessionHydratedKeyRef.current = nextWsKey;
    };
    void loadAll();
    return () => {
      mounted = false;
    };
  }, [
    dataDir,
    isUnavailableExternalPath,
    storageMode,
    patchViewState,
    pickFallbackFirstDoc,
    refreshDocRoots,
    refreshTree,
    setActiveDocPath,
    updateSessionEmptyDirs,
  ]);

  // 当系统级打开或外部窗口操作更新了 docRoots 挂载列表后，自动刷新合并目录树；离线根恢复可用时自动重试当前报错文档
  useEffect(() => {
    if (prevDocRootsSigRef.current === docRootsSig) return;
    prevDocRootsSigRef.current = docRootsSig;
    if (sessionHydratedKeyRef.current !== workspaceSessionKey) return;
    void refreshTree(docRoots).then(() => {
      const cur = activePathRef.current;
      if (!cur || !docReadErrorRef.current) return;
      const rid = getDocRootId(cur);
      if (rid && docRoots.some((r) => r.id === rid && r.available)) {
        setDocReloadTick((n) => n + 1);
      }
    });
  }, [docRoots, docRootsSig, refreshTree, workspaceSessionKey]);

  // 窗口重新获得焦点时轻量化复查外部挂载根可用性并按冷却节流刷新目录树（覆盖云盘、外接磁盘与休眠唤醒场景）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onFocus = () => {
      if (docRootsRef.current.length === 0) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (Date.now() - lastTreeRefreshAtRef.current < FOCUS_TREE_REFRESH_COOLDOWN_MS) {
          return;
        }
        if (Object.keys(sessionEmptyDirsRef.current).length > 0) {
          updateSessionEmptyDirs({});
        }
        void refreshDocRoots().then((roots) => {
          if (!disposed) {
            void refreshTree(roots);
          }
        });
      }, 450);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      disposed = true;
      window.removeEventListener('focus', onFocus);
      if (timer) clearTimeout(timer);
    };
  }, [refreshDocRoots, refreshTree, updateSessionEmptyDirs]);

  // 实时按工作区持久化目录展开态、根节点折叠态、外部工作区分屏高度与多标签/对照会话
  useEffect(() => {
    if (sessionHydratedKeyRef.current !== workspaceSessionKey) return;
    writeKnowledgeWorkspaceSession(workspaceSessionKey, {
      expandedDirs,
      collapsedRoots,
      externalSectionHeight,
      lastActiveDocPath: activeDocPath,
      openTabs,
      pinnedTabs,
      secondaryDocPath: secondaryDocPath || null,
      planetPreviewTabPath,
    });
  }, [
    workspaceSessionKey,
    expandedDirs,
    collapsedRoots,
    externalSectionHeight,
    activeDocPath,
    openTabs,
    pinnedTabs,
    secondaryDocPath,
    planetPreviewTabPath,
  ]);

  /** 采集当前可见正文视图的垂直滚动比例（0 ~ 1），供模式切换无断层恢复 */
  const captureCurrentScrollRatio = useCallback((): number => {
    if (displayMode === 'view') {
      const el = viewerScrollRef.current;
      if (!el) return 0;
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      return max > 0 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 0;
    }
    if (hasVisualEditor) {
      return editorControlRef.current?.getScrollRatio() ?? 0;
    }
    return activeCmRef.current?.getScrollRatio() ?? 0;
  }, [displayMode, hasVisualEditor]);

  /** 统一切换查看 / 编辑 / 预览及源码子态：先刷盘、记录滚动比例，再平滑切态 */
  const switchDocDisplayMode = useCallback(
    (nextViewMode: DocDisplayMode, nextEditSourceMode?: boolean) => {
      if (hasVisualEditor && editorControlRef.current?.isDirty()) {
        editorControlRef.current.flush();
      }
      pendingModeScrollRatioRef.current = captureCurrentScrollRatio();
      if (nextEditSourceMode !== undefined) {
        patchViewState('knowledge', {
          viewMode: nextViewMode,
          editSourceMode: nextEditSourceMode,
        });
      } else {
        patchViewState('knowledge', { viewMode: nextViewMode });
      }
    },
    [captureCurrentScrollRatio, hasVisualEditor, patchViewState],
  );

  // 进入源码或源码分屏时按需保活 CodeMirror 6 实例；允许分屏态自由选择「左可视化编辑 + 右预览」或「左源码 + 右预览」
  useEffect(() => {
    if (editSourceMode && (displayMode === 'edit' || displayMode === 'preview') && activeDocScopeKey) {
      setSourceMountedScopeKey(activeDocScopeKey);
    } else if (displayMode === 'view') {
      setSourceMountedScopeKey(null);
    }
  }, [activeDocScopeKey, displayMode, editSourceMode]);

  /** 响应 4 模式平级镜头切换（阅读 / 编辑 / 源码 / 分屏；进入分屏时保留当前编辑或源码子态） */
  const handleSelectKbMode = useCallback(
    (mode: KbModeKey) => {
      if (mode === 'read') {
        switchDocDisplayMode('view', false);
      } else if (mode === 'edit') {
        switchDocDisplayMode('edit', false);
      } else if (mode === 'source') {
        switchDocDisplayMode('edit', true);
      } else {
        switchDocDisplayMode('preview', editSourceMode);
      }
    },
    [editSourceMode, switchDocDisplayMode],
  );

  // 监听主多栏画布宽度变化（用于分屏航线带 < 1100px 自动收窄为 12px 以及重算航线坐标）
  useEffect(() => {
    const el = multiPaneHostRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const sync = () => {
      setCanvasWidth(el.clientWidth || 1200);
      setSplitCourseTick((v) => v + 1);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeDocPath, displayMode, isSecondaryPaneOpen]);

  // 源码分屏态实时计算黄铜航线坐标并高亮右侧对应渲染块（编辑分屏态保持纯净同步滚动）
  useEffect(() => {
    const previewEl = splitPreviewRef.current;
    if (!isPreviewSource || !previewEl) {
      setSplitCourseGeom(null);
      return;
    }
    let rafId = 0;
    let highlightedEl: HTMLElement | null = null;

    const clearHighlight = () => {
      if (highlightedEl) {
        highlightedEl.classList.remove('ap-split-highlight');
        highlightedEl = null;
      }
    };

    const recomputeCourse = () => {
      rafId = 0;
      const svgEl = splitCourseSvgRef.current;
      const rightHost = splitPreviewRef.current;
      if (!svgEl || !rightHost) {
        clearHighlight();
        setSplitCourseGeom(null);
        return;
      }
      const svgRect = svgEl.getBoundingClientRect();
      if (svgRect.height <= 0 || svgRect.width <= 0) {
        clearHighlight();
        setSplitCourseGeom(null);
        return;
      }

      const leftViewportY = activeCmRef.current?.getLineViewportY(cursorPos.line) ?? null;
      const blocks = Array.from(rightHost.querySelectorAll<HTMLElement>('[data-source-line]'));
      let matchedBlock: HTMLElement | null = null;
      let bestLine = -1;
      for (const blk of blocks) {
        const lineAttr = Number(blk.getAttribute('data-source-line'));
        if (!Number.isFinite(lineAttr)) continue;
        if (lineAttr <= cursorPos.line && lineAttr >= bestLine) {
          bestLine = lineAttr;
          matchedBlock = blk;
        }
      }
      if (!matchedBlock && blocks.length > 0) {
        matchedBlock = blocks[0];
      }

      if (highlightedEl && highlightedEl !== matchedBlock) {
        highlightedEl.classList.remove('ap-split-highlight');
      }
      if (matchedBlock) {
        matchedBlock.classList.add('ap-split-highlight');
        highlightedEl = matchedBlock;
      } else {
        highlightedEl = null;
      }

      if (leftViewportY === null || !matchedBlock) {
        setSplitCourseGeom(null);
        return;
      }
      const blkRect = matchedBlock.getBoundingClientRect();
      const rightViewportY = blkRect.top + Math.min(blkRect.height / 2, 42);
      const y1 = Math.max(8, Math.min(svgRect.height - 8, leftViewportY - svgRect.top));
      const y2 = Math.max(8, Math.min(svgRect.height - 8, rightViewportY - svgRect.top));
      setSplitCourseGeom({ y1, y2, width: svgRect.width, height: svgRect.height });
    };

    const scheduleRecompute = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(recomputeCourse);
    };

    scheduleRecompute();
    const ro = new ResizeObserver(scheduleRecompute);
    ro.observe(previewEl);
    const mo = new MutationObserver(scheduleRecompute);
    mo.observe(previewEl, { childList: true, subtree: true });

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro.disconnect();
      mo.disconnect();
      clearHighlight();
    };
  }, [isPreviewSource, cursorPos.line, splitCourseTick, content, splitPaneRatio, threePaneRatios]);

  // 切换查看 / 编辑 / 预览或源码子态时清理旧划选字数，并在目标视图首帧自动恢复切换前的滚动进度
  useEffect(() => {
    setSelectedText('');
    if (contentDocKey !== activeDocScopeKey) return;
    const targetRatio = pendingModeScrollRatioRef.current;
    if (targetRatio === null) return;
    // 首次异步懒加载源码编辑器分包期间暂不消费比例，留待 onReady 回调精准恢复
    if (displayMode !== 'view' && editSourceMode && !activeCmRef.current) {
      return;
    }
    pendingModeScrollRatioRef.current = null;
    updateScrollProgress(targetRatio);

    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (displayMode === 'view') {
          const el = viewerScrollRef.current;
          if (el) {
            const max = Math.max(0, el.scrollHeight - el.clientHeight);
            el.scrollTop = Math.round(max * targetRatio);
          }
          return;
        }
        if (editSourceMode) {
          activeCmRef.current?.setScrollRatio(targetRatio);
        } else {
          editorControlRef.current?.setScrollRatio(targetRatio);
        }
        if (displayMode === 'preview' && splitPreviewRef.current) {
          const pEl = splitPreviewRef.current;
          const pMax = Math.max(0, pEl.scrollHeight - pEl.clientHeight);
          pEl.scrollTop = Math.round(pMax * targetRatio);
        }
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [activeDocScopeKey, contentDocKey, displayMode, editSourceMode, updateScrollProgress]);

  /** 首次懒加载 CodeMirror 源码编辑器就绪后消费挂起的模式切换滚动比例 */
  const handleSourceEditorReady = useCallback(() => {
    const targetRatio = pendingModeScrollRatioRef.current;
    if (targetRatio === null || displayMode === 'view' || !editSourceMode) return;
    pendingModeScrollRatioRef.current = null;
    updateScrollProgress(targetRatio);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        activeCmRef.current?.setScrollRatio(targetRatio);
        if (displayMode === 'preview' && splitPreviewRef.current) {
          const pEl = splitPreviewRef.current;
          const pMax = Math.max(0, pEl.scrollHeight - pEl.clientHeight);
          pEl.scrollTop = Math.round(pMax * targetRatio);
        }
      });
    });
  }, [displayMode, editSourceMode, updateScrollProgress]);

  // 新建文档内容落位就绪后，自动将键盘光标直落正文行，打通 Cmd/Ctrl+N → 输标题 → Enter → 开写闭环
  useEffect(() => {
    const pendingPath = pendingFocusNewDocRef.current;
    if (!pendingPath || pendingPath !== activeDocPath || contentDocKey !== activeDocScopeKey) {
      return;
    }
    pendingFocusNewDocRef.current = null;
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        if (editSourceMode) {
          activeCmRef.current?.focus();
        } else {
          editorControlRef.current?.focus('end-body');
        }
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [activeDocPath, activeDocScopeKey, contentDocKey, editSourceMode]);

  // Sync persisted sidebar width & clamp on viewport resize
  useEffect(() => {
    if (resizingSidebar) return;
    setSidebarWidth(
      clampDocsSidebarWidth(
        docsSidebarWidth,
        typeof window !== 'undefined' ? window.innerWidth : undefined,
      ),
    );
  }, [docsSidebarWidth, resizingSidebar]);

  useEffect(() => {
    const onResize = () => {
      setSidebarWidth((prev) => clampDocsSidebarWidth(prev, window.innerWidth));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Flush pending save immediately (strictly skips untouched documents so mtime never bumps on selection)
  const flushSave = useCallback(
    async (targetPath?: string, targetContent?: string) => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      const p = targetPath ?? activePathRef.current;
      if (!p || isKnowledgePlanetTab(p)) return;
      if (p === activePathRef.current && docReadErrorRef.current) return;

      const hasExplicitContent = targetContent !== undefined;
      const editorDirty = editorControlRef.current?.isDirty() ?? false;
      const hasUserEdit = hasExplicitContent || docDirtyRef.current || editorDirty;
      if (!hasUserEdit) return;

      const flushedFromEditor =
        !hasExplicitContent && editorControlRef.current
          ? editorControlRef.current.flush()
          : undefined;
      const c = targetContent ?? flushedFromEditor ?? contentRef.current;
      const isActiveTarget = p === activePathRef.current;
      if (isActiveTarget && !shouldFlushDocEditor(hasUserEdit, c, diskContentRef.current)) {
        docDirtyRef.current = false;
        return;
      }

      if (isActiveTarget) {
        setSaveState('saving');
      }
      try {
        const saved = await storageApi.writeDocFile(p, c);
        if (activePathRef.current === p) {
          docDirtyRef.current = false;
          setDiskContent(saved.content);
          setSaveState('saved');
          setExternalConflict(false);
        }
        setEntries((prev) =>
          prev.map((e) =>
            e.relPath === p ? { ...e, updatedAt: saved.updatedAt, size: saved.content.length } : e,
          ),
        );
        markPlanetGraphDirty();
        if (useWorkbenchStore.getState().viewState.knowledge.secondaryDocPath === p) {
          setSecondaryRefreshTick((n) => n + 1);
        }
      } catch (err) {
        if (activePathRef.current === p) {
          setSaveState('dirty');
        }
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [markPlanetGraphDirty, pushToast],
  );

  // 注册全局刷盘钩子，并在离开知识库视图卸载前自动强制刷盘当前草稿
  useEffect(() => {
    const unregister = registerBeforeFlushHook('knowledge-active-doc', () => flushSave());
    return () => {
      unregister();
      void flushSave();
    };
  }, [flushSave]);

  /** 文档或文件夹重命名/移动后同步更新收藏列表、打开标签栏与右侧对照文档路径 */
  const syncPinnedDocsOnRename = useCallback(
    (oldRelPath: string, newRelPath: string, isDir: boolean) => {
      const prev = pinnedDocsRef.current;
      const next = remapPinnedDocsOnRename(prev, oldRelPath, newRelPath, isDir);
      const changed =
        next.length !== prev.length || next.some((item, idx) => item !== prev[idx]);
      if (changed) {
        void updateConfig({ pinnedDocs: next });
      }
      const kv = useWorkbenchStore.getState().viewState.knowledge;
      const nextTabs = remapPinnedDocsOnRename(kv.openTabs, oldRelPath, newRelPath, isDir);
      const nextPinnedTabs = remapPinnedDocsOnRename(kv.pinnedTabs, oldRelPath, newRelPath, isDir);
      let nextSecondary = kv.secondaryDocPath;
      if (nextSecondary) {
        const mapped = remapPinnedDocsOnRename([nextSecondary], oldRelPath, newRelPath, isDir);
        nextSecondary = mapped[0] ?? null;
      }
      patchViewState('knowledge', {
        openTabs: nextTabs,
        pinnedTabs: nextPinnedTabs,
        secondaryDocPath: nextSecondary,
      });
      setPlanetPreviewTabPath((prev) => remapPlanetPreviewPath(prev, oldRelPath, newRelPath, isDir));
      markPlanetGraphDirty();
      if (recentlyClosedTabsRef.current.length > 0) {
        recentlyClosedTabsRef.current = remapPinnedDocsOnRename(
          recentlyClosedTabsRef.current,
          oldRelPath,
          newRelPath,
          isDir,
        );
      }
      setExpandedDirs((prev) => {
        if (!isDir || Object.keys(prev).length === 0) return prev;
        const nextMap: Record<string, boolean> = {};
        let dirty = false;
        for (const [k, v] of Object.entries(prev)) {
          if (!v) continue;
          if (k === oldRelPath) {
            nextMap[newRelPath] = true;
            dirty = true;
          } else if (k.startsWith(`${oldRelPath}/`)) {
            nextMap[`${newRelPath}/${k.slice(oldRelPath.length + 1)}`] = true;
            dirty = true;
          } else {
            nextMap[k] = true;
          }
        }
        return dirty ? nextMap : prev;
      });
      setNavHistoryState((prev) => {
        if (prev.stack.length === 0) return prev;
        const mapOne = (p: string): string => {
          if (p === oldRelPath) return newRelPath;
          if (isDir && p.startsWith(`${oldRelPath}/`)) {
            return `${newRelPath}/${p.slice(oldRelPath.length + 1)}`;
          }
          return p;
        };
        const mapped = prev.stack.map(mapOne);
        const unchanged = mapped.every((item, i) => item === prev.stack[i]);
        return unchanged ? prev : { stack: mapped, idx: prev.idx };
      });
    },
    [markPlanetGraphDirty, patchViewState, updateConfig],
  );

  /** 文档或文件夹删除后同步清理收藏列表、打开标签栏、导航历史与右侧对照文档路径 */
  const syncPinnedDocsOnDelete = useCallback(
    (relPath: string, isDir: boolean) => {
      const prev = pinnedDocsRef.current;
      const next = prunePinnedDocsOnDelete(prev, relPath, isDir);
      if (next.length !== prev.length) {
        void updateConfig({ pinnedDocs: next });
      }
      const kv = useWorkbenchStore.getState().viewState.knowledge;
      const nextTabs = prunePinnedDocsOnDelete(kv.openTabs, relPath, isDir);
      const nextPinnedTabs = prunePinnedDocsOnDelete(kv.pinnedTabs, relPath, isDir);
      let nextSecondary = kv.secondaryDocPath;
      if (nextSecondary) {
        const kept = prunePinnedDocsOnDelete([nextSecondary], relPath, isDir);
        nextSecondary = kept[0] ?? null;
      }
      patchViewState('knowledge', {
        openTabs: nextTabs,
        pinnedTabs: nextPinnedTabs,
        secondaryDocPath: nextSecondary,
      });
      setPlanetPreviewTabPath((prev) => prunePlanetPreviewPath(prev, relPath, isDir));
      markPlanetGraphDirty();
      if (recentlyClosedTabsRef.current.length > 0) {
        recentlyClosedTabsRef.current = prunePinnedDocsOnDelete(
          recentlyClosedTabsRef.current,
          relPath,
          isDir,
        );
      }
      setExpandedDirs((prev) => {
        if (!isDir || Object.keys(prev).length === 0) return prev;
        const nextMap: Record<string, boolean> = {};
        let dirty = false;
        for (const [k, v] of Object.entries(prev)) {
          if (!v) continue;
          if (k === relPath || k.startsWith(`${relPath}/`)) {
            dirty = true;
          } else {
            nextMap[k] = true;
          }
        }
        return dirty ? nextMap : prev;
      });
      setNavHistoryState((prev) => {
        if (prev.stack.length === 0) return prev;
        const isDeleted = (p: string) =>
          p === relPath || (isDir && p.startsWith(`${relPath}/`));
        const kept: string[] = [];
        let nextIdx = -1;
        prev.stack.forEach((p, i) => {
          if (isDeleted(p)) return;
          kept.push(p);
          if (i <= prev.idx) {
            nextIdx = kept.length - 1;
          }
        });
        if (kept.length === prev.stack.length) return prev;
        return {
          stack: kept,
          idx: kept.length === 0 ? -1 : Math.max(0, Math.min(nextIdx, kept.length - 1)),
        };
      });
    },
    [patchViewState, updateConfig],
  );

  // 自动将当前激活文档加入多文档标签栏与浏览历史前进/后退栈
  useEffect(() => {
    if (!activeDocPath) return;
    const kv = useWorkbenchStore.getState().viewState.knowledge;
    if (!kv.openTabs.includes(activeDocPath)) {
      const nextTabs = [...kv.openTabs, activeDocPath];
      // 超过 24 个标签时自动淘汰最早的未固定标签
      while (nextTabs.length > 24) {
        const dropIdx = nextTabs.findIndex(
          (p) => p !== activeDocPath && !kv.pinnedTabs.includes(p),
        );
        if (dropIdx < 0) break;
        nextTabs.splice(dropIdx, 1);
      }
      patchViewState('knowledge', { openTabs: nextTabs });
    }
    if (skipHistoryPushRef.current) {
      skipHistoryPushRef.current = false;
      return;
    }
    setNavHistoryState((prev) => {
      const cur = prev.stack[prev.idx];
      if (cur === activeDocPath) return prev;
      const sliced = prev.stack.slice(0, prev.idx + 1);
      sliced.push(activeDocPath);
      const trimmed = sliced.length > 50 ? sliced.slice(sliced.length - 50) : sliced;
      return { stack: trimmed, idx: trimmed.length - 1 };
    });
  }, [activeDocPath, patchViewState]);

  // Load active document content when activeDocPath changes
  useEffect(() => {
    setExternalConflict(false);
    docDirtyRef.current = false;
    docReadErrorRef.current = null;
    setDocReadError(null);
    setContentDocKey(null);
    setSelectedText('');
    setActiveTocIndex(0);
    setScrollProgress(0);
    pendingModeScrollRatioRef.current = null;
    setSourceMountedScopeKey(null);
    setCollapsedTocIds({});
    setFindMatchCount(0);
    setSilentFindQuery(null);
    setFocusedTreePath(activeDocPath);
    setFindState((prev) => (prev.activeIndex === 0 ? prev : { ...prev, activeIndex: 0 }));
    if (!activeDocPath) {
      setContent('');
      setDiskContent('');
      setTitleDraft('');
      setSaveState('saved');
      return;
    }

    if (isKnowledgePlanetTab(activeDocPath)) {
      docDirtyRef.current = false;
      docReadErrorRef.current = null;
      setDocReadError(null);
      setContent('');
      setDiskContent('');
      setContentDocKey(null);
      setTitleDraft(t.kbPlanetTitle);
      setSaveState('saved');
      return;
    }

    const targetScopeKey = buildDocScopeKey(storageMode, dataDir, activeDocPath);

    setTitleDraft(stripDocExtension(getBaseName(activeDocPath)));
    if (isPdfDocPath(activeDocPath)) {
      docDirtyRef.current = false;
      setContent('');
      setDiskContent('');
      setContentDocKey(targetScopeKey);
      setSaveState('saved');
      return;
    }
    let cancelled = false;
    void storageApi
      .readDocFile(activeDocPath)
      .then((file) => {
        if (cancelled) return;
        docDirtyRef.current = false;
        docReadErrorRef.current = null;
        setDocReadError(null);
        setContent(file.content);
        setContentDocKey(targetScopeKey);
        setDiskContent(file.content);
        setSaveState('saved');
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          docDirtyRef.current = false;
          docReadErrorRef.current = msg || (zh ? '无法读取该文档' : 'Failed to read document');
          setDocReadError(docReadErrorRef.current);
          setContent('');
          setContentDocKey(null);
          setDiskContent('');
          setSaveState('saved');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeDocPath, dataDir, docReloadTick, storageMode, t.kbPlanetTitle, zh]);

  // 仅当激活「知识星球」页签且图谱版本号尚未对齐时按需拉取，未变更切回页签时 0ms 零扫盘直接恢复
  useEffect(() => {
    if (!isActivePlanet) return;
    const targetFetchKey = `${storageMode}:${dataDir}:${docRootsSig}:${planetDataVersionRef.current}`;
    if (planetFetchedKeyRef.current === targetFetchKey && planetGraphRef.current !== null) {
      setPlanetGraphLoading(false);
      return;
    }
    let cancelled = false;
    setPlanetGraphLoading(planetGraphRef.current === null);
    setPlanetGraphError(null);
    void storageApi
      .getKnowledgeGraph()
      .then((payload) => {
        if (cancelled) return;
        planetFetchedKeyRef.current = targetFetchKey;
        setPlanetGraph(payload);
        setPlanetGraphError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setPlanetGraphError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) {
          setPlanetGraphLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [dataDir, docRootsSig, isActivePlanet, planetRefreshTick, storageMode]);

  const printHtmlFallback = useCallback((html: string) => {
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    document.body.appendChild(iframe);

    const cleanup = () => {
      try {
        iframe.remove();
      } catch {
        // ignore
      }
    };

    iframe.onload = () => {
      setTimeout(() => {
        try {
          const win = iframe.contentWindow;
          if (!win) {
            cleanup();
            return;
          }
          win.addEventListener('afterprint', cleanup, { once: true });
          win.focus();
          win.print();
          setTimeout(cleanup, 60000);
        } catch {
          cleanup();
        }
      }, 150);
    };

    const doc = iframe.contentDocument;
    if (doc) {
      doc.open();
      doc.write(html);
      doc.close();
    } else {
      iframe.srcdoc = html;
    }
  }, []);

  /** 为多格式导出（PDF / HTML / PNG / 富文本）统一预解析文档引用的工作区或外部挂载根本地图片 Data URL */
  const resolveDocImagesForExport = useCallback(
    async (latestMd: string): Promise<Record<string, string>> => {
      const resolvedImages: Record<string, string> = { ...imageDataMap };
      const curPath = activePathRef.current;
      if (!curPath || !isTauriRuntime()) {
        return resolvedImages;
      }
      const imageTargets = extractMarkdownImageTargets(latestMd);
      if (imageTargets.length === 0) {
        return resolvedImages;
      }
      const rootId = getDocRootId(curPath);
      const missing: Array<{ mdSrc: string; cacheKey: string; attRel?: string }> = [];
      for (const mdSrc of imageTargets) {
        if (!mdSrc || resolvedImages[mdSrc]) continue;
        if (rootId) {
          const ref = classifyDocAssetRef(mdSrc);
          if (ref.kind === 'local' && ref.target) {
            missing.push({
              mdSrc,
              cacheKey: buildExternalAssetCacheKey(rootId, curPath, ref.target),
            });
          }
        } else {
          const attRel = extractWorkspaceAttachmentRelPath(mdSrc);
          if (attRel) {
            missing.push({ mdSrc, cacheKey: attRel, attRel });
          }
        }
      }
      for (const item of missing) {
        const cached = workspaceImageCache.get(item.cacheKey);
        if (cached) {
          resolvedImages[item.mdSrc] = cached;
          continue;
        }
        if (workspaceImageCache.hasFailed(item.cacheKey)) continue;
        try {
          const url = rootId
            ? await storageApi.readDocAssetDataUrl(curPath, item.mdSrc)
            : await storageApi.readAttachmentDataUrl(item.attRel ?? '');
          if (url) {
            workspaceImageCache.set(item.cacheKey, url);
            resolvedImages[item.mdSrc] = url;
          } else {
            workspaceImageCache.markFailed(item.cacheKey);
          }
        } catch {
          workspaceImageCache.markFailed(item.cacheKey);
        }
      }
      return resolvedImages;
    },
    [imageDataMap],
  );

  /** 采集最新文档快照并打开统一「排版与导出预览」弹窗（D4） */
  const openExportPreviewModal = useCallback(() => {
    const curPath = activePathRef.current;
    if (!curPath || isPdfDocPath(curPath)) return;
    const latestMd = editorControlRef.current?.flush() ?? contentRef.current;
    const docTitle = stripMdExtension(getBaseName(curPath)) || 'document';
    setExportPreviewSnapshot({ title: docTitle, markdown: latestMd });
    setExportPreviewOpen(true);
  }, []);

  const handleExportPdf = useCallback(
    async (targetSkin?: PoeticSkinId, targetPolarity?: 'light' | 'dark') => {
      const curPath = activePathRef.current;
      if (!curPath || exportingPdf || exportingAsset) return;
      setExportingPdf(true);
      setExportingAssetLabel(zh ? '正在生成 PDF…' : 'Exporting PDF…');
      try {
        const latestMd = editorControlRef.current?.flush() ?? contentRef.current;
        if (docDirtyRef.current || editorControlRef.current?.isDirty()) {
          await flushSave(curPath, latestMd);
        }
        const resolvedImages = await resolveDocImagesForExport(latestMd);
        const docTitle = stripMdExtension(getBaseName(curPath)) || 'document';
        const effectiveSkin = targetSkin ?? activeSkin;
        const html = await buildEnhancedDocHtml({
          title: docTitle,
          markdown: latestMd,
          imageDataMap: resolvedImages,
          theme: targetPolarity ?? resolveCurrentThemeMode(),
          uiSkin: effectiveSkin,
          uiAccent,
          mode: 'pdf',
          lang,
        });

        if (isTauriRuntime()) {
          try {
            const dest = await storageApi.exportDocPdf(docTitle, html);
            if (dest) {
              pushToast(t.kbExportedPdf(dest), 'ok');
            }
          } catch (err) {
            console.warn('[Anchor PDF Export fallback]', err);
            printHtmlFallback(html);
            pushToast(t.kbExportPdfFallback, 'info');
          }
        } else {
          printHtmlFallback(html);
          pushToast(t.kbExportPdfFallback, 'info');
        }
      } finally {
        setExportingPdf(false);
        setExportingAssetLabel(null);
      }
    },
    [
      activeSkin,
      exportingAsset,
      exportingPdf,
      flushSave,
      lang,
      printHtmlFallback,
      pushToast,
      resolveDocImagesForExport,
      t,
      uiAccent,
      zh,
    ],
  );

  // 组件卸载时确保移除可能残留的分栏拖拽窗口监听器与 body 样式
  useEffect(() => {
    return () => {
      paneSplitterCleanupRef.current?.();
      paneSplitterCleanupRef.current = null;
    };
  }, []);

  /** 启动预览双栏或双文档对照垂直分隔条拖拽（实时调节栏宽比例，双击复位等分） */
  const startPaneSplitterDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, splitterIdx: 0 | 1) => {
      if (e.button !== 0) return;
      const host = multiPaneHostRef.current;
      if (!host) return;
      e.preventDefault();
      e.stopPropagation();

      paneSplitterCleanupRef.current?.();
      const hostRect = host.getBoundingClientRect();
      const totalW = Math.max(320, hostRect.width);
      const startX = e.clientX;
      const startTwoRatio = splitPaneRatio;
      const startThree: [number, number, number] = [...threePaneRatios];
      setResizingPaneIdx(splitterIdx);
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (ev: PointerEvent) => {
        const deltaRatio = (ev.clientX - startX) / totalW;
        if (isThreePane) {
          const minCol = 0.2;
          if (splitterIdx === 0) {
            const pairSum = startThree[0] + startThree[1];
            const next0 = Math.max(minCol, Math.min(pairSum - minCol, startThree[0] + deltaRatio));
            const next1 = pairSum - next0;
            setThreePaneRatios([next0, next1, startThree[2]]);
          } else {
            const pairSum = startThree[1] + startThree[2];
            const next1 = Math.max(minCol, Math.min(pairSum - minCol, startThree[1] + deltaRatio));
            const next2 = pairSum - next1;
            setThreePaneRatios([startThree[0], next1, next2]);
          }
        } else {
          const next = Math.max(0.25, Math.min(0.75, startTwoRatio + deltaRatio));
          setSplitPaneRatio(next);
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', cleanup, true);
        window.removeEventListener('pointercancel', cleanup, true);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        setResizingPaneIdx(null);
        paneSplitterCleanupRef.current = null;
      };

      paneSplitterCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', cleanup, true);
      window.addEventListener('pointercancel', cleanup, true);
    },
    [isThreePane, splitPaneRatio, threePaneRatios],
  );

  /** 锁定预览模式双向滚动同步 2 帧，防止主动跳转章节、回顶或对照栏联动时右栏回弹反拽左栏 */
  const lockPreviewScrollSyncBriefly = useCallback(() => {
    splitScrollLockRef.current = 'editor';
    if (splitScrollRafRef.current !== null) {
      cancelAnimationFrame(splitScrollRafRef.current);
    }
    splitScrollRafRef.current = requestAnimationFrame(() => {
      splitScrollRafRef.current = requestAnimationFrame(() => {
        splitScrollLockRef.current = null;
        splitScrollRafRef.current = null;
      });
    });
  }, []);

  /** 主文档与右侧双文档对照栏之间的双向按比例同步滚动（带源锁、预览联动锁与 2 帧防振荡） */
  const syncSecondaryScroll = useCallback(
    (source: 'primary' | 'secondary', ratio: number) => {
      if (!secondarySyncScrollRef.current) return;
      if (secondaryScrollLockRef.current && secondaryScrollLockRef.current !== source) return;
      secondaryScrollLockRef.current = source;

      const clamped = Math.max(0, Math.min(1, ratio));
      if (source === 'primary') {
        secondaryScrollRef.current?.setScrollRatio(clamped);
      } else {
        if (isPreviewMode) {
          lockPreviewScrollSyncBriefly();
        }
        if (displayMode === 'view') {
          const el = viewerScrollRef.current;
          if (el) {
            const max = Math.max(0, el.scrollHeight - el.clientHeight);
            el.scrollTop = Math.round(max * clamped);
          }
        } else if (hasVisualEditor) {
          editorControlRef.current?.setScrollRatio(clamped);
        } else {
          activeCmRef.current?.setScrollRatio(clamped);
        }
        if (isPreviewMode && splitPreviewRef.current) {
          const pEl = splitPreviewRef.current;
          const pMax = Math.max(0, pEl.scrollHeight - pEl.clientHeight);
          pEl.scrollTop = Math.round(pMax * clamped);
        }
      }

      if (secondaryScrollRafRef.current !== null) {
        cancelAnimationFrame(secondaryScrollRafRef.current);
      }
      secondaryScrollRafRef.current = requestAnimationFrame(() => {
        secondaryScrollRafRef.current = requestAnimationFrame(() => {
          secondaryScrollLockRef.current = null;
          secondaryScrollRafRef.current = null;
        });
      });
    },
    [displayMode, hasVisualEditor, isPreviewMode, lockPreviewScrollSyncBriefly],
  );

  /** 导出独立自包含 HTML 单文件（内嵌所选诗境出版样式、代码高亮、矢量图表与图片） */
  const handleExportHtml = useCallback(
    async (targetSkin?: PoeticSkinId, targetPolarity?: 'light' | 'dark') => {
      const curPath = activePathRef.current;
      if (!curPath || exportingAsset) return;
      setExportingAsset(true);
      setExportingAssetLabel(zh ? '正在生成 HTML…' : 'Exporting HTML…');
      try {
        const latestMd = editorControlRef.current?.flush() ?? contentRef.current;
        const resolvedImages = await resolveDocImagesForExport(latestMd);
        const docTitle = stripMdExtension(getBaseName(curPath)) || 'document';
        const html = await buildEnhancedDocHtml({
          title: docTitle,
          markdown: latestMd,
          imageDataMap: resolvedImages,
          theme: targetPolarity ?? resolveCurrentThemeMode(),
          uiSkin: targetSkin ?? activeSkin,
          uiAccent,
          mode: 'html',
          lang,
        });
        const dest = await storageApi.exportDocHtml(`${docTitle}.html`, html);
        if (dest) {
          pushToast(zh ? `已导出独立 HTML：${dest}` : `Exported HTML: ${dest}`, 'ok');
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      } finally {
        setExportingAsset(false);
        setExportingAssetLabel(null);
      }
    },
    [activeSkin, exportingAsset, lang, pushToast, resolveDocImagesForExport, uiAccent, zh],
  );

  /** 导出高清长图 PNG（支持全部 11 套诗境以及桌面宽版 820px / 手机竖版 480px 双画幅） */
  const handleExportLongPng = useCallback(
    async (
      pngTheme?: 'light' | 'dark',
      targetSkin?: PoeticSkinId,
      targetLayout: ExportPngLayout = 'desktop',
    ) => {
      const curPath = activePathRef.current;
      if (!curPath || exportingAsset) return;
      setExportingAsset(true);
      setExportingAssetLabel(zh ? '正在渲染高清长图…' : 'Rendering PNG…');
      try {
        const latestMd = editorControlRef.current?.flush() ?? contentRef.current;
        const resolvedImages = await resolveDocImagesForExport(latestMd);
        const docTitle = stripMdExtension(getBaseName(curPath)) || 'document';
        const pngBytes = await renderDocToLongPngBytes({
          title: docTitle,
          markdown: latestMd,
          imageDataMap: resolvedImages,
          theme: pngTheme ?? resolveCurrentThemeMode(),
          uiSkin: targetSkin ?? activeSkin,
          uiAccent,
          layout: targetLayout,
          lang,
        });
        const dest = await storageApi.exportDocPng(`${docTitle}.png`, pngBytes);
        if (dest) {
          pushToast(zh ? `已导出高清长图：${dest}` : `Exported PNG: ${dest}`, 'ok');
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      } finally {
        setExportingAsset(false);
        setExportingAssetLabel(null);
      }
    },
    [activeSkin, exportingAsset, lang, pushToast, resolveDocImagesForExport, uiAccent, zh],
  );

  /** 复制为带诗境排版的纯净富文本（自动实化伪元素，高保真粘贴到公众号、邮件与办公文档） */
  const handleCopyRichText = useCallback(
    async (targetSkin?: PoeticSkinId, targetPolarity?: 'light' | 'dark') => {
      const curPath = activePathRef.current;
      if (!curPath) return;
      try {
        const latestMd = editorControlRef.current?.flush() ?? contentRef.current;
        const resolvedImages = await resolveDocImagesForExport(latestMd);
        const docTitle = stripMdExtension(getBaseName(curPath)) || 'document';
        const richHtml = await buildEnhancedDocHtml({
          title: docTitle,
          markdown: latestMd,
          imageDataMap: resolvedImages,
          theme: targetPolarity ?? resolveCurrentThemeMode(),
          uiSkin: targetSkin ?? activeSkin,
          uiAccent,
          mode: 'clipboard-rich',
          lang,
        });
        if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
          const item = new ClipboardItem({
            'text/html': new Blob([richHtml], { type: 'text/html' }),
            'text/plain': new Blob([latestMd], { type: 'text/plain' }),
          });
          await navigator.clipboard.write([item]);
        } else {
          await navigator.clipboard?.writeText(richHtml);
        }
        pushToast(zh ? '已复制为带主题排版的富文本' : 'Copied styled rich text', 'ok');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [activeSkin, lang, pushToast, resolveDocImagesForExport, uiAccent, zh],
  );

  /** 将文档中的外部网络图片一键下载并转存至本地（工作区进 attachments/，外部根进文档同名 .assets/） */
  const handleLocalizeExternalImage = useCallback(
    async (
      url: string,
      updateSrc: (nextMdSrc: string, nextDataUrl: string) => void,
      targetDocRelPath?: string,
    ) => {
      const curPath = targetDocRelPath ?? activePathRef.current;
      if (!curPath) return;
      try {
        const rootId = getDocRootId(curPath);
        const meta = await storageApi.localizeExternalImage(url, curPath);
        let relImgPath = meta.relPath;
        let dataUrl = '';
        if (rootId) {
          dataUrl = await storageApi.readDocAssetDataUrl(curPath, meta.relPath);
          if (dataUrl) {
            const cacheKey = buildExternalAssetCacheKey(rootId, curPath, meta.relPath);
            workspaceImageCache.set(cacheKey, dataUrl);
          }
        } else {
          dataUrl = await storageApi.readAttachmentDataUrl(meta.relPath);
          relImgPath = computeAttachmentRelPath(curPath, meta.relPath);
          if (dataUrl) {
            workspaceImageCache.set(meta.relPath, dataUrl);
          }
        }
        if (dataUrl && curPath === activePathRef.current) {
          setImageDataMap((prev) => ({ ...prev, [relImgPath]: dataUrl }));
        }
        updateSrc(relImgPath, dataUrl || relImgPath);
        let okMsg = zh ? '外链图片已转存到本地附件目录' : 'Image localized to workspace';
        if (rootId) {
          okMsg = zh
            ? '外链图片已转存到文档同名 .assets 文件夹'
            : 'Image localized to document .assets folder';
        }
        pushToast(okMsg, 'ok');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [pushToast, zh],
  );

  /** 对文档内任意图片调用系统原生离线 OCR 提字并复制至剪贴板（外链走 Rust 端下载，外部根本地图直读原始字节） */
  const handleOcrDocImage = useCallback(
    async (src: string, mdSrc: string, targetDocRelPath?: string) => {
      try {
        const curDocPath = targetDocRelPath ?? activePathRef.current;
        let extracted = '';

        if (
          curDocPath &&
          isExternalVirtualPath(curDocPath) &&
          isTauriRuntime() &&
          !src.startsWith('data:image/') &&
          !/^https?:\/\//i.test(src)
        ) {
          const asset = await storageApi.readDocAssetBytes(curDocPath, mdSrc || src);
          extracted = (await storageApi.ocrImageBytes(asset.bytes)).trim();
        } else {
          let dataUrl = src;
          const attRel =
            !dataUrl.startsWith('data:image/') && (!curDocPath || !isExternalVirtualPath(curDocPath))
              ? extractWorkspaceAttachmentRelPath(mdSrc)
              : null;
          if (attRel) {
            dataUrl = await storageApi.readAttachmentDataUrl(attRel);
          }

          if (dataUrl.startsWith('data:image/')) {
            const commaIdx = dataUrl.indexOf(',');
            const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
            const bin = atob(b64);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i += 1) {
              bytes[i] = bin.charCodeAt(i);
            }
            extracted = (await storageApi.ocrImageBytes(bytes)).trim();
          } else if (/^https?:\/\//i.test(dataUrl) && isTauriRuntime()) {
            extracted = (await storageApi.ocrExternalImageUrl(dataUrl)).trim();
          } else {
            const resp = await fetch(dataUrl);
            const bytes = new Uint8Array(await resp.arrayBuffer());
            extracted = (await storageApi.ocrImageBytes(bytes)).trim();
          }
        }

        if (!extracted) {
          pushToast(zh ? '未识别到图片中的文字' : 'No text detected in image', 'info');
          return;
        }
        await navigator.clipboard?.writeText(extracted);
        pushToast(
          zh ? `已离线提取 ${extracted.length} 字并复制到剪贴板` : `Extracted ${extracted.length} chars to clipboard`,
          'ok',
        );
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [pushToast, zh],
  );

  // 监听重命名/移动后后端自动重写链接的受影响文档列表，实时热刷打开中的主/副文档避免脏覆盖
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    void storageApi
      .onDocsLinksRewritten((rewrittenPaths) => {
        if (rewrittenPaths.length === 0) return;
        setSecondaryRefreshTick((n) => n + 1);
        const cur = activePathRef.current;
        if (!cur || isPdfDocPath(cur) || !rewrittenPaths.includes(cur)) return;
        if (docDirtyRef.current || editorControlRef.current?.isDirty()) {
          pushToast(
            zh
              ? '关联文档已改名，当前文档有未保存修改，请核对文内链接或重新加载'
              : 'Linked doc renamed; current doc has unsaved changes—please review links',
            'info',
          );
          return;
        }
        const expectedScope = workspaceScopeRef.current;
        const expectedKey = buildDocScopeKey(expectedScope.storageMode, expectedScope.dataDir, cur);
        void storageApi
          .readDocFile(cur)
          .then((latest) => {
            if (cur !== activePathRef.current) return;
            setContent(latest.content);
            setDiskContent(latest.content);
            setContentDocKey(expectedKey);
            setSaveState('saved');
          })
          .catch(() => {});
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [pushToast, zh]);

  // Listen for external filesystem changes under <dataDir>/docs/
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void storageApi
      .onDocsExternalChange(() => {
        if (disposed) return;
        clearWorkspaceImageFailedKeys();
        // 仅局部重扫工作区目录树，绝不连带重扫已挂载的外部大项目文件夹
        void refreshSingleRootTree(null)
          .catch(() => refreshTree())
          .then(async (list) => {
            if (disposed || !list) return;
          // 同步裁剪已被外部程序删除的工作区目录展开态、打开标签、导航历史与右侧对照面板路径（绝不误清外部根及离线根标签）
          const validDocSet = new Set(list.filter((e) => !e.isDir).map((e) => e.relPath));
          const validDirSet = new Set(list.filter((e) => e.isDir).map((e) => e.relPath));
          const keepDocForWsChange = (p: string) =>
            isKnowledgePlanetTab(p) || isExternalVirtualPath(p) || validDocSet.has(p);
          const keepDirForWsChange = (k: string) => isExternalVirtualPath(k) || validDirSet.has(k);
          setExpandedDirs((prev) => {
            const keys = Object.keys(prev);
            let changed = false;
            const next: Record<string, boolean> = {};
            for (const k of keys) {
              if (prev[k] && keepDirForWsChange(k)) {
                next[k] = true;
              } else {
                changed = true;
              }
            }
            return changed ? next : prev;
          });
          setNavHistoryState((prev) => {
            if (prev.stack.length === 0) return prev;
            const kept: string[] = [];
            let nextIdx = prev.idx;
            prev.stack.forEach((p, idx) => {
              if (keepDocForWsChange(p)) {
                kept.push(p);
              } else if (idx <= prev.idx) {
                nextIdx -= 1;
              }
            });
            if (kept.length === prev.stack.length) return prev;
            return {
              stack: kept,
              idx: kept.length === 0 ? -1 : Math.max(0, Math.min(nextIdx, kept.length - 1)),
            };
          });
          const kv = useWorkbenchStore.getState().viewState.knowledge;
          const prunedTabs = kv.openTabs.filter(keepDocForWsChange);
          const prunedPinned = kv.pinnedTabs.filter(keepDocForWsChange);
          let prunedSecondary: string | null = null;
          if (kv.secondaryDocPath === '') {
            prunedSecondary = '';
          } else if (kv.secondaryDocPath && keepDocForWsChange(kv.secondaryDocPath)) {
            prunedSecondary = kv.secondaryDocPath;
          }
          if (
            prunedTabs.length !== kv.openTabs.length ||
            prunedPinned.length !== kv.pinnedTabs.length ||
            prunedSecondary !== kv.secondaryDocPath
          ) {
            patchViewState('knowledge', {
              openTabs: prunedTabs,
              pinnedTabs: prunedPinned,
              secondaryDocPath: prunedSecondary,
            });
            if (planetPreviewTabPathRef.current && !prunedTabs.includes(planetPreviewTabPathRef.current)) {
              planetPreviewTabPathRef.current = null;
              setPlanetPreviewTabPath(null);
            }
          }

          const cur = activePathRef.current;
          if (!cur || isExternalVirtualPath(cur)) return;
          const stillExists = validDocSet.has(cur);
          if (!stillExists) {
            const nextFromTab = prunedTabs[0] ?? null;
            if (nextFromTab) {
              setActiveDocPath(nextFromTab);
            } else {
              setActiveDocPath(pickFallbackFirstDoc(list));
            }
            return;
          }
          if (isPdfDocPath(cur)) {
            setPdfRefreshTick((n) => n + 1);
            return;
          }
          try {
            const expectedScope = workspaceScopeRef.current;
            const expectedKey = buildDocScopeKey(
              expectedScope.storageMode,
              expectedScope.dataDir,
              cur,
            );
            const latest = await storageApi.readDocFile(cur);
            // 二次核查异步读盘返回时仍停留在同一工作区与同一文档，防止切库或切文档重叠写串内容
            if (
              cur !== activePathRef.current ||
              workspaceScopeRef.current.dataDir !== expectedScope.dataDir ||
              workspaceScopeRef.current.storageMode !== expectedScope.storageMode
            ) {
              return;
            }
            if (latest.content === contentRef.current) {
              setDiskContent(latest.content);
              setContentDocKey(expectedKey);
              return;
            }
            if (contentRef.current === diskContentRef.current) {
              setContent(latest.content);
              setContentDocKey(expectedKey);
              setDiskContent(latest.content);
              setSaveState('saved');
            } else {
              setExternalConflict(true);
            }
          } catch {
            // ignore
          }
        });
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [patchViewState, pickFallbackFirstDoc, refreshSingleRootTree, refreshTree, setActiveDocPath]);

  // 监听外部挂载根的文件变更与超限截断事件（按 rootId 局部增量热刷新，绝不触发工作区同步与其他根扫盘）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlistenChange: (() => void) | null = null;
    let unlistenTruncated: (() => void) | null = null;

    void storageApi
      .onExternalRootChange((changedRootId) => {
        if (disposed) return;
        clearWorkspaceImageFailedKeys();
        // 外部变更先清理该根的会话临时空目录缓存，确保以磁盘实时扫描结果为准（避免外部删空目录后残留）
        if (Object.keys(sessionEmptyDirsRef.current).length > 0) {
          updateSessionEmptyDirs((prev) => {
            let changed = false;
            const next: Record<string, DocEntry> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (getDocRootId(k) === changedRootId) {
                changed = true;
              } else {
                next[k] = v;
              }
            }
            return changed ? next : prev;
          });
        }

        const runIncrementalExternalRefresh = async (): Promise<{
          latestRoots: DocRootInfo[];
          list: DocEntry[] | null;
        }> => {
          const cachedRoot = docRootsRef.current.find((r) => r.id === changedRootId);
          // 已挂载且在线的文件夹根走单根局部扫描，避免重扫工作区与其他外部项目
          if (cachedRoot && cachedRoot.kind === 'folder' && cachedRoot.available) {
            try {
              const fastList = await refreshSingleRootTree(changedRootId);
              return { latestRoots: docRootsRef.current, list: fastList };
            } catch {
              // 若该目录刚被移走或离线，回退复查全部根状态并同步刷新
            }
          }
          const latestRoots = await refreshDocRoots();
          const latestTarget = latestRoots.find((r) => r.id === changedRootId);
          if (latestTarget && latestTarget.available) {
            try {
              const singleList = await refreshSingleRootTree(changedRootId);
              return { latestRoots, list: singleList };
            } catch {
              // 回退全量刷新处理最新离线状态
            }
          }
          const fullList = await refreshTree(latestRoots);
          return { latestRoots, list: fullList };
        };

        void runIncrementalExternalRefresh().then(async ({ latestRoots, list }) => {
          if (disposed || !list) return;
          const changedRoot = latestRoots.find((r) => r.id === changedRootId);
          // 若该外部单文件根已被移入回收站并卸载，或当前仍可用，均需裁剪其已失效标签
          const canPruneChangedRoot = !changedRoot || Boolean(changedRoot.available);
          const validDocSet = new Set(list.filter((e) => !e.isDir).map((e) => e.relPath));
          // 仅裁剪本次变更且当前仍可用的目标外部根内已删文档，绝不误伤其他根或离线根的标签
          const keepDocForExtChange = (p: string) =>
            !canPruneChangedRoot || getDocRootId(p) !== changedRootId || validDocSet.has(p);
          const kv = useWorkbenchStore.getState().viewState.knowledge;
          const prunedTabs = kv.openTabs.filter(keepDocForExtChange);
          const prunedPinned = kv.pinnedTabs.filter(keepDocForExtChange);
          let prunedSecondary: string | null = null;
          if (kv.secondaryDocPath === '') {
            prunedSecondary = '';
          } else if (kv.secondaryDocPath && keepDocForExtChange(kv.secondaryDocPath)) {
            prunedSecondary = kv.secondaryDocPath;
          }
          if (
            prunedTabs.length !== kv.openTabs.length ||
            prunedPinned.length !== kv.pinnedTabs.length ||
            prunedSecondary !== kv.secondaryDocPath
          ) {
            patchViewState('knowledge', {
              openTabs: prunedTabs,
              pinnedTabs: prunedPinned,
              secondaryDocPath: prunedSecondary,
            });
            if (planetPreviewTabPathRef.current && !prunedTabs.includes(planetPreviewTabPathRef.current)) {
              planetPreviewTabPathRef.current = null;
              setPlanetPreviewTabPath(null);
            }
          }
          if (kv.secondaryDocPath && getDocRootId(kv.secondaryDocPath) === changedRootId) {
            setSecondaryRefreshTick((n) => n + 1);
          }

          const cur = activePathRef.current;
          if (!cur || getDocRootId(cur) !== changedRootId) return;
          if (!canPruneChangedRoot) return;
          if (!validDocSet.has(cur)) {
            setActiveDocPath(prunedTabs[0] ?? pickFallbackFirstDoc(list));
            return;
          }
          if (isPdfDocPath(cur)) {
            setPdfRefreshTick((n) => n + 1);
            return;
          }
          try {
            const expectedScope = workspaceScopeRef.current;
            const expectedKey = buildDocScopeKey(
              expectedScope.storageMode,
              expectedScope.dataDir,
              cur,
            );
            const latest = await storageApi.readDocFile(cur);
            if (cur !== activePathRef.current) return;
            if (latest.content === contentRef.current) {
              setDiskContent(latest.content);
              setContentDocKey(expectedKey);
              return;
            }
            if (contentRef.current === diskContentRef.current) {
              setContent(latest.content);
              setContentDocKey(expectedKey);
              setDiskContent(latest.content);
              setSaveState('saved');
            } else {
              setExternalConflict(true);
            }
          } catch {
            // ignore
          }
        });
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenChange = fn;
        }
      });

    void storageApi
      .onExternalRootTruncated((rootId) => {
        if (disposed) return;
        const displayNames = buildRootDisplayNameMap(docRootsRef.current);
        const rootName = displayNames[rootId] ?? rootId;
        pushToast(t.kbRootTruncatedWarn(rootName), 'info');
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenTruncated = fn;
        }
      });

    return () => {
      disposed = true;
      unlistenChange?.();
      unlistenTruncated?.();
    };
  }, [
    patchViewState,
    pickFallbackFirstDoc,
    pushToast,
    refreshDocRoots,
    refreshSingleRootTree,
    refreshTree,
    setActiveDocPath,
    t,
    updateSessionEmptyDirs,
  ]);

  // 切换文档或工作区时释放上一篇文档的局部图片映射并清理失败标记，防止旧图常驻内存
  useEffect(() => {
    setImageDataMap({});
    clearWorkspaceImageFailedKeys();
  }, [activeDocPath, dataDir, storageMode]);

  // 解析当前 Markdown 文档引用的工作区附件或外部挂载根本地图片：仅在 `content` 归属当前「工作区 + 文档」时解析，避免切文档或切库后图片错配或漏刷
  useEffect(() => {
    if (!isTauriRuntime() || !activeDocScopeKey || contentDocKey !== activeDocScopeKey) return;
    const curPath = activePathRef.current;
    const imageTargets = curPath && content ? extractMarkdownImageTargets(content) : [];
    if (!curPath || imageTargets.length === 0) {
      setImageDataMap((prev) => (Object.keys(prev).length > 0 ? {} : prev));
      return;
    }
    let cancelled = false;
    const rootId = getDocRootId(curPath);
    const needed: Array<{ mdSrc: string; cacheKey: string; attRel?: string }> = [];
    const currentCachedMap: Record<string, string> = {};
    const seenSrc = new Set<string>(imageTargets);
    for (const mdSrc of imageTargets) {
      if (rootId) {
        const ref = classifyDocAssetRef(mdSrc);
        if (ref.kind !== 'local' || !ref.target) continue;
        const cacheKey = buildExternalAssetCacheKey(rootId, curPath, ref.target);
        const hit = workspaceImageCache.get(cacheKey);
        if (hit) {
          currentCachedMap[mdSrc] = hit;
          continue;
        }
        if (workspaceImageCache.hasFailed(cacheKey)) continue;
        needed.push({ mdSrc, cacheKey });
      } else {
        const attRel = extractWorkspaceAttachmentRelPath(mdSrc);
        if (!attRel) continue;
        const hit = workspaceImageCache.get(attRel);
        if (hit) {
          currentCachedMap[mdSrc] = hit;
          continue;
        }
        if (workspaceImageCache.hasFailed(attRel)) continue;
        needed.push({ mdSrc, cacheKey: attRel, attRel });
      }
    }

    // 按当前文档实际引用的键值同步裁剪并填充已命中缓存项，彻底丢弃上一篇文档的残留图片引用
    setImageDataMap((prev) => {
      const next: Record<string, string> = {};
      for (const src of seenSrc) {
        if (currentCachedMap[src]) {
          next[src] = currentCachedMap[src];
        } else if (prev[src]) {
          next[src] = prev[src];
        }
      }
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (prevKeys.length === nextKeys.length && nextKeys.every((k) => prev[k] === next[k])) {
        return prev;
      }
      return next;
    });

    if (needed.length === 0) return;

    const timer = setTimeout(() => {
      void Promise.all(
        needed.map(async ({ mdSrc, cacheKey, attRel }) => {
          try {
            const dataUrl = rootId
              ? await storageApi.readDocAssetDataUrl(curPath, mdSrc)
              : await storageApi.readAttachmentDataUrl(attRel ?? '');
            if (!dataUrl) {
              workspaceImageCache.markFailed(cacheKey);
              return null;
            }
            workspaceImageCache.set(cacheKey, dataUrl);
            return [mdSrc, dataUrl] as const;
          } catch {
            workspaceImageCache.markFailed(cacheKey);
            return null;
          }
        }),
      ).then((pairs) => {
        if (cancelled) return;
        const patch: Record<string, string> = {};
        for (const pair of pairs) {
          if (pair) patch[pair[0]] = pair[1];
        }
        if (Object.keys(patch).length > 0) {
          setImageDataMap((prev) => ({ ...prev, ...patch }));
        }
      });
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [activeDocScopeKey, contentDocKey, content]);

  /** 统一关闭顶栏、侧栏及树右键全部弹出浮层 */
  const closeAllPopovers = useCallback(() => {
    setMoreMenuOpen(false);
    setEditorPrefsOpen(false);
    setStatsPopoverOpen(false);
    setSkinPopoverOpen(false);
    setContextMenu(null);
    setRootContextMenu(null);
    setSectionMenu(null);
    setTemplateMenuExpanded(false);
  }, []);

  const anyPopoverOpenRef = useRef(false);
  anyPopoverOpenRef.current = Boolean(
    moreMenuOpen ||
      editorPrefsOpen ||
      statsPopoverOpen ||
      skinPopoverOpen ||
      contextMenu ||
      rootContextMenu ||
      sectionMenu,
  );
  const inlineEditRef = useRef<InlineTreeEditState | null>(null);
  inlineEditRef.current = inlineEdit;

  // 捕获阶段监听外部点击与 Escape：彻底防止 stopPropagation 子区域漏关多菜单并存、Escape 错关底层查找条，以及重名红框失焦卡滞
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (anyPopoverOpenRef.current) {
        if (!target?.closest('[data-kb-popover="1"], [data-kb-popover-trigger="1"]')) {
          closeAllPopovers();
        }
      }
      if (inlineEditRef.current?.errorMsg) {
        if (!target?.closest('[data-inline-tree-edit="1"]')) {
          inlineSubmittingRef.current = false;
          setInlineEdit(null);
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isImeComposing(e)) return;
      if (anyPopoverOpenRef.current) {
        e.preventDefault();
        e.stopImmediatePropagation();
        closeAllPopovers();
        return;
      }
      if (inlineEditRef.current) {
        e.preventDefault();
        e.stopImmediatePropagation();
        inlineSubmittingRef.current = false;
        setInlineEdit(null);
        requestAnimationFrame(() => treeScrollRef.current?.focus({ preventScroll: true }));
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [closeAllPopovers]);

  const handleContentChange = useCallback(
    (nextMd: string, sourceDocPath?: string) => {
      // 若触发来源属于已切走的旧文档卸载刷盘，仅直写旧文档路径，绝不覆盖当前已切换文档的内存状态
      if (sourceDocPath && sourceDocPath !== activePathRef.current) {
        void flushSave(sourceDocPath, nextMd);
        return;
      }
      const isModified = nextMd !== diskContentRef.current;
      docDirtyRef.current = isModified;
      setContent(nextMd);
      setSaveState(isModified ? 'dirty' : 'saved');
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      const targetPath = activePathRef.current;
      if (!targetPath || !isModified) return;
      if (planetPreviewTabPathRef.current === targetPath) {
        planetPreviewTabPathRef.current = null;
        setPlanetPreviewTabPath(null);
        pushToast(t.kbPlanetPromotedToast(stripDocExtension(getBaseName(targetPath))), 'ok');
      }
      saveTimerRef.current = setTimeout(() => {
        void flushSave(targetPath, nextMd);
      }, 500);
    },
    [flushSave, pushToast, t],
  );

  /** 切换当前打开文档（先安全刷盘旧文档挂起草稿，稳定引用供热键与目录回调复用） */
  const selectDoc = useCallback(
    async (relPath: string) => {
      if (relPath === activePathRef.current) return;
      await flushSave();
      setActiveDocPath(relPath);
    },
    [flushSave, setActiveDocPath],
  );

  /** 打开或聚焦全局唯一的「知识星球」虚拟页签（若顶部页签栏已隐藏则自动展开） */
  const handleOpenPlanet = useCallback(async () => {
    await flushSave();
    const kv = useWorkbenchStore.getState().viewState.knowledge;
    const patch: { openTabs?: string[]; tabsHidden?: boolean } = {};
    if (kv.tabsHidden) {
      patch.tabsHidden = false;
    }
    if (!kv.openTabs.includes(KNOWLEDGE_PLANET_TAB_PATH)) {
      patch.openTabs = [...kv.openTabs, KNOWLEDGE_PLANET_TAB_PATH];
    }
    if (patch.openTabs !== undefined || patch.tabsHidden !== undefined) {
      patchViewState('knowledge', patch);
    }
    setActiveDocPath(KNOWLEDGE_PLANET_TAB_PATH);
  }, [flushSave, patchViewState, setActiveDocPath]);

  /** 从「知识星球」双击节点打开文档：单槽覆盖、编辑/固定自动转正与同文件后开覆盖前开 */
  const handleOpenDocFromPlanet = useCallback(
    async (targetPath: string) => {
      await flushSave();
      const kv = useWorkbenchStore.getState().viewState.knowledge;
      const transition = applyPlanetDocOpenTransition({
        openTabs: kv.openTabs,
        pinnedTabs: kv.pinnedTabs,
        planetPreviewTabPath: planetPreviewTabPathRef.current,
        secondaryDocPath: kv.secondaryDocPath,
        targetPath,
      });
      planetPreviewTabPathRef.current = transition.planetPreviewTabPath;
      setPlanetPreviewTabPath(transition.planetPreviewTabPath);
      skipHistoryPushRef.current = false;
      patchViewState('knowledge', {
        openTabs: transition.openTabs,
        secondaryDocPath: transition.secondaryDocPath,
      });
      setActiveDocPath(transition.activeDocPath);
      if (transition.clearedDuplicateSecondary) {
        pushToast(t.kbPlanetTakeoverCompareToast, 'info');
      } else if (transition.reusedSlot) {
        pushToast(t.kbPlanetReusedToast(stripDocExtension(getBaseName(targetPath))), 'info');
      }
    },
    [flushSave, patchViewState, pushToast, setActiveDocPath, t],
  );

  /** 统一打开右侧双文档对照副栏（若非激活处存在同文件未编辑星球临时槽，后打开覆盖前打开） */
  const openSecondaryCompareDoc = useCallback(
    (targetPath: string) => {
      const kv = useWorkbenchStore.getState().viewState.knowledge;
      const res = applySecondaryDocOpenTransition({
        openTabs: kv.openTabs,
        pinnedTabs: kv.pinnedTabs,
        planetPreviewTabPath: planetPreviewTabPathRef.current,
        activeDocPath: activePathRef.current,
        targetPath,
      });
      if (res.removedPreviewSlot) {
        planetPreviewTabPathRef.current = res.planetPreviewTabPath;
        setPlanetPreviewTabPath(res.planetPreviewTabPath);
      }
      patchViewState('knowledge', {
        openTabs: res.openTabs,
        secondaryDocPath: res.secondaryDocPath,
      });
    },
    [patchViewState],
  );

  /** 关闭右侧双文档对照面板，并记忆上次对照路径以便下次空选面板一键恢复 */
  const handleCloseSecondaryPane = useCallback(() => {
    const curSecondary = useWorkbenchStore.getState().viewState.knowledge.secondaryDocPath;
    if (curSecondary) {
      setLastClosedSecondaryPath(curSecondary);
    }
    patchViewState('knowledge', { secondaryDocPath: null });
  }, [patchViewState]);

  /** 安全互换左侧主文档与右侧对照文档（互换前先刷盘主文档挂起改动） */
  const handleSwapPrimarySecondary = useCallback(async () => {
    const curPrimary = activePathRef.current;
    const curSecondary = useWorkbenchStore.getState().viewState.knowledge.secondaryDocPath;
    if (!curPrimary || !curSecondary || curPrimary === curSecondary) return;
    await flushSave();
    setActiveDocPath(curSecondary);
    patchViewState('knowledge', { secondaryDocPath: curPrimary });
  }, [flushSave, patchViewState, setActiveDocPath]);

  /** 格式化任意虚拟路径为用户可读展示路径（剥离 `.ext/<rootId>/`，外部路径拼接根展示名） */
  const formatDisplayRelPath = useCallback(
    (virtualPath: string): string => {
      if (!virtualPath) return '';
      const parsed = parseVirtualDocPath(virtualPath);
      if (!parsed.rootId) return virtualPath;
      const rootLabel = rootDisplayNames[parsed.rootId] ?? parsed.rootId;
      return parsed.relPath ? `${rootLabel}/${parsed.relPath}` : rootLabel;
    },
    [rootDisplayNames],
  );

  /** 判断某虚拟路径是否属于单文件外部根 */
  const isSingleFileRootEntry = useCallback((virtualPath: string | null | undefined): boolean => {
    const rid = getDocRootId(virtualPath);
    if (!rid) return false;
    const root = docRootsRef.current.find((r) => r.id === rid);
    return root?.kind === 'file';
  }, []);

  /** 对齐 Typora 多根新建归属：优先跟随激活文档或树焦点所在的可用文件夹根与目录，单文件/不可用/无目标回落工作区根目录 */
  const resolveDefaultCreateTargetDir = useCallback((): string => {
    const candidates = [activePathRef.current, focusedTreePath];
    for (const candidate of candidates) {
      if (!candidate) continue;
      const parsed = parseVirtualDocPath(candidate);
      if (!parsed.rootId) {
        const isDir = entriesRef.current.some((e) => e.isDir && e.relPath === candidate);
        return isDir ? candidate : getParentRelPath(candidate);
      }
      const root = docRootsRef.current.find((r) => r.id === parsed.rootId);
      if (!root || !root.available || root.kind !== 'folder') {
        continue;
      }
      if (parsed.isRootNode) {
        return makeExternalRootVirtualPath(root.id);
      }
      const isDir = entriesRef.current.some((e) => e.isDir && e.relPath === candidate);
      return isDir ? candidate : getParentRelPath(candidate);
    }
    return '';
  }, [focusedTreePath]);

  /** 若外部文档含同名 `.assets/` 文件夹，按用户偏好静默连带移动或弹窗询问是否同步移动 */
  const askMoveAssetsIfNeeded = useCallback(
    (docName: string): Promise<'move' | 'only-doc' | 'cancel'> => {
      if (autoMoveAssetsRef.current) {
        return Promise.resolve('move');
      }
      return new Promise((resolve) => {
        moveAssetsResolveRef.current = resolve;
        setMoveAssetsRemember(false);
        setMoveAssetsPrompt({ docName });
      });
    },
    [],
  );

  /** 处理 `.assets/` 同步移动弹窗按钮决策（支持记住偏好不再提示） */
  const resolveMoveAssetsPrompt = useCallback(
    (choice: 'move' | 'only-doc' | 'cancel') => {
      if (choice === 'move' && moveAssetsRemember) {
        void updateConfig({ autoMoveDocAssetsOnRename: true });
      }
      const resolver = moveAssetsResolveRef.current;
      moveAssetsResolveRef.current = null;
      setMoveAssetsPrompt(null);
      setMoveAssetsRemember(false);
      resolver?.(choice);
    },
    [moveAssetsRemember, updateConfig],
  );

  /** 递归展开指定目录及其所有祖先文件夹，保证原位输入框或目标文档立即在树中可见（兼容外部根虚拟路径与双分区折叠态） */
  const expandAncestorDirs = useCallback((dirPath: string) => {
    if (!dirPath) {
      setCollapsedRoots((prev) => {
        if (!prev['__workspace__']) return prev;
        const next = { ...prev };
        delete next['__workspace__'];
        return next;
      });
      return;
    }
    const parsed = parseVirtualDocPath(dirPath);
    if (parsed.rootId) {
      const rid = parsed.rootId;
      setCollapsedRoots((prev) => {
        if (!prev[rid] && !prev['__external_section__']) return prev;
        const next = { ...prev };
        delete next[rid];
        delete next['__external_section__'];
        return next;
      });
      if (!parsed.relPath) return;
      const parts = parsed.relPath.split('/').filter(Boolean);
      if (parts.length === 0) return;
      setExpandedDirs((prev) => {
        const next = { ...prev };
        for (let i = 1; i <= parts.length; i += 1) {
          next[toVirtualDocPath(rid, parts.slice(0, i).join('/'))] = true;
        }
        return next;
      });
      return;
    }
    setCollapsedRoots((prev) => {
      if (!prev['__workspace__']) return prev;
      const next = { ...prev };
      delete next['__workspace__'];
      return next;
    });
    const parts = dirPath.split('/').filter(Boolean);
    if (parts.length === 0) return;
    setExpandedDirs((prev) => {
      const next = { ...prev };
      for (let i = 1; i <= parts.length; i += 1) {
        next[parts.slice(0, i).join('/')] = true;
      }
      return next;
    });
  }, []);

  /** 在左侧目录树中展开并滚动定位到指定虚拟目录（用于打开文件夹与系统级打开文件夹） */
  const focusAndRevealDirPath = useCallback(
    (targetDirPath: string) => {
      if (useWorkbenchStore.getState().viewState.knowledge.sidebarCollapsed) {
        setFocusMode(false);
      }
      if (useWorkbenchStore.getState().viewState.knowledge.treeQuery.trim()) {
        setSearchQuery('');
      }
      if (targetDirPath) {
        expandAncestorDirs(targetDirPath);
        setFocusedTreePath(targetDirPath);
        setLocatedFlashPath(targetDirPath);
        if (locatedFlashTimerRef.current) clearTimeout(locatedFlashTimerRef.current);
        locatedFlashTimerRef.current = setTimeout(() => {
          locatedFlashTimerRef.current = null;
          setLocatedFlashPath(null);
        }, 1150);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            const row = treeScrollRef.current?.querySelector<HTMLElement>(
              `[data-doc-row-path="${CSS.escape(targetDirPath)}"]`,
            );
            row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          });
        });
      } else {
        setCollapsedRoots((prev) => {
          if (!prev['__workspace__']) return prev;
          const next = { ...prev };
          delete next['__workspace__'];
          return next;
        });
      }
    },
    [expandAncestorDirs, setFocusMode, setSearchQuery],
  );

  // 响应来自系统级打开或外部请求的目录定位指令
  useEffect(() => {
    if (focusedDocDirSeq === 0 || focusedDocDirPath === null) return;
    const target = focusedDocDirPath;
    clearFocusedDocDir();
    focusAndRevealDirPath(target);
  }, [clearFocusedDocDir, focusAndRevealDirPath, focusedDocDirPath, focusedDocDirSeq]);

  /** 弹出系统原生选择框打开本地文件夹/单篇文档，或重新定位失效外部根 */
  const handleOpenDocRoot = useCallback(
    async (kind: 'folder' | 'file', relocateRootId?: string) => {
      if (!isTauriRuntime()) {
        pushToast(t.kbEmptyDesc, 'info');
        return;
      }
      try {
        const res = await storageApi.pickDocRoot(kind, relocateRootId);
        if (!res) return;
        if (res.root && res.absorbedFileRoots.length > 0) {
          migrateAbsorbedDocRoots(res.absorbedFileRoots, res.root.id);
        }
        const roots = await refreshDocRoots();
        await refreshTree(roots);

        if (res.outcome === 'workspaceDoc' && res.relPath) {
          await flushSave();
          setActiveDocPath(res.relPath);
          focusAndRevealDirPath(getParentRelPath(res.relPath));
          return;
        }
        if (res.outcome === 'workspaceDir') {
          focusAndRevealDirPath(res.relPath ?? '');
          return;
        }
        if (res.root) {
          const rootVirtual = makeExternalRootVirtualPath(res.root.id);
          if (res.root.kind === 'file') {
            const fileName = res.relPath || res.root.fileRelPath;
            if (fileName) {
              const vPath = toVirtualDocPath(res.root.id, fileName);
              await flushSave();
              expandAncestorDirs(rootVirtual);
              setActiveDocPath(vPath);
              setFocusedTreePath(vPath);
            }
          } else if (res.relPath && /\.(md|markdown|pdf)$/i.test(res.relPath)) {
            const vPath = toVirtualDocPath(res.root.id, res.relPath);
            await flushSave();
            setActiveDocPath(vPath);
            expandAncestorDirs(getParentRelPath(vPath));
            setFocusedTreePath(vPath);
          } else {
            const dirVirtual = res.relPath
              ? toVirtualDocPath(res.root.id, res.relPath)
              : rootVirtual;
            focusAndRevealDirPath(dirVirtual);
          }
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [
      expandAncestorDirs,
      flushSave,
      focusAndRevealDirPath,
      migrateAbsorbedDocRoots,
      pushToast,
      refreshDocRoots,
      refreshTree,
      setActiveDocPath,
      t.kbEmptyDesc,
    ],
  );

  /** 从侧栏安全移除外部挂载根（不删除磁盘原文件，先落盘再清理该根标签/收藏/对照/展开态） */
  const handleUnmountDocRoot = useCallback(
    async (root: DocRootInfo) => {
      try {
        await flushSave();
        const prefix = makeExternalRootVirtualPath(root.id);
        const belongsToRoot = (p: string | null | undefined): boolean =>
          Boolean(p && (p === prefix || p.startsWith(`${prefix}/`)));

        const curActive = activePathRef.current;
        const activeRemoved = belongsToRoot(curActive);
        if (activeRemoved) {
          if (saveTimerRef.current) {
            clearTimeout(saveTimerRef.current);
            saveTimerRef.current = null;
          }
          docDirtyRef.current = false;
          editorControlRef.current?.discardPending();
        }

        const kv = useWorkbenchStore.getState().viewState.knowledge;
        const nextOpenTabs = kv.openTabs.filter((p) => !belongsToRoot(p));
        const nextPinnedTabs = kv.pinnedTabs.filter((p) => !belongsToRoot(p));
        const nextSecondary = belongsToRoot(kv.secondaryDocPath) ? null : kv.secondaryDocPath;
        patchViewState('knowledge', {
          openTabs: nextOpenTabs,
          pinnedTabs: nextPinnedTabs,
          secondaryDocPath: nextSecondary,
        });
        setPlanetPreviewTabPath((prev) => (belongsToRoot(prev) ? null : prev));
        markPlanetGraphDirty();

        recentlyClosedTabsRef.current = recentlyClosedTabsRef.current.filter(
          (p) => !belongsToRoot(p),
        );

        const nextPinnedDocs = pinnedDocsRef.current.filter((p) => !belongsToRoot(p));
        if (nextPinnedDocs.length !== pinnedDocsRef.current.length) {
          void updateConfig({ pinnedDocs: nextPinnedDocs });
        }

        setExpandedDirs((prev) => {
          const next: Record<string, boolean> = {};
          let changed = false;
          for (const [k, v] of Object.entries(prev)) {
            if (belongsToRoot(k)) {
              changed = true;
            } else if (v) {
              next[k] = true;
            }
          }
          return changed ? next : prev;
        });

        updateSessionEmptyDirs((prev) => {
          const next: Record<string, DocEntry> = {};
          let changed = false;
          for (const [k, v] of Object.entries(prev)) {
            if (belongsToRoot(k)) {
              changed = true;
            } else {
              next[k] = v;
            }
          }
          return changed ? next : prev;
        });

        setCollapsedRoots((prev) => {
          if (!prev[root.id]) return prev;
          const next = { ...prev };
          delete next[root.id];
          return next;
        });

        setSelectedTreePaths((prev) => prev.filter((p) => !belongsToRoot(p)));
        setFocusedTreePath((prev) => (belongsToRoot(prev) ? null : prev));
        setNavHistoryState((prev) => {
          const kept = prev.stack.filter((p) => !belongsToRoot(p));
          if (kept.length === prev.stack.length) return prev;
          return {
            stack: kept,
            idx: kept.length === 0 ? -1 : Math.min(prev.idx, kept.length - 1),
          };
        });

        await storageApi.unmountDocRoot(root.id);
        const roots = await refreshDocRoots();
        const list = await refreshTree(roots);
        if (activeRemoved) {
          setActiveDocPath(nextOpenTabs[0] ?? pickFallbackFirstDoc(list));
        }
        const label = rootDisplayNames[root.id] ?? root.name;
        pushToast(t.kbRootRemovedToast(label), 'info');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [
      flushSave,
      patchViewState,
      pickFallbackFirstDoc,
      pushToast,
      refreshDocRoots,
      refreshTree,
      rootDisplayNames,
      setActiveDocPath,
      t,
      updateConfig,
      updateSessionEmptyDirs,
    ],
  );

  /** 一键清空外部工作区挂载列表（仅从侧栏移除，绝不删除磁盘原文件） */
  const handleUnmountAllDocRoots = useCallback(async () => {
    const currentRoots = [...docRootsRef.current];
    if (currentRoots.length === 0) return;
    try {
      await flushSave();
      const curActive = activePathRef.current;
      const activeRemoved = isExternalVirtualPath(curActive);
      if (activeRemoved) {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        docDirtyRef.current = false;
        editorControlRef.current?.discardPending();
      }

      const kv = useWorkbenchStore.getState().viewState.knowledge;
      const nextOpenTabs = kv.openTabs.filter((p) => !isExternalVirtualPath(p));
      const nextPinnedTabs = kv.pinnedTabs.filter((p) => !isExternalVirtualPath(p));
      const nextSecondary = isExternalVirtualPath(kv.secondaryDocPath) ? null : kv.secondaryDocPath;
      patchViewState('knowledge', {
        openTabs: nextOpenTabs,
        pinnedTabs: nextPinnedTabs,
        secondaryDocPath: nextSecondary,
      });
      setPlanetPreviewTabPath((prev) => (isExternalVirtualPath(prev) ? null : prev));
      markPlanetGraphDirty();

      recentlyClosedTabsRef.current = recentlyClosedTabsRef.current.filter(
        (p) => !isExternalVirtualPath(p),
      );
      const nextPinnedDocs = pinnedDocsRef.current.filter((p) => !isExternalVirtualPath(p));
      if (nextPinnedDocs.length !== pinnedDocsRef.current.length) {
        void updateConfig({ pinnedDocs: nextPinnedDocs });
      }
      setExpandedDirs((prev) => {
        const next: Record<string, boolean> = {};
        let changed = false;
        for (const [k, v] of Object.entries(prev)) {
          if (isExternalVirtualPath(k)) {
            changed = true;
          } else if (v) {
            next[k] = true;
          }
        }
        return changed ? next : prev;
      });
      updateSessionEmptyDirs({});
      setCollapsedRoots((prev) => {
        const next: Record<string, boolean> = {};
        if (prev['__workspace__']) next['__workspace__'] = true;
        if (prev['__external_section__']) next['__external_section__'] = true;
        return next;
      });
      setSelectedTreePaths((prev) => prev.filter((p) => !isExternalVirtualPath(p)));
      setFocusedTreePath((prev) => (isExternalVirtualPath(prev) ? null : prev));
      setNavHistoryState((prev) => {
        const kept = prev.stack.filter((p) => !isExternalVirtualPath(p));
        if (kept.length === prev.stack.length) return prev;
        return {
          stack: kept,
          idx: kept.length === 0 ? -1 : Math.min(prev.idx, kept.length - 1),
        };
      });

      for (const root of currentRoots) {
        await storageApi.unmountDocRoot(root.id);
      }
      const roots = await refreshDocRoots();
      const list = await refreshTree(roots);
      if (activeRemoved) {
        setActiveDocPath(nextOpenTabs[0] ?? pickFallbackFirstDoc(list));
      }
      pushToast(t.kbExternalClearedToast(currentRoots.length), 'info');
    } catch (err) {
      // 中途部分卸载失败时重拉最新挂载列表与目录树，保证前后端视图一致
      void refreshDocRoots().then((roots) => refreshTree(roots));
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    }
  }, [
    flushSave,
    patchViewState,
    pickFallbackFirstDoc,
    pushToast,
    refreshDocRoots,
    refreshTree,
    setActiveDocPath,
    t,
    updateConfig,
    updateSessionEmptyDirs,
  ]);

  /** 将原生拖入外部工作区或主画布的本地路径直接原地挂载打开（绝不复制进锚点工作区） */
  const handleMountDroppedExternalPaths = useCallback(
    async (paths: string[]) => {
      if (!isTauriRuntime() || paths.length === 0) return;
      try {
        await flushSave();
        const results = await storageApi.openDocPaths(paths);
        if (results.length === 0) return;

        for (const item of results) {
          if (item.rootId && item.absorbedFileRoots && item.absorbedFileRoots.length > 0) {
            migrateAbsorbedDocRoots(item.absorbedFileRoots, item.rootId);
          }
        }

        const roots = await refreshDocRoots();
        await refreshTree(roots);

        let lastDocPath: string | null = null;
        let lastDirPath: string | null = null;
        for (const item of results) {
          if (item.kind === 'ignored') {
            if (item.message) {
              pushToast(item.message, 'info');
            }
            continue;
          }
          if (item.kind === 'workspaceDoc' && item.relPath) {
            lastDocPath = item.relPath;
          } else if (item.kind === 'externalDoc' && item.rootId && item.relPath) {
            lastDocPath = toVirtualDocPath(item.rootId, item.relPath);
          } else if (item.kind === 'workspaceDir') {
            lastDirPath = item.relPath ?? '';
          } else if (item.kind === 'externalFolder' && item.rootId) {
            lastDirPath = toVirtualDocPath(item.rootId, item.relPath ?? '');
          }
        }

        if (lastDocPath) {
          setActiveDocPath(lastDocPath);
          expandAncestorDirs(getParentRelPath(lastDocPath));
          setFocusedTreePath(lastDocPath);
        } else if (lastDirPath !== null) {
          focusAndRevealDirPath(lastDirPath);
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [
      expandAncestorDirs,
      flushSave,
      focusAndRevealDirPath,
      migrateAbsorbedDocRoots,
      pushToast,
      refreshDocRoots,
      refreshTree,
      setActiveDocPath,
    ],
  );

  /** 将已挂载的单文件根一键升级为挂载其所在的父文件夹根（同目录旧单文件根自动并入） */
  const handleMountParentFolder = useCallback(
    async (root: DocRootInfo) => {
      try {
        await flushSave();
        const res = await storageApi.mountDocRootParent(root.id);
        if (res.root && res.absorbedFileRoots.length > 0) {
          migrateAbsorbedDocRoots(res.absorbedFileRoots, res.root.id);
        }
        const roots = await refreshDocRoots();
        await refreshTree(roots);
        if (res.root) {
          const targetVirtual = res.relPath
            ? toVirtualDocPath(res.root.id, res.relPath)
            : makeExternalRootVirtualPath(res.root.id);
          if (res.relPath) {
            setActiveDocPath(targetVirtual);
            expandAncestorDirs(getParentRelPath(targetVirtual));
            setFocusedTreePath(targetVirtual);
          } else {
            focusAndRevealDirPath(targetVirtual);
          }
        }
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [
      expandAncestorDirs,
      flushSave,
      focusAndRevealDirPath,
      migrateAbsorbedDocRoots,
      pushToast,
      refreshDocRoots,
      refreshTree,
      setActiveDocPath,
    ],
  );

  /** 扫描工作区顶层 `_templates/` 目录下的全部自定义 Markdown 模板文件（外部根不参与） */
  const customTemplateEntries = useMemo(
    () => listCustomTemplateEntries(entries.filter((e) => !isExternalVirtualPath(e.relPath))),
    [entries],
  );

  /** 在目录树对应层级原位启动新建文档输入框（告别居中遮罩弹窗） */
  const startInlineNewDoc = useCallback(
    (parentDir: string, tplKind: DocTemplateKind) => {
      const tpl = buildDocTemplate(tplKind, todayStr(), lang);
      if (useWorkbenchStore.getState().viewState.knowledge.sidebarCollapsed) {
        setFocusMode(false);
      }
      if (useWorkbenchStore.getState().viewState.knowledge.treeQuery.trim()) {
        setSearchQuery('');
      }
      expandAncestorDirs(parentDir);
      inlineSubmittingRef.current = false;
      setInlineEdit({
        mode: 'new-doc',
        parentDir,
        value: stripMdExtension(tpl.fileName),
        // 空白文档不预填固定标题，提交时按用户输入的真实文档名生成 `# 标题`
        templateContent: tplKind === 'blank' ? undefined : tpl.content,
        errorMsg: null,
      });
    },
    [expandAncestorDirs, lang, setFocusMode, setSearchQuery],
  );

  /** 从工作区 `_templates/` 内的自定义 Markdown 模板在目录树原位启动新建文档输入框 */
  const startInlineNewDocFromCustomTemplate = useCallback(
    async (parentDir: string, templateEntry: DocEntry) => {
      try {
        const docFile = await storageApi.readDocFile(templateEntry.relPath);
        if (useWorkbenchStore.getState().viewState.knowledge.sidebarCollapsed) {
          setFocusMode(false);
        }
        if (useWorkbenchStore.getState().viewState.knowledge.treeQuery.trim()) {
          setSearchQuery('');
        }
        expandAncestorDirs(parentDir);
        const baseName = stripMdExtension(templateEntry.name);
        inlineSubmittingRef.current = false;
        setInlineEdit({
          mode: 'new-doc',
          parentDir,
          value: `${todayStr()} ${baseName}`,
          templateContent: docFile.content,
          errorMsg: null,
        });
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [expandAncestorDirs, pushToast, setFocusMode, setSearchQuery],
  );

  /** 在目录树对应层级原位启动新建文件夹输入框 */
  const startInlineNewFolder = useCallback(
    (parentDir: string) => {
      if (useWorkbenchStore.getState().viewState.knowledge.sidebarCollapsed) {
        setFocusMode(false);
      }
      if (useWorkbenchStore.getState().viewState.knowledge.treeQuery.trim()) {
        setSearchQuery('');
      }
      expandAncestorDirs(parentDir);
      inlineSubmittingRef.current = false;
      setInlineEdit({
        mode: 'new-folder',
        parentDir,
        value: '',
        errorMsg: null,
      });
    },
    [expandAncestorDirs, setFocusMode, setSearchQuery],
  );

  /** 在目录树对应行原位启动文档或文件夹重命名输入框 */
  const startInlineRename = useCallback(
    (entry: DocEntry) => {
      if (useWorkbenchStore.getState().viewState.knowledge.sidebarCollapsed) {
        setFocusMode(false);
      }
      const parentDir = getParentRelPath(entry.relPath);
      if (parentDir) {
        expandAncestorDirs(parentDir);
      }
      const init = entry.isDir ? entry.name : stripDocExtension(entry.name);
      inlineSubmittingRef.current = false;
      setFocusedTreePath(entry.relPath);
      setInlineEdit({
        mode: 'rename',
        parentDir,
        targetEntry: entry,
        value: init,
        errorMsg: null,
      });
    },
    [expandAncestorDirs, setFocusMode],
  );

  /** 取消树内原位新建或重命名状态 */
  const cancelInlineEdit = useCallback(() => {
    inlineSubmittingRef.current = false;
    setInlineEdit(null);
  }, []);

  /** 提交树内原位新建或重命名（重名时保持原位红框提示且绝不覆盖已有文件） */
  const commitInlineEdit = useCallback(
    async (fromBlur = false) => {
      if (!inlineEdit || inlineSubmittingRef.current) return;
      const raw = inlineEdit.value.trim();
      if (!raw) {
        cancelInlineEdit();
        return;
      }

      inlineSubmittingRef.current = true;
      try {
        if (inlineEdit.mode === 'new-folder') {
          const clean = sanitizeEntryName(raw);
          if (!clean) {
            cancelInlineEdit();
            return;
          }
          const relPath = joinDocRelPath(inlineEdit.parentDir, clean);
          if (entriesRef.current.some((e) => e.relPath.toLowerCase() === relPath.toLowerCase())) {
            inlineSubmittingRef.current = false;
            setInlineEdit((prev) => (prev ? { ...prev, errorMsg: t.kbInlineExistsErr(clean) } : null));
            if (!fromBlur) {
              requestAnimationFrame(() => inlineInputRef.current?.focus());
            }
            return;
          }
          await storageApi.createDocFolder(relPath);
          if (isExternalVirtualPath(relPath)) {
            updateSessionEmptyDirs((prev) => ({
              ...prev,
              [relPath]: {
                relPath,
                name: clean,
                isDir: true,
                updatedAt: Date.now(),
                size: 0,
              },
            }));
          }
          setExpandedDirs((prev) => ({
            ...prev,
            [relPath]: true,
            ...(inlineEdit.parentDir ? { [inlineEdit.parentDir]: true } : {}),
          }));
          if (inlineEdit.parentDir) {
            expandAncestorDirs(inlineEdit.parentDir);
          }
          await refreshTree();
          setFocusedTreePath(relPath);
          setInlineEdit(null);
        } else if (inlineEdit.mode === 'new-doc') {
          const isExternalTarget = isExternalVirtualPath(inlineEdit.parentDir);
          const fileName = isExternalTarget
            ? ensureExternalDocFileName(raw)
            : ensureMdFileName(raw);
          const relPath = joinDocRelPath(inlineEdit.parentDir, fileName);
          if (entriesRef.current.some((e) => e.relPath.toLowerCase() === relPath.toLowerCase())) {
            inlineSubmittingRef.current = false;
            setInlineEdit((prev) =>
              prev ? { ...prev, errorMsg: t.kbInlineExistsErr(fileName) } : null,
            );
            if (!fromBlur) {
              requestAnimationFrame(() => inlineInputRef.current?.focus());
            }
            return;
          }
          await flushSave();
          const docTitle = stripMdExtension(fileName);
          const initialContent =
            inlineEdit.templateContent !== undefined
              ? renderDocTemplateVariables(inlineEdit.templateContent, {
                  title: docTitle,
                  date: new Date(),
                  lang,
                })
              : `# ${docTitle}\n\n`;
          await storageApi.writeDocFile(relPath, initialContent);
          if (isExternalTarget) {
            updateSessionEmptyDirs((prev) => {
              let changed = false;
              const next: Record<string, DocEntry> = {};
              for (const [k, v] of Object.entries(prev)) {
                if (relPath.startsWith(`${k}/`)) {
                  changed = true;
                } else {
                  next[k] = v;
                }
              }
              return changed ? next : prev;
            });
          }
          if (inlineEdit.parentDir) {
            expandAncestorDirs(inlineEdit.parentDir);
          }
          await refreshTree();
          pendingFocusNewDocRef.current = relPath;
          setActiveDocPath(relPath);
          setFocusedTreePath(relPath);
          patchViewState('knowledge', { viewMode: 'edit', editSourceMode: false });
          setInlineEdit(null);
        } else if (inlineEdit.mode === 'rename' && inlineEdit.targetEntry) {
          const entry = inlineEdit.targetEntry;
          const isExternalEntry = isExternalVirtualPath(entry.relPath);
          const isSingleFile = isSingleFileRootEntry(entry.relPath);
          let nextName: string;
          if (entry.isDir) {
            nextName = sanitizeEntryName(raw);
          } else if (isExternalEntry) {
            nextName = ensureExternalDocFileName(raw, entry.name);
          } else {
            nextName = ensureDocFileName(raw, isPdfDocPath(entry.relPath));
          }
          if (!nextName) {
            cancelInlineEdit();
            return;
          }
          const newRelPath = joinDocRelPath(inlineEdit.parentDir, nextName);
          if (newRelPath === entry.relPath) {
            setInlineEdit(null);
            return;
          }
          const conflict = entriesRef.current.some(
            (e) =>
              e.relPath !== entry.relPath &&
              e.relPath.toLowerCase() === newRelPath.toLowerCase(),
          );
          if (conflict) {
            inlineSubmittingRef.current = false;
            setInlineEdit((prev) =>
              prev ? { ...prev, errorMsg: t.kbInlineExistsErr(nextName) } : null,
            );
            if (!fromBlur) {
              requestAnimationFrame(() => inlineInputRef.current?.focus());
            }
            return;
          }
          let moveAssets = false;
          if (isExternalEntry && !entry.isDir && entry.hasAssets) {
            const choice = await askMoveAssetsIfNeeded(entry.name);
            if (choice === 'cancel') {
              setInlineEdit(null);
              return;
            }
            moveAssets = choice === 'move';
          }
          const curActive = activePathRef.current;
          const isActiveInside =
            curActive === entry.relPath ||
            (entry.isDir && Boolean(curActive?.startsWith(`${entry.relPath}/`)));
          if (isActiveInside) {
            await flushSave();
          }
          const renamed = await storageApi.renameDocEntry(entry.relPath, newRelPath, {
            moveAssets,
          });
          if (!isExternalEntry && Object.keys(docOrderRef.current).length > 0) {
            setDocOrder(
              remapDocOrderOnRename(docOrderRef.current, entry.relPath, renamed, entry.isDir),
            );
          }
          if (isExternalEntry && entry.isDir) {
            updateSessionEmptyDirs((prev) => {
              const next: Record<string, DocEntry> = {};
              let changed = false;
              for (const [k, v] of Object.entries(prev)) {
                if (k === entry.relPath) {
                  next[renamed] = { ...v, relPath: renamed, name: nextName };
                  changed = true;
                } else if (k.startsWith(`${entry.relPath}/`)) {
                  const mapped = `${renamed}/${k.slice(entry.relPath.length + 1)}`;
                  next[mapped] = { ...v, relPath: mapped };
                  changed = true;
                } else {
                  next[k] = v;
                }
              }
              return changed ? next : prev;
            });
          }
          if (moveAssets) {
            clearWorkspaceImageFailedKeys();
          }
          syncPinnedDocsOnRename(entry.relPath, renamed, entry.isDir);
          if (isSingleFile) {
            const roots = await refreshDocRoots();
            await refreshTree(roots);
          } else {
            await refreshTree();
          }
          setFocusedTreePath(renamed);
          if (curActive === entry.relPath) {
            setActiveDocPath(renamed);
          } else if (entry.isDir && curActive?.startsWith(`${entry.relPath}/`)) {
            setActiveDocPath(`${renamed}/${curActive.slice(entry.relPath.length + 1)}`);
          }
          setInlineEdit(null);
          if (!fromBlur) {
            requestAnimationFrame(() => treeScrollRef.current?.focus({ preventScroll: true }));
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (fromBlur) {
          setInlineEdit(null);
          pushToast(msg, 'err');
        } else {
          setInlineEdit((prev) => (prev ? { ...prev, errorMsg: msg } : null));
          requestAnimationFrame(() => inlineInputRef.current?.focus());
        }
      } finally {
        inlineSubmittingRef.current = false;
      }
    },
    [
      askMoveAssetsIfNeeded,
      cancelInlineEdit,
      expandAncestorDirs,
      flushSave,
      inlineEdit,
      isSingleFileRootEntry,
      lang,
      patchViewState,
      pushToast,
      refreshDocRoots,
      refreshTree,
      setActiveDocPath,
      setDocOrder,
      syncPinnedDocsOnRename,
      t,
      updateSessionEmptyDirs,
    ],
  );

  // 原位行内输入框激活时自动聚焦、选中名称主体并滚动至目录树可见区域
  const inlineEditKey = inlineEdit
    ? `${inlineEdit.mode}:${inlineEdit.parentDir}:${inlineEdit.targetEntry?.relPath ?? ''}`
    : '';
  useEffect(() => {
    if (!inlineEditKey) return;
    const raf = requestAnimationFrame(() => {
      const input = inlineInputRef.current;
      if (!input) return;
      input.focus();
      input.select();
      input.scrollIntoView({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(raf);
  }, [inlineEditKey]);

  /** 在同级目录下创建指定文档的完整副本（自动防重名递增编号；外部根仅复制单篇文档本身，单文件根禁用） */
  const handleDuplicateDoc = useCallback(
    async (entry: DocEntry) => {
      if (entry.isDir || isPdfDocPath(entry.relPath)) return;
      if (isSingleFileRootEntry(entry.relPath)) {
        pushToast(t.kbRootSingleFileOnly, 'info');
        return;
      }
      try {
        let sourceContent: string;
        if (activePathRef.current === entry.relPath) {
          await flushSave();
          sourceContent = contentRef.current;
        } else {
          const loaded = await storageApi.readDocFile(entry.relPath);
          sourceContent = loaded.content;
        }
        const nextRelPath = resolveDuplicateDocRelPath(
          entriesRef.current.map((e) => e.relPath),
          entry.relPath,
          lang,
        );
        await storageApi.writeDocFile(nextRelPath, sourceContent);
        const parentDir = getParentRelPath(nextRelPath);
        if (parentDir) {
          expandAncestorDirs(parentDir);
        }
        await refreshTree();
        setActiveDocPath(nextRelPath);
        setFocusedTreePath(nextRelPath);
        pushToast(t.kbDuplicated(stripMdExtension(getBaseName(nextRelPath))), 'ok');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [
      expandAncestorDirs,
      flushSave,
      isSingleFileRootEntry,
      lang,
      pushToast,
      refreshTree,
      setActiveDocPath,
      t,
    ],
  );

  /** 复制指定文档相对于当前激活文档的标准 Markdown 引用链接至剪贴板（禁止跨根生成相对链接） */
  const handleCopyDocRefLink = useCallback(
    (entry: DocEntry) => {
      if (entry.isDir) return;
      const curActive = activePathRef.current;
      if (curActive && !isSameDocRoot(curActive, entry.relPath)) {
        pushToast(t.kbRootCrossLinkDenied, 'info');
        return;
      }
      const targetRootId = getDocRootId(entry.relPath);
      let baseDocPath = curActive ?? '';
      if (!curActive && targetRootId) {
        baseDocPath = makeExternalRootVirtualPath(targetRootId);
      }
      const mdLink = buildDocMarkdownLink(baseDocPath, entry.relPath);
      if (!mdLink) {
        pushToast(t.kbRootCrossLinkDenied, 'info');
        return;
      }
      void navigator.clipboard?.writeText(mdLink).then(() => {
        pushToast(t.kbCopiedRefLink, 'ok');
      });
    },
    [pushToast, t.kbCopiedRefLink, t.kbRootCrossLinkDenied],
  );

  /** 在左侧目录树中展开全部祖先目录、滚动居中并短暂高亮当前激活文档 */
  const handleLocateActiveDoc = useCallback(() => {
    const curPath = activePathRef.current;
    if (!curPath) return;
    if (useWorkbenchStore.getState().viewState.knowledge.treeQuery.trim()) {
      setSearchQuery('');
    }
    const parent = getParentRelPath(curPath);
    expandAncestorDirs(parent);
    setFocusedTreePath(curPath);
    setLocatedFlashPath(curPath);
    if (locatedFlashTimerRef.current) clearTimeout(locatedFlashTimerRef.current);
    locatedFlashTimerRef.current = setTimeout(() => {
      locatedFlashTimerRef.current = null;
      setLocatedFlashPath(null);
    }, 1150);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const row = treeScrollRef.current?.querySelector<HTMLElement>(
          `[data-doc-row-path="${CSS.escape(curPath)}"]`,
        );
        row?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }, [expandAncestorDirs, setSearchQuery]);

  /** 一键折叠左侧目录树中全部已展开的文件夹 */
  const handleCollapseAllFolders = useCallback(() => {
    setExpandedDirs({});
  }, []);

  /** 点击侧栏全文检索命中项时自动打开目标文档并静默高亮滚动至首处命中词（重复点击同篇也可重新定位） */
  const handleOpenFullTextHit = useCallback(
    async (hit: DocSearchHit) => {
      const q = searchQuery.trim();
      if (!q) {
        await selectDoc(hit.relPath);
        return;
      }
      if (hit.relPath === activePathRef.current) {
        if (findState.open) {
          setFindState((prev) => ({ ...prev, query: q, activeIndex: 0 }));
          setFindFocusSeq((n) => n + 1);
        } else if (silentFindQueryRef.current === q) {
          setSilentFindQuery(null);
          requestAnimationFrame(() => setSilentFindQuery(q));
        } else {
          setSilentFindQuery(q);
        }
        return;
      }
      const parent = getParentRelPath(hit.relPath);
      if (parent) {
        expandAncestorDirs(parent);
      }
      pendingFullTextQueryRef.current = { docPath: hit.relPath, query: q };
      await flushSave();
      setActiveDocPath(hit.relPath);
    },
    [expandAncestorDirs, findState.open, flushSave, searchQuery, selectDoc, setActiveDocPath],
  );

  // 卸载时清理定位闪光定时器与对照同步滚动动画帧
  useEffect(() => {
    return () => {
      if (locatedFlashTimerRef.current) {
        clearTimeout(locatedFlashTimerRef.current);
      }
      if (secondaryScrollRafRef.current !== null) {
        cancelAnimationFrame(secondaryScrollRafRef.current);
        secondaryScrollRafRef.current = null;
      }
    };
  }, []);

  // 左侧搜索框防抖 180ms 联动后端 Rust 增量全文索引（并发覆盖工作区与全部可用外部挂载根），同框展示正文命中摘要
  useEffect(() => {
    const q = searchQuery.trim();
    const seq = contentSearchSeqRef.current + 1;
    contentSearchSeqRef.current = seq;
    if (!q) {
      setContentSearchHits([]);
      setContentSearching(false);
      return;
    }
    setContentSearching(true);
    const timer = setTimeout(() => {
      const canUseRoots = isTauriRuntime() || isWebsiteDemoMode();
      const availableRoots = canUseRoots ? docRootsRef.current.filter((r) => r.available) : [];
      const tasks: Array<Promise<DocSearchHit[]>> = [
        storageApi.searchDocs(q).catch(() => []),
        ...availableRoots.map((root) => storageApi.searchDocs(q, root.id).catch(() => [])),
      ];
      void Promise.all(tasks)
        .then((groups) => {
          if (contentSearchSeqRef.current !== seq) return;
          const seen = new Set<string>();
          const merged: DocSearchHit[] = [];
          for (const list of groups) {
            for (const item of list) {
              if (seen.has(item.relPath)) continue;
              seen.add(item.relPath);
              merged.push(item);
            }
          }
          merged.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.updatedAt - a.updatedAt);
          setContentSearchHits(merged);
          setContentSearching(false);
        })
        .catch(() => {
          if (contentSearchSeqRef.current !== seq) return;
          setContentSearchHits([]);
          setContentSearching(false);
        });
    }, 180);
    return () => clearTimeout(timer);
  }, [dataDir, docRootsSig, entries.length, searchQuery, storageMode]);

  // 跨文档点击全文检索结果后，待目标文档正文加载完毕立即激活文内查找高亮定位（若查找条已打开则直接同步更新查询词）
  useEffect(() => {
    const pending = pendingFullTextQueryRef.current;
    if (!pending || contentDocKey !== activeDocScopeKey || activeDocPath !== pending.docPath) {
      return;
    }
    pendingFullTextQueryRef.current = null;
    const timer = setTimeout(() => {
      if (findOpenRef.current) {
        setSilentFindQuery(null);
        setFindState((prev) => ({ ...prev, query: pending.query, activeIndex: 0 }));
      } else {
        setSilentFindQuery(pending.query);
      }
    }, 90);
    return () => clearTimeout(timer);
  }, [activeDocPath, activeDocScopeKey, contentDocKey]);

  /** 提交顶栏文档标题原位重命名（回车触发时可选归还编辑器键盘焦点） */
  const commitInlineTitleRename = async (refocusEditor = false) => {
    const restoreEditorFocus = () => {
      if (!refocusEditor) return;
      requestAnimationFrame(() => {
        if (hasVisualEditor) {
          editorControlRef.current?.focus();
        } else if (isSourceEdit || isPreviewSource) {
          activeCmRef.current?.focus();
        }
      });
    };
    if (!activeDocPath) return;
    const activeIsPdf = isPdfDocPath(activeDocPath);
    const curName = stripDocExtension(getBaseName(activeDocPath));
    const trimmed = titleDraft.trim();
    if (!trimmed || trimmed === curName) {
      setTitleDraft(curName);
      restoreEditorFocus();
      return;
    }
    const parent = getParentRelPath(activeDocPath);
    const isExternalActive = isExternalVirtualPath(activeDocPath);
    const isSingleFileActive = isSingleFileRootEntry(activeDocPath);
    const activeEntry = entriesRef.current.find((e) => e.relPath === activeDocPath);
    const nextFileName = isExternalActive
      ? ensureExternalDocFileName(trimmed, getBaseName(activeDocPath))
      : ensureDocFileName(trimmed, activeIsPdf);
    const nextRelPath = joinDocRelPath(parent, nextFileName);
    if (nextRelPath === activeDocPath) {
      restoreEditorFocus();
      return;
    }
    try {
      let moveAssets = false;
      if (isExternalActive && activeEntry?.hasAssets) {
        const choice = await askMoveAssetsIfNeeded(activeEntry.name);
        if (choice === 'cancel') {
          setTitleDraft(curName);
          restoreEditorFocus();
          return;
        }
        moveAssets = choice === 'move';
      }
      await flushSave();
      const renamed = await storageApi.renameDocEntry(activeDocPath, nextRelPath, { moveAssets });
      if (!isExternalActive && Object.keys(docOrderRef.current).length > 0) {
        setDocOrder(remapDocOrderOnRename(docOrderRef.current, activeDocPath, renamed, false));
      }
      if (moveAssets) {
        clearWorkspaceImageFailedKeys();
      }
      syncPinnedDocsOnRename(activeDocPath, renamed, false);
      if (isSingleFileActive) {
        const roots = await refreshDocRoots();
        await refreshTree(roots);
      } else {
        await refreshTree();
      }
      setActiveDocPath(renamed);
      restoreEditorFocus();
    } catch (err) {
      setTitleDraft(curName);
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  const ensureManualSortMode = useCallback(() => {
    if (sortByRef.current !== 'manual') {
      void updateConfig({ docsSortBy: 'manual' });
      pushToast(t.kbSwitchedToManualSort, 'info');
    }
  }, [pushToast, t.kbSwitchedToManualSort, updateConfig]);

  const handleReorderEntry = useCallback(
    (
      parentDir: string,
      movedRelPath: string,
      targetRelPath: string,
      position: 'before' | 'after',
    ) => {
      if (
        isExternalVirtualPath(parentDir) ||
        isExternalVirtualPath(movedRelPath) ||
        isExternalVirtualPath(targetRelPath)
      ) {
        return;
      }
      const nextOrder = reorderDocSiblings(
        entriesRef.current,
        docOrderRef.current,
        parentDir,
        movedRelPath,
        targetRelPath,
        position,
      );
      setDocOrder(nextOrder);
      ensureManualSortMode();
    },
    [ensureManualSortMode, setDocOrder],
  );

  const handleMoveEntry = useCallback(
    async (
      srcRelPath: string,
      targetDirRelPath: string,
      insertHint?: { targetRelPath: string; position: 'before' | 'after' },
      options?: { moveAssetsOverride?: boolean },
    ): Promise<boolean> => {
      const entry = entriesRef.current.find((e) => e.relPath === srcRelPath);
      if (!entry) return false;
      if (isSingleFileRootEntry(srcRelPath) || isSingleFileRootEntry(targetDirRelPath)) {
        pushToast(t.kbRootSingleFileOnly, 'info');
        return false;
      }
      if (!isSameDocRoot(srcRelPath, targetDirRelPath)) {
        pushToast(t.kbRootCrossMoveDenied, 'info');
        return false;
      }
      const isExternalEntry = isExternalVirtualPath(srcRelPath);
      const curParent = getParentRelPath(srcRelPath);
      if (curParent === targetDirRelPath) {
        if (insertHint && !isExternalEntry) {
          handleReorderEntry(targetDirRelPath, srcRelPath, insertHint.targetRelPath, insertHint.position);
        }
        return false;
      }
      if (
        entry.isDir &&
        (targetDirRelPath === srcRelPath || targetDirRelPath.startsWith(`${srcRelPath}/`))
      ) {
        return false;
      }
      const newRelPath = joinDocRelPath(targetDirRelPath, entry.name);
      try {
        let moveAssets = false;
        if (isExternalEntry && !entry.isDir && entry.hasAssets) {
          if (typeof options?.moveAssetsOverride === 'boolean') {
            moveAssets = options.moveAssetsOverride;
          } else {
            const choice = await askMoveAssetsIfNeeded(entry.name);
            if (choice === 'cancel') return false;
            moveAssets = choice === 'move';
          }
        }
        const isActiveInside =
          activePathRef.current === srcRelPath ||
          (entry.isDir && !!activePathRef.current?.startsWith(`${srcRelPath}/`));
        if (isActiveInside) await flushSave();
        const moved = await storageApi.renameDocEntry(srcRelPath, newRelPath, { moveAssets });
        if (moveAssets) {
          clearWorkspaceImageFailedKeys();
        }
        if (isExternalEntry) {
          updateSessionEmptyDirs((prev) => {
            const next: Record<string, DocEntry> = {};
            let changed = false;
            for (const [k, v] of Object.entries(prev)) {
              if (moved.startsWith(`${k}/`)) {
                changed = true;
              } else if (entry.isDir && k === srcRelPath) {
                next[moved] = { ...v, relPath: moved };
                changed = true;
              } else if (entry.isDir && k.startsWith(`${srcRelPath}/`)) {
                const mapped = `${moved}/${k.slice(srcRelPath.length + 1)}`;
                next[mapped] = { ...v, relPath: mapped };
                changed = true;
              } else {
                next[k] = v;
              }
            }
            return changed ? next : prev;
          });
        }
        syncPinnedDocsOnRename(srcRelPath, moved, entry.isDir);
        if (targetDirRelPath) {
          expandAncestorDirs(targetDirRelPath);
        }
        const refreshed = await refreshTree();

        if (!isExternalEntry) {
          const hasOrder = Object.keys(docOrderRef.current).length > 0;
          if (insertHint) {
            const remapped = remapDocOrderOnRename(docOrderRef.current, srcRelPath, moved, entry.isDir);
            const reordered = reorderDocSiblings(
              refreshed,
              remapped,
              targetDirRelPath,
              moved,
              insertHint.targetRelPath,
              insertHint.position,
            );
            setDocOrder(reordered);
            ensureManualSortMode();
          } else if (hasOrder) {
            setDocOrder(remapDocOrderOnRename(docOrderRef.current, srcRelPath, moved, entry.isDir));
          }
        }

        if (activePathRef.current === srcRelPath) {
          setActiveDocPath(moved);
        } else if (entry.isDir && activePathRef.current?.startsWith(`${srcRelPath}/`)) {
          setActiveDocPath(`${moved}/${activePathRef.current.slice(srcRelPath.length + 1)}`);
        }
        return true;
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
        return false;
      }
    },
    [
      askMoveAssetsIfNeeded,
      ensureManualSortMode,
      expandAncestorDirs,
      flushSave,
      handleReorderEntry,
      isSingleFileRootEntry,
      pushToast,
      refreshTree,
      setActiveDocPath,
      setDocOrder,
      syncPinnedDocsOnRename,
      t.kbRootCrossMoveDenied,
      t.kbRootSingleFileOnly,
      updateSessionEmptyDirs,
    ],
  );

  // 目录树条目刷新时自动裁剪已失效的多选路径，并校验批量移动目标目录合法性
  useEffect(() => {
    const validSet = new Set(entries.map((e) => e.relPath));
    setSelectedTreePaths((prev) => {
      if (prev.length === 0) return prev;
      const kept = prev.filter((p) => validSet.has(p));
      return kept.length === prev.length ? prev : kept;
    });
  }, [entries]);

  // 切换左侧目录搜索词时清空多选态，避免对搜索过滤隐藏掉的旧选中项误操作
  useEffect(() => {
    setSelectedTreePaths([]);
  }, [searchQuery]);

  // 当已选条目或目录变化时，自动将批量移动目标目录同步到同根默认根目录并重置非法子树目标
  useEffect(() => {
    if (selectedTreePaths.length === 0) return;
    const firstRootId = getDocRootId(selectedTreePaths[0]);
    const defaultRootDir = firstRootId ? makeExternalRootVirtualPath(firstRootId) : '';
    const sameRoot = selectedTreePaths.every((p) => getDocRootId(p) === firstRootId);
    if (!sameRoot) {
      if (batchMoveTargetDir !== '') setBatchMoveTargetDir('');
      return;
    }
    if (!batchMoveTargetDir || getDocRootId(batchMoveTargetDir) !== firstRootId) {
      if (batchMoveTargetDir !== defaultRootDir) {
        setBatchMoveTargetDir(defaultRootDir);
      }
      return;
    }
    if (batchMoveTargetDir === defaultRootDir) return;
    const targetExists = entries.some((e) => e.isDir && e.relPath === batchMoveTargetDir);
    const targetInsideSelected = selectedTreePaths.some(
      (p) => batchMoveTargetDir === p || batchMoveTargetDir.startsWith(`${p}/`),
    );
    if (!targetExists || targetInsideSelected) {
      setBatchMoveTargetDir(defaultRootDir);
    }
  }, [batchMoveTargetDir, entries, selectedTreePaths]);

  /** 批量移动多选的文档或文件夹至指定目标目录（禁止跨根，外部含 `.assets` 批次仅弹窗确认一次） */
  const handleBatchMoveSelected = useCallback(async () => {
    if (batchBusy || selectedTreePaths.length === 0) return;
    const firstRootId = getDocRootId(selectedTreePaths[0]);
    if (!selectedTreePaths.every((p) => getDocRootId(p) === firstRootId)) {
      pushToast(t.kbRootCrossMoveDenied, 'info');
      return;
    }
    if (selectedTreePaths.some((p) => isSingleFileRootEntry(p))) {
      pushToast(t.kbRootSingleFileOnly, 'info');
      return;
    }
    if (!isSameDocRoot(selectedTreePaths[0], batchMoveTargetDir)) {
      pushToast(t.kbRootCrossMoveDenied, 'info');
      return;
    }
    const entryMap = new Map(entriesRef.current.map((e) => [e.relPath, e]));
    // 若同时选中父文件夹及其子项，仅移动顶层祖先防止二次找不到路径
    const sorted = [...selectedTreePaths].sort((a, b) => a.length - b.length);
    const topPaths = sorted.filter(
      (p) => !sorted.some((other) => other !== p && p.startsWith(`${other}/`)),
    );

    let batchMoveAssetsOverride: boolean | undefined;
    if (firstRootId) {
      const assetsDocs = topPaths
        .map((p) => entryMap.get(p))
        .filter((e): e is DocEntry => Boolean(e && !e.isDir && e.hasAssets));
      if (assetsDocs.length > 0) {
        let promptLabel = assetsDocs[0].name;
        if (assetsDocs.length > 1) {
          if (zh) {
            promptLabel = `${assetsDocs[0].name} 等 ${assetsDocs.length} 篇文档`;
          } else {
            promptLabel = `${assetsDocs[0].name} and ${assetsDocs.length - 1} other doc(s)`;
          }
        }
        const choice = await askMoveAssetsIfNeeded(promptLabel);
        if (choice === 'cancel') return;
        batchMoveAssetsOverride = choice === 'move';
      }
    }

    setBatchBusy(true);
    let movedCount = 0;
    try {
      for (const relPath of topPaths) {
        const entry = entryMap.get(relPath);
        if (!entry) continue;
        if (getParentRelPath(relPath) === batchMoveTargetDir) continue;
        if (
          entry.isDir &&
          (batchMoveTargetDir === relPath || batchMoveTargetDir.startsWith(`${relPath}/`))
        ) {
          continue;
        }
        const ok = await handleMoveEntry(relPath, batchMoveTargetDir, undefined, {
          moveAssetsOverride: batchMoveAssetsOverride,
        });
        if (ok) movedCount += 1;
      }
      setSelectedTreePaths([]);
      if (movedCount > 0) {
        pushToast(
          zh ? `已批量移动 ${movedCount} 项至目标目录` : `Moved ${movedCount} item(s)`,
          'ok',
        );
      }
    } finally {
      setBatchBusy(false);
    }
  }, [
    askMoveAssetsIfNeeded,
    batchBusy,
    batchMoveTargetDir,
    handleMoveEntry,
    isSingleFileRootEntry,
    pushToast,
    selectedTreePaths,
    t.kbRootCrossMoveDenied,
    t.kbRootSingleFileOnly,
    zh,
  ]);

  /** 批量删除已确认的多选目录树条目（统一移至系统回收站），并清理关联标签与激活状态 */
  const confirmBatchDelete = useCallback(async () => {
    if (!batchDeletePaths || batchDeletePaths.length === 0) return;
    const targets = [...batchDeletePaths];
    setBatchDeletePaths(null);
    setBatchBusy(true);
    try {
      const entryMap = new Map(entriesRef.current.map((e) => [e.relPath, e]));
      const sorted = targets.sort((a, b) => a.length - b.length);
      const topPaths = sorted.filter(
        (p) => !sorted.some((other) => other !== p && p.startsWith(`${other}/`)),
      );
      let deletedActive = false;
      let deletedSingleFileRoot = false;
      let deletedCount = 0;
      try {
        for (const relPath of topPaths) {
          const entry = entryMap.get(relPath);
          if (!entry) continue;
          const isExt = isExternalVirtualPath(relPath);
          if (isSingleFileRootEntry(relPath)) {
            deletedSingleFileRoot = true;
          }
          const hitsActive =
            activePathRef.current === relPath ||
            (entry.isDir && Boolean(activePathRef.current?.startsWith(`${relPath}/`)));
          if (hitsActive) {
            deletedActive = true;
            if (saveTimerRef.current) {
              clearTimeout(saveTimerRef.current);
              saveTimerRef.current = null;
            }
            docDirtyRef.current = false;
            editorControlRef.current?.discardPending();
          }
          await storageApi.deleteDocEntry(relPath);
          deletedCount += 1;
          if (!isExt && Object.keys(docOrderRef.current).length > 0) {
            setDocOrder(pruneDocOrderOnDelete(docOrderRef.current, relPath, entry.isDir));
          }
          if (isExt && entry.isDir) {
            updateSessionEmptyDirs((prev) => {
              const next: Record<string, DocEntry> = {};
              let changed = false;
              for (const [k, v] of Object.entries(prev)) {
                if (k === relPath || k.startsWith(`${relPath}/`)) {
                  changed = true;
                } else {
                  next[k] = v;
                }
              }
              return changed ? next : prev;
            });
          }
          syncPinnedDocsOnDelete(relPath, entry.isDir);
        }
        setSelectedTreePaths([]);
        const list = deletedSingleFileRoot
          ? await refreshTree(await refreshDocRoots())
          : await refreshTree();
        if (deletedActive) {
          const remainingTab = useWorkbenchStore.getState().viewState.knowledge.openTabs[0] ?? null;
          setActiveDocPath(remainingTab ?? pickFallbackFirstDoc(list));
        }
        if (deletedCount > 0) {
          pushToast(t.kbBatchMovedToTrash(deletedCount), 'ok');
        }
      } catch (err) {
        if (deletedCount > 0) {
          setSelectedTreePaths([]);
          const list = deletedSingleFileRoot
            ? await refreshTree(await refreshDocRoots())
            : await refreshTree();
          if (deletedActive) {
            const remainingTab = useWorkbenchStore.getState().viewState.knowledge.openTabs[0] ?? null;
            setActiveDocPath(remainingTab ?? pickFallbackFirstDoc(list));
          }
        }
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    } finally {
      setBatchBusy(false);
    }
  }, [
    batchDeletePaths,
    isSingleFileRootEntry,
    pickFallbackFirstDoc,
    pushToast,
    refreshDocRoots,
    refreshTree,
    setActiveDocPath,
    setDocOrder,
    syncPinnedDocsOnDelete,
    t,
    updateSessionEmptyDirs,
  ]);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      const isExt = isExternalVirtualPath(target.relPath);
      const isSingleFile = isSingleFileRootEntry(target.relPath);
      const deletesActive =
        activeDocPath === target.relPath ||
        (target.isDir && !!activeDocPath?.startsWith(`${target.relPath}/`));
      if (deletesActive) {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        docDirtyRef.current = false;
        editorControlRef.current?.discardPending();
      }
      await storageApi.deleteDocEntry(target.relPath);
      if (!isExt && Object.keys(docOrderRef.current).length > 0) {
        setDocOrder(pruneDocOrderOnDelete(docOrderRef.current, target.relPath, target.isDir));
      }
      if (isExt && target.isDir) {
        updateSessionEmptyDirs((prev) => {
          const next: Record<string, DocEntry> = {};
          let changed = false;
          for (const [k, v] of Object.entries(prev)) {
            if (k === target.relPath || k.startsWith(`${target.relPath}/`)) {
              changed = true;
            } else {
              next[k] = v;
            }
          }
          return changed ? next : prev;
        });
      }
      syncPinnedDocsOnDelete(target.relPath, target.isDir);
      const list = isSingleFile
        ? await refreshTree(await refreshDocRoots())
        : await refreshTree();
      if (
        activeDocPath === target.relPath ||
        (target.isDir && activeDocPath?.startsWith(`${target.relPath}/`))
      ) {
        const remainingTab = useWorkbenchStore.getState().viewState.knowledge.openTabs[0] ?? null;
        setActiveDocPath(remainingTab ?? pickFallbackFirstDoc(list));
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  const handleImportFolder = async (targetDir: string) => {
    if (!isTauriRuntime()) {
      pushToast(t.kbEmptyDesc, 'info');
      return;
    }
    if (isSingleFileRootEntry(targetDir)) {
      pushToast(t.kbRootSingleFileOnly, 'info');
      return;
    }
    try {
      const res = await storageApi.importMdFolder(targetDir);
      if (!res) return;
      if (res.importedDocs.length === 0) {
        pushToast(t.kbImportFolderEmpty, 'info');
        return;
      }

      // Expand target parent & imported root folder so newly imported files are immediately visible
      if (res.rootFolderRelPath) {
        expandAncestorDirs(res.rootFolderRelPath);
      }

      await flushSave();
      await refreshTree();
      const first = res.importedDocs[0];
      setActiveDocPath(first.relPath);
      pushToast(
        t.kbImportedFolderCount(getBaseName(res.rootFolderRelPath), res.importedDocs.length),
        'ok',
      );

      // Scan imported Markdown files (up to first 20) for external local asset references
      try {
        const seen = new Set<string>();
        const allRefs: ExternalDocAssetRef[] = [];
        for (const doc of res.importedDocs.slice(0, 20)) {
          if (isPdfDocPath(doc.relPath)) continue;
          const loaded = await storageApi.readDocFile(doc.relPath);
          for (const ref of extractExternalMarkdownAssets(loaded.content)) {
            if (!seen.has(ref.rawPath)) {
              seen.add(ref.rawPath);
              allRefs.push(ref);
            }
          }
        }
        if (allRefs.length > 0) {
          setAssetNotice({
            assets: allRefs,
            revealPath: isExternalVirtualPath(first.relPath) ? first.relPath : undefined,
          });
        }
      } catch {
        // ignore asset scan error
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  const handleImportMd = async (targetDir: string) => {
    if (!isTauriRuntime()) {
      pushToast(t.kbEmptyDesc, 'info');
      return;
    }
    if (isSingleFileRootEntry(targetDir)) {
      pushToast(t.kbRootSingleFileOnly, 'info');
      return;
    }
    try {
      const imported = await storageApi.importMdFiles(targetDir);
      if (imported.length > 0) {
        expandAncestorDirs(targetDir);
        await flushSave();
        await refreshTree();
        const first = imported[0];
        setActiveDocPath(first.relPath);
        pushToast(t.kbImportedCount(imported.length), 'ok');

        // Inspect imported Markdown for external local asset references
        if (!isPdfDocPath(first.relPath)) {
          try {
            const loaded = await storageApi.readDocFile(first.relPath);
            const refs = extractExternalMarkdownAssets(loaded.content);
            if (refs.length > 0) {
              setAssetNotice({
                assets: refs,
                revealPath: isExternalVirtualPath(first.relPath) ? first.relPath : undefined,
              });
            }
          } catch {
            // ignore
          }
        }
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  const inspectPastedMarkdownForAssets = useCallback((pastedText: string) => {
    const refs = extractExternalMarkdownAssets(pastedText);
    if (refs.length > 0) {
      const cur = activePathRef.current;
      setAssetNotice({
        assets: refs,
        revealPath: cur && isExternalVirtualPath(cur) ? cur : undefined,
      });
    }
  }, []);

  const scanImportedDocsForAssets = useCallback(async (docs: DocEntry[]) => {
    try {
      const seen = new Set<string>();
      const allRefs: ExternalDocAssetRef[] = [];
      for (const doc of docs.slice(0, 20)) {
        if (isPdfDocPath(doc.relPath)) continue;
        const loaded = await storageApi.readDocFile(doc.relPath);
        for (const ref of extractExternalMarkdownAssets(loaded.content)) {
          if (!seen.has(ref.rawPath)) {
            seen.add(ref.rawPath);
            allRefs.push(ref);
          }
        }
      }
      if (allRefs.length > 0) {
        const firstPath = docs[0]?.relPath;
        setAssetNotice({
          assets: allRefs,
          revealPath: firstPath && isExternalVirtualPath(firstPath) ? firstPath : undefined,
        });
      }
    } catch {
      // ignore asset scan error
    }
  }, []);

  const handleDropExternalPaths = useCallback(
    async (paths: string[], targetDir: string) => {
      if (!isTauriRuntime() || paths.length === 0) return;
      if (isSingleFileRootEntry(targetDir)) {
        pushToast(t.kbRootSingleFileOnly, 'info');
        return;
      }
      const rid = getDocRootId(targetDir);
      if (rid) {
        const root = docRootsRef.current.find((r) => r.id === rid);
        if (!root || !root.available) {
          pushToast(t.kbRootUnavailable, 'err');
          return;
        }
      }
      try {
        const res = await storageApi.importDocPaths(paths, targetDir);
        if (res.importedDocs.length === 0) {
          pushToast(t.kbDropExternalEmpty, 'info');
          return;
        }
        expandAncestorDirs(targetDir);
        for (const folderRel of res.importedFolders) {
          expandAncestorDirs(folderRel);
        }
        await flushSave();
        await refreshTree();
        const first = res.importedDocs[0];
        setActiveDocPath(first.relPath);
        if (res.importedFolders.length === 1 && paths.length === 1) {
          pushToast(
            t.kbImportedFolderCount(getBaseName(res.importedFolders[0]), res.importedDocs.length),
            'ok',
          );
        } else {
          pushToast(t.kbImportedCount(res.importedDocs.length), 'ok');
        }
        void scanImportedDocsForAssets(res.importedDocs);
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [
      expandAncestorDirs,
      flushSave,
      isSingleFileRootEntry,
      pushToast,
      refreshTree,
      scanImportedDocsForAssets,
      setActiveDocPath,
      t,
    ],
  );

  /** 按光标坐标解析左侧目录栏原生拖放的分区归属与执行意图（外部挂载 或 指定目录导入） */
  const resolveSidebarDropIntent = useCallback(
    (clientPos?: NativeDropPoint): ExternalDropIntent | null => {
      if (!clientPos || !treeScrollRef.current) return null;
      const el = document.elementFromPoint(clientPos.x, clientPos.y) as HTMLElement | null;
      if (!el || !treeScrollRef.current.contains(el)) return null;
      const sectionEl = el.closest('[data-kb-drop-section]') as HTMLElement | null;
      const rawSection = sectionEl?.dataset.kbDropSection;
      let section: ExternalDropSection | null = null;
      if (rawSection === 'workspace' || rawSection === 'external') {
        section = rawSection;
      }
      if (!section) return null;
      const row = el.closest('[data-doc-row-path]') as HTMLElement | null;
      const validRow = row && treeScrollRef.current.contains(row) ? row : null;
      return resolveExternalDropIntent({
        section,
        rowPath: validRow?.dataset.docRowPath ?? null,
        rowIsDir: validRow?.dataset.docRowDir === '1',
        roots: docRootsRef.current,
      });
    },
    [],
  );

  const handleDropExternalPathsRef = useRef(handleDropExternalPaths);
  handleDropExternalPathsRef.current = handleDropExternalPaths;
  const handleMountDroppedExternalPathsRef = useRef(handleMountDroppedExternalPaths);
  handleMountDroppedExternalPathsRef.current = handleMountDroppedExternalPaths;

  // 注册左侧目录栏原生文件拖放区（严禁作为全局兜底，防止拖到编辑画布时静默复制到工作区）
  useEffect(() => {
    if (focusMode || !isTauriRuntime()) return;
    return registerNativeDropZone({
      getElement: () => treeAsideRef.current,
      priority: 3,
      allowFallback: false,
      onHoverChange: (hovering, clientPos) => {
        if (!hovering) {
          setExternalDropIntent(null);
          return;
        }
        setExternalDropIntent(resolveSidebarDropIntent(clientPos));
      },
      onDropPaths: (paths, clientPos) => {
        const intent = resolveSidebarDropIntent(clientPos);
        setExternalDropIntent(null);
        if (!intent) return;
        if (intent.kind === 'mount') {
          void handleMountDroppedExternalPathsRef.current(paths);
          return;
        }
        void handleDropExternalPathsRef.current(paths, intent.targetDir);
      },
    });
  }, [focusMode, resolveSidebarDropIntent]);

  // 注册右侧主画布原生拖放区：拖入非图片文件或文件夹一律快捷挂载到外部工作区（绝不复制进锚点工作区）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    return registerNativeDropZone({
      getElement: () => mainCanvasRef.current,
      priority: 2,
      allowFallback: false,
      onHoverChange: (hovering) => {
        setCanvasDropHover(hovering);
      },
      onDropPaths: (paths) => {
        setCanvasDropHover(false);
        void handleMountDroppedExternalPathsRef.current(paths);
      },
    });
  }, []);

  // Browser preview fallback for dragging external .md files onto the sidebar
  const handleBrowserExternalDrop = async (e: React.DragEvent<HTMLElement>) => {
    if (isTauriRuntime()) return;
    if (!e.dataTransfer?.files || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    const intent = resolveSidebarDropIntent({ x: e.clientX, y: e.clientY });
    setExternalDropIntent(null);
    if (!intent || intent.kind !== 'import') {
      pushToast(t.kbEmptyDesc, 'info');
      return;
    }
    const targetDir = intent.targetDir;

    const mdFiles = Array.from(e.dataTransfer.files).filter((f) =>
      /\.(md|markdown)$/i.test(f.name),
    );
    if (mdFiles.length === 0) {
      pushToast(t.kbDropExternalEmpty, 'info');
      return;
    }

    const existingPaths = entriesRef.current.map((en) => en.relPath);
    let firstCreated: string | null = null;
    let count = 0;
    for (const file of mdFiles) {
      try {
        const text = await file.text();
        const { relPath } = resolveUniqueDocRelPath(
          existingPaths,
          targetDir,
          stripMdExtension(file.name),
        );
        await storageApi.writeDocFile(relPath, text);
        existingPaths.push(relPath);
        if (!firstCreated) firstCreated = relPath;
        count += 1;
      } catch {
        // skip unreadable file
      }
    }
    if (count > 0) {
      await flushSave();
      if (targetDir) expandAncestorDirs(targetDir);
      await refreshTree();
      if (firstCreated) setActiveDocPath(firstCreated);
      pushToast(t.kbImportedCount(count), 'ok');
    }
  };

  // Pointer-event internal drag-and-drop (works identically on macOS & Windows WebView2)
  const startTreePointerDrag = (e: React.PointerEvent<HTMLDivElement>, entry: DocEntry) => {
    if (e.button !== 0) return;
    if (isSingleFileRootEntry(entry.relPath)) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button')) return;

    const srcRootId = getDocRootId(entry.relPath);
    const srcIsExternal = srcRootId !== null;
    const startX = e.clientX;
    const startY = e.clientY;
    let activated = false;
    let latestIntent: TreeDropIntent | null = null;

    const clearAutoExpand = () => {
      if (autoExpandTimerRef.current) {
        clearTimeout(autoExpandTimerRef.current);
        autoExpandTimerRef.current = null;
      }
      autoExpandTargetRef.current = null;
    };

    const scheduleAutoExpand = (dirPath: string) => {
      if (!dirPath || expandedDirsRef.current[dirPath]) {
        clearAutoExpand();
        return;
      }
      if (autoExpandTargetRef.current === dirPath) return;
      clearAutoExpand();
      autoExpandTargetRef.current = dirPath;
      autoExpandTimerRef.current = setTimeout(() => {
        setExpandedDirs((prev) => ({ ...prev, [dirPath]: true }));
        autoExpandTimerRef.current = null;
      }, 550);
    };

    const computeIntent = (clientX: number, clientY: number): TreeDropIntent | null => {
      const container = treeScrollRef.current;
      if (!container) return null;
      const el = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
      if (!el) return null;

      const rootDropEl = el.closest('[data-doc-root-drop]') as HTMLElement | null;
      if (rootDropEl) {
        const dropDir = rootDropEl.dataset.docRootDrop === '1' ? '' : (rootDropEl.dataset.docRootDrop || '');
        if (getParentRelPath(entry.relPath) !== dropDir) {
          return { kind: 'inside', dirRelPath: dropDir };
        }
        return null;
      }

      const rowEl = el.closest('[data-doc-row-path]') as HTMLElement | null;
      if (rowEl && container.contains(rowEl)) {
        if (rowEl.dataset.docRootUnavailable === '1') return null;
        const targetRelPath = rowEl.dataset.docRowPath || '';
        const targetIsDir = rowEl.dataset.docRowDir === '1';
        if (!targetRelPath || targetRelPath === entry.relPath) return null;
        if (entry.isDir && targetRelPath.startsWith(`${entry.relPath}/`)) return null;

        // 外部根不支持手动排序，仅允许移入目标目录（含外部根本身）或移入目标文件所在目录
        if (srcIsExternal) {
          if (targetIsDir) {
            return { kind: 'inside', dirRelPath: targetRelPath };
          }
          const targetParent = getParentRelPath(targetRelPath);
          if (targetParent !== getParentRelPath(entry.relPath)) {
            if (!entry.isDir || !targetParent.startsWith(`${entry.relPath}/`)) {
              return { kind: 'inside', dirRelPath: targetParent };
            }
          }
          return null;
        }

        const rect = rowEl.getBoundingClientRect();
        const ratio = (clientY - rect.top) / Math.max(1, rect.height);
        const targetParent = getParentRelPath(targetRelPath);

        if (targetIsDir) {
          if (entry.isDir) {
            if (ratio < 0.25 && !isExternalVirtualPath(targetRelPath)) {
              return { kind: 'before', targetRelPath, parentDir: targetParent };
            }
            if (ratio > 0.75 && !isExternalVirtualPath(targetRelPath)) {
              return { kind: 'after', targetRelPath, parentDir: targetParent };
            }
            return { kind: 'inside', dirRelPath: targetRelPath };
          }
          // Dragging a file over a folder always drops inside that folder
          return { kind: 'inside', dirRelPath: targetRelPath };
        }

        // Target is a file row
        if (!entry.isDir) {
          if (!isSameDocRoot(entry.relPath, targetRelPath)) {
            return { kind: 'inside', dirRelPath: targetParent };
          }
          return {
            kind: ratio < 0.5 ? 'before' : 'after',
            targetRelPath,
            parentDir: targetParent,
          };
        }
        // Dragging a folder over a file in another directory moves folder into that file's parent dir
        if (targetParent !== getParentRelPath(entry.relPath)) {
          if (!targetParent.startsWith(`${entry.relPath}/`)) {
            return { kind: 'inside', dirRelPath: targetParent };
          }
        }
        return null;
      }

      if (
        !srcIsExternal &&
        Boolean(el.closest('[data-kb-drop-section="workspace"]')) &&
        getParentRelPath(entry.relPath) !== ''
      ) {
        return { kind: 'inside', dirRelPath: '' };
      }
      return null;
    };

    const cleanup = () => {
      clearAutoExpand();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      setPointerDrag(null);
      setDropIntent(null);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (!activated) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        activated = true;
        justDraggedRef.current = true;
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
      }
      setPointerDrag({
        srcRelPath: entry.relPath,
        srcName: entry.isDir ? entry.name : stripMdExtension(entry.name),
        srcIsDir: entry.isDir,
        curX: ev.clientX,
        curY: ev.clientY,
      });
      const intent = computeIntent(ev.clientX, ev.clientY);
      latestIntent = intent;
      setDropIntent(intent);
      if (intent && intent.kind === 'inside' && intent.dirRelPath) {
        scheduleAutoExpand(intent.dirRelPath);
      } else {
        clearAutoExpand();
      }
    };

    const onPointerCancel = () => {
      const wasActive = activated;
      cleanup();
      if (wasActive) {
        setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        onPointerCancel();
      }
    };

    const onPointerUp = () => {
      const wasActive = activated;
      const finalIntent = latestIntent;
      cleanup();
      if (!wasActive) return;

      setTimeout(() => {
        justDraggedRef.current = false;
      }, 0);

      if (!finalIntent) return;
      if (finalIntent.kind === 'inside') {
        void handleMoveEntry(entry.relPath, finalIntent.dirRelPath);
      } else {
        const srcParent = getParentRelPath(entry.relPath);
        if (srcParent === finalIntent.parentDir) {
          handleReorderEntry(
            finalIntent.parentDir,
            entry.relPath,
            finalIntent.targetRelPath,
            finalIntent.kind,
          );
        } else {
          void handleMoveEntry(entry.relPath, finalIntent.parentDir, {
            targetRelPath: finalIntent.targetRelPath,
            position: finalIntent.kind,
          });
        }
      }
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onKeyDown);
  };

  // Resizable sidebar handle
  const startSidebarResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    let latestWidth = startWidth;
    setResizingSidebar(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';

    const onMove = (ev: PointerEvent) => {
      latestWidth = clampDocsSidebarWidth(startWidth + (ev.clientX - startX), window.innerWidth);
      setSidebarWidth(latestWidth);
    };

    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      setResizingSidebar(false);
      void updateConfig({ docsSidebarWidth: latestWidth });
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  const resetSidebarWidth = () => {
    const next = clampDocsSidebarWidth(DEFAULT_DOCS_SIDEBAR_WIDTH, window.innerWidth);
    setSidebarWidth(next);
    void updateConfig({ docsSidebarWidth: next });
  };

  /** 拖拽锚点工作区与外部工作区之间的水平分隔条调整上下分区高度 */
  const startExtSectionResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const hostHeight = treeScrollRef.current?.getBoundingClientRect().height || 560;
    const maxHeight = Math.max(150, Math.floor(hostHeight * 0.65));
    // 从外部工作区当前实际渲染高度起步，避免跨屏缩放受 maxHeight 限制后拖拽出现初始死区
    const extEl = e.currentTarget.nextElementSibling as HTMLElement | null;
    const measuredHeight = extEl ? Math.round(extEl.getBoundingClientRect().height) : 0;
    let startHeight = externalSectionHeight;
    if (measuredHeight > 0) {
      startHeight = measuredHeight;
    }
    startHeight = Math.min(maxHeight, Math.max(MIN_EXT_SECTION_HEIGHT, startHeight));
    setResizingExtSection(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'row-resize';

    const onMove = (ev: PointerEvent) => {
      const next = Math.min(
        maxHeight,
        Math.max(MIN_EXT_SECTION_HEIGHT, Math.round(startHeight + (startY - ev.clientY))),
      );
      setExternalSectionHeight(next);
    };

    const onEnd = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      setResizingExtSection(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
  };

  /** 双击水平分隔条恢复外部工作区默认高度 */
  const resetExtSectionHeight = () => {
    setExternalSectionHeight(DEFAULT_EXT_SECTION_HEIGHT);
  };

  const handleToggleViewerTask = (taskIndex: number) => {
    if (!activeDocPath) return;
    // 预览左栏处于可视化编辑态时先刷出防抖未落内存的最新改动，避免勾选右栏复选框冲掉刚输入的文字
    const baseMd = hasVisualEditor ? (editorControlRef.current?.flush() ?? content) : content;
    const nextMd = toggleMarkdownTaskItem(baseMd, taskIndex);
    setContent(nextMd);
    void flushSave(activeDocPath, nextMd);
  };

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return entries;
    const matched = entries.filter((e) => {
      const displayPath = formatDisplayRelPath(e.relPath).toLowerCase();
      return e.name.toLowerCase().includes(q) || displayPath.includes(q);
    });
    const keepSet = new Set<string>();
    for (const e of matched) {
      keepSet.add(e.relPath);
      const parsed = parseVirtualDocPath(e.relPath);
      if (parsed.rootId) {
        let innerParent = getParentRelPath(parsed.relPath);
        while (innerParent) {
          keepSet.add(toVirtualDocPath(parsed.rootId, innerParent));
          innerParent = getParentRelPath(innerParent);
        }
      } else {
        let p = getParentRelPath(e.relPath);
        while (p) {
          keepSet.add(p);
          p = getParentRelPath(p);
        }
      }
    }
    return entries.filter((e) => keepSet.has(e.relPath));
  }, [entries, formatDisplayRelPath, searchQuery]);

  const workspaceEntries = useMemo(
    () => entries.filter((e) => !isExternalVirtualPath(e.relPath)),
    [entries],
  );
  const workspaceFilteredEntries = useMemo(
    () => filteredEntries.filter((e) => !isExternalVirtualPath(e.relPath)),
    [filteredEntries],
  );
  const workspaceDocCount = useMemo(
    () => workspaceEntries.filter((e) => !e.isDir).length,
    [workspaceEntries],
  );
  const treeNodes = useMemo(
    () => buildDocTree(workspaceFilteredEntries, sortBy, docOrder),
    [workspaceFilteredEntries, sortBy, docOrder],
  );

  /** 为每个已挂载外部根独立构建目录树（外部根不做手动排序，并保持虚拟路径前缀完整） */
  const externalRootTrees = useMemo(() => {
    const rewrapNodes = (rootId: string, nodes: DocTreeNode[]): DocTreeNode[] =>
      nodes.map((n) => ({
        entry: { ...n.entry, relPath: toVirtualDocPath(rootId, n.entry.relPath) },
        children: rewrapNodes(rootId, n.children),
      }));

    const extSort: DocSortBy = sortBy === 'manual' ? 'name' : sortBy;
    return docRoots.map((root) => {
      const rootVirtualPath = makeExternalRootVirtualPath(root.id);
      const prefix = `${rootVirtualPath}/`;
      let totalFileCount = 0;
      let singleFileEntry: DocEntry | null = null;
      for (const e of entries) {
        if (!e.relPath.startsWith(prefix)) continue;
        if (!e.isDir) {
          totalFileCount += 1;
          if (!singleFileEntry) singleFileEntry = e;
        }
      }
      const strippedFiltered: DocEntry[] = [];
      for (const e of filteredEntries) {
        if (!e.relPath.startsWith(prefix)) continue;
        strippedFiltered.push({ ...e, relPath: e.relPath.slice(prefix.length) });
      }
      const nodes =
        root.available && root.kind === 'folder'
          ? rewrapNodes(root.id, buildDocTree(strippedFiltered, extSort, {}))
          : [];
      const singleFileMatched =
        root.kind === 'file'
          ? filteredEntries.find((e) => !e.isDir && e.relPath.startsWith(prefix)) ?? null
          : null;
      return {
        root,
        rootVirtualPath,
        displayName: rootDisplayNames[root.id] ?? root.name,
        nodes,
        totalFileCount,
        singleFileEntry,
        singleFileMatched,
      };
    });
  }, [docRoots, entries, filteredEntries, rootDisplayNames, sortBy]);

  const folderDocCounts = useMemo(() => countFolderDocsMap(entries), [entries]);
  const filenameMatchCount = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return 0;
    return entries.filter((e) => {
      const displayPath = formatDisplayRelPath(e.relPath).toLowerCase();
      return e.name.toLowerCase().includes(q) || displayPath.includes(q);
    }).length;
  }, [entries, formatDisplayRelPath, searchQuery]);
  const hasExpandedFolders = useMemo(
    () => Object.values(expandedDirs).some(Boolean),
    [expandedDirs],
  );
  const visibleFlatNodes = useMemo(() => {
    const forceExpand = searchQuery.trim().length > 0;
    const out: DocTreeNode[] = [];
    if (forceExpand || !collapsedRoots['__workspace__']) {
      out.push(...flattenVisibleTreeNodes(treeNodes, expandedDirs, forceExpand));
    }
    if (forceExpand || !collapsedRoots['__external_section__']) {
      for (const ext of externalRootTrees) {
        if (!ext.root.available) continue;
        if (ext.root.kind === 'file') {
          const fileEntry = forceExpand ? ext.singleFileMatched : ext.singleFileEntry;
          if (fileEntry) {
            out.push({ entry: fileEntry, children: [] });
          }
          continue;
        }
        if (forceExpand || !collapsedRoots[ext.root.id]) {
          out.push(...flattenVisibleTreeNodes(ext.nodes, expandedDirs, forceExpand));
        }
      }
    }
    return out;
  }, [collapsedRoots, expandedDirs, externalRootTrees, searchQuery, treeNodes]);

  /** 合并主动查找条与全文检索静默高亮的统一查询对象 */
  const effectiveFindQuery = useMemo(() => {
    if (findState.open && findState.query) {
      return {
        query: findState.query,
        caseSensitive: findState.caseSensitive,
        wholeWord: findState.wholeWord,
        regex: findState.regex,
        activeIndex: findState.activeIndex,
      };
    }
    if (silentFindQuery) {
      return {
        query: silentFindQuery,
        caseSensitive: false,
        wholeWord: false,
        regex: false,
        activeIndex: 0,
      };
    }
    return null;
  }, [findState, silentFindQuery]);

  const pinnedEntries = useMemo(() => {
    const fileMap = new Map(entries.filter((e) => !e.isDir).map((e) => [e.relPath, e]));
    return pinnedDocs.map((p) => fileMap.get(p)).filter((x): x is DocEntry => !!x);
  }, [entries, pinnedDocs]);

  const recentDocEntries = useMemo(
    () =>
      entries
        .filter((e) => !e.isDir)
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 5),
    [entries],
  );

  const deferredContent = useDeferredValue(content);
  const tocItems = useMemo(() => extractToc(deferredContent), [deferredContent]);
  const docStats = useMemo(() => countDetailedDocStats(deferredContent), [deferredContent]);
  const selectionStats = useMemo(
    () => (selectedText.trim() ? countDetailedDocStats(selectedText) : null),
    [selectedText],
  );
  const activeParentDir = activeDocPath ? getParentRelPath(activeDocPath) : '';
  const deleteChildCount = useMemo(() => {
    if (!deleteTarget || !deleteTarget.isDir) return 0;
    const prefix = `${deleteTarget.relPath}/`;
    return entries.filter((e) => e.relPath.startsWith(prefix)).length;
  }, [deleteTarget, entries]);

  /** 根据源码顶部行号与滚动比例实时同步右侧目录大纲高亮索引（触底锁定末章） */
  const syncTocIndexFromLine = useCallback(
    (topLine: number, ratio?: number) => {
      if (tocItems.length === 0) return;
      if (typeof ratio === 'number' && ratio >= 0.99) {
        setActiveTocIndex(tocItems.length - 1);
        return;
      }
      let activeIdx = 0;
      for (let i = 0; i < tocItems.length; i += 1) {
        if (tocItems[i].lineIndex <= topLine + 2) {
          activeIdx = i;
        } else {
          break;
        }
      }
      setActiveTocIndex(activeIdx);
    },
    [tocItems],
  );

  /** 阅读态滚动时实时上报阅读进度并高亮当前可视区所在章节（触底自动锁定文末章节防回弹） */
  const handleViewerScroll = useCallback(() => {
    const root = viewerScrollRef.current;
    if (!root) return;
    const curTop = root.scrollTop;
    const maxScroll = Math.max(0, root.scrollHeight - root.clientHeight);
    const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, curTop / maxScroll)) : 0;
    updateScrollProgress(ratio);
    syncSecondaryScroll('primary', ratio);
    if (tocItems.length === 0) return;
    if (maxScroll > 0 && maxScroll - curTop <= 12) {
      setActiveTocIndex(tocItems.length - 1);
      return;
    }
    const cTop = root.getBoundingClientRect().top + 48;
    let activeIdx = 0;
    for (let i = 0; i < tocItems.length; i += 1) {
      const el = root.querySelector<HTMLElement>(`#${CSS.escape(tocItems[i].id)}`);
      if (el && el.getBoundingClientRect().top <= cTop) {
        activeIdx = i;
      } else if (el) {
        break;
      }
    }
    setActiveTocIndex(activeIdx);
  }, [syncSecondaryScroll, tocItems, updateScrollProgress]);

  /** 根据预览右栏当前可视区顶部对应标题同步右侧大纲高亮（触底自动锁定末章） */
  const syncTocIndexFromPreview = useCallback(() => {
    const root = splitPreviewRef.current;
    if (!root || tocItems.length === 0) return;
    const maxScroll = Math.max(0, root.scrollHeight - root.clientHeight);
    if (maxScroll > 0 && maxScroll - root.scrollTop <= 12) {
      setActiveTocIndex(tocItems.length - 1);
      return;
    }
    const cTop = root.getBoundingClientRect().top + 48;
    let activeIdx = 0;
    for (let i = 0; i < tocItems.length; i += 1) {
      const el = root.querySelector<HTMLElement>(`#${CSS.escape(tocItems[i].id)}`);
      if (el && el.getBoundingClientRect().top <= cTop) {
        activeIdx = i;
      } else if (el) {
        break;
      }
    }
    setActiveTocIndex(activeIdx);
  }, [tocItems]);

  /** 分屏模式双向按比例同步滚动（带源锁、阅读进度更新、对照栏联动与 rAF 防抖避免振荡） */
  const handleSplitScrollSync = useCallback(
    (source: 'editor' | 'preview', editorRatio?: number, topLine?: number) => {
      if (source === 'editor' && typeof topLine === 'number') {
        syncTocIndexFromLine(topLine, editorRatio);
      }
      if (splitScrollLockRef.current && splitScrollLockRef.current !== source) return;
      const previewEl = splitPreviewRef.current;
      if (!previewEl) return;

      splitScrollLockRef.current = source;
      if (source === 'editor') {
        const ratio =
          editorRatio ??
          (isPreviewSource
            ? activeCmRef.current?.getScrollRatio()
            : editorControlRef.current?.getScrollRatio()) ??
          0;
        updateScrollProgress(ratio);
        const toMax = Math.max(0, previewEl.scrollHeight - previewEl.clientHeight);
        previewEl.scrollTop = Math.round(ratio * toMax);
      } else {
        const fromMax = Math.max(1, previewEl.scrollHeight - previewEl.clientHeight);
        const ratio = previewEl.scrollTop / fromMax;
        updateScrollProgress(ratio);
        if (isPreviewSource) {
          activeCmRef.current?.setScrollRatio(ratio);
        } else {
          editorControlRef.current?.setScrollRatio(ratio);
        }
        syncTocIndexFromPreview();
        syncSecondaryScroll('primary', ratio);
      }
      setSplitCourseTick((v) => v + 1);

      if (splitScrollRafRef.current !== null) {
        cancelAnimationFrame(splitScrollRafRef.current);
      }
      splitScrollRafRef.current = requestAnimationFrame(() => {
        splitScrollRafRef.current = requestAnimationFrame(() => {
          splitScrollLockRef.current = null;
          splitScrollRafRef.current = null;
        });
      });
    },
    [
      isPreviewSource,
      syncSecondaryScroll,
      syncTocIndexFromLine,
      syncTocIndexFromPreview,
      updateScrollProgress,
    ],
  );

  /** 沿目标标题的前置同级顶层标题倒序精准展开祖先折叠章节（绝不混入引用/提示块内标题） */
  const unfoldAncestorSections = useCallback((el: HTMLElement) => {
    if (!el.classList.contains('ap-section-folded')) return;
    let needLevelBelow = parseInt(el.tagName.slice(1), 10) || 6;
    const ancestorBtns: HTMLButtonElement[] = [];
    let prev = el.previousElementSibling as HTMLElement | null;
    while (prev) {
      const m = prev.tagName.match(/^H([1-6])$/i);
      if (m) {
        const lv = Number(m[1]);
        if (lv < needLevelBelow) {
          needLevelBelow = lv;
          const foldBtn = prev.querySelector<HTMLButtonElement>(
            ':scope > .ap-heading-fold-btn[data-folded="1"]',
          );
          if (foldBtn) {
            ancestorBtns.push(foldBtn);
          }
          if (lv <= 1) break;
        }
      }
      prev = prev.previousElementSibling as HTMLElement | null;
    }
    for (let k = ancestorBtns.length - 1; k >= 0; k -= 1) {
      ancestorBtns[k].click();
    }
  }, []);

  /** 全模式统一平滑回到文档顶部 */
  const scrollToTop = useCallback(() => {
    setScrollProgress(0);
    setActiveTocIndex(0);
    if (isVisualEdit) {
      editorControlRef.current?.scrollToTop();
      return;
    }
    if (isSourceEdit) {
      activeCmRef.current?.setScrollRatio(0);
      return;
    }
    if (isPreviewMode) {
      lockPreviewScrollSyncBriefly();
      if (isPreviewSource) {
        activeCmRef.current?.setScrollRatio(0);
      } else {
        editorControlRef.current?.scrollToTop('auto');
      }
      splitPreviewRef.current?.scrollTo({ top: 0, behavior: 'auto' });
      return;
    }
    viewerScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, [isPreviewMode, isPreviewSource, isSourceEdit, isVisualEdit, lockPreviewScrollSyncBriefly]);

  /** 全模式目录跳转：覆盖查看、可视化编辑、源码子态及实时预览双栏 */
  const scrollToHeading = useCallback(
    (item: DocTocItem, idx: number) => {
      setActiveTocIndex(idx);
      if (isVisualEdit) {
        editorControlRef.current?.scrollToHeadingIndex(idx);
        return;
      }
      if (isSourceEdit) {
        activeCmRef.current?.scrollToLine(item.lineIndex);
        return;
      }
      if (isPreviewMode) {
        lockPreviewScrollSyncBriefly();
        if (isPreviewSource) {
          activeCmRef.current?.scrollToLine(item.lineIndex);
        } else {
          editorControlRef.current?.scrollToHeadingIndex(idx, 'auto');
        }
        const previewEl = splitPreviewRef.current?.querySelector<HTMLElement>(
          `#${CSS.escape(item.id)}`,
        );
        if (previewEl) {
          unfoldAncestorSections(previewEl);
          previewEl.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
        return;
      }
      const el = viewerScrollRef.current?.querySelector<HTMLElement>(`#${CSS.escape(item.id)}`);
      if (el) {
        unfoldAncestorSections(el);
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    [
      isPreviewMode,
      isPreviewSource,
      isSourceEdit,
      isVisualEdit,
      lockPreviewScrollSyncBriefly,
      unfoldAncestorSections,
    ],
  );

  /** 响应文档内相对 `.md` 链接与 `#章节锚点` 点击，实现应用内无缝跳转 */
  const handleNavigateDocLink = useCallback(
    async (rawHref: string, baseDocRelPath?: string) => {
      const fromPath = baseDocRelPath ?? activePathRef.current ?? '';
      const resolved = resolveDocRelativeLink(fromPath, rawHref);
      if (!resolved) return;

      if (!resolved.targetDocRelPath) {
        if (resolved.anchor) {
          const hit = matchHeadingByAnchor(tocItems, resolved.anchor);
          if (hit) {
            scrollToHeading(hit.item, hit.index);
          }
        }
        return;
      }

      const targetEntry = entriesRef.current.find(
        (e) => !e.isDir && e.relPath.toLowerCase() === resolved.targetDocRelPath!.toLowerCase(),
      );
      if (!targetEntry) {
        const displayTarget = formatDisplayRelPath(resolved.targetDocRelPath);
        pushToast(
          zh
            ? `未找到关联文档：${displayTarget}`
            : `Linked document not found: ${displayTarget}`,
          'err',
        );
        return;
      }

      if (resolved.anchor) {
        pendingAnchorRef.current = resolved.anchor;
      }
      if (targetEntry.relPath === activePathRef.current) {
        if (resolved.anchor) {
          const hit = matchHeadingByAnchor(tocItems, resolved.anchor);
          if (hit) scrollToHeading(hit.item, hit.index);
          pendingAnchorRef.current = null;
        }
        return;
      }
      await flushSave();
      const targetParent = getParentRelPath(targetEntry.relPath);
      if (targetParent) {
        expandAncestorDirs(targetParent);
      }
      setActiveDocPath(targetEntry.relPath);
    },
    [
      expandAncestorDirs,
      flushSave,
      formatDisplayRelPath,
      pushToast,
      scrollToHeading,
      setActiveDocPath,
      tocItems,
      zh,
    ],
  );

  // 跨文档跳转带 `#章节锚点` 时，基于最新原文实时计算目录并在渲染完毕后精准滚动（无匹配时同样清空挂起锚点防误跳后续文档）
  useEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor || contentDocKey !== activeDocScopeKey) return;
    pendingAnchorRef.current = null;
    const exactToc = extractToc(content);
    const hit = matchHeadingByAnchor(exactToc, anchor);
    if (!hit) return;
    const timer = setTimeout(() => {
      scrollToHeading(hit.item, hit.index);
    }, 120);
    return () => clearTimeout(timer);
  }, [activeDocScopeKey, content, contentDocKey, scrollToHeading]);

  /** 一键全文排版规范化（编辑态走可撤销事务栈支持 Cmd/Ctrl+Z 回退，阅读态直写落盘） */
  const handleFormatDocument = useCallback(() => {
    const curPath = activePathRef.current;
    if (!curPath) return;
    const latestMd = editorControlRef.current?.flush() ?? contentRef.current;
    const formatted = formatMarkdownDocument(latestMd, { spaceCjkLatin: formatSpaceCjkLatin });
    if (formatted === latestMd) {
      pushToast(zh ? '当前文档排版已很规范' : 'Document is already cleanly formatted', 'info');
      return;
    }
    let undoable = true;
    if (hasVisualEditor && editorControlRef.current) {
      editorControlRef.current.applyFormattedMarkdown(formatted);
    } else if ((isSourceEdit || isPreviewSource) && activeCmRef.current) {
      activeCmRef.current.applyFormattedContent(formatted);
    } else {
      undoable = false;
      handleContentChange(formatted, curPath);
    }
    if (undoable) {
      pushToast(zh ? '已完成一键排版美化（可按 ⌘Z 撤销）' : 'Formatted Markdown (undoable)', 'ok');
    } else {
      pushToast(zh ? '已完成一键排版美化并保存' : 'Formatted and saved Markdown', 'ok');
    }
  }, [
    formatSpaceCjkLatin,
    handleContentChange,
    hasVisualEditor,
    isPreviewSource,
    isSourceEdit,
    pushToast,
    zh,
  ]);

  /** 将关闭的标签路径压入最近关闭栈（去重并保持上限 10 条） */
  const pushClosedTabs = useCallback((paths: string[]) => {
    if (paths.length === 0) return;
    let stack = [...recentlyClosedTabsRef.current];
    for (const p of paths) {
      if (!p) continue;
      stack = [p, ...stack.filter((item) => item !== p)];
    }
    recentlyClosedTabsRef.current = stack.slice(0, 10);
  }, []);

  /** 切换标签栏关闭指定标签（固定标签提示保护、末标签退回起始页并入最近关闭栈） */
  const handleCloseTab = useCallback(
    async (relPath: string) => {
      const kv = useWorkbenchStore.getState().viewState.knowledge;
      if (kv.pinnedTabs.includes(relPath)) {
        pushToast(
          zh ? '该标签已固定，请先取消固定后再关闭' : 'Tab is pinned; unpin it before closing',
          'info',
        );
        return;
      }
      const idx = kv.openTabs.indexOf(relPath);
      const nextTabs = kv.openTabs.filter((p) => p !== relPath);
      if (!isKnowledgePlanetTab(relPath)) {
        pushClosedTabs([relPath]);
      }
      if (planetPreviewTabPathRef.current === relPath) {
        planetPreviewTabPathRef.current = null;
        setPlanetPreviewTabPath(null);
      }
      patchViewState('knowledge', { openTabs: nextTabs });
      if (activePathRef.current === relPath) {
        await flushSave();
        const fallback = nextTabs[Math.max(0, idx - 1)] ?? nextTabs[0] ?? null;
        setActiveDocPath(fallback);
      }
    },
    [flushSave, patchViewState, pushClosedTabs, pushToast, setActiveDocPath, zh],
  );

  /** 撤销关闭最近关闭的文档标签（Cmd/Ctrl+Shift+T） */
  const handleReopenClosedTab = useCallback(async () => {
    const validFiles = new Set(entriesRef.current.filter((e) => !e.isDir).map((e) => e.relPath));
    const curTabs = new Set(useWorkbenchStore.getState().viewState.knowledge.openTabs);
    const stack = [...recentlyClosedTabsRef.current];
    let target: string | null = null;
    while (stack.length > 0) {
      const candidate = stack.shift() ?? null;
      if (candidate && validFiles.has(candidate) && !curTabs.has(candidate)) {
        target = candidate;
        break;
      }
    }
    recentlyClosedTabsRef.current = stack;
    if (!target) {
      pushToast(zh ? '暂无可恢复的最近关闭标签' : 'No recently closed tab to reopen', 'info');
      return;
    }
    await selectDoc(target);
  }, [pushToast, selectDoc, zh]);

  /** 循环切换至上一个或下一个已打开标签 */
  const handleCycleTab = useCallback(
    async (delta: -1 | 1) => {
      const tabs = useWorkbenchStore.getState().viewState.knowledge.openTabs;
      if (tabs.length < 2) return;
      const curIdx = activePathRef.current ? tabs.indexOf(activePathRef.current) : -1;
      const nextIdx =
        curIdx < 0 ? 0 : (curIdx + delta + tabs.length) % tabs.length;
      const target = tabs[nextIdx];
      if (target) {
        await selectDoc(target);
      }
    },
    [selectDoc],
  );

  /** 前进 / 后退标签浏览历史 */
  const navigateHistory = useCallback(
    async (delta: -1 | 1) => {
      const nextIdx = navHistoryState.idx + delta;
      if (nextIdx < 0 || nextIdx >= navHistoryState.stack.length) return;
      const target = navHistoryState.stack[nextIdx];
      if (!target) return;
      await flushSave();
      skipHistoryPushRef.current = true;
      setNavHistoryState((prev) => ({ ...prev, idx: nextIdx }));
      setActiveDocPath(target);
    },
    [flushSave, navHistoryState, setActiveDocPath],
  );

  /** 执行全模式单处替换与全部替换 */
  const handleFindReplaceOne = useCallback(() => {
    if (hasVisualEditor) {
      editorControlRef.current?.replaceCurrentFindMatch(findState.replacement);
      return;
    }
    if (isSourceEdit || isPreviewSource) {
      activeCmRef.current?.replaceCurrentMatch(findState.replacement);
    }
  }, [findState.replacement, hasVisualEditor, isPreviewSource, isSourceEdit]);

  const handleFindReplaceAll = useCallback(() => {
    let replaced = 0;
    if (hasVisualEditor) {
      replaced = editorControlRef.current?.replaceAllFindMatches(findState.replacement) ?? 0;
    } else if (isSourceEdit || isPreviewSource) {
      replaced = activeCmRef.current?.replaceAllMatches(findState.replacement) ?? 0;
    }
    if (replaced > 0) {
      pushToast(
        zh ? `已替换 ${replaced} 处匹配项` : `Replaced ${replaced} occurrences`,
        'ok',
      );
    }
  }, [findState.replacement, hasVisualEditor, isPreviewSource, isSourceEdit, pushToast, zh]);

  /** 解析打开查找栏时的优先预填词：当前有效单行选区 > 全文跳转词 > 上次词 */
  const resolvePreferredFindQuery = useCallback((prevQuery: string): string => {
    let selText = selectedTextRef.current;
    if (!selText && (isSourceEdit || isPreviewSource)) {
      selText = activeCmRef.current?.getSelectionText() ?? '';
    }
    if (!selText && typeof window !== 'undefined') {
      const domSel = window.getSelection();
      if (domSel && !domSel.isCollapsed) {
        selText = domSel.toString();
      }
    }
    const cleanSel = selText.trim();
    if (cleanSel && !/[\r\n]/.test(cleanSel) && cleanSel.length <= 120) {
      return cleanSel;
    }
    const seeded = silentFindQueryRef.current;
    if (seeded) return seeded;
    return prevQuery;
  }, [isPreviewSource, isSourceEdit]);

  const findQueryRef = useRef(findState.query);
  findQueryRef.current = findState.query;

  /** 统一打开文内查找/替换条（同步计算查询词避开 React 19 批处理延迟，Cmd/Ctrl+H 有词直焦替换框） */
  const openFindBar = useCallback(
    (wantReplace: boolean) => {
      const canShowReplace = wantReplace && displayMode !== 'view';
      const resolvedNextQuery = resolvePreferredFindQuery(findQueryRef.current);
      setFindState((prev) => ({
        ...prev,
        open: true,
        showReplace: canShowReplace,
        query: resolvedNextQuery,
        activeIndex: resolvedNextQuery !== prev.query ? 0 : prev.activeIndex,
      }));
      if (silentFindQueryRef.current) {
        setSilentFindQuery(null);
      }
      setFindFocusTarget(canShowReplace && Boolean(resolvedNextQuery) ? 'replace' : 'find');
      setFindFocusSeq((n) => n + 1);
    },
    [displayMode, resolvePreferredFindQuery],
  );

  /** 关闭文内查找条并自动将键盘焦点归还给当前正文编辑区或阅读滚动容器 */
  const closeFindBar = useCallback(() => {
    setFindMatchCount(0);
    setSilentFindQuery(null);
    setFindState((prev) => ({ ...prev, open: false, activeIndex: 0 }));
    requestAnimationFrame(() => {
      if (displayMode === 'view') {
        viewerScrollRef.current?.focus({ preventScroll: true });
      } else if (hasVisualEditor) {
        editorControlRef.current?.focus();
      } else if (isSourceEdit || isPreviewSource) {
        activeCmRef.current?.focus();
      }
    });
  }, [displayMode, hasVisualEditor, isPreviewSource, isSourceEdit]);

  // 知识库视图与工作区快捷键（严格对齐 Typora 原生键位并基于物理键码免疫中文输入法）
  const modalBlockingHotkeysRef = useRef(false);
  modalBlockingHotkeysRef.current = Boolean(
    deleteTarget ||
      batchDeletePaths ||
      assetNotice ||
      moveAssetsPrompt ||
      historyModalOpen ||
      exportPreviewOpen ||
      shortcutsModalOpen ||
      docCommandPaletteOpen ||
      commandPaletteOpen ||
      mobileModalOpen ||
      updateModalOpen,
  );
  const findOpenRef = useRef(false);
  findOpenRef.current = findState.open;
  const silentFindQueryRef = useRef<string | null>(null);
  silentFindQueryRef.current = silentFindQuery;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || modalBlockingHotkeysRef.current) return;
      if (e.key === 'Escape' && silentFindQueryRef.current && !findState.open) {
        setSilentFindQuery(null);
        return;
      }
      const isMac = isMacShortcutPlatform();
      const mod = isModPressed(e, isMac);
      // 支持 Ctrl+Tab / Ctrl+Shift+Tab 循环切换相邻文档标签（无视 alt 键）
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab') {
        if (hasOpenDialog()) return;
        e.preventDefault();
        void handleCycleTab(e.shiftKey ? -1 : 1);
        return;
      }
      // 支持 Cmd/Ctrl+Option+← / → 切换相邻文档标签
      if (mod && e.altKey && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (hasOpenDialog()) return;
        e.preventDefault();
        void handleCycleTab(e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      const physicalCode = normalizePhysicalCode(e);
      // macOS Typora 原生：⌥⌘F 打开文内查找与替换
      if (isMac && mod && e.altKey && !e.shiftKey && physicalCode === 'KeyF') {
        if (hasOpenDialog() || isPdfDocPath(activePathRef.current)) return;
        e.preventDefault();
        openFindBar(true);
        return;
      }
      // 支持 Cmd/Ctrl+Alt+P 开关实时预览双栏模式（彻底释放 Cmd/Ctrl+Shift+V 给无格式纯文本粘贴）
      if (mod && e.altKey && !e.shiftKey && physicalCode === 'KeyP') {
        if (hasOpenDialog() || !activePathRef.current || isPdfDocPath(activePathRef.current)) return;
        e.preventDefault();
        switchDocDisplayMode(displayMode === 'preview' ? 'edit' : 'preview');
        return;
      }
      if (!mod || e.altKey) return;
      // 全局模态弹窗（如图片灯箱、确认框等）处于栈顶时禁止快捷键穿透抢焦
      if (hasOpenDialog()) return;
      const target = e.target as HTMLElement | null;
      const inStandaloneInput =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') &&
        !target.closest('.ProseMirror, .cm-editor');

      // Typora 原生：Cmd/Ctrl+Shift+L 折叠或展开左侧知识库目录树（彻底释放 Option+Cmd+B 给 macOS 数学公式块）
      if (e.shiftKey && physicalCode === 'KeyL') {
        e.preventDefault();
        setFocusMode((v) => !v);
        return;
      }

      // Cmd/Ctrl+Shift+O：打开本地文件夹；Cmd/Ctrl+O：打开本地文档（对齐 Typora）
      if (isTauriRuntime() && physicalCode === 'KeyO') {
        e.preventDefault();
        closeAllPopovers();
        void handleOpenDocRoot(e.shiftKey ? 'folder' : 'file');
        return;
      }

      // Cmd/Ctrl+Shift+P：打开知识库专属命令面板
      if (e.shiftKey && physicalCode === 'KeyP') {
        e.preventDefault();
        closeAllPopovers();
        setDocCommandPaletteOpen(true);
        return;
      }

      // Cmd/Ctrl+Shift+?：打开快捷键速查浮窗
      if (e.shiftKey && (physicalCode === 'Slash' || e.key === '?')) {
        e.preventDefault();
        setShortcutsModalOpen(true);
        return;
      }

      if (!e.shiftKey && physicalCode === 'KeyF') {
        if (isKnowledgePlanetTab(activePathRef.current) || isPdfDocPath(activePathRef.current)) return;
        e.preventDefault();
        openFindBar(false);
        return;
      }
      // Cmd/Ctrl+Shift+F：展开知识库侧栏并直焦左侧全文搜索框
      if (e.shiftKey && physicalCode === 'KeyF') {
        e.preventDefault();
        setFocusMode(false);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            treeSearchInputRef.current?.focus();
            treeSearchInputRef.current?.select();
          });
        });
        return;
      }
      // Windows Typora 原生：Ctrl+H 打开文内查找与替换（macOS 使用 ⌥⌘F，保留 ⌘H 给系统）
      if (!isMac && !e.shiftKey && physicalCode === 'KeyH') {
        if (isKnowledgePlanetTab(activePathRef.current) || isPdfDocPath(activePathRef.current)) return;
        e.preventDefault();
        openFindBar(true);
        return;
      }
      // 无论焦点位于查找条、标题栏还是搜索框，知识库内只要有标签打开一律安全拦截 Cmd/Ctrl+W 防关窗
      if (!e.shiftKey && physicalCode === 'KeyW') {
        const cur = activePathRef.current;
        const kv = useWorkbenchStore.getState().viewState.knowledge;
        if (cur || kv.openTabs.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          if (cur) {
            void handleCloseTab(cur);
          }
          return;
        }
      }
      if (inStandaloneInput) return;

      // Cmd/Ctrl+Shift+T：撤销关闭最近关闭的标签页
      if (e.shiftKey && physicalCode === 'KeyT') {
        e.preventDefault();
        void handleReopenClosedTab();
        return;
      }

      // Cmd/Ctrl+Shift+E：查看 ⇄ 编辑快速切换
      if (e.shiftKey && physicalCode === 'KeyE') {
        if (
          e.defaultPrevented ||
          !activePathRef.current ||
          isKnowledgePlanetTab(activePathRef.current) ||
          isPdfDocPath(activePathRef.current)
        ) {
          return;
        }
        if (target?.closest('[data-secondary-doc-pane="1"]')) return;
        e.preventDefault();
        if (displayMode === 'view') {
          switchDocDisplayMode('edit', false);
          requestAnimationFrame(() => editorControlRef.current?.focus());
        } else {
          switchDocDisplayMode('view');
        }
        return;
      }
      // Cmd/Ctrl+Shift+\：开关右侧双文档对照栏（彻底释放 Cmd/Ctrl+\ 给 Typora 清除格式）
      if (e.shiftKey && (e.key === '\\' || e.key === '|' || physicalCode === 'Backslash')) {
        if (!activePathRef.current || isKnowledgePlanetTab(activePathRef.current)) return;
        e.preventDefault();
        const curSecondary = useWorkbenchStore.getState().viewState.knowledge.secondaryDocPath;
        if (curSecondary !== null) {
          handleCloseSecondaryPane();
        } else {
          patchViewState('knowledge', { secondaryDocPath: '' });
        }
        return;
      }
      if (!e.shiftKey && (e.key === '/' || physicalCode === 'Slash')) {
        if (isKnowledgePlanetTab(activePathRef.current) || isPdfDocPath(activePathRef.current)) return;
        e.preventDefault();
        if (displayMode === 'edit' || displayMode === 'preview') {
          switchDocDisplayMode(displayMode, !editSourceMode);
        } else {
          switchDocDisplayMode('edit', true);
        }
        return;
      }
      if (!e.shiftKey && physicalCode === 'BracketLeft') {
        e.preventDefault();
        void navigateHistory(-1);
        return;
      }
      if (!e.shiftKey && physicalCode === 'BracketRight') {
        e.preventDefault();
        void navigateHistory(1);
        return;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    closeAllPopovers,
    displayMode,
    editSourceMode,
    findState.open,
    handleCloseSecondaryPane,
    handleCloseTab,
    handleCycleTab,
    handleOpenDocRoot,
    handleReopenClosedTab,
    navigateHistory,
    openFindBar,
    patchViewState,
    setFocusMode,
    switchDocDisplayMode,
  ]);

  // 响应 Cmd/Ctrl+N 语义新建事件：单文件外部根或不可用外部根焦点下直接提示，绝不悄悄回落到锚点工作区
  useEffect(() => {
    const onNewItem = () => {
      // 与 resolveDefaultCreateTargetDir 保持一致：优先判定当前激活文档，无激活文档时再看树焦点
      const currentTarget = activePathRef.current ?? focusedTreePath;
      const targetRootId = getDocRootId(currentTarget);
      if (targetRootId) {
        const root = docRootsRef.current.find((r) => r.id === targetRootId);
        if (!root || !root.available || root.kind !== 'folder') {
          pushToast(t.kbNewDocSingleFileBlocked, 'info');
          return;
        }
      }
      const parent = resolveDefaultCreateTargetDir();
      startInlineNewDoc(parent, 'blank');
    };
    window.addEventListener('anchor:new-item', onNewItem);
    return () => window.removeEventListener('anchor:new-item', onNewItem);
  }, [focusedTreePath, pushToast, resolveDefaultCreateTargetDir, startInlineNewDoc, t.kbNewDocSingleFileBlocked]);

  /** 左侧目录树纯键盘无障碍导航（↑/↓ 移动、→ 展开/进入、← 收起/回父级、Enter 打开、F2 原位重命名） */
  const handleTreeKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isImeComposing(e) || inlineEdit) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (visibleFlatNodes.length === 0) return;

      const curPath = focusedTreePath ?? activeDocPath;
      const curIdx = curPath
        ? visibleFlatNodes.findIndex((n) => n.entry.relPath === curPath)
        : -1;

      const focusNodeByPath = (relPath: string) => {
        setFocusedTreePath(relPath);
        requestAnimationFrame(() => {
          const row = treeScrollRef.current?.querySelector<HTMLElement>(
            `[data-doc-row-path="${CSS.escape(relPath)}"]`,
          );
          row?.scrollIntoView({ block: 'nearest' });
        });
      };

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextIdx = curIdx < 0 ? 0 : Math.min(visibleFlatNodes.length - 1, curIdx + 1);
        focusNodeByPath(visibleFlatNodes[nextIdx].entry.relPath);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prevIdx = curIdx <= 0 ? 0 : curIdx - 1;
        focusNodeByPath(visibleFlatNodes[prevIdx].entry.relPath);
        return;
      }
      if (curIdx < 0) return;
      const curNode = visibleFlatNodes[curIdx];
      const { entry, children } = curNode;

      if (e.key === 'ArrowRight') {
        if (!entry.isDir) return;
        e.preventDefault();
        const isExpanded = searchQuery.trim().length > 0 || Boolean(expandedDirs[entry.relPath]);
        if (!isExpanded) {
          setExpandedDirs((prev) => ({ ...prev, [entry.relPath]: true }));
        } else if (children.length > 0) {
          focusNodeByPath(children[0].entry.relPath);
        }
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const isExpanded = searchQuery.trim().length > 0 || Boolean(expandedDirs[entry.relPath]);
        if (entry.isDir && isExpanded && searchQuery.trim().length === 0) {
          setExpandedDirs((prev) => ({ ...prev, [entry.relPath]: false }));
          return;
        }
        const parent = getParentRelPath(entry.relPath);
        if (parent) {
          focusNodeByPath(parent);
        }
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        if (entry.isDir) {
          if (searchQuery.trim().length === 0) {
            setExpandedDirs((prev) => ({ ...prev, [entry.relPath]: !prev[entry.relPath] }));
          }
        } else {
          void selectDoc(entry.relPath);
        }
        return;
      }
      if (e.key === 'Escape' && selectedTreePaths.length > 0) {
        e.preventDefault();
        setSelectedTreePaths([]);
        return;
      }
      if (e.key === 'F2') {
        e.preventDefault();
        startInlineRename(entry);
        return;
      }
      if (e.key === 'Delete' || ((e.metaKey || e.ctrlKey) && e.key === 'Backspace')) {
        e.preventDefault();
        if (selectedTreePaths.length >= 1) {
          setBatchDeletePaths([...selectedTreePaths]);
        } else {
          setDeleteTarget(entry);
        }
      }
    },
    [
      activeDocPath,
      expandedDirs,
      focusedTreePath,
      inlineEdit,
      searchQuery,
      selectDoc,
      selectedTreePaths,
      startInlineRename,
      visibleFlatNodes,
    ],
  );

  /** 渲染目录树内原位新建文档/新建文件夹/重命名行内输入框 */
  const renderInlineTreeRow = (depth: number) => {
    if (!inlineEdit) return null;
    const isFolderInput =
      inlineEdit.mode === 'new-folder' ||
      (inlineEdit.mode === 'rename' && Boolean(inlineEdit.targetEntry?.isDir));
    let placeholderText: string = t.kbDocNamePh;
    if (inlineEdit.mode === 'new-folder') {
      placeholderText = t.kbFolderNamePh;
    } else if (inlineEdit.mode === 'rename') {
      placeholderText = t.kbRenamePh;
    }

    return (
      <div
        data-inline-tree-edit="1"
        className="py-0.5 pr-1.5"
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-center gap-1.5 px-1.5 py-[4px] rounded-[8px]"
          style={{
            background: 'var(--bg-card)',
            border: inlineEdit.errorMsg
              ? '1.5px solid var(--status-red)'
              : '1.5px solid var(--accent)',
          }}
        >
          <span className="w-4 shrink-0 inline-flex items-center justify-center">
            {isFolderInput ? (
              <Folder className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            ) : (
              <FileText className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            )}
          </span>
          <input
            ref={inlineInputRef}
            type="text"
            value={inlineEdit.value}
            onChange={(e) => {
              const nextVal = e.target.value;
              setInlineEdit((prev) => (prev ? { ...prev, value: nextVal, errorMsg: null } : null));
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                void commitInlineEdit(false);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cancelInlineEdit();
                requestAnimationFrame(() => treeScrollRef.current?.focus({ preventScroll: true }));
              }
            }}
            onBlur={() => {
              void commitInlineEdit(true);
            }}
            placeholder={placeholderText}
            className="flex-1 min-w-0 bg-transparent border-0 outline-none text-[13px] font-medium"
            style={{ color: 'var(--text-1)' }}
          />
        </div>
        {inlineEdit.errorMsg && (
          <div
            className="mt-1 px-1.5 text-[11px] leading-snug"
            style={{ color: 'var(--status-red)' }}
          >
            {inlineEdit.errorMsg}
          </div>
        )}
      </div>
    );
  };

  const hasMultiSelection = selectedTreePaths.length > 0;

  /**
   * 切换目录树单条多选状态（Cmd/Ctrl+点击）：
   * 首次从单选进入多选时，若当前激活文档在可见目录树中正处于高亮态，则一并纳入多选集合，
   * 与访达 / 资源管理器「已选中当前项再 Cmd+点击追加第二项 = 选中 2 项」直觉保持一致。
   */
  const toggleTreeMultiSelect = (targetRelPath: string) => {
    lastTreeAnchorPathRef.current = targetRelPath;
    setSelectedTreePaths((prev) => {
      if (prev.length === 0) {
        const curActive = activePathRef.current;
        const activeVisible =
          Boolean(curActive) &&
          curActive !== targetRelPath &&
          visibleFlatNodes.some((n) => n.entry.relPath === curActive);
        if (curActive && activeVisible) {
          return [curActive, targetRelPath];
        }
        return [targetRelPath];
      }
      if (prev.includes(targetRelPath)) {
        return prev.filter((p) => p !== targetRelPath);
      }
      return [...prev, targetRelPath];
    });
  };

  /** 按可见目录树顺序执行 Shift+点击 范围连选 */
  const rangeTreeMultiSelect = (targetRelPath: string) => {
    const flatPaths = visibleFlatNodes.map((n) => n.entry.relPath);
    const anchor = lastTreeAnchorPathRef.current ?? focusedTreePath ?? activeDocPath;
    const startIdx = anchor ? flatPaths.indexOf(anchor) : -1;
    const endIdx = flatPaths.indexOf(targetRelPath);
    if (startIdx >= 0 && endIdx >= 0) {
      const lo = Math.min(startIdx, endIdx);
      const hi = Math.max(startIdx, endIdx);
      setSelectedTreePaths(flatPaths.slice(lo, hi + 1));
    } else {
      setSelectedTreePaths([targetRelPath]);
    }
  };

  const renderTreeNodes = (nodes: DocTreeNode[], depth: number) =>
    nodes.map((node) => {
      const { entry, children } = node;
      const isRenamingThis =
        inlineEdit?.mode === 'rename' && inlineEdit.targetEntry?.relPath === entry.relPath;
      const isCreatingInsideThis =
        entry.isDir &&
        Boolean(inlineEdit) &&
        (inlineEdit?.mode === 'new-doc' || inlineEdit?.mode === 'new-folder') &&
        inlineEdit?.parentDir === entry.relPath;
      const isExpanded =
        searchQuery.trim().length > 0 ||
        Boolean(expandedDirs[entry.relPath]) ||
        isCreatingInsideThis;
      const isSelected = !entry.isDir && activeDocPath === entry.relPath;
      const isMultiSelected = selectedTreePaths.includes(entry.relPath);
      // 多选激活期间仅高亮真正位于多选集合中的条目，避免未纳入多选的激活文档产生「看似已选中」的视觉歧义
      const showRowSelectedHighlight = hasMultiSelection ? isMultiSelected : isSelected;
      const isSecondaryDoc =
        !entry.isDir && Boolean(secondaryDocPath && secondaryDocPath === entry.relPath);
      const isFocusedRow =
        focusedTreePath === entry.relPath && !showRowSelectedHighlight && !isMultiSelected;
      const isLocatedFlash = locatedFlashPath === entry.relPath;
      const isPinned = !entry.isDir && pinnedDocs.includes(entry.relPath);
      const isDraggingSelf = pointerDrag?.srcRelPath === entry.relPath;
      const isInternalFolderDrop =
        entry.isDir && dropIntent?.kind === 'inside' && dropIntent.dirRelPath === entry.relPath;
      const isExternalFolderDrop =
        entry.isDir &&
        externalDropIntent?.kind === 'import' &&
        externalDropIntent.targetDir === entry.relPath;
      const isDropTarget = isInternalFolderDrop || isExternalFolderDrop;
      const showInsertBefore =
        dropIntent?.kind === 'before' && dropIntent.targetRelPath === entry.relPath;
      const showInsertAfter =
        dropIntent?.kind === 'after' && dropIntent.targetRelPath === entry.relPath;
      const isPdfEntry = !entry.isDir && isPdfDocPath(entry.relPath);
      const displayName = entry.isDir ? entry.name : stripDocExtension(entry.name);
      const folderDocCount = entry.isDir ? (folderDocCounts.get(entry.relPath) ?? 0) : 0;

      let rowStateClass = 'hover:bg-[var(--bg-subtle)]';
      let rowBg: string | undefined;
      if (isDropTarget) {
        rowBg = 'var(--accent-soft)';
      } else if (showRowSelectedHighlight) {
        rowStateClass = '';
        rowBg = 'var(--sel)';
      }

      let leadingIcons: React.ReactNode;
      if (entry.isDir) {
        leadingIcons = (
          <>
            <span className="w-4 h-4 inline-flex items-center justify-center shrink-0 opacity-60">
              {isExpanded ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </span>
            {isExpanded ? (
              <FolderOpen className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            ) : (
              <Folder className="w-4 h-4 shrink-0" style={{ color: 'var(--text-3)' }} />
            )}
          </>
        );
      } else {
        let fileIconColor = 'var(--text-3)';
        if (isPdfEntry) {
          fileIconColor = 'var(--status-red)';
        } else if (isSelected) {
          fileIconColor = 'var(--accent)';
        }
        leadingIcons = (
          <>
            <span className="w-4 shrink-0" />
            <FileText className="w-4 h-4 shrink-0" style={{ color: fileIconColor }} />
          </>
        );
      }

      let rowMainContent: React.ReactNode;
      if (isRenamingThis) {
        rowMainContent = renderInlineTreeRow(depth);
      } else {
        rowMainContent = (
          <div
            role="treeitem"
            aria-selected={showRowSelectedHighlight}
            aria-expanded={entry.isDir ? isExpanded : undefined}
            data-doc-row-path={entry.relPath}
            data-doc-row-dir={entry.isDir ? '1' : '0'}
            onPointerDown={(e) => startTreePointerDrag(e, entry)}
            onClick={(e) => {
              if (justDraggedRef.current) return;
              setFocusedTreePath(entry.relPath);
              // Cmd/Ctrl+点击切换单条多选；Shift+点击按可见树顺序范围连选
              if (e.metaKey || e.ctrlKey) {
                e.preventDefault();
                toggleTreeMultiSelect(entry.relPath);
                return;
              }
              if (e.shiftKey) {
                e.preventDefault();
                rangeTreeMultiSelect(entry.relPath);
                return;
              }
              if (selectedTreePaths.length > 0) {
                setSelectedTreePaths([]);
              }
              lastTreeAnchorPathRef.current = entry.relPath;
              if (entry.isDir) {
                setExpandedDirs((prev) => ({ ...prev, [entry.relPath]: !prev[entry.relPath] }));
              } else if (e.altKey && activeDocPath && !isActivePlanet) {
                openSecondaryCompareDoc(entry.relPath);
              } else {
                void selectDoc(entry.relPath);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              closeAllPopovers();
              setFocusedTreePath(entry.relPath);
              // 右键命中未选中条目时清空旧多选，避免单条操作与多选态混淆；命中已选中条目则保留多选供批量删除
              if (selectedTreePaths.length > 0 && !selectedTreePaths.includes(entry.relPath)) {
                setSelectedTreePaths([]);
              }
              setContextMenu({ entry, x: e.clientX, y: e.clientY });
            }}
            className={`relative group flex items-center gap-1.5 pr-1.5 py-[7px] rounded-[8px] cursor-pointer ap-ease select-none ${rowStateClass} ${
              isFocusedRow ? 'ap-doc-tree-focused' : ''
            } ${isLocatedFlash ? 'ap-doc-tree-located' : ''}`}
            style={{
              paddingLeft: `${8 + depth * 14}px`,
              opacity: isDraggingSelf ? 0.45 : 1,
              background: rowBg,
              color: isSelected ? 'var(--accent)' : 'var(--text-1)',
              outline: isDropTarget ? '1.5px dashed var(--accent)' : 'none',
            }}
          >
            {showRowSelectedHighlight && !isDropTarget && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full"
                style={{ background: 'var(--accent)' }}
              />
            )}
            {leadingIcons}

            <span
              title={displayName}
              className={`flex-1 min-w-0 truncate text-[13.5px] ${
                entry.isDir ? 'font-semibold' : 'font-medium'
              }`}
            >
              {displayName}
            </span>

            {entry.isDir && folderDocCount > 0 && (
              <span
                className="text-[11.5px] ap-din shrink-0 group-hover:hidden"
                style={{ color: 'var(--text-4)' }}
              >
                {folderDocCount}
              </span>
            )}

            {isPdfEntry && (
              <span
                className="text-[10.5px] px-1 rounded-[4px] shrink-0 font-semibold ap-din"
                style={{ background: 'var(--status-red-soft)', color: 'var(--status-red)' }}
              >
                PDF
              </span>
            )}

            {isSecondaryDoc && (
              <span
                className="text-[10.5px] px-1 rounded-[4px] shrink-0 font-medium"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {zh ? '对照' : '2nd'}
              </span>
            )}

            {isPinned && (
              <Star
                className="w-3 h-3 shrink-0 fill-current opacity-75"
                style={{ color: 'var(--status-orange)' }}
              />
            )}

            {entry.isDir && (
              <button
                type="button"
                title={t.kbHoverNewDocTip}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  startInlineNewDoc(entry.relPath, 'blank');
                }}
                className="w-5 h-5 rounded-[5px] hidden group-hover:inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] shrink-0"
                style={{ color: 'var(--text-3)' }}
                aria-label={t.kbHoverNewDocTip}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                const rect = e.currentTarget.getBoundingClientRect();
                setContextMenu({ entry, x: rect.right, y: rect.bottom + 4 });
              }}
              className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle-hover)] shrink-0"
              style={{ color: 'var(--text-3)' }}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      }

      return (
        <div key={entry.relPath} className="relative ap-doc-tree-branch">
          {showInsertBefore && (
            <div
              className="pointer-events-none absolute left-2 right-2 -top-[1px] h-[2px] rounded-full z-20"
              style={{ background: 'var(--accent)' }}
            >
              <span
                className="w-2 h-2 rounded-full absolute -left-0.5 -top-[3px]"
                style={{ background: 'var(--accent)' }}
              />
            </div>
          )}

          {rowMainContent}

          {showInsertAfter && (
            <div
              className="pointer-events-none absolute left-2 right-2 -bottom-[1px] h-[2px] rounded-full z-20"
              style={{ background: 'var(--accent)' }}
            >
              <span
                className="w-2 h-2 rounded-full absolute -left-0.5 -top-[3px]"
                style={{ background: 'var(--accent)' }}
              />
            </div>
          )}

          {entry.isDir && isExpanded && (
            <div
              className="ap-doc-tree-children"
              style={{ '--tree-guide-x': `${14 + depth * 14}px` } as React.CSSProperties}
            >
              {isCreatingInsideThis && renderInlineTreeRow(depth + 1)}
              {children.length > 0 ? (
                renderTreeNodes(children, depth + 1)
              ) : (
                !isCreatingInsideThis && (
                  <div
                    className="py-1 text-[11.5px] select-none"
                    style={{
                      paddingLeft: `${8 + (depth + 1) * 14 + 18}px`,
                      color: 'var(--text-4)',
                    }}
                  >
                    {t.kbTreeEmptyFolder}
                  </div>
                )
              )}
            </div>
          )}
        </div>
      );
    });

  const cycleSortBy = () => {
    const idx = SORT_CYCLE.indexOf(sortBy);
    const next = SORT_CYCLE[(idx + 1) % SORT_CYCLE.length];
    void updateConfig({ docsSortBy: next });
  };

  let sortTooltip: string = t.kbSortUpdated;
  let sortLabelShort: string = t.kbSortUpdatedShort;
  if (sortBy === 'manual') {
    sortTooltip = t.kbSortManual;
    sortLabelShort = t.kbSortManualShort;
  } else if (sortBy === 'name') {
    sortTooltip = t.kbSortName;
    sortLabelShort = t.kbSortNameShort;
  }

  let saveStateLabel: string = t.kbSaved;
  if (saveState === 'saving') {
    saveStateLabel = t.kbSaving;
  } else if (saveState === 'dirty') {
    saveStateLabel = t.kbUnsaved;
  }

  let statsTriggerLabel: string = t.kbWords(docStats.words, docStats.readMinutes);
  if (selectionStats) {
    statsTriggerLabel = zh
      ? `已选 ${selectionStats.words} 字`
      : `${selectionStats.words} selected`;
  }

  /** 仅在命令面板开启时按需组装知识库专属命令列表，面板关闭时零额外开销 */
  const docCommands = useMemo<DocCommandItem[]>(() => {
    if (!docCommandPaletteOpen) return [];
    const hasActiveDoc = Boolean(activeDocPath && !isActivePlanet);
    const isPinnedActive = Boolean(activeDocPath && pinnedDocs.includes(activeDocPath));
    const canFoldVisual = hasActiveDoc && hasVisualEditor;
    const canFoldSource = hasActiveDoc && (isSourceEdit || isPreviewSource);
    const canFoldAny = canFoldVisual || canFoldSource;

    let pinLabel: string = t.kbPin;
    if (isPinnedActive) {
      pinLabel = t.kbUnpin;
    }

    const defaultCreateDir = resolveDefaultCreateTargetDir();
    const items: DocCommandItem[] = [
      // 打开本地文件夹 / 文档
      ...(isTauriRuntime()
        ? [
            {
              id: 'open-local-folder',
              category: 'view' as const,
              label: t.kbOpenFolder,
              description: zh ? '原地浏览并编辑本地项目或笔记文件夹' : 'Open & edit a local folder in place',
              shortcut: 'Mod+Shift+O',
              keywords: ['open', 'folder', 'dir', 'mount', 'local', 'dk', 'wjj', '打开', '文件夹', '目录'],
              icon: <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />,
              run: () => void handleOpenDocRoot('folder'),
            },
            {
              id: 'open-local-file',
              category: 'view' as const,
              label: t.kbOpenFile,
              description: zh ? '直接打开本地单篇 Markdown / PDF 文档' : 'Open a local Markdown / PDF file',
              shortcut: 'Mod+O',
              keywords: ['open', 'file', 'doc', 'markdown', 'local', 'dk', 'wd', '打开', '文档'],
              icon: <FileText className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />,
              run: () => void handleOpenDocRoot('file'),
            },
          ]
        : []),
      // 编辑与排版
      {
        id: 'format-doc',
        category: 'edit',
        label: zh ? '一键排版美化' : 'Format Markdown',
        description: zh ? '自动整理标题、列表与表格间距' : 'Normalize headings, lists & tables',
        keywords: ['format', 'prettier', 'pb', 'paiban', '排版', '格式化', '美化'],
        icon: <AlignLeft className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />,
        disabled: !hasActiveDoc,
        run: () => handleFormatDocument(),
      },
      {
        id: 'find-in-doc',
        category: 'edit',
        label: zh ? '文内查找' : 'Find in Document',
        shortcut: 'Mod+F',
        keywords: ['find', 'search', 'cz', 'chazhao', '查找', '搜索'],
        icon: <Search className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc,
        run: () => openFindBar(false),
      },
      {
        id: 'replace-in-doc',
        category: 'edit',
        label: zh ? '文内查找与替换' : 'Find & Replace in Document',
        shortcut: isMacShortcutPlatform() ? 'Mod+Alt+F' : 'Mod+H',
        keywords: ['replace', 'find', 'th', 'tihuan', '替换'],
        icon: <Search className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc,
        run: () => openFindBar(true),
      },
      {
        id: 'search-all-docs',
        category: 'edit',
        label: zh ? '全库文档全文搜索' : 'Search All Documents',
        shortcut: 'Mod+Shift+F',
        keywords: ['global', 'search', 'ss', 'qw', '全文搜索', '全库'],
        icon: <Search className="w-3.5 h-3.5" />,
        run: () => {
          setFocusMode(false);
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              treeSearchInputRef.current?.focus();
              treeSearchInputRef.current?.select();
            });
          });
        },
      },
      {
        id: 'open-history',
        category: 'edit',
        label: zh ? '查看本地历史版本 (Diff)' : 'Local Version History (Diff)',
        keywords: ['history', 'diff', 'snapshot', 'ls', 'lishi', '历史', '快照', '版本'],
        icon: <History className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc,
        run: () => {
          if (hasVisualEditor && editorControlRef.current?.isDirty()) {
            editorControlRef.current.flush();
          }
          setHistoryModalOpen(true);
        },
      },
      {
        id: 'toggle-pin-doc',
        category: 'edit',
        label: pinLabel,
        keywords: ['pin', 'star', 'favorite', 'sc', 'shoucang', '收藏', '置顶'],
        icon: <Star className="w-3.5 h-3.5" />,
        active: isPinnedActive,
        disabled: !hasActiveDoc,
        run: () => {
          if (activeDocPath) void togglePinDoc(activeDocPath);
        },
      },

      // 视图与专注模式
      {
        id: 'open-knowledge-planet',
        category: 'view',
        label: zh ? '打开知识星球（引用图谱）' : 'Open Knowledge Planet Graph',
        keywords: ['planet', 'graph', 'link', 'zsxq', 'xq', '星图', '知识星球', '关系图谱', '双链'],
        icon: <PlanetOrbitIcon className="w-3.5 h-3.5" />,
        active: isActivePlanet,
        run: () => void handleOpenPlanet(),
      },
      {
        id: 'toggle-view-edit',
        category: 'view',
        label: zh ? '切换 查看 ⇄ 编辑模式' : 'Toggle View / Edit Mode',
        shortcut: 'Mod+Shift+E',
        keywords: ['view', 'edit', 'mode', 'ck', 'bj', '查看', '编辑', '阅读'],
        icon: <Pencil className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc,
        run: () => {
          if (displayMode === 'view') {
            switchDocDisplayMode('edit', false);
            requestAnimationFrame(() => editorControlRef.current?.focus());
          } else {
            switchDocDisplayMode('view');
          }
        },
      },
      {
        id: 'toggle-source-mode',
        category: 'view',
        label: zh ? '切换 可视化 ⇄ Markdown 源码' : 'Toggle Visual / Markdown Source',
        shortcut: 'Mod+/',
        keywords: ['source', 'markdown', 'codemirror', 'ym', 'yuanma', '源码', '纯文本'],
        icon: <FileCode2 className="w-3.5 h-3.5" />,
        active: editSourceMode,
        disabled: !hasActiveDoc,
        run: () => {
          if (displayMode === 'edit' || displayMode === 'preview') {
            switchDocDisplayMode(displayMode, !editSourceMode);
          } else {
            switchDocDisplayMode('edit', true);
          }
        },
      },
      {
        id: 'toggle-split-preview',
        category: 'view',
        label: zh ? '开关双栏实时预览' : 'Toggle Split Live Preview',
        shortcut: 'Mod+Alt+P',
        keywords: ['preview', 'split', 'yl', 'yulan', '预览', '分屏'],
        icon: <Columns2 className="w-3.5 h-3.5" />,
        active: displayMode === 'preview',
        disabled: !hasActiveDoc,
        run: () => switchDocDisplayMode(displayMode === 'preview' ? 'edit' : 'preview'),
      },
      {
        id: 'toggle-secondary-pane',
        category: 'view',
        label: zh ? '开关右侧双文档对照' : 'Toggle Side-by-Side Compare',
        shortcut: 'Mod+Shift+\\',
        keywords: ['compare', 'secondary', 'dual', 'dz', 'duizhao', '双文档', '对照'],
        icon: <Columns2 className="w-3.5 h-3.5" />,
        active: isSecondaryPaneOpen,
        disabled: !hasActiveDoc,
        run: () => {
          if (isSecondaryPaneOpen) {
            handleCloseSecondaryPane();
          } else {
            patchViewState('knowledge', { secondaryDocPath: '' });
          }
        },
      },
      {
        id: 'toggle-sidebar',
        category: 'view',
        label: zh ? '折叠 / 展开左侧目录树' : 'Toggle Sidebar Tree',
        shortcut: 'Mod+Shift+L',
        keywords: ['sidebar', 'tree', 'focus', 'ml', 'cl', '目录树', '侧栏'],
        icon: focusMode ? (
          <PanelLeftOpen className="w-3.5 h-3.5" />
        ) : (
          <PanelLeftClose className="w-3.5 h-3.5" />
        ),
        active: focusMode,
        run: () => setFocusMode((v) => !v),
      },
      {
        id: 'toggle-toc',
        category: 'view',
        label: zh ? '显示 / 隐藏右侧大纲目录' : 'Toggle Outline / TOC',
        keywords: ['toc', 'outline', 'dg', 'dagang', '大纲', '目录'],
        icon: <ListTree className="w-3.5 h-3.5" />,
        active: showToc,
        disabled: !hasActiveDoc,
        run: () => setShowToc((v) => !v),
      },
      {
        id: 'toggle-wide-width',
        category: 'view',
        label: zh ? '宽幅写作画布' : 'Wide Canvas Width',
        keywords: ['wide', 'width', 'kf', 'kuanfu', '宽幅', '画布'],
        icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
        active: wideWidth,
        run: () => patchViewState('knowledge', { wideWidth: !wideWidth }),
      },
      {
        id: 'toggle-line-numbers',
        category: 'view',
        label: zh ? '源码模式显示行号' : 'Source Editor Line Numbers',
        keywords: ['line', 'number', 'hh', 'hanghao', '行号'],
        icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
        active: showLineNumbers,
        run: () => patchViewState('knowledge', { showLineNumbers: !showLineNumbers }),
      },
      {
        id: 'toggle-tabs-bar',
        category: 'view',
        label: zh ? '显示 / 隐藏顶部文档标签栏' : 'Show / Hide Document Tabs Bar',
        keywords: ['tabs', 'bar', 'bq', 'biaoqian', '标签栏'],
        icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
        active: !tabsHidden,
        run: () => patchViewState('knowledge', { tabsHidden: !tabsHidden }),
      },
      {
        id: 'toggle-cjk-spacing',
        category: 'view',
        label: zh ? '排版自动补充中英文空格' : 'Auto Space CJK & Latin on Format',
        keywords: ['pangu', 'cjk', 'space', 'kg', '空格', '中英文'],
        icon: <AlignLeft className="w-3.5 h-3.5" />,
        active: formatSpaceCjkLatin,
        run: () => patchViewState('knowledge', { formatSpaceCjkLatin: !formatSpaceCjkLatin }),
      },
      {
        id: 'open-shortcuts-help',
        category: 'view',
        label: zh ? '打开快捷键速查表' : 'Open Keyboard Shortcuts Reference',
        shortcut: 'Mod+Shift+?',
        keywords: ['shortcut', 'hotkey', 'help', 'kjj', '快捷键', '帮助'],
        icon: <Keyboard className="w-3.5 h-3.5" />,
        run: () => setShortcutsModalOpen(true),
      },

      // 章节折叠与导航
      {
        id: 'unfold-all-headings',
        category: 'fold',
        label: zh ? '展开全部折叠章节' : 'Unfold All Sections',
        keywords: ['unfold', 'expand', 'all', 'zk', 'zhankai', '展开', '折叠'],
        icon: <UnfoldVertical className="w-3.5 h-3.5" />,
        disabled: !canFoldAny,
        run: () => {
          if (canFoldVisual) {
            editorControlRef.current?.unfoldAllHeadings();
          } else if (canFoldSource) {
            activeCmRef.current?.unfoldAllSections();
          }
        },
      },
      {
        id: 'fold-headings-h2',
        category: 'fold',
        label: zh ? '折叠所有二级及以下章节 (H2–H6)' : 'Fold H2–H6 Sections',
        keywords: ['fold', 'collapse', 'h2', 'zd', 'zhedie', '折叠', '收起'],
        icon: <FoldVertical className="w-3.5 h-3.5" />,
        disabled: !canFoldAny,
        run: () => {
          if (canFoldVisual) {
            editorControlRef.current?.foldHeadingsToLevel(2);
          } else if (canFoldSource) {
            activeCmRef.current?.foldAllSections();
          }
        },
      },
      {
        id: 'fold-headings-h3',
        category: 'fold',
        label: zh ? '折叠所有三级及以下章节 (H3–H6)' : 'Fold H3–H6 Sections',
        keywords: ['fold', 'collapse', 'h3', 'zd', 'zhedie', '折叠', '收起'],
        icon: <FoldVertical className="w-3.5 h-3.5" />,
        disabled: !canFoldVisual,
        run: () => editorControlRef.current?.foldHeadingsToLevel(3),
      },
      {
        id: 'scroll-to-top',
        category: 'fold',
        label: zh ? '滚动回到文档顶部' : 'Scroll to Top',
        keywords: ['top', 'scroll', 'db', 'dingbu', '顶部'],
        icon: <LocateFixed className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc,
        run: () => {
          if (hasVisualEditor) {
            editorControlRef.current?.scrollToTop();
          } else if (isSourceEdit || isPreviewSource) {
            activeCmRef.current?.setScrollRatio(0);
          } else {
            viewerScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
          }
        },
      },

      // 复制与导出
      {
        id: 'copy-markdown',
        category: 'export',
        label: t.kbCopyMd,
        keywords: ['copy', 'markdown', 'fz', 'fuzhi', '复制'],
        icon: <Copy className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc,
        run: () => {
          const latest = editorControlRef.current?.flush() ?? contentRef.current;
          void navigator.clipboard?.writeText(latest).then(() => {
            pushToast(t.kbCopiedMd, 'ok');
          });
        },
      },
      {
        id: 'open-theme-export-preview',
        category: 'export',
        label: t.docPublishPreviewMenu,
        description: zh ? '切换 11 套主题实时预览，导出长图、PDF、HTML 或公众号富文本' : 'Preview & export in 11 themes',
        keywords: [
          'theme',
          'skin',
          'export',
          'preview',
          'pdf',
          'html',
          'png',
          'wechat',
          '排版',
          '导出',
          '预览',
          '长图',
          '公众号',
          '富文本',
          '主题',
          '诗境',
        ],
        icon: <Palette className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />,
        disabled: !hasActiveDoc || isActivePdf,
        run: () => openExportPreviewModal(),
      },
      {
        id: 'copy-rich-text',
        category: 'export',
        label: zh ? '复制为富文本（带排版格式）' : 'Copy as Rich Text',
        keywords: ['copy', 'rich', 'html', 'wechat', 'fwb', '富文本', '公众号'],
        icon: <Copy className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc || isActivePdf,
        run: () => void handleCopyRichText(),
      },
      {
        id: 'export-md',
        category: 'export',
        label: t.kbExportMd,
        keywords: ['export', 'markdown', 'md', 'dc', 'daochu', '导出'],
        icon: <Download className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc,
        run: () => {
          if (!activeDocPath) return;
          void flushSave().then(async () => {
            const dest = await storageApi.exportDocFile(activeDocPath);
            if (dest) pushToast(t.kbExportedMd(dest), 'ok');
          });
        },
      },
      {
        id: 'export-pdf',
        category: 'export',
        label: t.kbExportPdf,
        keywords: ['export', 'pdf', 'print', 'dc', 'daochu', '导出'],
        icon: <FileText className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc || isActivePdf || exportingPdf || exportingAsset,
        run: () => void handleExportPdf(),
      },
      {
        id: 'export-html',
        category: 'export',
        label: zh ? '导出独立 HTML' : 'Export Standalone HTML',
        keywords: ['export', 'html', 'web', 'dc', 'daochu', '导出'],
        icon: <FileCode2 className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc || isActivePdf || exportingPdf || exportingAsset,
        run: () => void handleExportHtml(),
      },
      {
        id: 'export-png-desktop',
        category: 'export',
        label: zh ? '导出高清长图（当前主题 · 桌面宽版）' : 'Export Long PNG (Desktop)',
        keywords: ['export', 'png', 'image', 'desktop', 'ct', '长图', '图片'],
        icon: <ImageIcon className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc || isActivePdf || exportingPdf || exportingAsset,
        run: () => void handleExportLongPng(resolveCurrentThemeMode(), activeSkin, 'desktop'),
      },
      {
        id: 'export-png-mobile',
        category: 'export',
        label: zh ? '导出高清长图（当前主题 · 手机竖版）' : 'Export Long PNG (Mobile)',
        keywords: ['export', 'png', 'image', 'mobile', 'phone', 'ct', '长图', '手机'],
        icon: <ImageIcon className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc || isActivePdf || exportingPdf || exportingAsset,
        run: () => void handleExportLongPng(resolveCurrentThemeMode(), activeSkin, 'mobile'),
      },

      // 全局古典诗境一键切换（11 套）
      ...POETIC_THEMES.map((preset) => ({
        id: `switch-skin-${preset.id}`,
        category: 'view' as const,
        label: t.poeticSkinSwitchAction(zh ? preset.nameZh : preset.nameEn),
        description: zh ? `${preset.groupZh} · ${preset.taglineZh}` : preset.taglineEn,
        keywords: [
          'theme',
          'skin',
          preset.id,
          preset.nameZh,
          preset.nameEn.toLowerCase(),
          preset.groupZh,
          '主题',
          '诗境',
          '换肤',
        ],
        icon: (
          <span
            className="w-2.5 h-2.5 rounded-full inline-block"
            style={{ background: preset.accent }}
          />
        ),
        run: () => {
          void updateConfig({ uiSkin: preset.id });
          pushToast(t.poeticSkinSwitched(getPoeticThemeName(preset.id, lang)), 'ok');
        },
      })),

      // 内置模板新建
      ...(
        [
          ['blank', t.kbTplBlank, ['new', 'blank', 'xj', 'kb', '空白', '新建']],
          ['daily', t.kbTplDaily, ['new', 'daily', 'rj', 'rc', '日常', '日志', '模板']],
          ['meeting', t.kbTplMeeting, ['new', 'meeting', 'hy', 'jy', '会议', '纪要', '模板']],
          ['tech', t.kbTplTech, ['new', 'tech', 'design', 'spec', 'js', 'fa', '技术', '方案', '模板']],
          [
            'troubleshoot',
            t.kbTplTroubleshoot,
            ['new', 'incident', 'postmortem', 'gz', 'pc', 'fp', '故障', '排查', '复盘', '模板'],
          ],
          ['reading', t.kbTplReading, ['new', 'reading', 'book', 'paper', 'ds', 'bj', '读书', '论文', '笔记', '模板']],
        ] as Array<[DocTemplateKind, string, string[]]>
      ).map(([kind, label, keywords]) => ({
        id: `new-tpl-${kind}`,
        category: 'template' as const,
        label: zh ? `新建：${label}` : `New: ${label}`,
        keywords,
        icon: <FilePlus className="w-3.5 h-3.5" />,
        run: () => startInlineNewDoc(defaultCreateDir, kind),
      })),

      // `_templates/` 自定义模板新建
      ...customTemplateEntries.map((tplEntry) => {
        const cleanName = stripMdExtension(tplEntry.name);
        return {
          id: `new-custom-tpl-${tplEntry.relPath}`,
          category: 'template' as const,
          label: zh ? `新建自定义模板：${cleanName}` : `New Custom: ${cleanName}`,
          description: tplEntry.relPath,
          keywords: ['template', 'custom', 'mb', 'moban', '模板', cleanName.toLowerCase()],
          icon: <FileText className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />,
          run: () => void startInlineNewDocFromCustomTemplate(defaultCreateDir, tplEntry),
        };
      }),
    ];

    return items;
  }, [
    activeDocPath,
    activeParentDir,
    activeSkin,
    customTemplateEntries,
    displayMode,
    docCommandPaletteOpen,
    editSourceMode,
    exportingAsset,
    exportingPdf,
    flushSave,
    focusMode,
    formatSpaceCjkLatin,
    handleCloseSecondaryPane,
    handleCopyRichText,
    handleExportHtml,
    handleExportLongPng,
    handleExportPdf,
    handleFormatDocument,
    handleOpenDocRoot,
    hasVisualEditor,
    isActivePdf,
    isPreviewSource,
    isSecondaryPaneOpen,
    isSourceEdit,
    lang,
    openExportPreviewModal,
    patchViewState,
    pinnedDocs,
    pushToast,
    resolveDefaultCreateTargetDir,
    setFocusMode,
    updateConfig,
    setShowToc,
    showLineNumbers,
    showToc,
    startInlineNewDoc,
    startInlineNewDocFromCustomTemplate,
    switchDocDisplayMode,
    t,
    tabsHidden,
    togglePinDoc,
    wideWidth,
    zh,
  ]);

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left Directory Tree Sidebar (L1 Frosted Panel) */}
      {!focusMode && (
        <>
          <aside
            ref={treeAsideRef}
            onDragOver={(e) => {
              if (isTauriRuntime()) return;
              if (e.dataTransfer?.types.includes('Files')) {
                e.preventDefault();
                setExternalDropIntent(resolveSidebarDropIntent({ x: e.clientX, y: e.clientY }));
              }
            }}
            onDragLeave={(e) => {
              if (isTauriRuntime()) return;
              if (!treeAsideRef.current?.contains(e.relatedTarget as Node | null)) {
                setExternalDropIntent(null);
              }
            }}
            onDrop={(e) => {
              if (!isTauriRuntime()) {
                void handleBrowserExternalDrop(e);
              }
            }}
            className="shrink-0 h-full flex flex-col overflow-hidden relative"
            style={{
              width: `${sidebarWidth}px`,
              borderRight: '0.5px solid var(--hairline-soft)',
            }}
          >
            {/* Tree Header（精简顶栏：去掉顶部 4 个操作按钮，统一通过左侧分区右键与更多图标操作） */}
            <div
              className="px-3 pb-2.5 space-y-2 shrink-0"
              style={{ borderBottom: '1px solid var(--hairline-soft)' }}
            >
              <div
                data-tauri-drag-region="deep"
                className="pt-3.5 flex items-center justify-between gap-2 select-none"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <BookOpen className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
                  <h1 className="text-[14px] font-semibold truncate">{t.kbTitle}</h1>
                </div>

                <div className="flex items-center gap-1 shrink-0" data-tauri-drag-region="false">
                  <button
                    type="button"
                    title={t.kbPlanetOpenTip}
                    aria-label={t.kbPlanetTitle}
                    onClick={() => void handleOpenPlanet()}
                    className="h-6 px-2 rounded-[7px] inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ap-ease hover:bg-[var(--bg-subtle-hover)]"
                    style={{
                      background: isActivePlanet ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      color: isActivePlanet ? 'var(--accent)' : 'var(--text-2)',
                    }}
                  >
                    <PlanetOrbitIcon className="w-3.5 h-3.5 shrink-0" />
                    <span>{t.kbPlanetShort}</span>
                  </button>
                  {activeDocPath && !isActivePlanet && (
                    <button
                      type="button"
                      title={t.kbTreeLocateActive}
                      onClick={handleLocateActiveDoc}
                      className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] ap-ease"
                      style={{ color: 'var(--text-3)' }}
                      aria-label={t.kbTreeLocateActive}
                    >
                      <LocateFixed className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    title={t.kbTreeCollapseAll}
                    disabled={!hasExpandedFolders}
                    onClick={handleCollapseAllFolders}
                    className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-35 ap-ease"
                    style={{ color: 'var(--text-3)' }}
                    aria-label={t.kbTreeCollapseAll}
                  >
                    <ChevronsDownUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title={sortTooltip}
                    onClick={cycleSortBy}
                    className="px-2 py-0.5 rounded-[6px] inline-flex items-center gap-1 text-[11px] font-medium hover:bg-[var(--bg-subtle-hover)] shrink-0 ap-ease"
                    style={{
                      background: sortBy === 'manual' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      color: sortBy === 'manual' ? 'var(--accent)' : 'var(--text-3)',
                    }}
                  >
                    <ArrowUpDown className="w-3 h-3" />
                    <span>{sortLabelShort}</span>
                  </button>
                </div>
              </div>

            <div className="relative">
              <Search
                className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--text-4)' }}
              />
              <input
                ref={treeSearchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && searchQuery) {
                    e.stopPropagation();
                    setSearchQuery('');
                  }
                }}
                placeholder={t.kbSearchPh}
                className="ap-input w-full pl-8 pr-7 py-1.5 text-[13px]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="w-4 h-4 rounded-full inline-flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--text-4)' }}
                  aria-label={zh ? '清空搜索' : 'Clear search'}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          {/* 上下独立双分区目录树（锚点工作区 + 外部工作区）与全文检索视图 */}
          <div
            ref={treeScrollRef}
            role="tree"
            aria-label={t.kbTitle}
            tabIndex={0}
            onKeyDown={handleTreeKeyDown}
            className="flex-1 min-h-0 flex flex-col overflow-hidden outline-none"
          >
            {(() => {
              const isSearching = searchQuery.trim().length > 0;
              const isCreatingAtRoot =
                Boolean(inlineEdit) &&
                (inlineEdit?.mode === 'new-doc' || inlineEdit?.mode === 'new-folder') &&
                inlineEdit?.parentDir === '';

              if (loadingTree) {
                return (
                  <div className="py-8 text-center text-[12px]" style={{ color: 'var(--text-4)' }}>
                    …
                  </div>
                );
              }

              if (isSearching) {
                const matchedExternalGroups = externalRootTrees.filter(
                  (ext) =>
                    ext.root.available &&
                    (ext.nodes.length > 0 || Boolean(ext.singleFileMatched)),
                );
                const hasAnyFilenameMatches =
                  treeNodes.length > 0 || matchedExternalGroups.length > 0;
                return (
                  <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-3.5 pb-6">
                    {/* 上半区：文件名匹配目录树（含锚点工作区与全部已挂载外部根） */}
                    <div className="space-y-1">
                      <div
                        className="px-2 text-[12px] font-semibold"
                        style={{ color: 'var(--text-4)' }}
                      >
                        {t.kbTreeFilenameMatches(filenameMatchCount)}
                      </div>
                      {hasAnyFilenameMatches ? (
                        <div className="space-y-2">
                          {treeNodes.length > 0 && (
                            <div className="space-y-0.5">
                              <div
                                className="px-2 py-0.5 text-[11px] font-medium truncate"
                                style={{ color: 'var(--text-4)' }}
                              >
                                {t.kbWorkspaceRootLabel}
                              </div>
                              {renderTreeNodes(treeNodes, 0)}
                            </div>
                          )}
                          {matchedExternalGroups.map((ext) => (
                            <div key={`search-ext:${ext.root.id}`} className="space-y-0.5">
                              <div
                                className="px-2 py-0.5 text-[11px] font-medium truncate"
                                style={{ color: 'var(--text-4)' }}
                                title={ext.root.path}
                              >
                                {ext.displayName}
                              </div>
                              {ext.root.kind === 'folder' && renderTreeNodes(ext.nodes, 0)}
                              {ext.root.kind === 'file' &&
                                ext.singleFileMatched &&
                                renderTreeNodes(
                                  [{ entry: ext.singleFileMatched, children: [] }],
                                  0,
                                )}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="px-2 py-1.5 text-[11.5px]" style={{ color: 'var(--text-4)' }}>
                          {t.kbTreeNoFilenameMatch}
                        </div>
                      )}
                    </div>

                    {/* 下半区：Rust 全文索引正文命中摘要 */}
                    <div
                      className="pt-2.5 space-y-1.5"
                      style={{ borderTop: '1px solid var(--hairline-soft)' }}
                    >
                      <div
                        className="px-2 text-[12px] font-semibold flex items-center justify-between"
                        style={{ color: 'var(--text-4)' }}
                      >
                        <span>{t.kbTreeContentMatches(contentSearchHits.length)}</span>
                        {contentSearching && (
                          <span className="text-[10px] font-normal">
                            {t.kbTreeSearchingContent}
                          </span>
                        )}
                      </div>

                      {!contentSearching && contentSearchHits.length === 0 ? (
                        <div className="px-2 py-1.5 text-[11.5px]" style={{ color: 'var(--text-4)' }}>
                          {t.kbTreeNoContentMatch}
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {contentSearchHits.map((hit) => {
                            const hitTitle = stripDocExtension(hit.name);
                            const parsedHit = parseVirtualDocPath(hit.relPath);
                            let hitLocationLabel = '';
                            if (parsedHit.rootId) {
                              const rLabel =
                                rootDisplayNames[parsedHit.rootId] ?? parsedHit.rootId;
                              const innerParent = getParentRelPath(parsedHit.relPath);
                              hitLocationLabel = innerParent
                                ? `${rLabel}/${innerParent}/`
                                : rLabel;
                            } else {
                              const wsParent = getParentRelPath(hit.relPath);
                              if (wsParent) hitLocationLabel = `${wsParent}/`;
                            }
                            const isActiveHit = activeDocPath === hit.relPath;
                            return (
                              <button
                                key={`ft:${hit.relPath}`}
                                type="button"
                                onClick={(e) => {
                                  if (e.altKey && activeDocPath && !isActivePlanet) {
                                    openSecondaryCompareDoc(hit.relPath);
                                  } else {
                                    void handleOpenFullTextHit(hit);
                                  }
                                }}
                                className={`relative w-full text-left px-2.5 py-1.5 rounded-[8px] ap-ease space-y-0.5 ${
                                  isActiveHit ? '' : 'hover:bg-[var(--bg-subtle)]'
                                }`}
                                style={isActiveHit ? { background: 'var(--sel)' } : undefined}
                              >
                                {isActiveHit && (
                                  <span
                                    aria-hidden="true"
                                    className="pointer-events-none absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full"
                                    style={{ background: 'var(--accent)' }}
                                  />
                                )}
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <FileText
                                    className="w-3.5 h-3.5 shrink-0"
                                    style={{
                                      color: isActiveHit ? 'var(--accent)' : 'var(--text-3)',
                                    }}
                                  />
                                  <span
                                    className="text-[12px] font-medium truncate"
                                    style={{
                                      color: isActiveHit ? 'var(--accent)' : 'var(--text-1)',
                                    }}
                                  >
                                    {hitTitle}
                                  </span>
                                </div>
                                {hitLocationLabel && (
                                  <div
                                    className="pl-5 text-[10.5px] truncate"
                                    style={{ color: 'var(--text-4)' }}
                                  >
                                    {hitLocationLabel}
                                  </div>
                                )}
                                {hit.snippet && (
                                  <div
                                    className="pl-5 text-[11.5px] leading-snug line-clamp-2"
                                    style={{ color: 'var(--text-2)' }}
                                  >
                                    {renderHighlightedSnippet(hit.snippet, searchQuery)}
                                  </div>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              }

              // 固定上下独立双分区：「锚点工作区」（上，自有知识库）与「外部工作区」（下，外部打开、绝不同步远端）
              const wsExpanded = !collapsedRoots['__workspace__'] || isCreatingAtRoot;
              const isCreatingInsideExternal =
                Boolean(inlineEdit) &&
                (inlineEdit?.mode === 'new-doc' || inlineEdit?.mode === 'new-folder') &&
                isExternalVirtualPath(inlineEdit?.parentDir);
              const extSectionExpanded =
                !collapsedRoots['__external_section__'] || isCreatingInsideExternal;
              const hasExternalRoots = docRoots.length > 0;
              const showExtResizableSplit = extSectionExpanded && hasExternalRoots;

              const isWorkspaceImportDrop =
                externalDropIntent?.kind === 'import' &&
                !isExternalVirtualPath(externalDropIntent.targetDir);
              const isWsRootDrop =
                (dropIntent?.kind === 'inside' && dropIntent.dirRelPath === '') ||
                (isWorkspaceImportDrop && externalDropIntent.targetDir === '');
              const isExternalMountDrop = externalDropIntent?.kind === 'mount';
              const isExternalDirImportDrop =
                externalDropIntent?.kind === 'import' &&
                isExternalVirtualPath(externalDropIntent.targetDir);

              let workspaceSectionClass = 'flex flex-col overflow-hidden shrink-0';
              if (wsExpanded) {
                workspaceSectionClass = 'flex-1 min-h-0 flex flex-col overflow-hidden';
              }

              let externalSectionClass = 'flex flex-col overflow-hidden shrink-0';
              let externalSectionStyle: React.CSSProperties | undefined;
              if (extSectionExpanded && hasExternalRoots) {
                if (!wsExpanded) {
                  externalSectionClass = 'flex-1 min-h-0 flex flex-col overflow-hidden';
                } else {
                  externalSectionStyle = {
                    height: `${externalSectionHeight}px`,
                    maxHeight: '65%',
                  };
                }
              }

              const openSectionMenuAt = (
                section: 'workspace' | 'external',
                x: number,
                y: number,
              ) => {
                closeAllPopovers();
                setTemplateMenuExpanded(false);
                setSectionMenu({ section, x, y });
              };

              return (
                <>
                  {/* 收藏置顶区（紧凑常驻于双分区上方） */}
                  {pinnedEntries.length > 0 && (
                    <div
                      className="shrink-0 px-2 pt-2 pb-1.5 max-h-[140px] overflow-y-auto"
                      style={{ borderBottom: '1px solid var(--hairline-soft)' }}
                    >
                      <div
                        className="px-2 pb-1 text-[11.5px] font-semibold"
                        style={{ color: 'var(--text-4)' }}
                      >
                        {t.kbPinned}
                      </div>
                      <div className="space-y-0.5">
                        {pinnedEntries.map((entry) => {
                          const selected = activeDocPath === entry.relPath;
                          const pinTitle = stripDocExtension(entry.name);
                          return (
                            <button
                              key={`pin:${entry.relPath}`}
                              type="button"
                              title={formatDisplayRelPath(entry.relPath)}
                              onClick={(e) => {
                                if (e.altKey && activeDocPath && !isActivePlanet) {
                                  openSecondaryCompareDoc(entry.relPath);
                                } else {
                                  void selectDoc(entry.relPath);
                                }
                              }}
                              className="w-full flex items-center gap-2 px-2 py-1.5 rounded-[7px] text-left ap-ease"
                              style={{
                                background: selected ? 'var(--accent-soft)' : 'transparent',
                                color: selected ? 'var(--accent)' : 'var(--text-1)',
                              }}
                            >
                              <Star
                                className="w-3.5 h-3.5 shrink-0 fill-current"
                                style={{ color: 'var(--status-orange)' }}
                              />
                              <span className="truncate text-[13px] font-medium">{pinTitle}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 上半独立分区：锚点工作区 */}
                  <section
                    data-kb-drop-section="workspace"
                    className={workspaceSectionClass}
                    style={{
                      outline:
                        isWorkspaceImportDrop && externalDropIntent.targetDir === ''
                          ? '1.5px dashed var(--accent)'
                          : 'none',
                      outlineOffset: '-2px',
                    }}
                  >
                    <div
                      data-doc-root-drop="1"
                      onClick={() =>
                        setCollapsedRoots((prev) => ({
                          ...prev,
                          __workspace__: !prev['__workspace__'],
                        }))
                      }
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        openSectionMenuAt('workspace', e.clientX, e.clientY);
                      }}
                      className="shrink-0 group flex items-center gap-1.5 px-2.5 py-2 cursor-pointer hover:bg-[var(--bg-subtle)] ap-ease select-none"
                      style={{
                        background: isWsRootDrop ? 'var(--accent-soft)' : undefined,
                        color: 'var(--text-2)',
                      }}
                    >
                      <span className="w-4 h-4 inline-flex items-center justify-center shrink-0 opacity-60">
                        {wsExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <Anchor className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                      <span className="flex-1 min-w-0 truncate text-[12.5px] font-semibold">
                        {t.kbWorkspaceRootLabel}
                      </span>
                      {workspaceDocCount > 0 && (
                        <span
                          className="text-[11px] ap-din shrink-0 group-hover:hidden"
                          style={{ color: 'var(--text-4)' }}
                        >
                          {workspaceDocCount}
                        </span>
                      )}
                      <button
                        type="button"
                        title={t.kbHoverNewDocTip}
                        onClick={(e) => {
                          e.stopPropagation();
                          expandAncestorDirs('');
                          startInlineNewDoc('', 'blank');
                        }}
                        className="w-5 h-5 rounded-[5px] hidden group-hover:inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] shrink-0"
                        style={{ color: 'var(--text-3)' }}
                        aria-label={t.kbHoverNewDocTip}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        data-kb-popover-trigger="1"
                        title={t.kbWorkspaceRootLabel}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (sectionMenu?.section === 'workspace') {
                            closeAllPopovers();
                            return;
                          }
                          const rect = e.currentTarget.getBoundingClientRect();
                          openSectionMenuAt('workspace', rect.right, rect.bottom + 4);
                        }}
                        className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] shrink-0"
                        style={{ color: 'var(--text-3)' }}
                        aria-label={t.kbWorkspaceRootLabel}
                      >
                        <MoreHorizontal className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {isWorkspaceImportDrop && (
                      <div
                        className="mx-2 mb-1 px-2.5 py-1.5 rounded-[7px] text-[11px] font-medium text-center pointer-events-none shrink-0"
                        style={{
                          border: '1px dashed var(--accent)',
                          background: 'var(--accent-soft)',
                          color: 'var(--accent)',
                        }}
                      >
                        {t.kbDropExternalInto(
                          externalDropIntent.targetDir
                            ? formatDisplayRelPath(externalDropIntent.targetDir)
                            : t.kbWorkspaceRootLabel,
                        )}
                      </div>
                    )}

                    {wsExpanded && (
                      <div
                        onContextMenu={(e) => {
                          if ((e.target as HTMLElement | null)?.closest('[data-doc-row-path]')) {
                            return;
                          }
                          e.preventDefault();
                          e.stopPropagation();
                          openSectionMenuAt('workspace', e.clientX, e.clientY);
                        }}
                        className="flex-1 min-h-0 overflow-y-auto px-2 pb-3 space-y-0.5"
                      >
                        {pointerDrag &&
                          !isExternalVirtualPath(pointerDrag.srcRelPath) &&
                          getParentRelPath(pointerDrag.srcRelPath) !== '' && (
                            <div
                              data-doc-root-drop="1"
                              className="mb-1 px-2.5 py-1.5 rounded-[7px] text-[11.5px] text-center select-none"
                              style={{
                                border: '1.5px dashed var(--accent)',
                                background:
                                  dropIntent?.kind === 'inside' && dropIntent.dirRelPath === ''
                                    ? 'var(--accent-soft)'
                                    : 'var(--bg-subtle)',
                                color: 'var(--accent)',
                              }}
                            >
                              {t.kbDropToRoot}
                            </div>
                          )}
                        {isCreatingAtRoot && renderInlineTreeRow(0)}
                        {treeNodes.length > 0 ? (
                          renderTreeNodes(treeNodes, 0)
                        ) : (
                          !isCreatingAtRoot && (
                            <div
                              className="py-4 px-2 text-center text-[11.5px] select-none"
                              style={{ color: 'var(--text-4)' }}
                            >
                              {zh
                                ? '暂无文档，右键或点击「…」新建 / 导入'
                                : 'No docs yet — right-click or use “…” to create or import'}
                            </div>
                          )
                        )}
                      </div>
                    )}
                  </section>

                  {/* 中间水平分隔条（外部工作区有内容且展开时支持拖拽调节上下高度） */}
                  {showExtResizableSplit && wsExpanded ? (
                    <div
                      role="separator"
                      aria-orientation="horizontal"
                      title={t.kbExternalResizeTip}
                      onPointerDown={startExtSectionResize}
                      onDoubleClick={resetExtSectionHeight}
                      className="h-[6px] shrink-0 cursor-row-resize flex items-center group select-none"
                    >
                      <div
                        className="w-full transition-colors duration-150"
                        style={{
                          height: resizingExtSection ? '2px' : '1px',
                          background: resizingExtSection
                            ? 'var(--accent)'
                            : 'var(--hairline-soft)',
                        }}
                      />
                    </div>
                  ) : (
                    <div
                      className="shrink-0"
                      style={{ borderTop: '1px solid var(--hairline-soft)' }}
                    />
                  )}

                  {/* 下半独立分区：外部工作区（固定常驻，严禁上传同步远端） */}
                  <section
                    data-kb-drop-section="external"
                    className={externalSectionClass}
                    style={{
                      ...externalSectionStyle,
                      outline: isExternalMountDrop ? '1.5px dashed var(--accent)' : 'none',
                      outlineOffset: '-2px',
                    }}
                  >
                    <div
                      onClick={() =>
                        setCollapsedRoots((prev) => ({
                          ...prev,
                          __external_section__: !prev['__external_section__'],
                        }))
                      }
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        openSectionMenuAt('external', e.clientX, e.clientY);
                      }}
                      className="shrink-0 group flex items-center gap-1.5 px-2.5 py-2 cursor-pointer hover:bg-[var(--bg-subtle)] ap-ease select-none"
                      style={{
                        background: isExternalMountDrop ? 'var(--accent-soft)' : undefined,
                        color: 'var(--text-2)',
                      }}
                    >
                      <span className="w-4 h-4 inline-flex items-center justify-center shrink-0 opacity-60">
                        {extSectionExpanded ? (
                          <ChevronDown className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronRight className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <FolderOpen
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: 'var(--text-3)' }}
                      />
                      <span className="flex-1 min-w-0 truncate text-[12.5px] font-semibold">
                        {t.kbExternalWorkspaceLabel}
                      </span>
                      {docRoots.length > 0 && (
                        <span
                          className="text-[11px] ap-din shrink-0 group-hover:hidden"
                          style={{ color: 'var(--text-4)' }}
                        >
                          {docRoots.length}
                        </span>
                      )}
                      {isTauriRuntime() && (
                        <button
                          type="button"
                          title={t.kbOpenFolder}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleOpenDocRoot('folder');
                          }}
                          className="w-5 h-5 rounded-[5px] hidden group-hover:inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] shrink-0"
                          style={{ color: 'var(--text-3)' }}
                          aria-label={t.kbOpenFolder}
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        data-kb-popover-trigger="1"
                        title={t.kbExternalWorkspaceLabel}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (sectionMenu?.section === 'external') {
                            closeAllPopovers();
                            return;
                          }
                          const rect = e.currentTarget.getBoundingClientRect();
                          openSectionMenuAt('external', rect.right, rect.bottom + 4);
                        }}
                        className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] shrink-0"
                        style={{ color: 'var(--text-3)' }}
                        aria-label={t.kbExternalWorkspaceLabel}
                      >
                        <MoreHorizontal className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {(isExternalMountDrop || isExternalDirImportDrop) && (
                      <div
                        className="mx-2 mb-1 px-2.5 py-1.5 rounded-[7px] text-[11px] font-medium text-center pointer-events-none shrink-0"
                        style={{
                          border: '1px dashed var(--accent)',
                          background: 'var(--accent-soft)',
                          color: 'var(--accent)',
                        }}
                      >
                        {isExternalDirImportDrop && externalDropIntent?.kind === 'import'
                          ? t.kbDropExternalInto(
                              formatDisplayRelPath(externalDropIntent.targetDir),
                            )
                          : t.kbDropMountExternalHint}
                      </div>
                    )}

                    {extSectionExpanded && (
                      <div
                        onContextMenu={(e) => {
                          if ((e.target as HTMLElement | null)?.closest('[data-doc-row-path]')) {
                            return;
                          }
                          e.preventDefault();
                          e.stopPropagation();
                          openSectionMenuAt('external', e.clientX, e.clientY);
                        }}
                        className={
                          hasExternalRoots
                            ? 'flex-1 min-h-0 overflow-y-auto px-2 pb-3 space-y-1'
                            : 'px-2.5 pb-2.5'
                        }
                      >
                        {!hasExternalRoots ? (
                          <button
                            type="button"
                            onClick={() => void handleOpenDocRoot('folder')}
                            className="w-full py-2.5 px-2.5 rounded-[8px] text-[11.5px] text-center hover:bg-[var(--bg-subtle)] ap-ease select-none cursor-pointer"
                            style={{
                              border: '1px dashed var(--hairline)',
                              color: 'var(--text-4)',
                            }}
                          >
                            {t.kbExternalEmptyDropHint}
                          </button>
                        ) : (
                          externalRootTrees.map((ext) => {
                            const { root, rootVirtualPath, displayName } = ext;

                            // 失效/不可用根：显式补齐 data-doc-row-dir="1" 与不可用标记，防止拖放退化写入工作区
                            if (!root.available) {
                              return (
                                <div
                                  key={`ext-root:${root.id}`}
                                  data-doc-row-path={rootVirtualPath}
                                  data-doc-row-dir="1"
                                  data-doc-root-unavailable="1"
                                  title={`${root.path} (${t.kbRootUnavailable})`}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    closeAllPopovers();
                                    setRootContextMenu({ root, x: e.clientX, y: e.clientY });
                                  }}
                                  className="group flex items-center gap-1.5 px-1.5 py-[6px] rounded-[8px] hover:bg-[var(--bg-subtle)] ap-ease select-none opacity-65"
                                  style={{ color: 'var(--text-3)' }}
                                >
                                  <span className="w-4 shrink-0" />
                                  <AlertTriangle
                                    className="w-3.5 h-3.5 shrink-0"
                                    style={{ color: 'var(--status-orange)' }}
                                  />
                                  <span className="flex-1 min-w-0 truncate text-[12.5px] font-medium line-through">
                                    {displayName}
                                  </span>
                                  <span
                                    className="text-[10px] px-1.5 py-0.5 rounded-[4px] shrink-0"
                                    style={{
                                      background: 'var(--status-orange-soft)',
                                      color: 'var(--status-orange)',
                                    }}
                                  >
                                    {t.kbRootUnavailable}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      closeAllPopovers();
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      setRootContextMenu({
                                        root,
                                        x: rect.right,
                                        y: rect.bottom + 4,
                                      });
                                    }}
                                    className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle-hover)] shrink-0"
                                    style={{ color: 'var(--text-3)' }}
                                  >
                                    <MoreHorizontal className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              );
                            }

                            // 单文件根：平铺展示为单篇文档行，右键保留文档操作与挂载父目录/从侧栏移除
                            if (root.kind === 'file') {
                              const fileEntry = ext.singleFileEntry;
                              if (!fileEntry) return null;
                              const isRenamingSingle =
                                inlineEdit?.mode === 'rename' &&
                                inlineEdit.targetEntry?.relPath === fileEntry.relPath;
                              if (isRenamingSingle) {
                                return (
                                  <div key={`ext-root:${root.id}`} className="space-y-0.5">
                                    {renderInlineTreeRow(0)}
                                  </div>
                                );
                              }
                              const isSelectedFile = activeDocPath === fileEntry.relPath;
                              const isMultiSelectedFile = selectedTreePaths.includes(
                                fileEntry.relPath,
                              );
                              const showSingleFileHighlight = hasMultiSelection
                                ? isMultiSelectedFile
                                : isSelectedFile;
                              const isSecondaryFile = Boolean(
                                secondaryDocPath && secondaryDocPath === fileEntry.relPath,
                              );
                              const isPinnedFile = pinnedDocs.includes(fileEntry.relPath);
                              const isPdfFile = isPdfDocPath(fileEntry.relPath);
                              const isFocusedFile =
                                focusedTreePath === fileEntry.relPath && !showSingleFileHighlight;
                              const isLocatedFile = locatedFlashPath === fileEntry.relPath;
                              let fileIconColor = 'var(--text-3)';
                              if (isPdfFile) {
                                fileIconColor = 'var(--status-red)';
                              } else if (isSelectedFile) {
                                fileIconColor = 'var(--accent)';
                              }
                              const fileRowBg = showSingleFileHighlight ? 'var(--sel)' : undefined;
                              return (
                                <div
                                  key={`ext-root:${root.id}`}
                                  role="treeitem"
                                  aria-selected={showSingleFileHighlight}
                                  data-doc-row-path={fileEntry.relPath}
                                  data-doc-row-dir="0"
                                  title={root.path}
                                  onClick={(e) => {
                                    setFocusedTreePath(fileEntry.relPath);
                                    if (e.metaKey || e.ctrlKey) {
                                      e.preventDefault();
                                      toggleTreeMultiSelect(fileEntry.relPath);
                                      return;
                                    }
                                    if (e.shiftKey) {
                                      e.preventDefault();
                                      rangeTreeMultiSelect(fileEntry.relPath);
                                      return;
                                    }
                                    if (selectedTreePaths.length > 0) setSelectedTreePaths([]);
                                    lastTreeAnchorPathRef.current = fileEntry.relPath;
                                    if (e.altKey && activeDocPath && !isActivePlanet) {
                                      openSecondaryCompareDoc(fileEntry.relPath);
                                    } else {
                                      void selectDoc(fileEntry.relPath);
                                    }
                                  }}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    closeAllPopovers();
                                    setFocusedTreePath(fileEntry.relPath);
                                    if (
                                      selectedTreePaths.length > 0 &&
                                      !selectedTreePaths.includes(fileEntry.relPath)
                                    ) {
                                      setSelectedTreePaths([]);
                                    }
                                    setContextMenu({
                                      entry: fileEntry,
                                      x: e.clientX,
                                      y: e.clientY,
                                    });
                                  }}
                                  className={`relative group flex items-center gap-1.5 px-1.5 py-[6px] rounded-[8px] cursor-pointer ap-ease select-none ${
                                    showSingleFileHighlight ? '' : 'hover:bg-[var(--bg-subtle)]'
                                  } ${isFocusedFile ? 'ap-doc-tree-focused' : ''} ${
                                    isLocatedFile ? 'ap-doc-tree-located' : ''
                                  }`}
                                  style={{
                                    background: fileRowBg,
                                    color: isSelectedFile ? 'var(--accent)' : 'var(--text-1)',
                                  }}
                                >
                                  {showSingleFileHighlight && (
                                    <span
                                      aria-hidden="true"
                                      className="pointer-events-none absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full"
                                      style={{ background: 'var(--accent)' }}
                                    />
                                  )}
                                  <span className="w-4 shrink-0" />
                                  <FileText
                                    className="w-4 h-4 shrink-0"
                                    style={{ color: fileIconColor }}
                                  />
                                  <span className="flex-1 min-w-0 truncate text-[13px] font-medium">
                                    {stripDocExtension(fileEntry.name)}
                                  </span>
                                  {isPdfFile && (
                                    <span
                                      className="text-[10.5px] px-1 rounded-[4px] shrink-0 font-semibold ap-din"
                                      style={{
                                        background: 'var(--status-red-soft)',
                                        color: 'var(--status-red)',
                                      }}
                                    >
                                      PDF
                                    </span>
                                  )}
                                  {isSecondaryFile && (
                                    <span
                                      className="text-[10.5px] px-1 rounded-[4px] shrink-0 font-medium"
                                      style={{
                                        background: 'var(--accent-soft)',
                                        color: 'var(--accent)',
                                      }}
                                    >
                                      {zh ? '对照' : '2nd'}
                                    </span>
                                  )}
                                  {isPinnedFile && (
                                    <Star
                                      className="w-3 h-3 shrink-0 fill-current opacity-75"
                                      style={{ color: 'var(--status-orange)' }}
                                    />
                                  )}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      closeAllPopovers();
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      setContextMenu({
                                        entry: fileEntry,
                                        x: rect.right,
                                        y: rect.bottom + 4,
                                      });
                                    }}
                                    className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle-hover)] shrink-0"
                                    style={{ color: 'var(--text-3)' }}
                                  >
                                    <MoreHorizontal className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              );
                            }

                            // 外部文件夹根
                            const isCreatingInThisRoot =
                              Boolean(inlineEdit) &&
                              (inlineEdit?.mode === 'new-doc' ||
                                inlineEdit?.mode === 'new-folder') &&
                              inlineEdit?.parentDir === rootVirtualPath;
                            const isRootExpanded = !collapsedRoots[root.id] || isCreatingInThisRoot;
                            const isRootDropTarget =
                              (dropIntent?.kind === 'inside' &&
                                dropIntent.dirRelPath === rootVirtualPath) ||
                              (externalDropIntent?.kind === 'import' &&
                                externalDropIntent.targetDir === rootVirtualPath);
                            const isLocatedRoot = locatedFlashPath === rootVirtualPath;

                            return (
                              <div key={`ext-root:${root.id}`} className="space-y-0.5">
                                <div
                                  data-doc-row-path={rootVirtualPath}
                                  data-doc-row-dir="1"
                                  data-doc-root-drop={rootVirtualPath}
                                  title={root.path}
                                  onClick={() => {
                                    setFocusedTreePath(rootVirtualPath);
                                    setCollapsedRoots((prev) => ({
                                      ...prev,
                                      [root.id]: !prev[root.id],
                                    }));
                                  }}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    closeAllPopovers();
                                    setFocusedTreePath(rootVirtualPath);
                                    setRootContextMenu({ root, x: e.clientX, y: e.clientY });
                                  }}
                                  className={`group flex items-center gap-1.5 px-1.5 py-[6px] rounded-[8px] cursor-pointer hover:bg-[var(--bg-subtle)] ap-ease select-none ${
                                    isLocatedRoot ? 'ap-doc-tree-located' : ''
                                  }`}
                                  style={{
                                    background: isRootDropTarget ? 'var(--accent-soft)' : undefined,
                                    outline: isRootDropTarget
                                      ? '1.5px dashed var(--accent)'
                                      : 'none',
                                    color: 'var(--text-2)',
                                  }}
                                >
                                  <span className="w-4 h-4 inline-flex items-center justify-center shrink-0 opacity-60">
                                    {isRootExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5" />
                                    )}
                                  </span>
                                  {isRootExpanded ? (
                                    <FolderOpen
                                      className="w-3.5 h-3.5 shrink-0"
                                      style={{ color: 'var(--accent)' }}
                                    />
                                  ) : (
                                    <Folder
                                      className="w-3.5 h-3.5 shrink-0"
                                      style={{ color: 'var(--text-3)' }}
                                    />
                                  )}
                                  <span className="flex-1 min-w-0 truncate text-[12.5px] font-semibold">
                                    {displayName}
                                  </span>
                                  {ext.totalFileCount > 0 && (
                                    <span
                                      className="text-[11px] ap-din shrink-0 group-hover:hidden"
                                      style={{ color: 'var(--text-4)' }}
                                    >
                                      {ext.totalFileCount}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    title={t.kbHoverNewDocTip}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      expandAncestorDirs(rootVirtualPath);
                                      startInlineNewDoc(rootVirtualPath, 'blank');
                                    }}
                                    className="w-5 h-5 rounded-[5px] hidden group-hover:inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] shrink-0"
                                    style={{ color: 'var(--text-3)' }}
                                    aria-label={t.kbHoverNewDocTip}
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      closeAllPopovers();
                                      const rect = e.currentTarget.getBoundingClientRect();
                                      setRootContextMenu({
                                        root,
                                        x: rect.right,
                                        y: rect.bottom + 4,
                                      });
                                    }}
                                    className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-subtle-hover)] shrink-0"
                                    style={{ color: 'var(--text-3)' }}
                                  >
                                    <MoreHorizontal className="w-3.5 h-3.5" />
                                  </button>
                                </div>

                                {isRootExpanded && (
                                  <div className="space-y-0.5">
                                    {isCreatingInThisRoot && renderInlineTreeRow(1)}
                                    {ext.nodes.length > 0 ? (
                                      renderTreeNodes(ext.nodes, 1)
                                    ) : (
                                      !isCreatingInThisRoot && (
                                        <div
                                          className="py-1 text-[11.5px] select-none"
                                          style={{ paddingLeft: '32px', color: 'var(--text-4)' }}
                                        >
                                          {zh ? '暂无 Markdown / PDF 文档' : 'No Markdown / PDF files'}
                                        </div>
                                      )
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </section>
                </>
              );
            })()}
          </div>

          {/* 目录树多选轻量批量动作条（支持批量移动至指定文件夹与批量删除） */}
          {selectedTreePaths.length > 0 && (
            <div
              className="px-2.5 py-2 shrink-0 space-y-1.5"
              style={{
                borderTop: '1px solid var(--hairline)',
                background: 'color-mix(in srgb, var(--bg-subtle) 72%, var(--bg-card))',
              }}
            >
              <div className="flex items-center justify-between gap-2 text-[11.5px]">
                <span className="font-semibold" style={{ color: 'var(--accent)' }}>
                  {zh
                    ? `已选 ${selectedTreePaths.length} 项`
                    : `${selectedTreePaths.length} selected`}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedTreePaths([])}
                  className="text-[11px] px-1.5 py-0.5 rounded-[5px] hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--text-3)' }}
                >
                  {zh ? '取消' : 'Clear'}
                </button>
              </div>
              <div className="flex items-center gap-1">
                {(() => {
                  const selRootId = getDocRootId(selectedTreePaths[0]);
                  const allSameRoot = selectedTreePaths.every(
                    (p) => getDocRootId(p) === selRootId,
                  );
                  const rootValue = selRootId ? makeExternalRootVirtualPath(selRootId) : '';
                  let rootLabel = zh ? '根目录' : 'Root folder';
                  if (selRootId) {
                    const extName = rootDisplayNames[selRootId] ?? selRootId;
                    const suffix = zh ? '（根目录）' : ' (Root)';
                    rootLabel = `${extName}${suffix}`;
                  }
                  const dirOptions = allSameRoot
                    ? [
                        { value: rootValue, label: rootLabel },
                        ...entries
                          .filter(
                            (e) =>
                              e.isDir &&
                              getDocRootId(e.relPath) === selRootId &&
                              !selectedTreePaths.some(
                                (p) => e.relPath === p || e.relPath.startsWith(`${p}/`),
                              ),
                          )
                          .map((dir) => ({
                            value: dir.relPath,
                            label: selRootId ? parseVirtualDocPath(dir.relPath).relPath : dir.relPath,
                          })),
                      ]
                    : [{ value: '', label: t.kbRootCrossMoveDenied }];
                  return (
                    <GlassSelect
                      value={batchMoveTargetDir}
                      onChange={setBatchMoveTargetDir}
                      disabled={batchBusy || !allSameRoot}
                      size="xs"
                      menuMinWidth={168}
                      className="flex-1 min-w-0"
                      ariaLabel={zh ? '选择目标文件夹' : 'Target folder'}
                      options={dirOptions}
                    />
                  );
                })()}
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => void handleBatchMoveSelected()}
                  title={zh ? '批量移动至所选文件夹' : 'Move selected items'}
                  className="h-6 px-2 rounded-[6px] inline-flex items-center gap-1 text-[11px] font-medium hover:bg-[var(--bg-subtle-hover)] shrink-0 disabled:opacity-45"
                  style={{
                    color: 'var(--text-1)',
                    border: '1px solid var(--hairline-soft)',
                    background: 'var(--bg-card)',
                  }}
                >
                  <FolderInput className="w-3 h-3" />
                  <span>{zh ? '移动' : 'Move'}</span>
                </button>
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => setBatchDeletePaths([...selectedTreePaths])}
                  title={zh ? '批量删除所选项' : 'Delete selected items'}
                  className="h-6 w-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--status-red-soft)] shrink-0 disabled:opacity-45"
                  style={{ color: 'var(--status-red)' }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
          </aside>

          {/* Resizable Vertical Splitter Handle */}
          <div
            role="separator"
            aria-orientation="vertical"
            title={t.kbResizeSidebarTip}
            onPointerDown={startSidebarResize}
            onDoubleClick={resetSidebarWidth}
            className="w-[5px] -ml-[2px] -mr-[2px] shrink-0 h-full cursor-col-resize z-20 group relative select-none"
          >
            <div
              className="w-[2px] h-full mx-auto transition-colors duration-150"
              style={{
                background: resizingSidebar ? 'var(--accent)' : 'transparent',
              }}
            />
            <div
              className="pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 w-[2px] opacity-0 group-hover:opacity-100 transition-opacity duration-150"
              style={{ background: 'var(--accent)' }}
            />
          </div>
        </>
      )}

      {/* Center Document Area（主画布支持拖入非图片外部文件或文件夹直接快捷挂载到外部工作区） */}
      <div
        ref={mainCanvasRef}
        className="relative flex-1 min-w-0 h-full flex flex-col overflow-hidden"
      >
        {canvasDropHover && (
          <div
            className="pointer-events-none absolute inset-2 z-40 rounded-[14px] flex items-center justify-center"
            style={{
              border: '2px dashed var(--accent)',
              background: 'color-mix(in srgb, var(--accent-soft) 45%, transparent)',
            }}
          >
            <div
              className="px-4 py-2 rounded-[10px] text-[13px] font-medium ap-glass-float flex items-center gap-2"
              style={{ color: 'var(--accent)' }}
            >
              <FolderOpen className="w-4 h-4 shrink-0" />
              <span>{t.kbDropMountExternalHint}</span>
            </div>
          </div>
        )}
        {!activeDocPath ? (
          <div
            data-tauri-drag-region="deep"
            className="relative flex-1 flex items-center justify-center p-8"
          >
            {focusMode && (
              <button
                type="button"
                data-tauri-drag-region="false"
                onClick={() => setFocusMode(false)}
                title={t.kbFocusMode}
                className="absolute top-3.5 left-4 h-7 px-2.5 rounded-[8px] inline-flex items-center gap-1.5 text-[12px] font-medium hover:bg-[var(--bg-subtle-hover)] ap-ease"
                style={{
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-2)',
                  border: '1px solid var(--hairline-soft)',
                }}
              >
                <PanelLeftOpen className="w-3.5 h-3.5" />
                <span>{zh ? '展开目录树' : 'Show sidebar'}</span>
              </button>
            )}
            <div data-tauri-drag-region="false" className="max-w-md w-full ap-card">
              <EmptyState
                icon={<BookOpen className="w-8 h-8" strokeWidth={1.5} />}
                title={t.kbSelectHint}
                action={
                  <div className="space-y-3">
                    <p className="text-[12px] max-w-sm mx-auto" style={{ color: 'var(--text-4)' }}>
                      {t.kbEmptyDesc}
                    </p>
                    <div className="flex items-center justify-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => startInlineNewDoc('', 'blank')}
                        className="ap-btn ap-btn-primary ap-btn-sm"
                      >
                        <FilePlus className="w-3.5 h-3.5" />
                        {t.kbNewDoc}
                      </button>
                      <button
                        type="button"
                        onClick={() => startInlineNewDoc('', 'daily')}
                        className="ap-btn ap-btn-sm"
                      >
                        {t.kbTplDaily}
                      </button>
                      <button
                        type="button"
                        onClick={() => startInlineNewFolder('')}
                        className="ap-btn ap-btn-sm"
                      >
                        <FolderPlus className="w-3.5 h-3.5" />
                        {t.kbNewFolder}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleOpenPlanet()}
                        className="ap-btn ap-btn-sm"
                      >
                        <PlanetOrbitIcon className="w-3.5 h-3.5" />
                        {t.kbPlanetTitle}
                      </button>
                      {isTauriRuntime() && (
                        <button
                          type="button"
                          onClick={() => void handleOpenDocRoot('folder')}
                          className="ap-btn ap-btn-sm"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          {t.kbOpenExistingFolder}
                        </button>
                      )}
                    </div>
                    {recentDocEntries.length > 0 && (
                      <div
                        className="pt-3 mt-2 text-left space-y-1"
                        style={{ borderTop: '1px solid var(--hairline-soft)' }}
                      >
                        <div
                          className="px-1.5 text-[11px] font-semibold"
                          style={{ color: 'var(--text-4)' }}
                        >
                          {t.kbRecentDocs}
                        </div>
                        {recentDocEntries.map((doc) => {
                          const parent = getParentRelPath(doc.relPath);
                          const displayParent = parent ? formatDisplayRelPath(parent) : '';
                          return (
                            <button
                              key={doc.relPath}
                              type="button"
                              onClick={() => void selectDoc(doc.relPath)}
                              className="w-full px-2 py-1.5 rounded-[8px] flex items-center gap-2 text-left hover:bg-[var(--bg-subtle)] ap-ease"
                            >
                              <FileText
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: 'var(--accent)' }}
                              />
                              <span
                                className="text-[12.5px] font-medium truncate flex-1 min-w-0"
                                style={{ color: 'var(--text-1)' }}
                              >
                                {stripDocExtension(doc.name)}
                              </span>
                              {displayParent && (
                                <span
                                  className="text-[11px] truncate max-w-[140px] shrink-0"
                                  style={{ color: 'var(--text-4)' }}
                                >
                                  {displayParent}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                }
              />
            </div>
          </div>
        ) : isActivePlanet ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <DocTabsBar
              openTabs={openTabs}
              activeDocPath={activeDocPath}
              secondaryDocPath={secondaryDocPath}
              dirtyDocPath={null}
              pinnedTabs={pinnedTabs}
              planetPreviewTabPath={planetPreviewTabPath}
              canGoBack={navHistoryState.idx > 0}
              canGoForward={
                navHistoryState.idx >= 0 && navHistoryState.idx < navHistoryState.stack.length - 1
              }
              lang={lang}
              onSelectTab={(relPath) => void selectDoc(relPath)}
              onCloseTab={(relPath) => void handleCloseTab(relPath)}
              onCloseOtherTabs={(keepRelPath) => {
                const closed = openTabs.filter(
                  (p) => p !== keepRelPath && !pinnedTabs.includes(p),
                );
                pushClosedTabs(closed.filter((p) => !isKnowledgePlanetTab(p)));
                const kept = openTabs.filter(
                  (p) => p === keepRelPath || pinnedTabs.includes(p),
                );
                if (planetPreviewTabPathRef.current && !kept.includes(planetPreviewTabPathRef.current)) {
                  planetPreviewTabPathRef.current = null;
                  setPlanetPreviewTabPath(null);
                }
                patchViewState('knowledge', { openTabs: kept });
                if (activeDocPath && !kept.includes(activeDocPath)) {
                  void selectDoc(keepRelPath);
                }
              }}
              onCloseRightTabs={(pivotRelPath) => {
                const idx = openTabs.indexOf(pivotRelPath);
                if (idx < 0) return;
                const closed = openTabs.filter(
                  (p, i) => i > idx && !pinnedTabs.includes(p),
                );
                pushClosedTabs(closed.filter((p) => !isKnowledgePlanetTab(p)));
                const kept = openTabs.filter(
                  (p, i) => i <= idx || pinnedTabs.includes(p),
                );
                if (planetPreviewTabPathRef.current && !kept.includes(planetPreviewTabPathRef.current)) {
                  planetPreviewTabPathRef.current = null;
                  setPlanetPreviewTabPath(null);
                }
                patchViewState('knowledge', { openTabs: kept });
                if (activeDocPath && !kept.includes(activeDocPath)) {
                  void selectDoc(pivotRelPath);
                }
              }}
              onTogglePinTab={(relPath) => {
                const isAlreadyPinned = pinnedTabs.includes(relPath);
                const next = isAlreadyPinned
                  ? pinnedTabs.filter((p) => p !== relPath)
                  : [...pinnedTabs, relPath];
                if (!isAlreadyPinned && planetPreviewTabPathRef.current === relPath) {
                  planetPreviewTabPathRef.current = null;
                  setPlanetPreviewTabPath(null);
                  pushToast(t.kbPlanetPromotedToast(stripDocExtension(getBaseName(relPath))), 'ok');
                }
                patchViewState('knowledge', { pinnedTabs: next });
              }}
              onOpenSideBySide={(relPath) => openSecondaryCompareDoc(relPath)}
              onReorderTabs={(nextOrder) =>
                patchViewState('knowledge', { openTabs: nextOrder })
              }
              onGoBack={() => void navigateHistory(-1)}
              onGoForward={() => void navigateHistory(1)}
              onHideTabs={() => patchViewState('knowledge', { tabsHidden: true })}
            />
            <div className="flex-1 min-h-0 relative overflow-hidden">
              <Suspense
                fallback={
                  <div
                    className="h-full flex items-center justify-center text-[13px]"
                    style={{ color: 'var(--text-3)' }}
                  >
                    {t.kbPlanetLoading}
                  </div>
                }
              >
                <LazyKnowledgePlanetView
                  key={workspaceSessionKey}
                  graph={planetGraph}
                  loading={planetGraphLoading}
                  error={planetGraphError}
                  docRoots={docRoots}
                  openTabs={openTabs}
                  lang={lang}
                  memoryRef={planetMemoryRef}
                  onOpenDoc={(path) => void handleOpenDocFromPlanet(path)}
                  onCreateDoc={() => startInlineNewDoc('', 'blank')}
                  onOpenFolder={
                    isTauriRuntime() ? () => void handleOpenDocRoot('folder') : undefined
                  }
                  onExpandSidebar={focusMode ? () => setFocusMode(false) : undefined}
                  onRetry={() => {
                    planetFetchedKeyRef.current = null;
                    markPlanetGraphDirty();
                  }}
                />
              </Suspense>
            </div>
          </div>
        ) : (
          <>
            {/* 顶部透明拖拽带 + 海图室玻璃胶囊（常驻顶部不随滚动自动收起） */}
            <header
              data-tauri-drag-region="deep"
              className="relative z-20 h-[52px] px-4 flex items-center justify-between gap-3 shrink-0"
              style={{ borderBottom: '0.5px solid var(--hairline-soft)' }}
            >
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <button
                  type="button"
                  title={t.kbFocusMode}
                  onClick={() => setFocusMode((v) => !v)}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center shrink-0 hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--text-3)' }}
                >
                  {focusMode ? (
                    <PanelLeftOpen className="w-4 h-4" />
                  ) : (
                    <PanelLeftClose className="w-4 h-4" />
                  )}
                </button>

                <div className="min-w-0 flex-1 flex flex-col justify-center">
                  {(() => {
                    const parsedActive = parseVirtualDocPath(activeDocPath);
                    let breadcrumbLabel = activeParentDir;
                    if (parsedActive.rootId) {
                      const rootName =
                        rootDisplayNames[parsedActive.rootId] ?? parsedActive.rootId;
                      const innerParent = getParentRelPath(parsedActive.relPath);
                      breadcrumbLabel = innerParent ? `${rootName}/${innerParent}` : rootName;
                    }
                    if (!breadcrumbLabel) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          if (focusMode) {
                            setFocusMode(false);
                          }
                          handleLocateActiveDoc();
                        }}
                        title={zh ? '点击在左侧目录树中定位当前文档' : 'Locate in directory tree'}
                        className="self-start max-w-full text-[10.5px] leading-tight truncate hover:underline ap-ease text-left"
                        style={{ color: 'var(--text-4)' }}
                      >
                        {breadcrumbLabel}
                      </button>
                    );
                  })()}
                  <input
                    type="text"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={() => {
                      const shouldRefocus = titleRenameRefocusRef.current;
                      titleRenameRefocusRef.current = false;
                      if (titleRenameCanceledRef.current) {
                        titleRenameCanceledRef.current = false;
                        return;
                      }
                      void commitInlineTitleRename(shouldRefocus);
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        titleRenameCanceledRef.current = false;
                        titleRenameRefocusRef.current = true;
                        e.currentTarget.blur();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        titleRenameCanceledRef.current = true;
                        titleRenameRefocusRef.current = false;
                        if (activeDocPath) {
                          setTitleDraft(stripDocExtension(getBaseName(activeDocPath)));
                        }
                        e.currentTarget.blur();
                        if (hasVisualEditor) {
                          editorControlRef.current?.focus();
                        } else if (isSourceEdit || isPreviewSource) {
                          activeCmRef.current?.focus();
                        }
                      }
                    }}
                    className="w-full bg-transparent border-0 outline-none text-[14.5px] leading-tight font-semibold truncate"
                    style={{ color: 'var(--text-1)' }}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!isActivePdf && (
                  <>
                <HeaderAnchoredPortal
                  open={statsPopoverOpen}
                  anchorRef={statsBtnRef}
                  width={224}
                  className="w-56 p-3 rounded-[12px] space-y-1.5 text-[12px] ap-glass-float"
                >
                  <div
                    className="text-[11.5px] font-semibold"
                    style={{ color: 'var(--text-3)' }}
                  >
                    {zh ? '文档统计详情' : 'Document Statistics'}
                  </div>
                  <div className="flex justify-between">
                    <span style={{ color: 'var(--text-3)' }}>{zh ? '总字数 / 词数' : 'Words'}</span>
                    <span className="font-medium ap-din">{docStats.words}</span>
                  </div>
                  <div className="flex justify-between">
                    <span style={{ color: 'var(--text-3)' }}>{zh ? '中文字符' : 'CJK chars'}</span>
                    <span className="ap-din">{docStats.cjkChars}</span>
                  </div>
                  <div className="flex justify-between">
                    <span style={{ color: 'var(--text-3)' }}>{zh ? '英文单词' : 'Latin words'}</span>
                    <span className="ap-din">{docStats.latinWords}</span>
                  </div>
                  <div className="flex justify-between">
                    <span style={{ color: 'var(--text-3)' }}>
                      {zh ? '字符数（不含空白）' : 'Chars (no spaces)'}
                    </span>
                    <span className="ap-din">{docStats.chars}</span>
                  </div>
                  <div className="flex justify-between">
                    <span style={{ color: 'var(--text-3)' }}>
                      {zh ? '字符数（含空白）' : 'Chars (with spaces)'}
                    </span>
                    <span className="ap-din">{docStats.charsWithSpaces}</span>
                  </div>
                  <div className="flex justify-between">
                    <span style={{ color: 'var(--text-3)' }}>
                      {zh ? '段落 / 行数' : 'Paragraphs / Lines'}
                    </span>
                    <span className="ap-din">
                      {docStats.paragraphs} / {docStats.lines}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span style={{ color: 'var(--text-3)' }}>
                      {zh ? '预计阅读时长' : 'Read time'}
                    </span>
                    <span className="ap-din">
                      {zh ? `约 ${docStats.readMinutes} 分钟` : `~${docStats.readMinutes} min`}
                    </span>
                  </div>
                  {selectionStats && (
                    <div className="pt-1.5 mt-1" style={{ borderTop: '0.5px solid var(--hairline-soft)' }}>
                      <div className="flex justify-between" style={{ color: 'var(--accent)' }}>
                        <span>{zh ? '当前选区字数' : 'Selection words'}</span>
                        <span className="font-semibold ap-din">{selectionStats.words}</span>
                      </div>
                    </div>
                  )}
                </HeaderAnchoredPortal>

                {exportingAssetLabel && (
                  <span
                    className="text-[11px] px-2.5 py-0.5 rounded-full font-medium inline-flex items-center gap-1 shrink-0"
                    style={{
                      background: 'var(--accent-soft)',
                      color: 'var(--accent)',
                    }}
                  >
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>{exportingAssetLabel}</span>
                  </span>
                )}

                {/* 四个平级模式镜头入口：阅读 | 编辑 | 源码 | 分屏 */}
                <SegmentedControl<KbModeKey>
                  size="sm"
                  value={activeKbMode}
                  onChange={handleSelectKbMode}
                  options={[
                    { value: 'read', label: zh ? '阅读' : 'Read' },
                    { value: 'edit', label: zh ? '编辑' : 'Edit' },
                    { value: 'source', label: zh ? '源码' : 'Source' },
                    { value: 'split', label: zh ? '分屏' : 'Split' },
                  ]}
                />

                {/* 分屏左栏编辑形态微切换（支持左可视化编辑 ⇄ 左源码自由切换，同步 ⌘/ 快捷键） */}
                {isPreviewMode && (() => {
                  let splitModeTip = zh ? '分屏左栏切换为 Markdown 源码' : 'Switch split editor to source';
                  let splitModeLabel = zh ? '可视化' : 'Visual';
                  if (editSourceMode) {
                    splitModeTip = zh ? '分屏左栏切换为可视化编辑' : 'Switch split editor to visual';
                    splitModeLabel = zh ? '源码' : 'Source';
                  }
                  return (
                    <button
                      type="button"
                      title={withShortcutTitle(splitModeTip, 'toggleSource')}
                      onClick={() => switchDocDisplayMode('preview', !editSourceMode)}
                      className="h-7 px-2 rounded-full inline-flex items-center gap-1 text-[11.5px] font-medium ap-ease shrink-0"
                      style={{
                        background: editSourceMode ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        color: editSourceMode ? 'var(--accent)' : 'var(--text-2)',
                      }}
                    >
                      <span className="font-mono text-[10.5px]">&lt;/&gt;</span>
                      <span>{splitModeLabel}</span>
                    </button>
                  );
                })()}

                {/* 会话级格式工具条开关（D4 / D8：编辑/源码/分屏下按需显隐） */}
                {displayMode !== 'view' && (() => {
                  let formatToggleTip = zh ? '展开格式工具条' : 'Show formatting bar';
                  if (formatBarOpen) {
                    formatToggleTip = zh ? '收起格式工具条' : 'Hide formatting bar';
                  }
                  return (
                    <button
                      type="button"
                      title={formatToggleTip}
                      onClick={toggleFormatBarOpen}
                      className="h-7 px-2 rounded-full inline-flex items-center justify-center text-[12px] font-semibold ap-ease shrink-0"
                      style={{
                        background: formatBarOpen ? 'var(--accent-soft)' : 'transparent',
                        color: formatBarOpen ? 'var(--accent)' : 'var(--text-3)',
                      }}
                    >
                      Aa
                    </button>
                  );
                })()}
                  </>
                )}

                {isActivePdf && (
                  <span
                    className="text-[11px] px-2.5 py-0.5 rounded-full font-semibold ap-din"
                    style={{
                      background: 'var(--status-red-soft)',
                      color: 'var(--status-red)',
                    }}
                  >
                    PDF
                  </span>
                )}

                {/* 正交独立的「双文档对照」开关（首次开启呈现快速选文档面板，支持双栏或 1:1:1 三栏并存） */}
                <button
                  type="button"
                  title={isSecondaryPaneOpen ? t.kbCompareDocsClose : t.kbCompareDocs}
                  onClick={() => {
                    if (isSecondaryPaneOpen) {
                      handleCloseSecondaryPane();
                    } else {
                      patchViewState('knowledge', { secondaryDocPath: '' });
                    }
                  }}
                  className="h-7 px-2 rounded-[8px] inline-flex items-center gap-1 text-[11.5px] font-medium hover:bg-[var(--bg-subtle-hover)] ap-ease shrink-0"
                  style={{
                    background: isSecondaryPaneOpen ? 'var(--accent-soft)' : 'transparent',
                    color: isSecondaryPaneOpen ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  <Columns2 className="w-3.5 h-3.5" />
                  <span className="hidden xl:inline">{t.kbCompareDocs}</span>
                </button>

                {!isActivePdf && (
                  <>
                {/* 文内查找触发按钮（打开时自动按选区/全文跳转词预填并重聚焦，关闭时归还正文焦点） */}
                <button
                  type="button"
                  title={withShortcutTitle(zh ? '文内查找与替换' : 'Find & Replace', 'findDoc')}
                  onClick={() => {
                    if (findState.open) {
                      closeFindBar();
                    } else {
                      openFindBar(false);
                    }
                  }}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{
                    background: findState.open ? 'var(--accent-soft)' : 'transparent',
                    color: findState.open ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  <Search className="w-4 h-4" />
                </button>

                {/* 写作视图偏好弹窗（经 Portal 挂载防毛玻璃层叠遮挡） */}
                <button
                  ref={prefsBtnRef}
                  data-kb-popover-trigger="1"
                  type="button"
                  title={zh ? '写作视图设置（版心 / 行号 / 标签栏）' : 'Writing view preferences'}
                  onClick={(e) => {
                    e.stopPropagation();
                    const next = !editorPrefsOpen;
                    closeAllPopovers();
                    setEditorPrefsOpen(next);
                  }}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{
                    background: editorPrefsOpen || wideWidth ? 'var(--accent-soft)' : 'transparent',
                    color: editorPrefsOpen || wideWidth ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  <SlidersHorizontal className="w-4 h-4" />
                </button>
                <HeaderAnchoredPortal
                  open={editorPrefsOpen}
                  anchorRef={prefsBtnRef}
                  width={208}
                  className="w-52 py-1.5 px-1.5 rounded-[11px] space-y-0.5 ap-glass-float"
                >
                  <button
                    type="button"
                    onClick={() => patchViewState('knowledge', { wideWidth: !wideWidth })}
                    className="w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center justify-between"
                  >
                    <span>{zh ? '宽屏铺满版心' : 'Full-width canvas'}</span>
                    {wideWidth && <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchViewState('knowledge', { showLineNumbers: !showLineNumbers })
                    }
                    className="w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center justify-between"
                  >
                    <span>{zh ? '源码显示行号' : 'Source line numbers'}</span>
                    {showLineNumbers && (
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                    )}
                  </button>
                  <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                  <button
                    type="button"
                    onClick={() => patchViewState('knowledge', { tabsHidden: !tabsHidden })}
                    className="w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center justify-between"
                  >
                    <span>{zh ? '显示顶部标签栏' : 'Show tabs bar'}</span>
                    {!tabsHidden && <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchViewState('knowledge', {
                        formatSpaceCjkLatin: !formatSpaceCjkLatin,
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center justify-between"
                  >
                    <span>{zh ? '排版中英文加空格' : 'Space CJK & Latin'}</span>
                    {formatSpaceCjkLatin && (
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                    )}
                  </button>
                </HeaderAnchoredPortal>

                <button
                  type="button"
                  title={t.kbTocTitle}
                  onClick={() => setShowToc((v) => !v)}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{
                    background: showToc ? 'var(--accent-soft)' : 'transparent',
                    color: showToc ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  <ListTree className="w-4 h-4" />
                </button>

                {/* 快捷键速查浮窗触发按钮 */}
                <button
                  type="button"
                  title={withShortcutTitle(zh ? '快捷键速查' : 'Keyboard Shortcuts', 'shortcutsHelp')}
                  onClick={() => setShortcutsModalOpen(true)}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{
                    background: shortcutsModalOpen ? 'var(--accent-soft)' : 'transparent',
                    color: shortcutsModalOpen ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  <Keyboard className="w-4 h-4" />
                </button>
                  </>
                )}

                {/* 更多菜单（经 Portal 挂载至 body，彻底消除被标签栏/编辑工具条/画布遮挡） */}
                <button
                  ref={moreBtnRef}
                  data-kb-popover-trigger="1"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const next = !moreMenuOpen;
                    closeAllPopovers();
                    setMoreMenuOpen(next);
                  }}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{
                    background: moreMenuOpen ? 'var(--accent-soft)' : 'transparent',
                    color: moreMenuOpen ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
                <HeaderAnchoredPortal
                  open={moreMenuOpen}
                  anchorRef={moreBtnRef}
                  width={216}
                  className="w-[216px] py-1 rounded-[11px] ap-glass-float"
                >
                  {!isActivePdf && (
                    <>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setDocCommandPaletteOpen(true);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-2"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Command className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                      <span className="truncate">{zh ? '知识库命令面板' : 'Command Palette'}</span>
                    </span>
                    <kbd
                      className="px-1 py-0.5 rounded-[4px] text-[10px] font-mono shrink-0"
                      style={{
                        background: 'var(--bg-subtle)',
                        color: 'var(--text-4)',
                      }}
                    >
                      {formatShortcutLabel('Mod+Shift+P')}
                    </kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      handleFormatDocument();
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <AlignLeft className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                    <span>{zh ? '一键排版美化' : 'Format Markdown'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      if (hasVisualEditor && editorControlRef.current?.isDirty()) {
                        editorControlRef.current.flush();
                      }
                      setHistoryModalOpen(true);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <History className="w-3.5 h-3.5 opacity-70" />
                    <span>{zh ? '本地历史版本 (Diff)' : 'Local History (Diff)'}</span>
                  </button>
                  <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      const latest = editorControlRef.current?.flush() ?? contentRef.current;
                      void navigator.clipboard?.writeText(latest).then(() => {
                        pushToast(t.kbCopiedMd, 'ok');
                      });
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <Copy className="w-3.5 h-3.5 opacity-70" />
                    <span>{t.kbCopyMd}</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      setMoreMenuOpen(false);
                      await flushSave();
                      const dest = await storageApi.exportDocFile(activeDocPath);
                      if (dest) pushToast(t.kbExportedMd(dest), 'ok');
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <Download className="w-3.5 h-3.5 opacity-70" />
                    <span>{t.kbExportMd}</span>
                  </button>
                  <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                  <button
                    type="button"
                    disabled={exportingPdf || exportingAsset}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      openExportPreviewModal();
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] font-medium hover:bg-[var(--bg-subtle)] flex items-center gap-2 disabled:opacity-50"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Palette className="w-3.5 h-3.5 shrink-0" />
                    <span>{t.docPublishPreviewMenu}</span>
                  </button>
                  <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void togglePinDoc(activeDocPath);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <Star className="w-3.5 h-3.5 opacity-70" />
                    <span>{pinnedDocs.includes(activeDocPath) ? t.kbUnpin : t.kbPin}</span>
                  </button>
                  {isTauriRuntime() && (
                    <button
                      type="button"
                      onClick={() => {
                        setMoreMenuOpen(false);
                        void storageApi.revealDocEntry(activeDocPath);
                      }}
                      className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                    >
                      <FolderOpen className="w-3.5 h-3.5 opacity-70" />
                      <span>{t.kbReveal}</span>
                    </button>
                  )}
                </HeaderAnchoredPortal>
              </div>
            </header>

            {/* 多文档标签栏（支持历史前进/后退、固定标签与收起隐藏） */}
            {!tabsHidden && (
              <DocTabsBar
                openTabs={openTabs}
                activeDocPath={activeDocPath}
                secondaryDocPath={secondaryDocPath}
                dirtyDocPath={saveState === 'dirty' ? activeDocPath : null}
                pinnedTabs={pinnedTabs}
                planetPreviewTabPath={planetPreviewTabPath}
                canGoBack={navHistoryState.idx > 0}
                canGoForward={
                  navHistoryState.idx >= 0 && navHistoryState.idx < navHistoryState.stack.length - 1
                }
                lang={lang}
                onSelectTab={(relPath) => void selectDoc(relPath)}
                onCloseTab={(relPath) => void handleCloseTab(relPath)}
                onCloseOtherTabs={(keepRelPath) => {
                  const closed = openTabs.filter(
                    (p) => p !== keepRelPath && !pinnedTabs.includes(p),
                  );
                  pushClosedTabs(closed.filter((p) => !isKnowledgePlanetTab(p)));
                  const kept = openTabs.filter(
                    (p) => p === keepRelPath || pinnedTabs.includes(p),
                  );
                  if (planetPreviewTabPathRef.current && !kept.includes(planetPreviewTabPathRef.current)) {
                    planetPreviewTabPathRef.current = null;
                    setPlanetPreviewTabPath(null);
                  }
                  patchViewState('knowledge', { openTabs: kept });
                  if (activeDocPath && !kept.includes(activeDocPath)) {
                    void selectDoc(keepRelPath);
                  }
                }}
                onCloseRightTabs={(pivotRelPath) => {
                  const idx = openTabs.indexOf(pivotRelPath);
                  if (idx < 0) return;
                  const closed = openTabs.filter(
                    (p, i) => i > idx && !pinnedTabs.includes(p),
                  );
                  pushClosedTabs(closed.filter((p) => !isKnowledgePlanetTab(p)));
                  const kept = openTabs.filter(
                    (p, i) => i <= idx || pinnedTabs.includes(p),
                  );
                  if (planetPreviewTabPathRef.current && !kept.includes(planetPreviewTabPathRef.current)) {
                    planetPreviewTabPathRef.current = null;
                    setPlanetPreviewTabPath(null);
                  }
                  patchViewState('knowledge', { openTabs: kept });
                  if (activeDocPath && !kept.includes(activeDocPath)) {
                    void selectDoc(pivotRelPath);
                  }
                }}
                onTogglePinTab={(relPath) => {
                  const isAlreadyPinned = pinnedTabs.includes(relPath);
                  const next = isAlreadyPinned
                    ? pinnedTabs.filter((p) => p !== relPath)
                    : [...pinnedTabs, relPath];
                  if (!isAlreadyPinned && planetPreviewTabPathRef.current === relPath) {
                    planetPreviewTabPathRef.current = null;
                    setPlanetPreviewTabPath(null);
                    pushToast(t.kbPlanetPromotedToast(stripDocExtension(getBaseName(relPath))), 'ok');
                  }
                  patchViewState('knowledge', { pinnedTabs: next });
                }}
                onOpenSideBySide={(relPath) => openSecondaryCompareDoc(relPath)}
                onReorderTabs={(nextOrder) =>
                  patchViewState('knowledge', { openTabs: nextOrder })
                }
                onGoBack={() => void navigateHistory(-1)}
                onGoForward={() => void navigateHistory(1)}
                onHideTabs={() => patchViewState('knowledge', { tabsHidden: true })}
              />
            )}

            {/* External Modification Conflict Banner */}
            {externalConflict && (
              <div
                className="px-4 py-2 flex items-center justify-between gap-3 text-[12.5px] shrink-0"
                style={{
                  background: 'var(--status-orange-soft)',
                  color: 'var(--status-orange)',
                  borderBottom: '1px solid var(--hairline-soft)',
                }}
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>{t.kbExternalChanged}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={async () => {
                      const latest = await storageApi.readDocFile(activeDocPath);
                      docDirtyRef.current = false;
                      setContent(latest.content);
                      setDiskContent(latest.content);
                      setSaveState('saved');
                      setExternalConflict(false);
                    }}
                    className="ap-btn ap-btn-sm"
                  >
                    {t.kbReloadExternal}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setExternalConflict(false);
                      void flushSave(activeDocPath, content);
                    }}
                    className="ap-btn ap-btn-primary ap-btn-sm"
                  >
                    {t.kbKeepLocal}
                  </button>
                </div>
              </div>
            )}

            {/* Main Document Body + Optional Side-by-Side Secondary Doc + Optional TOC */}
            <div className="relative flex-1 min-h-0 flex overflow-hidden">
              {/* 主内容多栏画布（透明透出等深线海图画布；切模式原地保活不丢撤销栈） */}
              <div className="flex-1 min-w-0 h-full overflow-x-auto overflow-y-hidden">
                {(() => {
                  let multiPaneCls = 'h-full w-full flex overflow-hidden';
                  if (isPreviewMode && isSecondaryPaneOpen) {
                    multiPaneCls = 'h-full min-w-[780px] w-full flex overflow-hidden';
                  } else if (isSecondaryPaneOpen) {
                    multiPaneCls = 'h-full min-w-[520px] w-full flex overflow-hidden';
                  }

                  let mainPaneStyle: CSSProperties = { flex: '1 1 0%' };
                  let previewPaneStyle: CSSProperties = { flex: '1 1 0%' };
                  let secondaryPaneStyle: CSSProperties = { flex: '1 1 0%' };
                  if (isThreePane) {
                    mainPaneStyle = { flex: `0 1 ${(threePaneRatios[0] * 100).toFixed(3)}%` };
                    previewPaneStyle = { flex: `0 1 ${(threePaneRatios[1] * 100).toFixed(3)}%` };
                    secondaryPaneStyle = { flex: `0 1 ${(threePaneRatios[2] * 100).toFixed(3)}%` };
                  } else if (isPreviewMode) {
                    mainPaneStyle = { flex: `0 1 ${(splitPaneRatio * 100).toFixed(3)}%` };
                    previewPaneStyle = { flex: `0 1 ${((1 - splitPaneRatio) * 100).toFixed(3)}%` };
                  } else if (isSecondaryPaneOpen) {
                    mainPaneStyle = { flex: `0 1 ${(splitPaneRatio * 100).toFixed(3)}%` };
                    secondaryPaneStyle = { flex: `0 1 ${((1 - splitPaneRatio) * 100).toFixed(3)}%` };
                  }

                  const renderVerticalSplitter = (splitterIdx: 0 | 1) => {
                    const active = resizingPaneIdx === splitterIdx;
                    const isCourseBand = isPreviewSource && splitterIdx === 0;
                    if (isCourseBand) {
                      const bandWidth = canvasWidth < 1100 ? 12 : 34;
                      let coursePath = '';
                      if (splitCourseGeom) {
                        const midX = splitCourseGeom.width / 2;
                        coursePath = `M 2 ${splitCourseGeom.y1} C ${midX} ${splitCourseGeom.y1}, ${midX} ${splitCourseGeom.y2}, ${splitCourseGeom.width - 2} ${splitCourseGeom.y2}`;
                      }
                      return (
                        <div
                          role="separator"
                          aria-orientation="vertical"
                          title={
                            zh
                              ? '拖动调节分栏宽度（双击恢复等分）'
                              : 'Drag to resize panes (double-click to reset)'
                          }
                          onPointerDown={(e) => startPaneSplitterDrag(e, splitterIdx)}
                          onDoubleClick={() => {
                            if (isThreePane) {
                              setThreePaneRatios([1 / 3, 1 / 3, 1 / 3]);
                            } else {
                              setSplitPaneRatio(0.5);
                            }
                          }}
                          style={{ width: `${bandWidth}px` }}
                          className="shrink-0 h-full cursor-col-resize z-20 group relative select-none"
                        >
                          <div
                            className="w-px h-full mx-auto opacity-45"
                            style={{ background: 'var(--hairline-soft)' }}
                          />
                          <div
                            className={`pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 w-[2px] transition-opacity duration-150 ${
                              active ? 'opacity-100' : 'opacity-0 group-hover:opacity-75'
                            }`}
                            style={{ background: 'var(--accent)' }}
                          />
                          <svg
                            ref={splitCourseSvgRef}
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 w-full h-full overflow-visible"
                          >
                            {splitCourseGeom && (
                              <>
                                <path
                                  d={coursePath}
                                  fill="none"
                                  stroke="var(--accent)"
                                  strokeWidth={1.6}
                                  strokeLinecap="round"
                                  opacity={0.92}
                                />
                                <circle
                                  cx={2.5}
                                  cy={splitCourseGeom.y1}
                                  r={2.5}
                                  fill="var(--accent)"
                                />
                                <circle
                                  cx={splitCourseGeom.width - 2.5}
                                  cy={splitCourseGeom.y2}
                                  r={2.5}
                                  fill="var(--accent)"
                                />
                              </>
                            )}
                          </svg>
                        </div>
                      );
                    }
                    return (
                      <div
                        role="separator"
                        aria-orientation="vertical"
                        title={
                          zh
                            ? '拖动调节分栏宽度（双击恢复等分）'
                            : 'Drag to resize panes (double-click to reset)'
                        }
                        onPointerDown={(e) => startPaneSplitterDrag(e, splitterIdx)}
                        onDoubleClick={() => {
                          if (isThreePane) {
                            setThreePaneRatios([1 / 3, 1 / 3, 1 / 3]);
                          } else {
                            setSplitPaneRatio(0.5);
                          }
                        }}
                        className="w-[5px] -mx-[2px] shrink-0 h-full cursor-col-resize z-20 group relative select-none"
                      >
                        <div
                          className="w-px h-full mx-auto"
                          style={{ background: 'var(--hairline-soft)' }}
                        />
                        <div
                          className={`pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 w-[2px] transition-opacity duration-150 ${
                            active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                          style={{ background: 'var(--accent)' }}
                        />
                      </div>
                    );
                  };

                  const mainPaneCls = 'relative min-w-0 h-full overflow-hidden flex';
                  const splitPreviewInnerCls = isThreePane
                    ? 'px-5 pt-4 pb-10 min-h-full'
                    : 'px-7 pt-5 pb-12 min-h-full';
                  let viewInnerCls = 'max-w-[760px] mx-auto px-8 pt-6 pb-12 min-h-full';
                  if (isSecondaryPaneOpen) {
                    viewInnerCls = 'max-w-none px-6 pt-5 pb-12 min-h-full';
                  } else if (wideWidth) {
                    viewInnerCls = 'max-w-none px-10 pt-6 pb-12 min-h-full';
                  }
                  const shouldMountSource =
                    editSourceMode || sourceMountedScopeKey === activeDocScopeKey;

                  let secondaryPaneEl: React.ReactNode = null;
                  if (isSecondaryPaneOpen) {
                    secondaryPaneEl = (
                      <div className="min-w-0 h-full overflow-hidden" style={secondaryPaneStyle}>
                        <SecondaryDocPane
                          docRelPath={secondaryDocPath ?? ''}
                          primaryDocPath={activeDocPath}
                          refreshSignal={secondaryRefreshTick}
                          compactPadding={isThreePane}
                          docEntries={entries}
                          sortBy={sortBy}
                          docOrder={docOrder}
                          openTabs={openTabs}
                          pinnedDocs={pinnedDocs}
                          lastClosedSecondaryPath={lastClosedSecondaryPath}
                          lang={lang}
                          onSelectDoc={(relPath) => openSecondaryCompareDoc(relPath)}
                          onSwapWithPrimary={handleSwapPrimarySecondary}
                          onNavigateDocLink={(href, baseRel) =>
                            void handleNavigateDocLink(href, baseRel)
                          }
                          onLocalizeExternalImage={
                            secondaryDocPath
                              ? (url, updateSrc) =>
                                  handleLocalizeExternalImage(url, updateSrc, secondaryDocPath)
                              : undefined
                          }
                          onOcrImage={(src, mdSrc) =>
                            handleOcrDocImage(src, mdSrc, secondaryDocPath || undefined)
                          }
                          syncScrollEnabled={secondarySyncScroll}
                          onToggleSyncScroll={() => setSecondarySyncScroll((v) => !v)}
                          onScrollRatioChange={(ratio) =>
                            syncSecondaryScroll('secondary', ratio)
                          }
                          scrollControlRef={secondaryScrollRef}
                          onClose={handleCloseSecondaryPane}
                        />
                      </div>
                    );
                  }

                  return (
                    <div
                      ref={multiPaneHostRef}
                      className={multiPaneCls}
                      style={isActivePdf ? undefined : { background: 'var(--bg-card-solid)' }}
                    >
                      {/* 栏位 1：主文档工作区（内嵌查找替换条防压盖右侧大纲与对照栏顶栏按钮） */}
                      <div className={mainPaneCls} style={mainPaneStyle}>
                        <DocFindReplaceBar
                          state={findState}
                          matchCount={findMatchCount}
                          canReplace={displayMode !== 'view'}
                          focusSeq={findFocusSeq}
                          focusTarget={findFocusTarget}
                          lang={lang}
                          onChange={(patch) => setFindState((prev) => ({ ...prev, ...patch }))}
                          onNext={() =>
                            setFindState((prev) => ({
                              ...prev,
                              activeIndex:
                                findMatchCount > 0 ? (prev.activeIndex + 1) % findMatchCount : 0,
                            }))
                          }
                          onPrev={() =>
                            setFindState((prev) => ({
                              ...prev,
                              activeIndex:
                                findMatchCount > 0
                                  ? (prev.activeIndex - 1 + findMatchCount) % findMatchCount
                                  : 0,
                            }))
                          }
                          onReplaceOne={handleFindReplaceOne}
                          onReplaceAll={handleFindReplaceAll}
                          onClose={closeFindBar}
                        />

                        {/* 悬浮形态大纲直接锚定在主文档栏右缘（右距 18px 避开滚动条，对照态不再错浮到右侧文档上） */}
                        {showToc && activeDocPath && !isActivePdf && effectiveTocFloating && (
                          <DocOutlinePanel
                            tocItems={tocItems}
                            activeDocPath={activeDocPath}
                            activeTocIndex={activeTocIndex}
                            collapsedTocIds={collapsedTocIds}
                            onChangeCollapsedTocIds={setCollapsedTocIds}
                            floating
                            autoFloatingLocked={autoFloatingLocked}
                            onToggleFloating={toggleTocFloating}
                            scrollProgress={scrollProgress}
                            findBarOpen={findState.open}
                            findBarReplaceOpen={
                              findState.open && findState.showReplace && displayMode !== 'view'
                            }
                            secondaryPaneOpen={false}
                            hasTopToolbar={displayMode !== 'view'}
                            lang={lang}
                            onSelectHeading={scrollToHeading}
                            onScrollToTop={scrollToTop}
                            onCopiedAnchor={(inPageOnly) =>
                              pushToast(
                                inPageOnly ? t.kbTocCopiedInPageAnchor : t.kbTocCopiedAnchor,
                                'ok',
                              )
                            }
                          />
                        )}

                        {(() => {
                          if (isActivePdf && activeDocPath) {
                            return (
                              <Suspense
                                fallback={
                                  <div
                                    className="flex-1 flex items-center justify-center text-[12px]"
                                    style={{ color: 'var(--text-4)' }}
                                  >
                                    …
                                  </div>
                                }
                              >
                                <LazyDocPdfViewer
                                  docRelPath={activeDocPath}
                                  refreshSignal={pdfRefreshTick}
                                  lang={lang}
                                  onScrollRatioChange={(ratio) =>
                                    syncSecondaryScroll('primary', ratio)
                                  }
                                  onStatusChange={setPdfStatus}
                                />
                              </Suspense>
                            );
                          }
                          if (docReadError && activeDocPath) {
                            return (
                              <div className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center">
                                <AlertTriangle
                                  className="w-7 h-7"
                                  style={{ color: 'var(--status-orange)' }}
                                />
                                <div className="space-y-1 max-w-[440px]">
                                  <div
                                    className="text-[14px] font-semibold"
                                    style={{ color: 'var(--text-1)' }}
                                  >
                                    {zh ? '当前文档无法打开（已只读保护）' : 'Unable to open document (read-only)'}
                                  </div>
                                  <div
                                    className="text-[12.5px] leading-relaxed break-words"
                                    style={{ color: 'var(--text-3)' }}
                                  >
                                    {docReadError}
                                  </div>
                                </div>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setDocReloadTick((n) => n + 1)}
                                    className="ap-btn ap-btn-sm"
                                  >
                                    <RefreshCw className="w-3.5 h-3.5" />
                                    {zh ? '重新加载' : 'Reload'}
                                  </button>
                                  {isTauriRuntime() && (
                                    <button
                                      type="button"
                                      onClick={() => void storageApi.revealDocEntry(activeDocPath)}
                                      className="ap-btn ap-btn-sm"
                                    >
                                      <FolderOpen className="w-3.5 h-3.5" />
                                      {t.kbReveal}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          }
                          if (contentDocKey !== activeDocScopeKey) {
                            return (
                              <div
                                className="flex-1 flex items-center justify-center text-[12px]"
                                style={{ color: 'var(--text-4)' }}
                              >
                                …
                              </div>
                            );
                          }
                          return (
                            <>
                              {displayMode === 'view' && (
                                <div
                                  ref={viewerScrollRef}
                                  tabIndex={-1}
                                  onScroll={handleViewerScroll}
                                  className="flex-1 min-h-0 overflow-y-auto outline-none"
                                >
                                  <div className={viewInnerCls}>
                                    <DocMarkdownViewer
                                      markdown={content}
                                      imageDataMap={imageDataMap}
                                      onToggleTask={handleToggleViewerTask}
                                      onNavigateDocLink={(href) => void handleNavigateDocLink(href)}
                                      onSelectionTextChange={setSelectedText}
                                      onOcrImage={handleOcrDocImage}
                                      onRequestQuickEdit={() => {
                                        switchDocDisplayMode('edit', false);
                                        requestAnimationFrame(() => editorControlRef.current?.focus());
                                      }}
                                      findHighlight={
                                        effectiveFindQuery
                                          ? {
                                              ...effectiveFindQuery,
                                              onMatchCountChange: setFindMatchCount,
                                            }
                                          : null
                                      }
                                    />
                                  </div>
                                </div>
                              )}

                              {(displayMode === 'edit' || isPreviewMode) && (
                              <>
                                {/* 所见即所得编辑器槽位（整块无缝纸面画布，版心宽窄由编辑器内部统一控制） */}
                                <div
                                  className={
                                    editSourceMode
                                      ? 'hidden'
                                      : 'flex-1 min-w-0 h-full overflow-hidden flex flex-col'
                                  }
                                >
                                  <DocMarkdownEditor
                                    key={activeDocScopeKey ?? activeDocPath}
                                    docRelPath={activeDocPath}
                                    value={content}
                                    docEntries={entries}
                                    recentDocPaths={openTabs}
                                    imageDataMap={imageDataMap}
                                    onChange={handleContentChange}
                                    onDirty={() => {
                                      docDirtyRef.current = true;
                                      setSaveState('dirty');
                                      if (
                                        activeDocPath &&
                                        planetPreviewTabPathRef.current === activeDocPath
                                      ) {
                                        planetPreviewTabPathRef.current = null;
                                        setPlanetPreviewTabPath(null);
                                        pushToast(
                                          t.kbPlanetPromotedToast(
                                            stripDocExtension(getBaseName(activeDocPath)),
                                          ),
                                          'ok',
                                        );
                                      }
                                    }}
                                    onManualSave={(latestMd) => {
                                      if (latestMd !== undefined) {
                                        void flushSave(activeDocPath, latestMd);
                                      } else {
                                        void flushSave(activeDocPath);
                                      }
                                    }}
                                    onImageStored={(mdSrc, dataUrl) =>
                                      setImageDataMap((prev) => ({ ...prev, [mdSrc]: dataUrl }))
                                    }
                                    onPastedPlainText={inspectPastedMarkdownForAssets}
                                    onNavigateDocLink={(href) => void handleNavigateDocLink(href)}
                                    onSelectionTextChange={setSelectedText}
                                    onActiveHeadingChange={setActiveTocIndex}
                                    onScrollProgressChange={(ratio) => {
                                      if (isPreviewMode) {
                                        handleSplitScrollSync('editor', ratio);
                                      } else {
                                        updateScrollProgress(ratio);
                                      }
                                      syncSecondaryScroll('primary', ratio);
                                    }}
                                    findQuery={editSourceMode ? null : effectiveFindQuery}
                                    onFindMatchCountChange={
                                      editSourceMode ? undefined : setFindMatchCount
                                    }
                                    wideWidth={isPreviewMode || isSecondaryPaneOpen ? true : wideWidth}
                                    compactPadding={isPreviewMode || isSecondaryPaneOpen}
                                    showFormatBar={formatBarOpen}
                                    isVisible={!editSourceMode}
                                    onLocalizeExternalImage={handleLocalizeExternalImage}
                                    onOcrImage={handleOcrDocImage}
                                    controlRef={editorControlRef}
                                  />
                                </div>

                                {/* CodeMirror 6 源码编辑器槽位（整块无缝纸面画布，按需挂载并同篇保活） */}
                                {shouldMountSource && (
                                  <div
                                    className={
                                      editSourceMode
                                        ? 'flex-1 min-w-0 h-full flex flex-col overflow-hidden'
                                        : 'hidden'
                                    }
                                  >
                                    <Suspense
                                      fallback={
                                        <div
                                          className="flex-1 flex items-center justify-center text-[12px]"
                                          style={{ color: 'var(--text-3)' }}
                                        >
                                          {zh ? '加载源码编辑器…' : 'Loading source editor…'}
                                        </div>
                                      }
                                    >
                                      <LazyDocCodeMirrorEditor
                                        key={activeDocScopeKey ?? activeDocPath}
                                        ref={activeCmRef}
                                        docRelPath={activeDocPath}
                                        value={content}
                                        docEntries={entries}
                                        recentDocPaths={openTabs}
                                        onChange={(next) => handleContentChange(next)}
                                        onManualSave={() => void flushSave()}
                                        onPastedPlainText={inspectPastedMarkdownForAssets}
                                        onImageStored={(mdSrc, dataUrl) =>
                                          setImageDataMap((prev) => ({ ...prev, [mdSrc]: dataUrl }))
                                        }
                                        onScrollSync={(ratio, topLine) => {
                                          if (isPreviewMode) {
                                            handleSplitScrollSync('editor', ratio, topLine);
                                          } else {
                                            syncTocIndexFromLine(topLine, ratio);
                                            updateScrollProgress(ratio);
                                          }
                                          syncSecondaryScroll('primary', ratio);
                                        }}
                                        onSelectionTextChange={setSelectedText}
                                        onCursorChange={setCursorPos}
                                        onFindMatchCountChange={
                                          editSourceMode ? setFindMatchCount : undefined
                                        }
                                        findQuery={editSourceMode ? effectiveFindQuery : null}
                                        showLineNumbers={showLineNumbers}
                                        wideWidth={isPreviewMode || isSecondaryPaneOpen ? true : wideWidth}
                                        compactPadding={isPreviewMode || isSecondaryPaneOpen}
                                        showFormatBar={formatBarOpen}
                                        isVisible={editSourceMode}
                                        onReady={handleSourceEditorReady}
                                      />
                                    </Suspense>
                                  </div>
                                )}
                              </>
                            )}
                          </>
                          );
                        })()}
                      </div>

                      {/* 栏位 2：分屏右侧无缝纸面渲染（融合垂直分隔带与源码块精确高亮） */}
                      {isPreviewMode && (
                        <>
                          {renderVerticalSplitter(0)}
                          <div
                            ref={splitPreviewRef}
                            onScroll={() => handleSplitScrollSync('preview')}
                            style={previewPaneStyle}
                            className="min-w-0 h-full overflow-y-auto"
                          >
                            {contentDocKey !== activeDocScopeKey ? (
                              <div
                                className="h-full flex items-center justify-center text-[12px]"
                                style={{ color: 'var(--text-4)' }}
                              >
                                …
                              </div>
                            ) : (
                              <div className={splitPreviewInnerCls}>
                                <DocMarkdownViewer
                                  markdown={deferredContent}
                                  imageDataMap={imageDataMap}
                                  includeSourceLines
                                  onToggleTask={handleToggleViewerTask}
                                  onNavigateDocLink={(href) => void handleNavigateDocLink(href)}
                                  onSelectionTextChange={setSelectedText}
                                  onOcrImage={handleOcrDocImage}
                                  findHighlight={
                                    effectiveFindQuery
                                      ? { ...effectiveFindQuery, scrollBehavior: 'auto' }
                                      : null
                                  }
                                />
                              </div>
                            )}
                          </div>
                        </>
                      )}

                      {/* 栏位 3：双文档对照面板（带可拖拽垂直分隔条） */}
                      {isSecondaryPaneOpen && renderVerticalSplitter(isPreviewMode ? 1 : 0)}
                      {secondaryPaneEl}
                    </div>
                  );
                })()}
              </div>

              {/* 右侧常驻轨道大纲侧栏（悬浮态已精准锚定在主文档栏右缘） */}
              {showToc && activeDocPath && !isActivePdf && !effectiveTocFloating && (
                <DocOutlinePanel
                  tocItems={tocItems}
                  activeDocPath={activeDocPath}
                  activeTocIndex={activeTocIndex}
                  collapsedTocIds={collapsedTocIds}
                  onChangeCollapsedTocIds={setCollapsedTocIds}
                  floating={false}
                  autoFloatingLocked={autoFloatingLocked}
                  onToggleFloating={toggleTocFloating}
                  scrollProgress={scrollProgress}
                  findBarOpen={findState.open}
                  findBarReplaceOpen={findState.open && findState.showReplace && displayMode !== 'view'}
                  secondaryPaneOpen={isSecondaryPaneOpen}
                  lang={lang}
                  onSelectHeading={scrollToHeading}
                  onScrollToTop={scrollToTop}
                  onCopiedAnchor={(inPageOnly) =>
                    pushToast(
                      inPageOnly ? t.kbTocCopiedInPageAnchor : t.kbTocCopiedAnchor,
                      'ok',
                    )
                  }
                />
              )}
            </div>

            {/* 底部 26px 海图状态栏（DIN 字数、阅读时长、保存状态圆点、行列坐标或 PDF 页码缩放 D6） */}
            <footer
              className="h-[26px] px-4 shrink-0 flex items-center justify-between gap-3 text-[11px] select-none"
              style={{
                borderTop: '0.5px solid var(--hairline-soft)',
                color: 'var(--text-3)',
              }}
            >
              <div className="flex items-center gap-3 min-w-0">
                {!isActivePdf && (
                  <>
                    <span className="inline-flex items-center gap-1.5 shrink-0">
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{
                          background:
                            saveState === 'dirty'
                              ? 'var(--status-orange)'
                              : 'var(--status-green)',
                        }}
                      />
                      <span>{saveStateLabel}</span>
                    </span>
                    <button
                      ref={statsBtnRef}
                      data-kb-popover-trigger="1"
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const next = !statsPopoverOpen;
                        closeAllPopovers();
                        setStatsPopoverOpen(next);
                      }}
                      className="inline-flex items-center gap-1.5 hover:text-[var(--text-1)] ap-din ap-ease truncate"
                      style={{ color: selectionStats ? 'var(--accent)' : 'var(--text-3)' }}
                      title={zh ? '查看详细字数统计' : 'View detailed document stats'}
                    >
                      <span>{statsTriggerLabel}</span>
                    </button>
                  </>
                )}
                {isActivePdf && (
                  <span className="truncate" style={{ color: 'var(--text-3)' }}>
                    {formatDisplayRelPath(activeDocPath)}
                  </span>
                )}
                {activeDocPath &&
                  !isActivePlanet &&
                  !pinnedTabs.includes(activeDocPath) &&
                  activeDocPath === planetPreviewTabPath && (
                    <button
                      type="button"
                      onClick={() => {
                        planetPreviewTabPathRef.current = null;
                        setPlanetPreviewTabPath(null);
                        pushToast(
                          t.kbPlanetPromotedToast(stripDocExtension(getBaseName(activeDocPath))),
                          'ok',
                        );
                      }}
                      title={t.kbPlanetPreviewKeepTip}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10.5px] font-medium shrink-0 hover:opacity-90 ap-ease"
                      style={{
                        background: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      <PlanetPreviewSlotIcon className="w-2.5 h-2.5 shrink-0" />
                      <span>{t.kbPlanetPreviewBadge}</span>
                    </button>
                  )}
              </div>

              <div className="flex items-center gap-3 shrink-0 ap-din relative" style={{ color: 'var(--text-4)' }}>
                {/* 底栏当前诗境微胶囊：一键速切 11 套诗境，底部直达统一排版与导出预览 */}
                <button
                  data-kb-popover-trigger="1"
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const next = !skinPopoverOpen;
                    closeAllPopovers();
                    setSkinPopoverOpen(next);
                  }}
                  className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full hover:bg-[var(--hover)] hover:text-[var(--text-1)] ap-ease"
                  style={{ color: skinPopoverOpen ? 'var(--accent)' : 'var(--text-3)' }}
                  title={t.docSkinCapsuleTitle}
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ background: activeSkinPreset.accent }}
                  />
                  <span className="text-[11px] font-medium">
                    {zh ? activeSkinPreset.nameZh : activeSkinPreset.nameEn}
                  </span>
                </button>

                {skinPopoverOpen && (
                  <div
                    data-kb-popover="1"
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-0 bottom-7 z-40 w-[236px] rounded-[12px] p-1.5 ap-glass-float"
                  >
                    <div
                      className="px-2 py-1 text-[11px] font-semibold flex items-center justify-between"
                      style={{ color: 'var(--text-3)' }}
                    >
                      <span>{t.docSkinCapsuleTitle}</span>
                      <span className="ap-din opacity-75">11</span>
                    </div>
                    <div className="max-h-[280px] overflow-y-auto space-y-0.5 my-1">
                      {POETIC_THEMES.map((preset) => {
                        const selected = preset.id === activeSkin;
                        const groupLabel = zh ? preset.groupZh : preset.groupEn;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => {
                              setSkinPopoverOpen(false);
                              void updateConfig({ uiSkin: preset.id });
                            }}
                            className="w-full px-2 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left text-[12px] hover:bg-[var(--hover)] ap-ease"
                            style={{
                              background: selected ? 'var(--accent-soft)' : 'transparent',
                              color: selected ? 'var(--accent)' : 'var(--text-1)',
                            }}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0"
                                style={{
                                  background: preset.accent,
                                  border: '1px solid rgba(128,128,128,0.28)',
                                }}
                              />
                              <span className="font-medium truncate">
                                {zh ? preset.nameZh : preset.nameEn}
                              </span>
                            </span>
                            <span className="text-[10.5px] shrink-0" style={{ color: 'var(--text-3)' }}>
                              {selected ? (
                                <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                              ) : (
                                groupLabel
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    {!isActivePdf && (
                      <div className="pt-1 mt-1" style={{ borderTop: '0.5px solid var(--hairline-soft)' }}>
                        <button
                          type="button"
                          onClick={() => {
                            setSkinPopoverOpen(false);
                            openExportPreviewModal();
                          }}
                          className="w-full px-2 py-1.5 rounded-[8px] flex items-center gap-2 text-left text-[12px] font-medium hover:bg-[var(--hover)] ap-ease"
                          style={{ color: 'var(--accent)' }}
                        >
                          <Palette className="w-3.5 h-3.5 shrink-0" />
                          <span>{t.docPublishPreviewMenu}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                <span>
                  {(() => {
                    if (isActivePdf) {
                      const totalLabel = pdfStatus.pageCount > 0 ? pdfStatus.pageCount : '-';
                      if (zh) {
                        return `PDF · 第 ${pdfStatus.currentPage} / ${totalLabel} 页 · 缩放 ${pdfStatus.scalePercent}%`;
                      }
                      return `PDF · Page ${pdfStatus.currentPage} / ${totalLabel} · ${pdfStatus.scalePercent}%`;
                    }
                    if (isSourceEdit || isPreviewMode) {
                      if (zh) {
                        return `行 ${cursorPos.line}，列 ${cursorPos.col}`;
                      }
                      return `Ln ${cursorPos.line}, Col ${cursorPos.col}`;
                    }
                    return 'Markdown · UTF-8';
                  })()}
                </span>
              </div>
            </footer>
          </>
        )}
      </div>

      {/* Tree Context Menu（多选命中时自动切为批量菜单，支持右键直接批量移到回收站） */}
      {contextMenu && (() => {
        const isBatchContextMenu =
          selectedTreePaths.length > 1 && selectedTreePaths.includes(contextMenu.entry.relPath);
        return (
          <div
            ref={contextMenuRef}
            data-kb-popover="1"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: contextMenuPos ? contextMenuPos.top : contextMenu.y,
              left: contextMenuPos ? contextMenuPos.left : contextMenu.x,
              visibility: contextMenuPos ? 'visible' : 'hidden',
              zIndex: 48,
            }}
            className="w-48 py-1 rounded-[10px] ap-glass-float max-h-[calc(100vh-16px)] overflow-y-auto"
          >
            {isBatchContextMenu ? (
              <>
                <div
                  className="px-3 py-1 text-[11px] font-semibold select-none"
                  style={{ color: 'var(--text-4)' }}
                >
                  {zh
                    ? `已选 ${selectedTreePaths.length} 项`
                    : `${selectedTreePaths.length} selected`}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const targets = [...selectedTreePaths];
                    setContextMenu(null);
                    setBatchDeletePaths(targets);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--status-red-soft)] flex items-center gap-2"
                  style={{ color: 'var(--status-red)' }}
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{t.kbBatchDeleteAction(selectedTreePaths.length)}</span>
                </button>
                <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                <button
                  type="button"
                  onClick={() => {
                    setContextMenu(null);
                    setSelectedTreePaths([]);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  style={{ color: 'var(--text-2)' }}
                >
                  <X className="w-3.5 h-3.5 opacity-70 shrink-0" />
                  {t.kbClearSelection}
                </button>
              </>
            ) : (
              <>
          {contextMenu.entry.isDir && (
            <>
              <button
                type="button"
                onClick={() => {
                  const dir = contextMenu.entry.relPath;
                  setContextMenu(null);
                  setTemplateMenuExpanded(false);
                  startInlineNewDoc(dir, 'blank');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <FilePlus className="w-3.5 h-3.5 opacity-70" />
                {t.kbNewChildDoc}
              </button>
              <button
                type="button"
                onClick={() => setTemplateMenuExpanded((v) => !v)}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-2"
              >
                <span className="inline-flex items-center gap-2">
                  <FileText className="w-3.5 h-3.5 opacity-70" />
                  {t.kbNewFromTemplate}
                </span>
                {templateMenuExpanded ? (
                  <ChevronDown className="w-3 h-3 opacity-60" />
                ) : (
                  <ChevronRight className="w-3 h-3 opacity-60" />
                )}
              </button>
              {templateMenuExpanded && (
                <div className="pl-3 pr-1 py-0.5 space-y-0.5">
                  {(
                    [
                      ['daily', t.kbTplDaily],
                      ['meeting', t.kbTplMeeting],
                      ['tech', t.kbTplTech],
                      ['troubleshoot', t.kbTplTroubleshoot],
                      ['reading', t.kbTplReading],
                    ] as Array<[DocTemplateKind, string]>
                  ).map(([kind, label]) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => {
                        const dir = contextMenu.entry.relPath;
                        setContextMenu(null);
                        setTemplateMenuExpanded(false);
                        startInlineNewDoc(dir, kind);
                      }}
                      className="w-full px-2.5 py-1 text-left text-[12px] rounded-[6px] hover:bg-[var(--bg-subtle)] truncate"
                      style={{ color: 'var(--text-2)' }}
                    >
                      {label}
                    </button>
                  ))}
                  {customTemplateEntries.map((tplEntry) => (
                    <button
                      key={tplEntry.relPath}
                      type="button"
                      onClick={() => {
                        const dir = contextMenu.entry.relPath;
                        setContextMenu(null);
                        setTemplateMenuExpanded(false);
                        void startInlineNewDocFromCustomTemplate(dir, tplEntry);
                      }}
                      className="w-full px-2.5 py-1 text-left text-[12px] rounded-[6px] hover:bg-[var(--bg-subtle)] truncate"
                      style={{ color: 'var(--accent)' }}
                    >
                      {stripMdExtension(tplEntry.name)}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  const dir = contextMenu.entry.relPath;
                  setContextMenu(null);
                  setTemplateMenuExpanded(false);
                  startInlineNewFolder(dir);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <FolderPlus className="w-3.5 h-3.5 opacity-70" />
                {t.kbNewChildFolder}
              </button>
              <button
                type="button"
                onClick={() => {
                  const dir = contextMenu.entry.relPath;
                  setContextMenu(null);
                  setTemplateMenuExpanded(false);
                  void handleImportMd(dir);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <Upload className="w-3.5 h-3.5 opacity-70" />
                {t.kbImportMdHere}
              </button>
              <button
                type="button"
                onClick={() => {
                  const dir = contextMenu.entry.relPath;
                  setContextMenu(null);
                  setTemplateMenuExpanded(false);
                  void handleImportFolder(dir);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <FolderOpen className="w-3.5 h-3.5 opacity-70" />
                {t.kbImportFolderHere}
              </button>
            </>
          )}
          {!contextMenu.entry.isDir && (
            <>
              {activeDocPath && !isActivePlanet && (
                <button
                  type="button"
                  onClick={() => {
                    const p = contextMenu.entry.relPath;
                    setContextMenu(null);
                    openSecondaryCompareDoc(p);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                >
                  <Columns2 className="w-3.5 h-3.5 opacity-70" />
                  {zh ? '在右侧对照打开' : 'Compare on right'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const p = contextMenu.entry.relPath;
                  setContextMenu(null);
                  void togglePinDoc(p);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <Star className="w-3.5 h-3.5 opacity-70" />
                {pinnedDocs.includes(contextMenu.entry.relPath) ? t.kbUnpin : t.kbPin}
              </button>
              {!isPdfDocPath(contextMenu.entry.relPath) &&
                !isSingleFileRootEntry(contextMenu.entry.relPath) && (
                <button
                  type="button"
                  onClick={() => {
                    const target = contextMenu.entry;
                    setContextMenu(null);
                    void handleDuplicateDoc(target);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                >
                  <CopyPlus className="w-3.5 h-3.5 opacity-70" />
                  {t.kbDuplicate}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const target = contextMenu.entry;
                  setContextMenu(null);
                  handleCopyDocRefLink(target);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <Link2 className="w-3.5 h-3.5 opacity-70" />
                {t.kbCopyRefLink}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.entry;
              setContextMenu(null);
              startInlineRename(target);
            }}
            className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
          >
            <Pencil className="w-3.5 h-3.5 opacity-70" />
            {t.kbRename}
          </button>
          {isTauriRuntime() && (
            <button
              type="button"
              onClick={() => {
                const p = contextMenu.entry.relPath;
                setContextMenu(null);
                void storageApi.revealDocEntry(p);
              }}
              className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
            >
              <FolderOpen className="w-3.5 h-3.5 opacity-70" />
              {t.kbReveal}
            </button>
          )}
          {(() => {
            const rid = getDocRootId(contextMenu.entry.relPath);
            const singleRoot = rid ? docRootsMap.get(rid) : undefined;
            if (!singleRoot || singleRoot.kind !== 'file') return null;
            return (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setContextMenu(null);
                    void handleMountParentFolder(singleRoot);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                >
                  <FolderPlus className="w-3.5 h-3.5 opacity-70" />
                  {t.kbRootMountParentFolder}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setContextMenu(null);
                    void handleUnmountDocRoot(singleRoot);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                >
                  <X className="w-3.5 h-3.5 opacity-70" />
                  {t.kbRootRemoveFromSidebar}
                </button>
              </>
            );
          })()}
          <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.entry;
              setContextMenu(null);
              setDeleteTarget(target);
            }}
            className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--status-red-soft)] flex items-center gap-2"
            style={{ color: 'var(--status-red)' }}
          >
            <Trash2 className="w-3.5 h-3.5" />
            {t.kbDeleteTrashAction}
          </button>
              </>
            )}
          </div>
        );
      })()}

      {/* 外部挂载根节点右键菜单 */}
      {rootContextMenu && (
        <div
          ref={rootContextMenuRef}
          data-kb-popover="1"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: rootContextMenuPos ? rootContextMenuPos.top : rootContextMenu.y,
            left: rootContextMenuPos ? rootContextMenuPos.left : rootContextMenu.x,
            visibility: rootContextMenuPos ? 'visible' : 'hidden',
            zIndex: 48,
          }}
          className="w-48 py-1 rounded-[10px] ap-glass-float max-h-[calc(100vh-16px)] overflow-y-auto"
        >
          {!rootContextMenu.root.available ? (
            <>
              <button
                type="button"
                onClick={() => {
                  const targetRoot = rootContextMenu.root;
                  setRootContextMenu(null);
                  void handleOpenDocRoot(targetRoot.kind, targetRoot.id);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <FolderOpen className="w-3.5 h-3.5 opacity-70" />
                {t.kbRootRelocate}
              </button>
              <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
              <button
                type="button"
                onClick={() => {
                  const targetRoot = rootContextMenu.root;
                  setRootContextMenu(null);
                  void handleUnmountDocRoot(targetRoot);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--status-red-soft)] flex items-center gap-2"
                style={{ color: 'var(--status-red)' }}
              >
                <X className="w-3.5 h-3.5" />
                {t.kbRootRemoveFromSidebar}
              </button>
            </>
          ) : (
            <>
              {rootContextMenu.root.kind === 'folder' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const dir = makeExternalRootVirtualPath(rootContextMenu.root.id);
                      setRootContextMenu(null);
                      setTemplateMenuExpanded(false);
                      expandAncestorDirs(dir);
                      startInlineNewDoc(dir, 'blank');
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <FilePlus className="w-3.5 h-3.5 opacity-70" />
                    {t.kbNewChildDoc}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTemplateMenuExpanded((v) => !v)}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-2"
                  >
                    <span className="inline-flex items-center gap-2">
                      <FileText className="w-3.5 h-3.5 opacity-70" />
                      {t.kbNewFromTemplate}
                    </span>
                    {templateMenuExpanded ? (
                      <ChevronDown className="w-3 h-3 opacity-60" />
                    ) : (
                      <ChevronRight className="w-3 h-3 opacity-60" />
                    )}
                  </button>
                  {templateMenuExpanded && (
                    <div className="pl-3 pr-1 py-0.5 space-y-0.5">
                      {(
                        [
                          ['daily', t.kbTplDaily],
                          ['meeting', t.kbTplMeeting],
                          ['tech', t.kbTplTech],
                          ['troubleshoot', t.kbTplTroubleshoot],
                          ['reading', t.kbTplReading],
                        ] as Array<[DocTemplateKind, string]>
                      ).map(([kind, label]) => (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => {
                            const dir = makeExternalRootVirtualPath(rootContextMenu.root.id);
                            setRootContextMenu(null);
                            setTemplateMenuExpanded(false);
                            expandAncestorDirs(dir);
                            startInlineNewDoc(dir, kind);
                          }}
                          className="w-full px-2.5 py-1 text-left text-[12px] rounded-[6px] hover:bg-[var(--bg-subtle)] truncate"
                          style={{ color: 'var(--text-2)' }}
                        >
                          {label}
                        </button>
                      ))}
                      {customTemplateEntries.map((tplEntry) => (
                        <button
                          key={tplEntry.relPath}
                          type="button"
                          onClick={() => {
                            const dir = makeExternalRootVirtualPath(rootContextMenu.root.id);
                            setRootContextMenu(null);
                            setTemplateMenuExpanded(false);
                            expandAncestorDirs(dir);
                            void startInlineNewDocFromCustomTemplate(dir, tplEntry);
                          }}
                          className="w-full px-2.5 py-1 text-left text-[12px] rounded-[6px] hover:bg-[var(--bg-subtle)] truncate"
                          style={{ color: 'var(--accent)' }}
                        >
                          {stripMdExtension(tplEntry.name)}
                        </button>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const dir = makeExternalRootVirtualPath(rootContextMenu.root.id);
                      setRootContextMenu(null);
                      setTemplateMenuExpanded(false);
                      expandAncestorDirs(dir);
                      startInlineNewFolder(dir);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <FolderPlus className="w-3.5 h-3.5 opacity-70" />
                    {t.kbNewChildFolder}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const dir = makeExternalRootVirtualPath(rootContextMenu.root.id);
                      setRootContextMenu(null);
                      setTemplateMenuExpanded(false);
                      void handleImportMd(dir);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <Upload className="w-3.5 h-3.5 opacity-70" />
                    {t.kbImportMdHere}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const dir = makeExternalRootVirtualPath(rootContextMenu.root.id);
                      setRootContextMenu(null);
                      setTemplateMenuExpanded(false);
                      void handleImportFolder(dir);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <FolderOpen className="w-3.5 h-3.5 opacity-70" />
                    {t.kbImportFolderHere}
                  </button>
                  <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                </>
              )}
              {isTauriRuntime() && (
                <button
                  type="button"
                  onClick={() => {
                    const vPath = makeExternalRootVirtualPath(rootContextMenu.root.id);
                    setRootContextMenu(null);
                    void storageApi.revealDocEntry(vPath);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                >
                  <FolderOpen className="w-3.5 h-3.5 opacity-70" />
                  {t.kbReveal}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setRootContextMenu(null);
                  void refreshDocRoots().then((roots) => refreshTree(roots));
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <RefreshCw className="w-3.5 h-3.5 opacity-70" />
                {t.kbRootRefresh}
              </button>
              <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
              <button
                type="button"
                onClick={() => {
                  const targetRoot = rootContextMenu.root;
                  setRootContextMenu(null);
                  void handleUnmountDocRoot(targetRoot);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                style={{ color: 'var(--text-2)' }}
              >
                <X className="w-3.5 h-3.5 opacity-70" />
                {t.kbRootRemoveFromSidebar}
              </button>
            </>
          )}
        </div>
      )}

      {/* 「锚点工作区」与「外部工作区」分区头更多图标 / 空白处右键菜单 */}
      {sectionMenu && (
        <div
          ref={sectionMenuRef}
          data-kb-popover="1"
          onClick={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: sectionMenuPos ? sectionMenuPos.top : sectionMenu.y,
            left: sectionMenuPos ? sectionMenuPos.left : sectionMenu.x,
            visibility: sectionMenuPos ? 'visible' : 'hidden',
            zIndex: 48,
          }}
          className="w-52 py-1 rounded-[10px] ap-glass-float max-h-[calc(100vh-16px)] overflow-y-auto"
        >
          {sectionMenu.section === 'workspace' ? (
            <>
              <button
                type="button"
                onClick={() => {
                  closeAllPopovers();
                  expandAncestorDirs('');
                  startInlineNewDoc('', 'blank');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <FilePlus className="w-3.5 h-3.5 opacity-70" />
                {t.kbNewDoc}
              </button>
              <button
                type="button"
                onClick={() => setTemplateMenuExpanded((v) => !v)}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-2"
              >
                <span className="inline-flex items-center gap-2">
                  <FileText className="w-3.5 h-3.5 opacity-70" />
                  {t.kbNewFromTemplate}
                </span>
                {templateMenuExpanded ? (
                  <ChevronDown className="w-3 h-3 opacity-60" />
                ) : (
                  <ChevronRight className="w-3 h-3 opacity-60" />
                )}
              </button>
              {templateMenuExpanded && (
                <div className="pl-3 pr-1 py-0.5 space-y-0.5">
                  {(
                    [
                      ['daily', t.kbTplDaily],
                      ['meeting', t.kbTplMeeting],
                      ['tech', t.kbTplTech],
                      ['troubleshoot', t.kbTplTroubleshoot],
                      ['reading', t.kbTplReading],
                    ] as Array<[DocTemplateKind, string]>
                  ).map(([kind, label]) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => {
                        closeAllPopovers();
                        expandAncestorDirs('');
                        startInlineNewDoc('', kind);
                      }}
                      className="w-full px-2.5 py-1 text-left text-[12px] rounded-[6px] hover:bg-[var(--bg-subtle)] truncate"
                      style={{ color: 'var(--text-2)' }}
                    >
                      {label}
                    </button>
                  ))}
                  {customTemplateEntries.map((tplEntry) => (
                    <button
                      key={tplEntry.relPath}
                      type="button"
                      onClick={() => {
                        closeAllPopovers();
                        expandAncestorDirs('');
                        void startInlineNewDocFromCustomTemplate('', tplEntry);
                      }}
                      className="w-full px-2.5 py-1 text-left text-[12px] rounded-[6px] hover:bg-[var(--bg-subtle)] truncate"
                      style={{ color: 'var(--accent)' }}
                    >
                      {stripMdExtension(tplEntry.name)}
                    </button>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  closeAllPopovers();
                  expandAncestorDirs('');
                  startInlineNewFolder('');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <FolderPlus className="w-3.5 h-3.5 opacity-70" />
                {t.kbNewFolder}
              </button>
              <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
              <button
                type="button"
                onClick={() => {
                  closeAllPopovers();
                  void handleImportMd('');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <Upload className="w-3.5 h-3.5 opacity-70" />
                {t.kbImportMd}
              </button>
              <button
                type="button"
                onClick={() => {
                  closeAllPopovers();
                  void handleImportFolder('');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <FolderOpen className="w-3.5 h-3.5 opacity-70" />
                {t.kbImportFolder}
              </button>
              {isTauriRuntime() && (
                <>
                  <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                  <button
                    type="button"
                    onClick={() => {
                      closeAllPopovers();
                      void storageApi.revealDocEntry('');
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <FolderOpen className="w-3.5 h-3.5 opacity-70" />
                    {t.kbReveal}
                  </button>
                </>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  closeAllPopovers();
                  void handleOpenDocRoot('folder');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-2"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <FolderOpen className="w-3.5 h-3.5 opacity-70 shrink-0" />
                  <span className="truncate">{t.kbOpenFolder}</span>
                </span>
                <kbd className="text-[10.5px] font-mono shrink-0" style={{ color: 'var(--text-4)' }}>
                  {formatShortcutLabel('Mod+Shift+O')}
                </kbd>
              </button>
              <button
                type="button"
                onClick={() => {
                  closeAllPopovers();
                  void handleOpenDocRoot('file');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-2"
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <FileText className="w-3.5 h-3.5 opacity-70 shrink-0" />
                  <span className="truncate">{t.kbOpenFile}</span>
                </span>
                <kbd className="text-[10.5px] font-mono shrink-0" style={{ color: 'var(--text-4)' }}>
                  {formatShortcutLabel('Mod+O')}
                </kbd>
              </button>
              {docRoots.length > 0 && (
                <>
                  <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                  <button
                    type="button"
                    onClick={() => {
                      closeAllPopovers();
                      void refreshDocRoots().then((roots) => refreshTree(roots));
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <RefreshCw className="w-3.5 h-3.5 opacity-70" />
                    {t.kbExternalRefreshAll}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      closeAllPopovers();
                      void handleUnmountAllDocRoots();
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                    style={{ color: 'var(--text-2)' }}
                  >
                    <X className="w-3.5 h-3.5 opacity-70" />
                    {t.kbExternalClearAll}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}

      {/* External Local Asset Notice Modal（经 Portal 挂载到顶层避免受主画布层叠上下文裁切） */}
      {assetNotice &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: 'var(--backdrop-mask)' }}
            onClick={() => setAssetNotice(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              className="w-full max-w-[460px] rounded-[16px] p-5 space-y-3.5 ap-glass-modal"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {t.kbAssetPromptTitle}
              </div>
              <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                {t.kbAssetPromptBody(assetNotice.assets.length)}
              </p>

              <div
                className="rounded-[9px] px-3 py-2 space-y-1 max-h-[180px] overflow-y-auto font-mono text-[11.5px] select-text"
                style={{
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--hairline-soft)',
                  color: 'var(--text-2)',
                }}
              >
                {assetNotice.assets.map((a) => (
                  <div key={a.rawPath} className="break-all">
                    {a.rawPath}
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                {isTauriRuntime() && (
                  <button
                    type="button"
                    onClick={() => {
                      if (assetNotice.revealPath && isExternalVirtualPath(assetNotice.revealPath)) {
                        void storageApi.revealDocEntry(assetNotice.revealPath);
                      } else {
                        void storageApi.openDataDir();
                      }
                    }}
                    className="ap-btn ap-btn-sm"
                  >
                    {assetNotice.revealPath && isExternalVirtualPath(assetNotice.revealPath)
                      ? t.kbAssetOpenContainingDir
                      : t.kbAssetOpenDir}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAssetNotice(null)}
                  className="ap-btn ap-btn-primary ap-btn-sm"
                >
                  {t.kbAssetGotIt}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* 外部文档移动/重命名时询问是否同步移动同名 .assets 图片文件夹（对齐 Typora） */}
      {moveAssetsPrompt &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: 'var(--backdrop-mask)' }}
            onClick={() => resolveMoveAssetsPrompt('cancel')}
          >
            <div
              role="dialog"
              aria-modal="true"
              className="w-full max-w-[440px] rounded-[16px] p-5 space-y-3.5 ap-glass-modal"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {t.kbMoveAssetsTitle}
              </div>
              <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                {t.kbMoveAssetsBody(moveAssetsPrompt.docName)}
              </p>

              <label
                className="flex items-center gap-2 text-[12.5px] cursor-pointer select-none"
                style={{ color: 'var(--text-2)' }}
              >
                <input
                  type="checkbox"
                  checked={moveAssetsRemember}
                  onChange={(e) => setMoveAssetsRemember(e.target.checked)}
                  className="rounded accent-[var(--accent)]"
                />
                <span>{t.kbMoveAssetsRemember}</span>
              </label>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => resolveMoveAssetsPrompt('cancel')}
                  className="ap-btn ap-btn-sm"
                >
                  {t.cancel}
                </button>
                <button
                  type="button"
                  onClick={() => resolveMoveAssetsPrompt('only-doc')}
                  className="ap-btn ap-btn-sm"
                >
                  {t.kbMoveAssetsOnlyDoc}
                </button>
                <button
                  type="button"
                  onClick={() => resolveMoveAssetsPrompt('move')}
                  className="ap-btn ap-btn-primary ap-btn-sm"
                >
                  {t.kbMoveAssetsYes}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      {/* Floating Ghost Pill for Pointer-Event Tree Dragging */}
      {pointerDrag && (
        <div
          className="fixed pointer-events-none z-50 px-2.5 py-1.5 rounded-[9px] ap-glass-float flex items-center gap-1.5 text-[12px] font-medium max-w-[240px]"
          style={{
            left: `${pointerDrag.curX + 12}px`,
            top: `${pointerDrag.curY + 12}px`,
            color: 'var(--text-1)',
            borderColor: 'var(--accent)',
          }}
        >
          {pointerDrag.srcIsDir ? (
            <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          ) : (
            <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          )}
          <span className="truncate">{pointerDrag.srcName}</span>
        </div>
      )}

      {/* 单篇文档本地历史版本与 Diff 对比恢复弹窗 */}
      {activeDocPath && !isActivePlanet && (
        <DocHistoryModal
          open={historyModalOpen}
          docRelPath={activeDocPath}
          displayPath={formatDisplayRelPath(activeDocPath)}
          currentContent={content}
          lang={lang}
          onRestore={async (snapshotContent) => {
            const latestCurrent = editorControlRef.current?.flush() ?? contentRef.current;
            // 覆写前强制写入受保护历史快照（跳过 30 秒合并）并同步前端 diskContent，防止查看态恢复误跳写盘
            try {
              const backedUp = await storageApi.writeDocFile(activeDocPath, latestCurrent, {
                forceSnapshot: true,
              });
              diskContentRef.current = backedUp.content;
              setDiskContent(backedUp.content);
            } catch {
              // 忽略备份写入瞬时异常，仍继续执行可撤销恢复
            }
            let undoable = true;
            if (hasVisualEditor && editorControlRef.current) {
              editorControlRef.current.applyFormattedMarkdown(snapshotContent);
            } else if ((isSourceEdit || isPreviewSource) && activeCmRef.current) {
              activeCmRef.current.applyFormattedContent(snapshotContent);
            } else {
              undoable = false;
              handleContentChange(snapshotContent, activeDocPath);
              void flushSave(activeDocPath, snapshotContent);
            }
            let restoreMsg = zh
              ? '已备份当前版本并恢复选中历史快照'
              : 'Backed up current & restored snapshot';
            if (undoable) {
              restoreMsg = zh
                ? '已备份当前版本并恢复历史快照（可按 ⌘/Ctrl+Z 撤销）'
                : 'Backed up current & restored snapshot (undoable)';
            }
            pushToast(restoreMsg, 'ok');
          }}
          onClose={() => setHistoryModalOpen(false)}
        />
      )}

      {/* 知识库统一「排版与导出预览」懒加载弹窗（D4） */}
      {exportPreviewOpen && exportPreviewSnapshot && (
        <Suspense fallback={null}>
          <LazyDocThemeExportModal
            open={exportPreviewOpen}
            title={exportPreviewSnapshot.title}
            markdown={exportPreviewSnapshot.markdown}
            lang={lang}
            globalSkin={activeSkin}
            globalAccent={uiAccent}
            resolveDocImages={resolveDocImagesForExport}
            onApplyGlobalSkin={(skin) => {
              void updateConfig({ uiSkin: skin });
              pushToast(t.poeticSkinSwitched(getPoeticThemeName(skin, lang)), 'ok');
            }}
            onExportPdf={(skin, polarity) => handleExportPdf(skin, polarity)}
            onExportHtml={(skin, polarity) => handleExportHtml(skin, polarity)}
            onExportPng={(skin, polarity, layout) => handleExportLongPng(polarity, skin, layout)}
            onCopyRichText={(skin, polarity) => handleCopyRichText(skin, polarity)}
            onClose={() => setExportPreviewOpen(false)}
          />
        </Suspense>
      )}

      {/* 快捷键速查浮窗 */}
      <DocShortcutsModal
        open={shortcutsModalOpen}
        lang={lang}
        onClose={() => setShortcutsModalOpen(false)}
      />

      {/* 知识库专属命令面板（Cmd/Ctrl+Shift+P） */}
      <DocCommandPalette
        open={docCommandPaletteOpen}
        lang={lang}
        commands={docCommands}
        onClose={() => setDocCommandPaletteOpen(false)}
      />

      {/* Delete Confirmation Dialog */}
      <ConfirmDialog
        open={!!deleteTarget}
        title={t.kbDeleteTitle}
        body={(() => {
          if (!deleteTarget) return '';
          if (deleteTarget.isDir) return t.kbDeleteDirBody(deleteTarget.name, deleteChildCount);
          return t.kbDeleteFileBody(deleteTarget.name);
        })()}
        confirmLabel={t.kbDeleteTrashAction}
        cancelLabel={t.cancel}
        danger
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />

      {/* Batch Delete Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(batchDeletePaths && batchDeletePaths.length > 0)}
        title={t.kbBatchDeleteTitle}
        body={t.kbBatchDeleteBody(batchDeletePaths?.length ?? 0)}
        confirmLabel={t.kbDeleteTrashAction}
        cancelLabel={t.cancel}
        danger
        onCancel={() => setBatchDeletePaths(null)}
        onConfirm={() => void confirmBatchDelete()}
      />
    </div>
  );
}
