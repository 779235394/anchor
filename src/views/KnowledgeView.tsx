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
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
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
import { DocTabsBar } from '@/components/docEditor/DocTabsBar';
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
import { buildEnhancedDocHtml, renderDocToLongPngBytes } from '@/domain/docExport';
import { formatMarkdownDocument } from '@/domain/markdownFormat';
import { parseMarkdownImageTarget, toggleMarkdownTaskItem } from '@/domain/markdown';
import { resolveCurrentThemeMode } from '@/services/mermaidRender';
import { getDict } from '@/i18n';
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

interface ExternalAssetNoticeState {
  assets: ExternalDocAssetRef[];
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

export function KnowledgeView() {
  const {
    lang,
    pinnedDocsRaw,
    docsSortBy,
    docsSidebarWidth,
    dataDir,
    storageMode,
    docOrderRaw,
    activeDocPath,
    commandPaletteOpen,
    mobileModalOpen,
    updateModalOpen,
    knowledgeViewState,
    patchViewState,
    setActiveDocPath,
    togglePinDoc,
    setDocOrder,
    updateConfig,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      lang: s.config.lang,
      pinnedDocsRaw: s.config.pinnedDocs,
      docsSortBy: s.config.docsSortBy,
      docsSidebarWidth: s.config.docsSidebarWidth,
      dataDir: s.config.dataDir,
      storageMode: s.config.storageMode,
      docOrderRaw: s.data.meta.docOrder,
      activeDocPath: s.activeDocPath,
      commandPaletteOpen: s.commandPaletteOpen,
      mobileModalOpen: s.mobileModalOpen,
      updateModalOpen: s.updateModalOpen,
      knowledgeViewState: s.viewState.knowledge,
      patchViewState: s.patchViewState,
      setActiveDocPath: s.setActiveDocPath,
      togglePinDoc: s.togglePinDoc,
      setDocOrder: s.setDocOrder,
      updateConfig: s.updateConfig,
      pushToast: s.pushToast,
    })),
  );
  const t = getDict(lang);
  const pinnedDocs = pinnedDocsRaw ?? [];
  const pinnedDocsRef = useRef<string[]>(pinnedDocs);
  pinnedDocsRef.current = pinnedDocs;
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
  const typewriterMode = knowledgeViewState.typewriterMode;
  const focusParagraphMode = knowledgeViewState.focusParagraphMode;
  const wideWidth = knowledgeViewState.wideWidth;
  const showLineNumbers = knowledgeViewState.showLineNumbers;
  const tabsHidden = knowledgeViewState.tabsHidden;
  const formatSpaceCjkLatin = knowledgeViewState.formatSpaceCjkLatin;
  const zh = lang !== 'en';
  const isActivePdf = isPdfDocPath(activeDocPath);
  const [pdfRefreshTick, setPdfRefreshTick] = useState(0);
  const isVisualEdit = !isActivePdf && displayMode === 'edit' && !editSourceMode;
  const isSourceEdit = !isActivePdf && displayMode === 'edit' && editSourceMode;
  const isPreviewMode = !isActivePdf && displayMode === 'preview';
  /** 当前主编辑区（单栏编辑或预览左栏）是否挂载所见即所得可视化编辑器 */
  const hasVisualEditor = !isActivePdf && (displayMode === 'edit' || isPreviewMode) && !editSourceMode;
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
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [editorPrefsOpen, setEditorPrefsOpen] = useState(false);
  const [statsPopoverOpen, setStatsPopoverOpen] = useState(false);
  /** 阅读态顶栏自动收起状态（向下滚动隐藏，向上滚动或移至顶缘唤回） */
  const [readingHeaderHidden, setReadingHeaderHidden] = useState(false);
  /** 上一次阅读态滚动位置，用于判定上下滚动方向 */
  const lastViewerScrollTopRef = useRef(0);
  const newBtnRef = useRef<HTMLButtonElement | null>(null);
  const importBtnRef = useRef<HTMLButtonElement | null>(null);
  const statsBtnRef = useRef<HTMLButtonElement | null>(null);
  const prefsBtnRef = useRef<HTMLButtonElement | null>(null);
  const moreBtnRef = useRef<HTMLButtonElement | null>(null);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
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
  const [externalDropHover, setExternalDropHover] = useState(false);
  const [externalDropDir, setExternalDropDir] = useState<string>('');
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
  const editorControlRef = useRef<DocMarkdownEditorHandle | null>(null);

  useDialogA11y(!!assetNotice, () => setAssetNotice(null));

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
  }, [contextMenu]);

  contentRef.current = content;
  diskContentRef.current = diskContent;
  activePathRef.current = activeDocPath;
  entriesRef.current = entries;
  docOrderRef.current = docOrder;
  sortByRef.current = sortBy;
  expandedDirsRef.current = expandedDirs;

  const refreshTree = useCallback(async () => {
    try {
      const list = await storageApi.listDocsTree();
      setEntries(list);
      return list;
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
      return [];
    } finally {
      setLoadingTree(false);
    }
  }, [pushToast]);

  const prevWorkspaceKeyRef = useRef(workspaceSessionKey);

  // 初始化与切换工作区时加载目录树，并严格恢复本工作区会话（首次无记录默认全折叠，绝不按码点盲撑开子目录）
  useEffect(() => {
    let mounted = true;
    const nextWsKey = `${storageMode}:${dataDir}`;
    sessionHydratedKeyRef.current = null;
    if (prevWorkspaceKeyRef.current !== nextWsKey) {
      prevWorkspaceKeyRef.current = nextWsKey;
      setExpandedDirs({});
      setActiveDocPath(null);
      setSelectedText('');
      setLastClosedSecondaryPath(null);
      recentlyClosedTabsRef.current = [];
      setSelectedTreePaths([]);
      setBatchDeletePaths(null);
      patchViewState('knowledge', {
        openTabs: [],
        pinnedTabs: [],
        secondaryDocPath: null,
      });
      setNavHistoryState({ stack: [], idx: -1 });
    }
    void refreshTree().then((list) => {
      if (!mounted) return;
      const validFiles = new Set(list.filter((e) => !e.isDir).map((e) => e.relPath));
      const validDirs = new Set(list.filter((e) => e.isDir).map((e) => e.relPath));
      const savedSession = readKnowledgeWorkspaceSession(nextWsKey);

      if (savedSession) {
        // 严格恢复上次折叠/展开态与多标签/对照会话，100% 尊重用户收起状态
        const nextExpanded: Record<string, boolean> = {};
        for (const [dirPath, isOpen] of Object.entries(savedSession.expandedDirs)) {
          if (isOpen && validDirs.has(dirPath)) {
            nextExpanded[dirPath] = true;
          }
        }
        setExpandedDirs(nextExpanded);

        const restoredTabs = savedSession.openTabs.filter((p) => validFiles.has(p));
        const restoredPinned = savedSession.pinnedTabs.filter((p) => validFiles.has(p));
        const restoredSecondary =
          savedSession.secondaryDocPath && validFiles.has(savedSession.secondaryDocPath)
            ? savedSession.secondaryDocPath
            : null;

        // 若外部跳转（如全局搜索/复盘/灵感 openDoc）在树加载前已指定目标文档，确保并入标签栏防被旧会话抹除
        const cur = activePathRef.current;
        if (cur && validFiles.has(cur) && !restoredTabs.includes(cur)) {
          restoredTabs.push(cur);
          while (restoredTabs.length > 24) {
            const dropIdx = restoredTabs.findIndex(
              (p) => p !== cur && !restoredPinned.includes(p),
            );
            if (dropIdx < 0) break;
            restoredTabs.splice(dropIdx, 1);
          }
        }

        patchViewState('knowledge', {
          openTabs: restoredTabs,
          pinnedTabs: restoredPinned,
          secondaryDocPath: restoredSecondary,
        });

        if (!cur || !validFiles.has(cur)) {
          if (savedSession.lastActiveDocPath && validFiles.has(savedSession.lastActiveDocPath)) {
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
            const orderedRoots = buildDocTree(list, sortByRef.current, docOrderRef.current);
            const firstRootDoc = orderedRoots.find((n) => !n.entry.isDir)?.entry.relPath ?? null;
            setActiveDocPath(firstRootDoc);
          }
        }
      }
      sessionHydratedKeyRef.current = nextWsKey;
    });
    return () => {
      mounted = false;
    };
  }, [dataDir, storageMode, patchViewState, refreshTree, setActiveDocPath]);

  // 实时按工作区持久化目录展开态、上次停留文档与多标签/对照会话
  useEffect(() => {
    if (sessionHydratedKeyRef.current !== workspaceSessionKey) return;
    writeKnowledgeWorkspaceSession(workspaceSessionKey, {
      expandedDirs,
      lastActiveDocPath: activeDocPath,
      openTabs,
      pinnedTabs,
      secondaryDocPath: secondaryDocPath || null,
    });
  }, [
    workspaceSessionKey,
    expandedDirs,
    activeDocPath,
    openTabs,
    pinnedTabs,
    secondaryDocPath,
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
      if (!p) return;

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
    [pushToast],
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
    [patchViewState, updateConfig],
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
        setContent(file.content);
        setContentDocKey(targetScopeKey);
        setDiskContent(file.content);
        setSaveState('saved');
      })
      .catch(() => {
        if (!cancelled) {
          docDirtyRef.current = false;
          setContent('');
          setContentDocKey(targetScopeKey);
          setDiskContent('');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeDocPath, dataDir, storageMode]);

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

  /** 为多格式导出（PDF / HTML / PNG / 富文本）统一预解析文档引用的全部工作区本地图片 Data URL */
  const resolveDocImagesForExport = useCallback(
    async (latestMd: string): Promise<Record<string, string>> => {
      const resolvedImages: Record<string, string> = { ...imageDataMap };
      if (!isTauriRuntime() || !latestMd.includes('![')) {
        return resolvedImages;
      }
      const regex = /!\[[^\]]*\]\(([^)\n]+)\)/g;
      let match: RegExpExecArray | null;
      const missing: Array<{ mdSrc: string; attRel: string }> = [];
      while ((match = regex.exec(latestMd)) !== null) {
        const mdSrc = parseMarkdownImageTarget(match[1]);
        if (!mdSrc || resolvedImages[mdSrc]) continue;
        const attRel = extractWorkspaceAttachmentRelPath(mdSrc);
        if (attRel) missing.push({ mdSrc, attRel });
      }
      for (const item of missing) {
        const cached = workspaceImageCache.get(item.attRel);
        if (cached) {
          resolvedImages[item.mdSrc] = cached;
          continue;
        }
        if (workspaceImageCache.hasFailed(item.attRel)) continue;
        try {
          const url = await storageApi.readAttachmentDataUrl(item.attRel);
          if (url) {
            workspaceImageCache.set(item.attRel, url);
            resolvedImages[item.mdSrc] = url;
          } else {
            workspaceImageCache.markFailed(item.attRel);
          }
        } catch {
          workspaceImageCache.markFailed(item.attRel);
        }
      }
      return resolvedImages;
    },
    [imageDataMap],
  );

  const handleExportPdf = useCallback(async () => {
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
      const html = await buildEnhancedDocHtml({
        title: docTitle,
        markdown: latestMd,
        imageDataMap: resolvedImages,
        theme: 'light',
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
  }, [
    exportingAsset,
    exportingPdf,
    flushSave,
    lang,
    printHtmlFallback,
    pushToast,
    resolveDocImagesForExport,
    t,
    zh,
  ]);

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

  /** 导出独立自包含 HTML 单文件（内嵌双主题样式、代码高亮、矢量图表与图片） */
  const handleExportHtml = useCallback(async () => {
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
        theme: resolveCurrentThemeMode(),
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
  }, [exportingAsset, lang, pushToast, resolveDocImagesForExport, zh]);

  /** 导出高清长图 PNG（支持海图白浅色或深海石墨深色纸面） */
  const handleExportLongPng = useCallback(
    async (pngTheme: 'light' | 'dark') => {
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
          theme: pngTheme,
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
    [exportingAsset, lang, pushToast, resolveDocImagesForExport, zh],
  );

  /** 复制为带排版的纯净富文本（可直接粘贴到邮件、办公文档或公众号后台） */
  const handleCopyRichText = useCallback(async () => {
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
        theme: 'light',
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
      pushToast(zh ? '已复制为带格式富文本' : 'Copied as rich text', 'ok');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    }
  }, [pushToast, resolveDocImagesForExport, zh]);

  /** 将文档中的外部网络图片一键下载并转存至本地工作区 attachments/ 目录 */
  const handleLocalizeExternalImage = useCallback(
    async (
      url: string,
      updateSrc: (nextMdSrc: string, nextDataUrl: string) => void,
      targetDocRelPath?: string,
    ) => {
      const curPath = targetDocRelPath ?? activePathRef.current;
      if (!curPath) return;
      try {
        const meta = await storageApi.localizeExternalImage(url);
        const dataUrl = await storageApi.readAttachmentDataUrl(meta.relPath);
        const relImgPath = computeAttachmentRelPath(curPath, meta.relPath);
        if (dataUrl && curPath === activePathRef.current) {
          setImageDataMap((prev) => ({ ...prev, [relImgPath]: dataUrl }));
        }
        updateSrc(relImgPath, dataUrl || relImgPath);
        pushToast(zh ? '外链图片已转存到本地附件目录' : 'Image localized to workspace', 'ok');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },
    [pushToast, zh],
  );

  /** 对文档内任意图片调用系统原生离线 OCR 提字并复制至剪贴板（外链走 Rust 端下载彻底规避 WebView CORS） */
  const handleOcrDocImage = useCallback(
    async (src: string, mdSrc: string) => {
      try {
        let dataUrl = src;
        const attRel = !dataUrl.startsWith('data:image/')
          ? extractWorkspaceAttachmentRelPath(mdSrc)
          : null;
        if (attRel) {
          dataUrl = await storageApi.readAttachmentDataUrl(attRel);
        }

        let extracted = '';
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
    let unlisten: (() => void) | null = null;
    void storageApi
      .onDocsExternalChange(() => {
        clearWorkspaceImageFailedKeys();
        void refreshTree().then(async (list) => {
          // 同步裁剪已被外部程序删除的目录展开态、打开标签、导航历史与右侧对照面板路径
          const validDocSet = new Set(list.filter((e) => !e.isDir).map((e) => e.relPath));
          const validDirSet = new Set(list.filter((e) => e.isDir).map((e) => e.relPath));
          setExpandedDirs((prev) => {
            const keys = Object.keys(prev);
            let changed = false;
            const next: Record<string, boolean> = {};
            for (const k of keys) {
              if (prev[k] && validDirSet.has(k)) {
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
              if (validDocSet.has(p)) {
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
          const prunedTabs = kv.openTabs.filter((p) => validDocSet.has(p));
          const prunedPinned = kv.pinnedTabs.filter((p) => validDocSet.has(p));
          let prunedSecondary: string | null = null;
          if (kv.secondaryDocPath === '') {
            prunedSecondary = '';
          } else if (kv.secondaryDocPath && validDocSet.has(kv.secondaryDocPath)) {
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
          }

          const cur = activePathRef.current;
          if (!cur) return;
          const stillExists = validDocSet.has(cur);
          if (!stillExists) {
            const nextFromTab = prunedTabs[0] ?? null;
            if (nextFromTab) {
              setActiveDocPath(nextFromTab);
            } else {
              const orderedRoots = buildDocTree(list, sortByRef.current, docOrderRef.current);
              const firstRootDoc = orderedRoots.find((n) => !n.entry.isDir)?.entry.relPath ?? null;
              setActiveDocPath(firstRootDoc);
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
        unlisten = fn;
      });
    return () => {
      unlisten?.();
    };
  }, [patchViewState, refreshTree, setActiveDocPath]);

  // 切换文档或工作区时释放上一篇文档的局部图片映射并清理失败标记，防止旧图常驻内存
  useEffect(() => {
    setImageDataMap({});
    clearWorkspaceImageFailedKeys();
  }, [activeDocPath, dataDir, storageMode]);

  // 解析当前 Markdown 文档引用的工作区附件图片：仅在 `content` 归属当前「工作区 + 文档」时解析，避免切文档或切库后图片错配或漏刷
  useEffect(() => {
    if (!isTauriRuntime() || !activeDocScopeKey || contentDocKey !== activeDocScopeKey) return;
    if (!content || !content.includes('![')) {
      setImageDataMap((prev) => (Object.keys(prev).length > 0 ? {} : prev));
      return;
    }
    let cancelled = false;
    const regex = /!\[[^\]]*\]\(([^)\n]+)\)/g;
    const needed: Array<{ mdSrc: string; attRel: string }> = [];
    const currentCachedMap: Record<string, string> = {};
    const seenSrc = new Set<string>();
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      const mdSrc = parseMarkdownImageTarget(match[1]);
      if (!mdSrc || seenSrc.has(mdSrc)) continue;
      seenSrc.add(mdSrc);
      const attRel = extractWorkspaceAttachmentRelPath(mdSrc);
      if (!attRel) continue;
      const hit = workspaceImageCache.get(attRel);
      if (hit) {
        currentCachedMap[mdSrc] = hit;
        continue;
      }
      if (workspaceImageCache.hasFailed(attRel)) continue;
      needed.push({ mdSrc, attRel });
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
        needed.map(async ({ mdSrc, attRel }) => {
          try {
            const dataUrl = await storageApi.readAttachmentDataUrl(attRel);
            if (!dataUrl) {
              workspaceImageCache.markFailed(attRel);
              return null;
            }
            workspaceImageCache.set(attRel, dataUrl);
            return [mdSrc, dataUrl] as const;
          } catch {
            workspaceImageCache.markFailed(attRel);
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
    setNewMenuOpen(false);
    setImportMenuOpen(false);
    setMoreMenuOpen(false);
    setEditorPrefsOpen(false);
    setStatsPopoverOpen(false);
    setContextMenu(null);
  }, []);

  const anyPopoverOpenRef = useRef(false);
  anyPopoverOpenRef.current = Boolean(
    newMenuOpen ||
      importMenuOpen ||
      moreMenuOpen ||
      editorPrefsOpen ||
      statsPopoverOpen ||
      contextMenu,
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
      saveTimerRef.current = setTimeout(() => {
        void flushSave(targetPath, nextMd);
      }, 500);
    },
    [flushSave],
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

  /** 递归展开指定目录及其所有祖先文件夹，保证原位输入框或目标文档立即在树中可见 */
  const expandAncestorDirs = useCallback((dirPath: string) => {
    if (!dirPath) return;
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

  /** 扫描顶层 `_templates/` 目录下的全部自定义 Markdown 模板文件 */
  const customTemplateEntries = useMemo(() => listCustomTemplateEntries(entries), [entries]);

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
      if (parentDir) {
        expandAncestorDirs(parentDir);
      }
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
        if (parentDir) {
          expandAncestorDirs(parentDir);
        }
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
      if (parentDir) {
        expandAncestorDirs(parentDir);
      }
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
          setExpandedDirs((prev) => ({
            ...prev,
            [relPath]: true,
            ...(inlineEdit.parentDir ? { [inlineEdit.parentDir]: true } : {}),
          }));
          await refreshTree();
          setFocusedTreePath(relPath);
          setInlineEdit(null);
        } else if (inlineEdit.mode === 'new-doc') {
          const fileName = ensureMdFileName(raw);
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
          if (inlineEdit.parentDir) {
            setExpandedDirs((prev) => ({ ...prev, [inlineEdit.parentDir]: true }));
          }
          await refreshTree();
          pendingFocusNewDocRef.current = relPath;
          setActiveDocPath(relPath);
          setFocusedTreePath(relPath);
          patchViewState('knowledge', { viewMode: 'edit', editSourceMode: false });
          setInlineEdit(null);
        } else if (inlineEdit.mode === 'rename' && inlineEdit.targetEntry) {
          const entry = inlineEdit.targetEntry;
          const nextName = entry.isDir
            ? sanitizeEntryName(raw)
            : ensureDocFileName(raw, isPdfDocPath(entry.relPath));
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
          const curActive = activePathRef.current;
          const isActiveInside =
            curActive === entry.relPath ||
            (entry.isDir && Boolean(curActive?.startsWith(`${entry.relPath}/`)));
          if (isActiveInside) {
            await flushSave();
          }
          const renamed = await storageApi.renameDocEntry(entry.relPath, newRelPath);
          if (Object.keys(docOrderRef.current).length > 0) {
            setDocOrder(
              remapDocOrderOnRename(docOrderRef.current, entry.relPath, renamed, entry.isDir),
            );
          }
          syncPinnedDocsOnRename(entry.relPath, renamed, entry.isDir);
          await refreshTree();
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
      cancelInlineEdit,
      flushSave,
      inlineEdit,
      patchViewState,
      pushToast,
      refreshTree,
      setActiveDocPath,
      setDocOrder,
      syncPinnedDocsOnRename,
      t,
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

  /** 在同级目录下创建指定文档的完整副本（自动防重名递增编号）并立即打开 */
  const handleDuplicateDoc = useCallback(
    async (entry: DocEntry) => {
      if (entry.isDir || isPdfDocPath(entry.relPath)) return;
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
    [expandAncestorDirs, flushSave, lang, pushToast, refreshTree, setActiveDocPath, t],
  );

  /** 复制指定文档相对于当前激活文档的标准 Markdown 引用链接至剪贴板 */
  const handleCopyDocRefLink = useCallback(
    (entry: DocEntry) => {
      if (entry.isDir) return;
      const mdLink = buildDocMarkdownLink(activePathRef.current ?? '', entry.relPath);
      if (!mdLink) return;
      void navigator.clipboard?.writeText(mdLink).then(() => {
        pushToast(t.kbCopiedRefLink, 'ok');
      });
    },
    [pushToast, t.kbCopiedRefLink],
  );

  /** 在左侧目录树中展开全部祖先目录、滚动居中并短暂高亮当前激活文档 */
  const handleLocateActiveDoc = useCallback(() => {
    const curPath = activePathRef.current;
    if (!curPath) return;
    if (useWorkbenchStore.getState().viewState.knowledge.treeQuery.trim()) {
      setSearchQuery('');
    }
    const parent = getParentRelPath(curPath);
    if (parent) {
      expandAncestorDirs(parent);
    }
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

  // 左侧搜索框防抖 180ms 联动后端 Rust 增量全文索引，同框展示正文命中摘要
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
      void storageApi
        .searchDocs(q)
        .then((hits) => {
          if (contentSearchSeqRef.current !== seq) return;
          setContentSearchHits(hits);
          setContentSearching(false);
        })
        .catch(() => {
          if (contentSearchSeqRef.current !== seq) return;
          setContentSearchHits([]);
          setContentSearching(false);
        });
    }, 180);
    return () => clearTimeout(timer);
  }, [dataDir, entries.length, searchQuery, storageMode]);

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
    const nextFileName = ensureDocFileName(trimmed, activeIsPdf);
    const nextRelPath = joinDocRelPath(parent, nextFileName);
    if (nextRelPath === activeDocPath) {
      restoreEditorFocus();
      return;
    }
    try {
      await flushSave();
      const renamed = await storageApi.renameDocEntry(activeDocPath, nextRelPath);
      if (Object.keys(docOrderRef.current).length > 0) {
        setDocOrder(remapDocOrderOnRename(docOrderRef.current, activeDocPath, renamed, false));
      }
      syncPinnedDocsOnRename(activeDocPath, renamed, false);
      await refreshTree();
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
    ): Promise<boolean> => {
      const entry = entriesRef.current.find((e) => e.relPath === srcRelPath);
      if (!entry) return false;
      const curParent = getParentRelPath(srcRelPath);
      if (curParent === targetDirRelPath) {
        if (insertHint) {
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
        const isActiveInside =
          activePathRef.current === srcRelPath ||
          (entry.isDir && !!activePathRef.current?.startsWith(`${srcRelPath}/`));
        if (isActiveInside) await flushSave();
        const moved = await storageApi.renameDocEntry(srcRelPath, newRelPath);
        syncPinnedDocsOnRename(srcRelPath, moved, entry.isDir);
        if (targetDirRelPath) {
          expandAncestorDirs(targetDirRelPath);
        }
        const refreshed = await refreshTree();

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
      ensureManualSortMode,
      expandAncestorDirs,
      flushSave,
      handleReorderEntry,
      pushToast,
      refreshTree,
      setActiveDocPath,
      setDocOrder,
      syncPinnedDocsOnRename,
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

  // 当已选目录变化或目录被删时，自动重置落入非法子树/已失效的批量移动目标目录为根目录
  useEffect(() => {
    if (!batchMoveTargetDir) return;
    const targetExists = entries.some((e) => e.isDir && e.relPath === batchMoveTargetDir);
    const targetInsideSelected = selectedTreePaths.some(
      (p) => batchMoveTargetDir === p || batchMoveTargetDir.startsWith(`${p}/`),
    );
    if (!targetExists || targetInsideSelected) {
      setBatchMoveTargetDir('');
    }
  }, [batchMoveTargetDir, entries, selectedTreePaths]);

  /** 批量移动多选的文档或文件夹至指定目标目录（自动跳过冗余子路径与非法自身子树，仅对成功项计数） */
  const handleBatchMoveSelected = useCallback(async () => {
    if (batchBusy || selectedTreePaths.length === 0) return;
    const entryMap = new Map(entriesRef.current.map((e) => [e.relPath, e]));
    // 若同时选中父文件夹及其子项，仅移动顶层祖先防止二次找不到路径
    const sorted = [...selectedTreePaths].sort((a, b) => a.length - b.length);
    const topPaths = sorted.filter(
      (p) => !sorted.some((other) => other !== p && p.startsWith(`${other}/`)),
    );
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
        const ok = await handleMoveEntry(relPath, batchMoveTargetDir);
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
  }, [batchBusy, batchMoveTargetDir, handleMoveEntry, pushToast, selectedTreePaths, zh]);

  /** 批量删除已确认的多选目录树条目，并清理关联标签与激活状态 */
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
      for (const relPath of topPaths) {
        const entry = entryMap.get(relPath);
        if (!entry) continue;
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
        if (Object.keys(docOrderRef.current).length > 0) {
          setDocOrder(pruneDocOrderOnDelete(docOrderRef.current, relPath, entry.isDir));
        }
        syncPinnedDocsOnDelete(relPath, entry.isDir);
      }
      setSelectedTreePaths([]);
      const list = await refreshTree();
      if (deletedActive) {
        const remainingTab = useWorkbenchStore.getState().viewState.knowledge.openTabs[0] ?? null;
        if (remainingTab) {
          setActiveDocPath(remainingTab);
        } else {
          const orderedRoots = buildDocTree(list, sortByRef.current, docOrderRef.current);
          const firstRootDoc = orderedRoots.find((n) => !n.entry.isDir)?.entry.relPath ?? null;
          setActiveDocPath(firstRootDoc);
        }
      }
      pushToast(
        zh ? `已删除 ${topPaths.length} 项` : `Deleted ${topPaths.length} item(s)`,
        'ok',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setBatchBusy(false);
    }
  }, [
    batchDeletePaths,
    pushToast,
    refreshTree,
    setActiveDocPath,
    setDocOrder,
    syncPinnedDocsOnDelete,
    zh,
  ]);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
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
      if (Object.keys(docOrderRef.current).length > 0) {
        setDocOrder(pruneDocOrderOnDelete(docOrderRef.current, target.relPath, target.isDir));
      }
      syncPinnedDocsOnDelete(target.relPath, target.isDir);
      const list = await refreshTree();
      if (
        activeDocPath === target.relPath ||
        (target.isDir && activeDocPath?.startsWith(`${target.relPath}/`))
      ) {
        const remainingTab = useWorkbenchStore.getState().viewState.knowledge.openTabs[0] ?? null;
        if (remainingTab) {
          setActiveDocPath(remainingTab);
        } else {
          const orderedRoots = buildDocTree(list, sortByRef.current, docOrderRef.current);
          const firstRootDoc = orderedRoots.find((n) => !n.entry.isDir)?.entry.relPath ?? null;
          setActiveDocPath(firstRootDoc);
        }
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
    try {
      const res = await storageApi.importMdFolder(targetDir);
      if (!res) return;
      if (res.importedDocs.length === 0) {
        pushToast(t.kbImportFolderEmpty, 'info');
        return;
      }

      // Expand target parent & imported root folder so newly imported files are immediately visible
      const expandPath = res.rootFolderRelPath;
      if (expandPath) {
        const parts = expandPath.split('/');
        setExpandedDirs((prev) => {
          const next = { ...prev };
          for (let i = 1; i <= parts.length; i += 1) {
            next[parts.slice(0, i).join('/')] = true;
          }
          return next;
        });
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
          setAssetNotice({ assets: allRefs });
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
    try {
      const imported = await storageApi.importMdFiles(targetDir);
      if (imported.length > 0) {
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
              setAssetNotice({ assets: refs });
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
      setAssetNotice({ assets: refs });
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
        setAssetNotice({ assets: allRefs });
      }
    } catch {
      // ignore asset scan error
    }
  }, []);

  const handleDropExternalPaths = useCallback(
    async (paths: string[], targetDir: string) => {
      if (!isTauriRuntime() || paths.length === 0) return;
      try {
        const res = await storageApi.importDocPaths(paths, targetDir);
        if (res.importedDocs.length === 0) {
          pushToast(t.kbDropExternalEmpty, 'info');
          return;
        }
        if (targetDir) expandAncestorDirs(targetDir);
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
      pushToast,
      refreshTree,
      scanImportedDocsForAssets,
      setActiveDocPath,
      t,
    ],
  );

  const resolveExternalTargetDir = useCallback((clientPos?: NativeDropPoint): string => {
    if (!clientPos || !treeScrollRef.current) return '';
    const el = document.elementFromPoint(clientPos.x, clientPos.y) as HTMLElement | null;
    const row = el?.closest('[data-doc-row-path]') as HTMLElement | null;
    if (!row || !treeScrollRef.current.contains(row)) return '';
    const rowPath = row.dataset.docRowPath || '';
    const rowIsDir = row.dataset.docRowDir === '1';
    if (!rowPath) return '';
    return rowIsDir ? rowPath : getParentRelPath(rowPath);
  }, []);

  const handleDropExternalPathsRef = useRef(handleDropExternalPaths);
  handleDropExternalPathsRef.current = handleDropExternalPaths;

  // Register Tauri native OS file/folder drag-drop on the left knowledge tree
  useEffect(() => {
    if (focusMode || !isTauriRuntime()) return;
    return registerNativeDropZone({
      getElement: () => treeAsideRef.current,
      priority: 3,
      onHoverChange: (hovering, clientPos) => {
        if (!hovering) {
          setExternalDropHover(false);
          setExternalDropDir('');
          return;
        }
        setExternalDropHover(true);
        setExternalDropDir(resolveExternalTargetDir(clientPos));
      },
      onDropPaths: (paths, clientPos) => {
        const targetDir = resolveExternalTargetDir(clientPos);
        setExternalDropHover(false);
        setExternalDropDir('');
        void handleDropExternalPathsRef.current(paths, targetDir);
      },
    });
  }, [focusMode, resolveExternalTargetDir]);

  // Browser preview fallback for dragging external .md files onto the sidebar
  const handleBrowserExternalDrop = async (e: React.DragEvent<HTMLElement>) => {
    if (isTauriRuntime()) return;
    if (!e.dataTransfer?.files || e.dataTransfer.files.length === 0) return;
    e.preventDefault();
    const targetDir = resolveExternalTargetDir({ x: e.clientX, y: e.clientY });
    setExternalDropHover(false);
    setExternalDropDir('');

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
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button')) return;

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
      if (rootDropEl && getParentRelPath(entry.relPath) !== '') {
        return { kind: 'inside', dirRelPath: '' };
      }

      const rowEl = el.closest('[data-doc-row-path]') as HTMLElement | null;
      if (rowEl && container.contains(rowEl)) {
        const targetRelPath = rowEl.dataset.docRowPath || '';
        const targetIsDir = rowEl.dataset.docRowDir === '1';
        if (!targetRelPath || targetRelPath === entry.relPath) return null;
        if (entry.isDir && targetRelPath.startsWith(`${entry.relPath}/`)) return null;

        const rect = rowEl.getBoundingClientRect();
        const ratio = (clientY - rect.top) / Math.max(1, rect.height);
        const targetParent = getParentRelPath(targetRelPath);

        if (targetIsDir) {
          if (entry.isDir) {
            if (ratio < 0.25) {
              return { kind: 'before', targetRelPath, parentDir: targetParent };
            }
            if (ratio > 0.75) {
              return { kind: 'after', targetRelPath, parentDir: targetParent };
            }
            return { kind: 'inside', dirRelPath: targetRelPath };
          }
          // Dragging a file over a folder always drops inside that folder
          return { kind: 'inside', dirRelPath: targetRelPath };
        }

        // Target is a file row
        if (!entry.isDir) {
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

      if (container.contains(el) && getParentRelPath(entry.relPath) !== '') {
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
    const matched = entries.filter(
      (e) => e.name.toLowerCase().includes(q) || e.relPath.toLowerCase().includes(q),
    );
    const keepSet = new Set<string>();
    for (const e of matched) {
      keepSet.add(e.relPath);
      let p = getParentRelPath(e.relPath);
      while (p) {
        keepSet.add(p);
        p = getParentRelPath(p);
      }
    }
    return entries.filter((e) => keepSet.has(e.relPath));
  }, [entries, searchQuery]);

  const treeNodes = useMemo(
    () => buildDocTree(filteredEntries, sortBy, docOrder),
    [filteredEntries, sortBy, docOrder],
  );

  const folderDocCounts = useMemo(() => countFolderDocsMap(entries), [entries]);
  const filenameMatchCount = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return 0;
    return entries.filter(
      (e) => e.name.toLowerCase().includes(q) || e.relPath.toLowerCase().includes(q),
    ).length;
  }, [entries, searchQuery]);
  const hasExpandedFolders = useMemo(
    () => Object.values(expandedDirs).some(Boolean),
    [expandedDirs],
  );
  const visibleFlatNodes = useMemo(
    () => flattenVisibleTreeNodes(treeNodes, expandedDirs, searchQuery.trim().length > 0),
    [expandedDirs, searchQuery, treeNodes],
  );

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

  /** 离开阅读态或打开顶栏弹窗时自动恢复顶栏显示 */
  useEffect(() => {
    if (
      isActivePdf ||
      displayMode !== 'view' ||
      focusMode ||
      moreMenuOpen ||
      editorPrefsOpen ||
      statsPopoverOpen ||
      findState.open
    ) {
      setReadingHeaderHidden(false);
    }
  }, [
    displayMode,
    editorPrefsOpen,
    findState.open,
    focusMode,
    isActivePdf,
    moreMenuOpen,
    statsPopoverOpen,
  ]);

  /** 切换文档时归零滚动基准并恢复顶栏显示 */
  useEffect(() => {
    lastViewerScrollTopRef.current = 0;
    setReadingHeaderHidden(false);
  }, [activeDocPath]);

  /** 阅读态滚动时实时上报阅读进度、随滚动方向显隐顶栏并高亮当前可视区所在章节（触底自动锁定文末章节防回弹） */
  const handleViewerScroll = useCallback(() => {
    const root = viewerScrollRef.current;
    if (!root) return;
    const curTop = root.scrollTop;
    const prevTop = lastViewerScrollTopRef.current;
    lastViewerScrollTopRef.current = curTop;

    const canAutoHideHeader =
      !isActivePdf &&
      displayMode === 'view' &&
      !focusMode &&
      !moreMenuOpen &&
      !editorPrefsOpen &&
      !statsPopoverOpen &&
      !findState.open;
    if (canAutoHideHeader) {
      if (curTop <= 28 || curTop - prevTop < -6) {
        setReadingHeaderHidden(false);
      } else if (curTop > 56 && curTop - prevTop > 6) {
        setReadingHeaderHidden(true);
      }
    }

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
  }, [
    displayMode,
    editorPrefsOpen,
    findState.open,
    focusMode,
    isActivePdf,
    moreMenuOpen,
    statsPopoverOpen,
    syncSecondaryScroll,
    tocItems,
    updateScrollProgress,
  ]);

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
        pushToast(
          zh
            ? `未找到关联文档：${resolved.targetDocRelPath}`
            : `Linked document not found: ${resolved.targetDocRelPath}`,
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
    [expandAncestorDirs, flushSave, pushToast, scrollToHeading, setActiveDocPath, tocItems, zh],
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
      pushClosedTabs([relPath]);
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
      historyModalOpen ||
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
      // Typora 原生：F8 切换专注模式（段落聚光）、F9 切换打字机居中模式
      if (!mod && !e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        if (physicalCode === 'F8' || physicalCode === 'F9') {
          if (hasOpenDialog()) return;
          const targetEl = e.target as HTMLElement | null;
          const inInput =
            targetEl &&
            (targetEl.tagName === 'INPUT' || targetEl.tagName === 'TEXTAREA') &&
            !targetEl.closest('.ProseMirror, .cm-editor');
          if (inInput) return;
          e.preventDefault();
          const curKb = useWorkbenchStore.getState().viewState.knowledge;
          if (physicalCode === 'F8') {
            patchViewState('knowledge', { focusParagraphMode: !curKb.focusParagraphMode });
          } else {
            patchViewState('knowledge', { typewriterMode: !curKb.typewriterMode });
          }
          return;
        }
      }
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
        if (isPdfDocPath(activePathRef.current)) return;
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
        if (isPdfDocPath(activePathRef.current)) return;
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
        if (e.defaultPrevented || !activePathRef.current || isPdfDocPath(activePathRef.current)) {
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
        if (!activePathRef.current) return;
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
        if (isPdfDocPath(activePathRef.current)) return;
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
    handleReopenClosedTab,
    navigateHistory,
    openFindBar,
    patchViewState,
    setFocusMode,
    switchDocDisplayMode,
  ]);

  // 响应 Cmd/Ctrl+N 语义新建事件，直接在目录树对应层级原位新建空白文档
  useEffect(() => {
    const onNewItem = () => {
      const parent = activePathRef.current ? getParentRelPath(activePathRef.current) : '';
      startInlineNewDoc(parent, 'blank');
    };
    window.addEventListener('anchor:new-item', onNewItem);
    return () => window.removeEventListener('anchor:new-item', onNewItem);
  }, [startInlineNewDoc]);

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
      const isSecondaryDoc =
        !entry.isDir && Boolean(secondaryDocPath && secondaryDocPath === entry.relPath);
      const isFocusedRow = focusedTreePath === entry.relPath && !isSelected && !isMultiSelected;
      const isLocatedFlash = locatedFlashPath === entry.relPath;
      const isPinned = !entry.isDir && pinnedDocs.includes(entry.relPath);
      const isDraggingSelf = pointerDrag?.srcRelPath === entry.relPath;
      const isInternalFolderDrop =
        entry.isDir && dropIntent?.kind === 'inside' && dropIntent.dirRelPath === entry.relPath;
      const isExternalFolderDrop =
        entry.isDir && externalDropHover && externalDropDir === entry.relPath;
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
      } else if (isSelected || isMultiSelected) {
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
            aria-selected={isSelected}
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
                lastTreeAnchorPathRef.current = entry.relPath;
                setSelectedTreePaths((prev) =>
                  prev.includes(entry.relPath)
                    ? prev.filter((p) => p !== entry.relPath)
                    : [...prev, entry.relPath],
                );
                return;
              }
              if (e.shiftKey) {
                e.preventDefault();
                const flatPaths = visibleFlatNodes.map((n) => n.entry.relPath);
                const anchor = lastTreeAnchorPathRef.current ?? focusedTreePath ?? activeDocPath;
                const startIdx = anchor ? flatPaths.indexOf(anchor) : -1;
                const endIdx = flatPaths.indexOf(entry.relPath);
                if (startIdx >= 0 && endIdx >= 0) {
                  const lo = Math.min(startIdx, endIdx);
                  const hi = Math.max(startIdx, endIdx);
                  setSelectedTreePaths(flatPaths.slice(lo, hi + 1));
                } else {
                  setSelectedTreePaths([entry.relPath]);
                }
                return;
              }
              if (selectedTreePaths.length > 0) {
                setSelectedTreePaths([]);
              }
              lastTreeAnchorPathRef.current = entry.relPath;
              if (entry.isDir) {
                setExpandedDirs((prev) => ({ ...prev, [entry.relPath]: !prev[entry.relPath] }));
              } else if (e.altKey && activeDocPath) {
                patchViewState('knowledge', { secondaryDocPath: entry.relPath });
              } else {
                void selectDoc(entry.relPath);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setFocusedTreePath(entry.relPath);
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
            {(isSelected || isMultiSelected) && !isDropTarget && (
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
    const hasActiveDoc = Boolean(activeDocPath);
    const isPinnedActive = Boolean(activeDocPath && pinnedDocs.includes(activeDocPath));
    const canFoldVisual = hasActiveDoc && hasVisualEditor;
    const canFoldSource = hasActiveDoc && (isSourceEdit || isPreviewSource);
    const canFoldAny = canFoldVisual || canFoldSource;

    let pinLabel: string = t.kbPin;
    if (isPinnedActive) {
      pinLabel = t.kbUnpin;
    }

    const items: DocCommandItem[] = [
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
        id: 'toggle-typewriter',
        category: 'view',
        label: zh ? '打字机居中模式' : 'Typewriter Mode',
        shortcut: 'F9',
        keywords: ['typewriter', 'center', 'f9', 'dzj', '打字机', '居中'],
        icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
        active: typewriterMode,
        run: () => patchViewState('knowledge', { typewriterMode: !typewriterMode }),
      },
      {
        id: 'toggle-focus-paragraph',
        category: 'view',
        label: zh ? '段落聚光专注模式' : 'Paragraph Focus Mode',
        shortcut: 'F8',
        keywords: ['focus', 'dim', 'f8', 'zz', 'zhuanzhu', '专注', '聚光'],
        icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
        active: focusParagraphMode,
        run: () => patchViewState('knowledge', { focusParagraphMode: !focusParagraphMode }),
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
        id: 'copy-rich-text',
        category: 'export',
        label: zh ? '复制为富文本（带排版格式）' : 'Copy as Rich Text',
        keywords: ['copy', 'rich', 'html', 'wechat', 'fwb', '富文本', '公众号'],
        icon: <Copy className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc,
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
        disabled: !hasActiveDoc || exportingPdf || exportingAsset,
        run: () => void handleExportPdf(),
      },
      {
        id: 'export-html',
        category: 'export',
        label: zh ? '导出独立 HTML' : 'Export Standalone HTML',
        keywords: ['export', 'html', 'web', 'dc', 'daochu', '导出'],
        icon: <FileCode2 className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc || exportingPdf || exportingAsset,
        run: () => void handleExportHtml(),
      },
      {
        id: 'export-png-light',
        category: 'export',
        label: zh ? '导出高清长图（海图白浅色）' : 'Export Long PNG (Light)',
        keywords: ['export', 'png', 'image', 'light', 'ct', '长图', '图片'],
        icon: <ImageIcon className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc || exportingPdf || exportingAsset,
        run: () => void handleExportLongPng('light'),
      },
      {
        id: 'export-png-dark',
        category: 'export',
        label: zh ? '导出高清长图（深海石墨深色）' : 'Export Long PNG (Dark)',
        keywords: ['export', 'png', 'image', 'dark', 'ct', '长图', '深色'],
        icon: <ImageIcon className="w-3.5 h-3.5" />,
        disabled: !hasActiveDoc || exportingPdf || exportingAsset,
        run: () => void handleExportLongPng('dark'),
      },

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
        run: () => startInlineNewDoc(activeParentDir, kind),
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
          run: () => void startInlineNewDocFromCustomTemplate(activeParentDir, tplEntry),
        };
      }),
    ];

    return items;
  }, [
    activeDocPath,
    activeParentDir,
    customTemplateEntries,
    displayMode,
    docCommandPaletteOpen,
    editSourceMode,
    exportingAsset,
    exportingPdf,
    flushSave,
    focusMode,
    focusParagraphMode,
    formatSpaceCjkLatin,
    handleCloseSecondaryPane,
    handleCopyRichText,
    handleExportHtml,
    handleExportLongPng,
    handleExportPdf,
    handleFormatDocument,
    hasVisualEditor,
    isPreviewSource,
    isSecondaryPaneOpen,
    isSourceEdit,
    patchViewState,
    pinnedDocs,
    pushToast,
    setFocusMode,
    setShowToc,
    showLineNumbers,
    showToc,
    startInlineNewDoc,
    startInlineNewDocFromCustomTemplate,
    switchDocDisplayMode,
    t,
    tabsHidden,
    togglePinDoc,
    typewriterMode,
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
                setExternalDropHover(true);
                setExternalDropDir(resolveExternalTargetDir({ x: e.clientX, y: e.clientY }));
              }
            }}
            onDragLeave={(e) => {
              if (isTauriRuntime()) return;
              if (!treeAsideRef.current?.contains(e.relatedTarget as Node | null)) {
                setExternalDropHover(false);
                setExternalDropDir('');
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
              outline:
                externalDropHover && externalDropDir === ''
                  ? '2px dashed var(--accent)'
                  : 'none',
              outlineOffset: '-2px',
            }}
          >
            {/* Tree Header */}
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
                  {activeDocPath && (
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

            {/* Explicit Labeled Quick Action Bar */}
            <div className="grid grid-cols-3 gap-1.5 relative">
              <button
                ref={newBtnRef}
                data-kb-popover-trigger="1"
                type="button"
                title={t.kbNewDoc}
                onClick={(e) => {
                  e.stopPropagation();
                  const next = !newMenuOpen;
                  closeAllPopovers();
                  setNewMenuOpen(next);
                }}
                className="h-7 px-2 rounded-[8px] inline-flex items-center justify-center gap-1 text-[11.5px] font-medium ap-ease"
                style={{
                  background: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
              >
                <FilePlus className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.kbNewDocShort}</span>
              </button>

              <button
                type="button"
                title={t.kbNewFolder}
                onClick={() => {
                  closeAllPopovers();
                  startInlineNewFolder('');
                }}
                className="h-7 px-2 rounded-[8px] inline-flex items-center justify-center gap-1 text-[11.5px] font-medium hover:bg-[var(--bg-subtle-hover)] ap-ease"
                style={{
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-2)',
                }}
              >
                <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.kbNewFolderShort}</span>
              </button>

              <button
                ref={importBtnRef}
                data-kb-popover-trigger="1"
                type="button"
                title={t.kbImportMd}
                onClick={(e) => {
                  e.stopPropagation();
                  const next = !importMenuOpen;
                  closeAllPopovers();
                  setImportMenuOpen(next);
                }}
                className="h-7 px-2 rounded-[8px] inline-flex items-center justify-center gap-1 text-[11.5px] font-medium hover:bg-[var(--bg-subtle-hover)] ap-ease"
                style={{
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-2)',
                }}
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t.kbImportShort}</span>
              </button>

              <HeaderAnchoredPortal
                open={importMenuOpen}
                anchorRef={importBtnRef}
                width={164}
                align="right"
                className="w-40 py-1 rounded-[10px] ap-glass-float"
              >
                <button
                  type="button"
                  onClick={() => {
                    setImportMenuOpen(false);
                    void handleImportMd(activeParentDir);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                >
                  <Upload className="w-3.5 h-3.5 opacity-70" />
                  {t.kbImportMd}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setImportMenuOpen(false);
                    void handleImportFolder(activeParentDir);
                  }}
                  className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                >
                  <FolderOpen className="w-3.5 h-3.5 opacity-70" />
                  {t.kbImportFolder}
                </button>
              </HeaderAnchoredPortal>

              <HeaderAnchoredPortal
                open={newMenuOpen}
                anchorRef={newBtnRef}
                width={196}
                align="left"
                className="w-[196px] py-1 rounded-[10px] ap-glass-float max-h-[340px] overflow-y-auto"
              >
                {(
                  [
                    ['blank', t.kbTplBlank],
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
                      setNewMenuOpen(false);
                      startInlineNewDoc(activeParentDir, kind);
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                    style={{ color: 'var(--text-1)' }}
                  >
                    <FileText className="w-3.5 h-3.5 opacity-70 shrink-0" />
                    <span className="truncate">{label}</span>
                  </button>
                ))}
                {customTemplateEntries.length > 0 && (
                  <>
                    <div
                      className="my-1"
                      style={{ borderTop: '1px solid var(--hairline-soft)' }}
                    />
                    <div
                      className="px-3 pt-1 pb-0.5 text-[11px] font-semibold"
                      style={{ color: 'var(--text-4)' }}
                    >
                      {zh ? '自定义模板 (_templates)' : 'Custom (_templates)'}
                    </div>
                    {customTemplateEntries.map((tplEntry) => (
                      <button
                        key={tplEntry.relPath}
                        type="button"
                        onClick={() => {
                          setNewMenuOpen(false);
                          void startInlineNewDocFromCustomTemplate(activeParentDir, tplEntry);
                        }}
                        className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                        style={{ color: 'var(--text-1)' }}
                      >
                        <FileText className="w-3.5 h-3.5 opacity-70 shrink-0" style={{ color: 'var(--accent)' }} />
                        <span className="truncate">{stripMdExtension(tplEntry.name)}</span>
                      </button>
                    ))}
                  </>
                )}
              </HeaderAnchoredPortal>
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

          {/* Scrollable Directory Tree + Full-Text Search Results */}
          <div
            ref={treeScrollRef}
            role="tree"
            aria-label={t.kbTitle}
            tabIndex={0}
            onKeyDown={handleTreeKeyDown}
            className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-3 outline-none"
          >
            {externalDropHover && (
              <div
                className="px-2.5 py-2 rounded-[8px] text-[11.5px] font-medium text-center pointer-events-none"
                style={{
                  border: '1.5px dashed var(--accent)',
                  background: 'var(--accent-soft)',
                  color: 'var(--accent)',
                }}
              >
                {t.kbDropExternalInto(externalDropDir ? externalDropDir : t.kbRootDir)}
              </div>
            )}

            {pinnedEntries.length > 0 && !searchQuery.trim() && (
              <div>
                <div
                  className="px-2 pb-1 text-[12px] font-semibold"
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
                        title={pinTitle}
                        onClick={(e) => {
                          if (e.altKey && activeDocPath) {
                            patchViewState('knowledge', { secondaryDocPath: entry.relPath });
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
                        <span className="truncate text-[13.5px] font-medium">{pinTitle}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Drop-to-root target when dragging a nested item */}
            {pointerDrag && getParentRelPath(pointerDrag.srcRelPath) !== '' && (
              <div
                data-doc-root-drop="1"
                className="px-2.5 py-1.5 rounded-[7px] text-[11.5px] text-center select-none"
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
                return (
                  <div className="space-y-3.5 pb-6">
                    {/* 上半区：文件名匹配目录树 */}
                    <div className="space-y-1">
                      <div
                        className="px-2 text-[12px] font-semibold"
                        style={{ color: 'var(--text-4)' }}
                      >
                        {t.kbTreeFilenameMatches(filenameMatchCount)}
                      </div>
                      {treeNodes.length > 0 ? (
                        <div className="space-y-0.5">{renderTreeNodes(treeNodes, 0)}</div>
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
                            const hitParent = getParentRelPath(hit.relPath);
                            const isActiveHit = activeDocPath === hit.relPath;
                            return (
                              <button
                                key={`ft:${hit.relPath}`}
                                type="button"
                                onClick={(e) => {
                                  if (e.altKey && activeDocPath) {
                                    patchViewState('knowledge', { secondaryDocPath: hit.relPath });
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
                                {hitParent && (
                                  <div
                                    className="pl-5 text-[10.5px] truncate"
                                    style={{ color: 'var(--text-4)' }}
                                  >
                                    {hitParent}/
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

              if (treeNodes.length === 0 && !isCreatingAtRoot) {
                return (
                  <div className="py-8 px-3 text-center space-y-2.5">
                    <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                      {t.kbEmptyTitle}
                    </p>
                    <button
                      type="button"
                      onClick={() => startInlineNewDoc('', 'blank')}
                      className="ap-btn ap-btn-primary ap-btn-sm"
                    >
                      <FilePlus className="w-3.5 h-3.5" />
                      {t.kbNewDoc}
                    </button>
                  </div>
                );
              }

              return (
                <div className="space-y-0.5 pb-6">
                  {isCreatingAtRoot && renderInlineTreeRow(0)}
                  {renderTreeNodes(treeNodes, 0)}
                </div>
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
                <GlassSelect
                  value={batchMoveTargetDir}
                  onChange={setBatchMoveTargetDir}
                  disabled={batchBusy}
                  size="xs"
                  menuMinWidth={168}
                  className="flex-1 min-w-0"
                  ariaLabel={zh ? '选择目标文件夹' : 'Target folder'}
                  options={[
                    { value: '', label: zh ? '根目录' : 'Root folder' },
                    ...entries
                      .filter(
                        (e) =>
                          e.isDir &&
                          !selectedTreePaths.some(
                            (p) => e.relPath === p || e.relPath.startsWith(`${p}/`),
                          ),
                      )
                      .map((dir) => ({ value: dir.relPath, label: dir.relPath })),
                  ]}
                />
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

      {/* Center Document Area */}
      <div className="relative flex-1 min-w-0 h-full flex flex-col overflow-hidden">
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
                              {parent && (
                                <span
                                  className="text-[11px] truncate max-w-[140px] shrink-0"
                                  style={{ color: 'var(--text-4)' }}
                                >
                                  {parent}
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
        ) : (
          <>
            {/* 顶部透明拖拽带 + 海图室玻璃胶囊（阅读态向下滚动平滑收起、向上滚动或移至顶缘唤回） */}
            <div
              className="shrink-0 grid"
              style={{
                gridTemplateRows: readingHeaderHidden ? '0fr' : '1fr',
                opacity: readingHeaderHidden ? 0 : 1,
                transition:
                  typeof window !== 'undefined' &&
                  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
                    ? 'none'
                    : 'grid-template-rows 240ms var(--ease), opacity 200ms var(--ease)',
              }}
            >
              <div className="overflow-hidden min-h-0">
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
                  {activeParentDir && (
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
                      {activeParentDir}
                    </button>
                  )}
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

                {/* 专注写作视图偏好弹窗（经 Portal 挂载防毛玻璃层叠遮挡） */}
                <button
                  ref={prefsBtnRef}
                  data-kb-popover-trigger="1"
                  type="button"
                  title={zh ? '写作视图设置（打字机 / 聚焦 / 版心 / 行号）' : 'Writing view preferences'}
                  onClick={(e) => {
                    e.stopPropagation();
                    const next = !editorPrefsOpen;
                    closeAllPopovers();
                    setEditorPrefsOpen(next);
                  }}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{
                    background:
                      editorPrefsOpen || typewriterMode || focusParagraphMode || wideWidth
                        ? 'var(--accent-soft)'
                        : 'transparent',
                    color:
                      editorPrefsOpen || typewriterMode || focusParagraphMode || wideWidth
                        ? 'var(--accent)'
                        : 'var(--text-3)',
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
                    onClick={() =>
                      patchViewState('knowledge', { typewriterMode: !typewriterMode })
                    }
                    className="w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center justify-between"
                  >
                    <span>{zh ? '打字机居中模式' : 'Typewriter scroll'}</span>
                    {typewriterMode && <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patchViewState('knowledge', { focusParagraphMode: !focusParagraphMode })
                    }
                    className="w-full px-2.5 py-1.5 rounded-[7px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center justify-between"
                  >
                    <span>{zh ? '当前段落聚焦' : 'Paragraph focus'}</span>
                    {focusParagraphMode && (
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                    )}
                  </button>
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
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void handleCopyRichText();
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
                  >
                    <Copy className="w-3.5 h-3.5 opacity-70" />
                    <span>{zh ? '复制为富文本（带格式）' : 'Copy as Rich Text'}</span>
                  </button>
                  <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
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
                  <button
                    type="button"
                    disabled={exportingPdf || exportingAsset}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void handleExportPdf();
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2 disabled:opacity-50"
                  >
                    <FileText className="w-3.5 h-3.5 opacity-70" />
                    <span>{exportingPdf ? t.kbExportingPdf : t.kbExportPdf}</span>
                  </button>
                  <button
                    type="button"
                    disabled={exportingPdf || exportingAsset}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void handleExportHtml();
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2 disabled:opacity-50"
                  >
                    <FileCode2 className="w-3.5 h-3.5 opacity-70" />
                    <span>{zh ? '导出独立 HTML' : 'Export Standalone HTML'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={exportingPdf || exportingAsset}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void handleExportLongPng('light');
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2 disabled:opacity-50"
                  >
                    <ImageIcon className="w-3.5 h-3.5 opacity-70" />
                    <span>{zh ? '导出高清长图（海图白浅色）' : 'Export PNG (Light)'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={exportingPdf || exportingAsset}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      void handleExportLongPng('dark');
                    }}
                    className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2 disabled:opacity-50"
                  >
                    <ImageIcon className="w-3.5 h-3.5 opacity-70" />
                    <span>{zh ? '导出高清长图（深海石墨深色）' : 'Export PNG (Dark)'}</span>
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
              </div>
            </div>
            {readingHeaderHidden && (
              <div
                aria-hidden="true"
                onMouseEnter={() => setReadingHeaderHidden(false)}
                className="absolute top-0 inset-x-0 h-4 z-30"
              />
            )}

            {/* 多文档标签栏（支持历史前进/后退、固定标签与收起隐藏） */}
            {!tabsHidden && (
              <DocTabsBar
                openTabs={openTabs}
                activeDocPath={activeDocPath}
                secondaryDocPath={secondaryDocPath}
                dirtyDocPath={saveState === 'dirty' ? activeDocPath : null}
                pinnedTabs={pinnedTabs}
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
                  pushClosedTabs(closed);
                  const kept = openTabs.filter(
                    (p) => p === keepRelPath || pinnedTabs.includes(p),
                  );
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
                  pushClosedTabs(closed);
                  const kept = openTabs.filter(
                    (p, i) => i <= idx || pinnedTabs.includes(p),
                  );
                  patchViewState('knowledge', { openTabs: kept });
                  if (activeDocPath && !kept.includes(activeDocPath)) {
                    void selectDoc(pivotRelPath);
                  }
                }}
                onTogglePinTab={(relPath) => {
                  const next = pinnedTabs.includes(relPath)
                    ? pinnedTabs.filter((p) => p !== relPath)
                    : [...pinnedTabs, relPath];
                  patchViewState('knowledge', { pinnedTabs: next });
                }}
                onOpenSideBySide={(relPath) =>
                  patchViewState('knowledge', { secondaryDocPath: relPath })
                }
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
                  let previewPadCls = 'p-4';
                  if (isThreePane) {
                    previewPadCls = 'p-3';
                  } else if (isPreviewMode) {
                    previewPadCls = isPreviewSource ? 'py-3 pr-3 pl-0' : 'py-3 pr-3 pl-2';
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
                          onSelectDoc={(relPath) =>
                            patchViewState('knowledge', { secondaryDocPath: relPath })
                          }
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
                          onOcrImage={handleOcrDocImage}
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
                    <div ref={multiPaneHostRef} className={multiPaneCls}>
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
                                  className={`flex-1 min-h-0 overflow-y-auto outline-none ${isSecondaryPaneOpen ? 'px-4 py-4' : 'px-6 py-5'}`}
                                >
                                  <div
                                    className={`ap-paper-glass px-8 py-8 ${wideWidth ? 'max-w-none' : 'max-w-[760px] mx-auto'}`}
                                  >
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
                                {/* 所见即所得编辑器槽位（压在等深线上的磨砂玻璃纸 + 左缘 2px 黄铜页边线） */}
                                <div
                                  className={
                                    editSourceMode
                                      ? 'hidden'
                                      : `flex-1 min-w-0 h-full ${isPreviewMode ? 'py-3 pl-3 pr-2' : 'p-3.5'}`
                                  }
                                >
                                  <div
                                    className={`ap-paper-glass ap-paper-editing h-full w-full overflow-hidden flex flex-col ${
                                      wideWidth || isSecondaryPaneOpen || isPreviewMode
                                        ? 'max-w-none'
                                        : 'max-w-[760px] mx-auto'
                                    }`}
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
                                      }}
                                      onManualSave={(latestMd) =>
                                        void flushSave(activeDocPath, latestMd)
                                      }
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
                                      typewriterMode={typewriterMode}
                                      focusParagraphMode={focusParagraphMode}
                                      wideWidth={isPreviewMode ? true : wideWidth}
                                      compactPadding={isPreviewMode || isSecondaryPaneOpen}
                                      showFormatBar={formatBarOpen}
                                      isVisible={!editSourceMode}
                                      onLocalizeExternalImage={handleLocalizeExternalImage}
                                      onOcrImage={handleOcrDocImage}
                                      controlRef={editorControlRef}
                                    />
                                  </div>
                                </div>

                                {/* CodeMirror 6 源码编辑器槽位（跟随当前浅/深主题磨砂玻璃纸面，按需挂载并同篇保活） */}
                                {shouldMountSource && (
                                  <div
                                    className={
                                      editSourceMode
                                        ? `flex-1 min-w-0 h-full flex flex-col overflow-hidden ${isPreviewMode ? 'py-3 pl-3 pr-0' : 'p-3.5'}`
                                        : 'hidden'
                                    }
                                  >
                                    <div className="ap-paper-glass ap-paper-editing flex-1 min-h-0 flex flex-col overflow-hidden">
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
                                          typewriterMode={typewriterMode}
                                          wideWidth={isPreviewMode ? true : wideWidth}
                                          compactPadding={isPreviewMode || isSecondaryPaneOpen}
                                          showFormatBar={formatBarOpen}
                                          isVisible={editSourceMode}
                                          onReady={handleSourceEditorReady}
                                        />
                                      </Suspense>
                                    </div>
                                  </div>
                                )}
                              </>
                            )}
                          </>
                          );
                        })()}
                      </div>

                      {/* 栏位 2：分屏右侧磨砂玻璃纸面渲染（融合黄铜航线分隔带与源码块精确高亮） */}
                      {isPreviewMode && (
                        <>
                          {renderVerticalSplitter(0)}
                          <div
                            ref={splitPreviewRef}
                            onScroll={() => handleSplitScrollSync('preview')}
                            style={previewPaneStyle}
                            className={`min-w-0 h-full overflow-y-auto ${previewPadCls}`}
                          >
                            {contentDocKey !== activeDocScopeKey ? (
                              <div
                                className="h-full flex items-center justify-center text-[12px]"
                                style={{ color: 'var(--text-4)' }}
                              >
                                …
                              </div>
                            ) : (
                              <div className="ap-paper-glass px-6 py-6 min-h-full">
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
                    {activeDocPath}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 shrink-0 ap-din" style={{ color: 'var(--text-4)' }}>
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
              </div>
            </footer>
          </>
        )}
      </div>

      {/* Tree Context Menu */}
      {contextMenu && (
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
          className="w-44 py-1 rounded-[10px] ap-glass-float max-h-[calc(100vh-16px)] overflow-y-auto"
        >
          {contextMenu.entry.isDir && (
            <>
              <button
                type="button"
                onClick={() => {
                  const dir = contextMenu.entry.relPath;
                  setContextMenu(null);
                  startInlineNewDoc(dir, 'blank');
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <FilePlus className="w-3.5 h-3.5 opacity-70" />
                {t.kbNewChildDoc}
              </button>
              <button
                type="button"
                onClick={() => {
                  const dir = contextMenu.entry.relPath;
                  setContextMenu(null);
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
                  void handleImportFolder(dir);
                }}
                className="w-full px-3 py-1.5 text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2"
              >
                <Upload className="w-3.5 h-3.5 opacity-70" />
                {t.kbImportFolderHere}
              </button>
            </>
          )}
          {!contextMenu.entry.isDir && (
            <>
              {activeDocPath && (
                <button
                  type="button"
                  onClick={() => {
                    const p = contextMenu.entry.relPath;
                    setContextMenu(null);
                    patchViewState('knowledge', { secondaryDocPath: p });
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
              {!isPdfDocPath(contextMenu.entry.relPath) && (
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
            {t.delete}
          </button>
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
                    onClick={() => void storageApi.openDataDir()}
                    className="ap-btn ap-btn-sm"
                  >
                    {t.kbAssetOpenDir}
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
      {activeDocPath && (
        <DocHistoryModal
          open={historyModalOpen}
          docRelPath={activeDocPath}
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
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        danger
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void confirmDelete()}
      />

      {/* Batch Delete Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(batchDeletePaths && batchDeletePaths.length > 0)}
        title={zh ? '批量删除确认' : 'Delete selected items'}
        body={
          zh
            ? `确定永久删除选中的 ${batchDeletePaths?.length ?? 0} 个文件或文件夹吗？该操作无法撤销。`
            : `Permanently delete ${batchDeletePaths?.length ?? 0} selected item(s)? This cannot be undone.`
        }
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        danger
        onCancel={() => setBatchDeletePaths(null)}
        onConfirm={() => void confirmBatchDelete()}
      />
    </div>
  );
}
