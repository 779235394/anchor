import { create } from 'zustand';
import { clipboardApi } from '@/services/clipboard';
import { screenshotApi } from '@/services/screenshot';
import {
  createId,
  isActive,
  type AppConfig,
  type Attachment,
  type GitAuth,
  type GitStatus,
  type Lang,
  type MobileServerStatus,
  type Note,
  type Priority,
  type Project,
  type ProjectColor,
  type SnapshotInfo,
  type StickyColor,
  type StickyNote,
  type StorageMode,
  type Task,
  type TaskStatus,
  type ViewKey,
  type WorkspaceData,
} from '@/domain/types';
import { createStickyNote, isStickyEmpty, normalizeSticky } from '@/domain/stickies';
import { mergeMobileShardItems } from '@/domain/mobileSync';
import { buildTaskFieldsFromContent, getTaskDisplayTitle } from '@/domain/taskContent';
import { pickNextProjectColor } from '@/domain/projectColor';
import { shiftDate, todayStr } from '@/domain/date';
import {
  createEmptyWorkspace,
  mergeWorkspaces,
  normalizeTask,
  normalizeWorkspace,
  removeProjectFromWorkspace,
} from '@/domain/merge';
import { rolloverPersonalTasks } from '@/domain/rollover';
import { shouldRunFocusExternalSync } from '@/domain/focusSync';
import { markdownToPlainText } from '@/domain/markdown';
import {
  buildAbsorbedFileRootsPathMap,
  filterWorkspaceDocOrder,
  type AbsorbedFileRoot,
  type DocRootInfo,
} from '@/domain/docRoots';
import { isWebsiteDemoMode } from '@/services/demoMode';
import {
  defaultQuickCaptureShortcut,
  defaultStickyShortcut,
  isTauriRuntime,
  storageApi,
} from '@/services/storage';
import {
  clearWorkspaceImageCache,
  clearWorkspaceImageFailedKeys,
} from '@/services/boundedImageCache';
import {
  AUTO_UPDATE_INTERVAL_MS,
  checkForAppUpdate,
  downloadAndInstallPendingUpdate,
  INITIAL_UPDATE_STATE,
  relaunchApplication,
  shouldShowUpdatePrompt,
  type UpdateState,
} from '@/services/updater';

export type SyncStatus = 'idle' | 'saving' | 'saved' | 'error';
export type GitSyncState = 'idle' | 'syncing' | 'error';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  message: string;
  tone: 'ok' | 'err' | 'info';
  action?: ToastAction;
}

export interface InspectorTarget {
  kind: 'task' | 'project';
  id: string;
}

export type TaskSegKey = 'today' | 'overdue' | 'week' | 'month' | 'all' | 'done';
export type KanbanSchedFilterKey = 'all' | 'scheduled' | 'unscheduled' | 'overdue';
export type CalendarModeKey = 'day' | 'week' | 'month';
export type ProjectViewModeKey = 'board' | 'grid';
export type KnowledgeViewModeKey = 'view' | 'edit' | 'preview';
export type StickyStatusFilterKey = 'all' | 'open' | 'autoOpen';
export type ReviewGranularityKey = 'day' | 'week' | 'month' | 'year' | 'custom';

/** 跨视图切换保持的筛选、折叠与浏览态（切换工作区或清空数据时统一重置） */
export interface ViewStateSlice {
  tasks: {
    seg: TaskSegKey;
    collapsedGroups: Record<string, boolean>;
  };
  kanban: {
    query: string;
    prioFilter: Priority | 0;
    schedFilter: KanbanSchedFilterKey;
    showOlderDone: boolean;
  };
  schedule: {
    mode: CalendarModeKey;
    cursorDate: string;
    miniMonthOffset: number;
    sidebarOpen: boolean;
    searchQuery: string;
    showTasksLayer: boolean;
    showDoneLayer: boolean;
    showNotesLayer: boolean;
    showLunar: boolean;
    hiddenProjectIds: string[];
    unscheduledOpen: boolean;
    showAllUnscheduled: boolean;
  };
  projects: {
    viewMode: ProjectViewModeKey;
    searchQuery: string;
    showDone: boolean;
  };
  knowledge: {
    treeQuery: string;
    viewMode: KnowledgeViewModeKey;
    /** 编辑主视图下的源码模式微开关（默认 false=所见即所得可视化，true=CodeMirror 6 原生源码） */
    editSourceMode: boolean;
    sidebarCollapsed: boolean;
    tocOpen: boolean;
    tocFloating: boolean;
    openTabs: string[];
    pinnedTabs: string[];
    secondaryDocPath: string | null;
    wideWidth: boolean;
    showLineNumbers: boolean;
    tabsHidden: boolean;
    formatSpaceCjkLatin: boolean;
    sourceToolbarCollapsed: boolean;
  };
  notes: {
    query: string;
    activeTag: string;
  };
  stickies: {
    query: string;
    statusFilter: StickyStatusFilterKey;
    colorFilter: StickyColor | '';
  };
  review: {
    granularity: ReviewGranularityKey;
    offset: number;
    customStart: string;
    customEnd: string;
  };
}

/** 读取本地持久化的项目视图模式偏好 */
function readSavedProjectViewMode(): ProjectViewModeKey {
  try {
    const raw = localStorage.getItem('anchor_projects_view_mode_v1');
    if (raw === 'board' || raw === 'grid') return raw;
  } catch {
    // 忽略受限存储异常
  }
  return 'board';
}

/** 持久化至本机的知识库写作视图偏好集合 */
interface SavedKnowledgePrefs {
  tocFloating: boolean;
  wideWidth: boolean;
  showLineNumbers: boolean;
  tabsHidden: boolean;
  formatSpaceCjkLatin: boolean;
  sourceToolbarCollapsed: boolean;
}

const KB_PREFS_STORAGE_KEY = 'anchor_kb_prefs_v2';
const LEGACY_KB_PREFS_STORAGE_KEY = 'anchor_kb_prefs_v1';

/** 读取本地持久化的知识库写作视图与大纲偏好（v1.5.0 启用新键并清理旧版缓存，确保顶部标签栏默认打开） */
function readSavedKnowledgePrefs(): SavedKnowledgePrefs {
  const defaults: SavedKnowledgePrefs = {
    tocFloating: false,
    wideWidth: false,
    showLineNumbers: true,
    tabsHidden: false,
    formatSpaceCjkLatin: true,
    sourceToolbarCollapsed: false,
  };
  try {
    localStorage.removeItem(LEGACY_KB_PREFS_STORAGE_KEY);
    localStorage.removeItem('anchor_kb_toc_floating_v1');
    localStorage.removeItem('anchor_kb_source_toolbar_collapsed_v1');
    const raw = localStorage.getItem(KB_PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<SavedKnowledgePrefs>;
    return {
      tocFloating: typeof parsed.tocFloating === 'boolean' ? parsed.tocFloating : defaults.tocFloating,
      wideWidth: typeof parsed.wideWidth === 'boolean' ? parsed.wideWidth : defaults.wideWidth,
      showLineNumbers:
        typeof parsed.showLineNumbers === 'boolean'
          ? parsed.showLineNumbers
          : defaults.showLineNumbers,
      tabsHidden: typeof parsed.tabsHidden === 'boolean' ? parsed.tabsHidden : defaults.tabsHidden,
      formatSpaceCjkLatin:
        typeof parsed.formatSpaceCjkLatin === 'boolean'
          ? parsed.formatSpaceCjkLatin
          : defaults.formatSpaceCjkLatin,
      sourceToolbarCollapsed:
        typeof parsed.sourceToolbarCollapsed === 'boolean'
          ? parsed.sourceToolbarCollapsed
          : defaults.sourceToolbarCollapsed,
    };
  } catch {
    return defaults;
  }
}

/** 按工作区维度持久化的知识库目录展开态与打开文档会话 */
export interface SavedKnowledgeWorkspaceSession {
  expandedDirs: Record<string, boolean>;
  /** 多根目录树下处于折叠态的根节点与分区集合（键为 `__workspace__`、`__external_section__` 或外部根 `id`） */
  collapsedRoots?: Record<string, boolean>;
  /** 左侧外部工作区固定分屏高度（像素，仅本机记忆） */
  externalSectionHeight?: number;
  lastActiveDocPath: string | null;
  openTabs: string[];
  pinnedTabs: string[];
  secondaryDocPath: string | null;
  /** 知识星球临时浏览复用页签路径（跨重启恢复与重启前一致的临时卡槽状态） */
  planetPreviewTabPath?: string | null;
}

const KB_SESSIONS_STORAGE_KEY = 'anchor_kb_sessions_v1';
const MAX_SAVED_KB_SESSIONS = 12;

/** 读取指定工作区（storageMode:dataDir）持久化的目录展开态与上次停留文档会话；首次访问返回 null */
export function readKnowledgeWorkspaceSession(
  scopeKey: string,
): SavedKnowledgeWorkspaceSession | null {
  if (!scopeKey) return null;
  try {
    const raw = localStorage.getItem(KB_SESSIONS_STORAGE_KEY);
    if (!raw) return null;
    const all = JSON.parse(raw) as Record<string, Partial<SavedKnowledgeWorkspaceSession>>;
    const hit = all[scopeKey];
    if (!hit || typeof hit !== 'object') return null;
    const expandedDirs: Record<string, boolean> = {};
    if (hit.expandedDirs && typeof hit.expandedDirs === 'object') {
      for (const [k, v] of Object.entries(hit.expandedDirs)) {
        if (v === true) expandedDirs[k] = true;
      }
    }
    const collapsedRoots: Record<string, boolean> = {};
    if (hit.collapsedRoots && typeof hit.collapsedRoots === 'object') {
      for (const [k, v] of Object.entries(hit.collapsedRoots)) {
        if (v === true) collapsedRoots[k] = true;
      }
    }
    const externalSectionHeight =
      typeof hit.externalSectionHeight === 'number' &&
      Number.isFinite(hit.externalSectionHeight) &&
      hit.externalSectionHeight >= 100
        ? Math.round(hit.externalSectionHeight)
        : undefined;
    return {
      expandedDirs,
      collapsedRoots,
      externalSectionHeight,
      lastActiveDocPath: typeof hit.lastActiveDocPath === 'string' ? hit.lastActiveDocPath : null,
      openTabs: Array.isArray(hit.openTabs)
        ? hit.openTabs.filter((x): x is string => typeof x === 'string')
        : [],
      pinnedTabs: Array.isArray(hit.pinnedTabs)
        ? hit.pinnedTabs.filter((x): x is string => typeof x === 'string')
        : [],
      secondaryDocPath: typeof hit.secondaryDocPath === 'string' ? hit.secondaryDocPath : null,
      planetPreviewTabPath:
        typeof hit.planetPreviewTabPath === 'string' ? hit.planetPreviewTabPath : null,
    };
  } catch {
    return null;
  }
}

/** 原子持久化指定工作区的目录展开态与打开文档会话（最多保留最近 12 个工作区记录） */
export function writeKnowledgeWorkspaceSession(
  scopeKey: string,
  session: SavedKnowledgeWorkspaceSession,
): void {
  if (!scopeKey) return;
  try {
    const raw = localStorage.getItem(KB_SESSIONS_STORAGE_KEY);
    const all: Record<string, SavedKnowledgeWorkspaceSession> = raw ? JSON.parse(raw) : {};
    // 仅持久化处于展开态的文件夹键，保持存储精简
    const compactExpanded: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(session.expandedDirs)) {
      if (v) compactExpanded[k] = true;
    }
    const compactCollapsedRoots: Record<string, boolean> = {};
    if (session.collapsedRoots) {
      for (const [k, v] of Object.entries(session.collapsedRoots)) {
        if (v) compactCollapsedRoots[k] = true;
      }
    }
    delete all[scopeKey];
    all[scopeKey] = {
      expandedDirs: compactExpanded,
      collapsedRoots: compactCollapsedRoots,
      ...(typeof session.externalSectionHeight === 'number' &&
      Number.isFinite(session.externalSectionHeight)
        ? { externalSectionHeight: Math.round(session.externalSectionHeight) }
        : {}),
      lastActiveDocPath: session.lastActiveDocPath,
      openTabs: session.openTabs.slice(0, 24),
      pinnedTabs: session.pinnedTabs.slice(0, 24),
      secondaryDocPath: session.secondaryDocPath,
      planetPreviewTabPath: session.planetPreviewTabPath ?? null,
    };
    const keys = Object.keys(all);
    if (keys.length > MAX_SAVED_KB_SESSIONS) {
      for (const oldKey of keys.slice(0, keys.length - MAX_SAVED_KB_SESSIONS)) {
        delete all[oldKey];
      }
    }
    localStorage.setItem(KB_SESSIONS_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // 忽略受限存储异常
  }
}

/** 将知识库写作视图偏好原子写回 localStorage */
function writeSavedKnowledgePrefs(prefs: SavedKnowledgePrefs): void {
  try {
    localStorage.setItem(KB_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    localStorage.setItem('anchor_kb_toc_floating_v1', prefs.tocFloating ? '1' : '0');
  } catch {
    // 忽略受限存储异常
  }
}

/** 构造默认的跨视图状态切片 */
function createDefaultViewState(today: string): ViewStateSlice {
  return {
    tasks: {
      seg: 'today',
      collapsedGroups: {},
    },
    kanban: {
      query: '',
      prioFilter: 0,
      schedFilter: 'all',
      showOlderDone: false,
    },
    schedule: {
      mode: 'month',
      cursorDate: today,
      miniMonthOffset: 0,
      sidebarOpen: true,
      searchQuery: '',
      showTasksLayer: true,
      showDoneLayer: true,
      showNotesLayer: false,
      showLunar: true,
      hiddenProjectIds: [],
      unscheduledOpen: true,
      showAllUnscheduled: false,
    },
    projects: {
      viewMode: readSavedProjectViewMode(),
      searchQuery: '',
      showDone: false,
    },
    knowledge: (() => {
      const savedKb = readSavedKnowledgePrefs();
      return {
        treeQuery: '',
        viewMode: 'view' as KnowledgeViewModeKey,
        editSourceMode: false,
        sidebarCollapsed: false,
        tocOpen: true,
        tocFloating: savedKb.tocFloating,
        openTabs: [],
        pinnedTabs: [],
        secondaryDocPath: null,
        wideWidth: savedKb.wideWidth,
        showLineNumbers: savedKb.showLineNumbers,
        tabsHidden: savedKb.tabsHidden,
        formatSpaceCjkLatin: savedKb.formatSpaceCjkLatin,
        sourceToolbarCollapsed: savedKb.sourceToolbarCollapsed,
      };
    })(),
    notes: {
      query: '',
      activeTag: '',
    },
    stickies: {
      query: '',
      statusFilter: 'all',
      colorFilter: '',
    },
    review: {
      granularity: 'week',
      offset: 0,
      customStart: shiftDate(today, -6),
      customEnd: today,
    },
  };
}

interface WorkbenchState {
  ready: boolean;
  /** 响应式当前自然日（YYYY-MM-DD），跨午夜自动推进并驱动全站重算 */
  today: string;
  config: AppConfig;
  data: WorkspaceData;
  view: ViewKey;
  inspector: InspectorTarget | null;
  commandPaletteOpen: boolean;
  quickCapturePreviewOpen: boolean;
  taskProjectFilter: string;
  activeDocPath: string | null;
  /** 已挂载的外部本地文件夹与单文件根运行态列表（仅存本机，不参与 Git 同步） */
  docRoots: DocRootInfo[];
  /** 外部/系统打开文件夹时请求知识库展开定位的目标虚拟目录路径与递增序号 */
  focusedDocDirPath: string | null;
  focusedDocDirSeq: number;
  /** 从搜索面板或日程跳转到指定灵感卡片的目标编号与递增序号 */
  focusedNoteId: string | null;
  focusedNoteSeq: number;
  /** 跨视图切换保留的筛选与折叠状态 */
  viewState: ViewStateSlice;
  openStickyIds: string[];
  syncStatus: SyncStatus;
  lastError: string | null;
  warnings: string[];
  snapshots: SnapshotInfo[];
  toasts: ToastItem[];

  // Git sync state
  gitStatus: GitStatus | null;
  gitSyncState: GitSyncState;
  gitLastError: string | null;

  // In-app updater state
  updateState: UpdateState;
  updateModalOpen: boolean;
  dismissedUpdateVersionInSession: string | null;
  lastUpdateCheckAt: number;

  // Mobile companion server state
  mobileModalOpen: boolean;
  mobileStatus: MobileServerStatus | null;
  setMobileModalOpen: (open: boolean) => void;
  refreshMobileStatus: () => Promise<void>;
  startMobileServer: (autoStopMinutes?: number) => Promise<void>;
  stopMobileServer: () => Promise<void>;
  retryMobileTunnel: () => Promise<void>;
  updateMobileAutoStop: (autoStopMinutes: number) => Promise<void>;
  refreshMobilePairing: () => Promise<void>;
  revokeMobileSession: (sessionId?: string, revokeAll?: boolean) => Promise<void>;

  // Lifecycle
  init: () => Promise<void>;
  /** 核对系统日期是否跨越午夜；跨日时自动推进 today、执行待办顺延并刷新托盘 */
  syncCurrentDate: () => boolean;
  handleExternalChange: (opts?: {
    source?: 'watcher' | 'focus' | 'quick-capture' | 'manual';
  }) => Promise<void>;
  flushPendingWrites: () => Promise<void>;
  retryFailedWrites: () => Promise<void>;
  dismissWarning: (idx: number) => void;

  // Navigation & UI
  setView: (view: ViewKey, nextInspector?: InspectorTarget | null) => void;
  openInspector: (target: InspectorTarget | null) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  setQuickCapturePreviewOpen: (open: boolean) => void;
  openQuickCapture: () => Promise<void>;
  setTaskProjectFilter: (projectId: string) => void;
  setActiveDocPath: (relPath: string | null) => void;
  openDoc: (relPath: string) => void;
  /** 刷新已挂载外部文档根列表与可用性状态 */
  refreshDocRoots: () => Promise<DocRootInfo[]>;
  /** 跳转到知识库并展开定位指定虚拟目录路径 */
  focusDocDir: (virtualDirPath: string) => void;
  /** 消费完目录定位请求后清空标记 */
  clearFocusedDocDir: () => void;
  /** 将被新文件夹根吸收的旧单文件根虚拟路径同步迁移至激活文档、标签、对照与收藏列表 */
  migrateAbsorbedDocRoots: (absorbed: AbsorbedFileRoot[], newRootId: string) => void;
  /** 跳转到灵感视图并定位高亮指定灵感卡片 */
  focusNote: (noteId: string) => void;
  /** 消费完灵感定位状态后清空标记 */
  clearFocusedNote: () => void;
  /** 增量更新指定视图的持久化筛选/折叠状态 */
  patchViewState: <K extends keyof ViewStateSlice>(
    section: K,
    patch: Partial<ViewStateSlice[K]>,
  ) => void;
  /** 重置全部视图筛选与折叠状态（切工作区或清空数据时调用） */
  resetViewState: () => void;
  togglePinDoc: (relPath: string) => Promise<void>;
  setDocOrder: (docOrder: Record<string, string[]>) => void;
  pushToast: (message: string, tone?: 'ok' | 'err' | 'info', action?: ToastAction) => void;
  dismissToast: (id: string) => void;

  // Config & Storage
  updateConfig: (patch: Partial<AppConfig>) => Promise<void>;
  updateQuickCaptureShortcut: (
    shortcut: string,
    enabled: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  updateStickyShortcut: (
    shortcut: string,
    enabled: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  updateClipboardShortcut: (
    shortcut: string,
    enabled: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  updateScreenshotShortcut: (
    shortcut: string,
    enabled: boolean,
  ) => Promise<{ ok: boolean; error?: string }>;
  switchDataDir: (targetDir: string, mode: 'use_existing' | 'copy_current') => Promise<void>;
  switchStorageMode: (mode: StorageMode, migration: 'none' | 'copy_current') => Promise<void>;
  refreshSnapshots: () => Promise<void>;
  restoreSnapshot: (dateKey: string) => Promise<void>;
  cleanupOrphanAttachments: () => Promise<void>;

  // Git Sync Actions
  refreshGitStatus: (includeCommits?: boolean) => Promise<void>;
  bindGitRemote: (remoteUrl: string, branch: string) => Promise<void>;
  cloneGitRemote: (remoteUrl: string, targetDir: string, branch: string, auth: GitAuth) => Promise<void>;
  pullGitOnly: (silent?: boolean) => Promise<void>;
  syncGitNow: (silent?: boolean) => Promise<void>;

  // In-App Updater Actions
  checkForUpdates: (silent?: boolean) => Promise<void>;
  checkForUpdatesIfStale: () => Promise<void>;
  setUpdateModalOpen: (open: boolean) => void;
  snoozeUpdateModal: () => void;
  skipUpdateVersion: (version: string) => Promise<void>;
  clearIgnoredUpdateVersion: () => Promise<void>;
  downloadAndInstallUpdate: () => Promise<void>;
  relaunchToApplyUpdate: () => Promise<void>;

  // Tasks
  addTask: (input: {
    title?: string;
    prio?: Priority;
    status?: TaskStatus;
    due?: string;
    startDate?: string;
    startTime?: string;
    endTime?: string;
    projectId?: string;
    note?: string;
    attachments?: Attachment[];
  }) => Task;
  updateTask: (
    id: string,
    patch: Partial<
      Pick<
        Task,
        | 'title'
        | 'note'
        | 'prio'
        | 'status'
        | 'due'
        | 'startDate'
        | 'startTime'
        | 'endTime'
        | 'order'
        | 'projectId'
        | 'attachments'
      >
    >,
  ) => void;
  moveTaskStatus: (id: string, status: TaskStatus, order?: number) => void;
  /** 看板列重编号落盘：当局部拖拽中点精度不足时将整列等距重排并更新拖入任务状态 */
  reorderKanbanColumn: (status: TaskStatus, orderedIds: string[], movedTaskId?: string) => void;
  scheduleTask: (
    id: string,
    schedule: { startDate?: string; due: string; startTime?: string; endTime?: string },
  ) => void;
  toggleTask: (id: string) => void;
  postponeTask: (id: string) => void;
  postponeAllOverdue: () => number;
  deleteTask: (id: string) => void;

  // Notes
  addNote: (text: string, rawTags: string, attachments?: Attachment[]) => Note;
  updateNote: (id: string, text: string, rawTags: string, attachments?: Attachment[]) => void;
  deleteNote: (id: string) => void;
  convertNoteToTask: (id: string) => Task | null;

  // Desktop Sticky Notes (strictly independent — no cross-module conversion)
  openNewDraftSticky: (color?: StickyColor, offsetFromId?: string) => Promise<void>;
  addSticky: (input?: {
    title?: string;
    content?: string;
    color?: StickyColor;
    pinned?: boolean;
    autoOpen?: boolean;
    openWindow?: boolean;
    offsetFromId?: string;
  }) => Promise<StickyNote>;
  updateSticky: (
    id: string,
    patch: Partial<Pick<StickyNote, 'title' | 'content' | 'color' | 'pinned' | 'autoOpen'>>,
  ) => Promise<void>;
  deleteSticky: (id: string) => Promise<void>;
  openStickyWindow: (id: string, offsetFromId?: string) => Promise<void>;
  closeStickyWindow: (id: string) => Promise<void>;
  closeAllStickyWindows: () => Promise<void>;
  toggleStickyPinned: (id: string) => Promise<void>;
  toggleStickyAutoOpen: (id: string) => Promise<void>;

  // Attachments helper (ref-counted disk cleanup)
  addAttachment: (target: 'task' | 'note', entityId: string, att: Attachment) => void;
  removeAttachment: (target: 'task' | 'note', entityId: string, attachmentId: string) => void;

  // Projects
  addProject: (input: { name: string; color?: ProjectColor }) => Project;
  updateProject: (id: string, patch: Partial<Pick<Project, 'name' | 'color'>>) => void;
  deleteProject: (id: string, mode: 'keep' | 'deleteAll') => void;

  // Backup & Cleanup
  buildExportPayload: () => WorkspaceData;
  markExported: () => void;
  importBackup: (incoming: WorkspaceData, mode: 'merge' | 'replace') => void;
  wipeAllData: () => void;
}

const dirtyShards = new Set<string>();
const pendingReplaceShards = new Set<string>();
const beforeFlushHooks = new Map<string, () => Promise<void> | void>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let autoPushTimer: ReturnType<typeof setTimeout> | null = null;
let gitStatusThrottleTimer: ReturnType<typeof setTimeout> | null = null;
let lastGitStatusRefreshAt = 0;
let readyAt = 0;
let lastExternalRefreshAt = 0;
let externalChangeInFlight: Promise<void> | null = null;
let persistChain: Promise<void> = Promise.resolve();
let writesInFlight = 0;
let deferredExternalReload = false;
let navSeq = 0;

/** 注册全局刷盘前置钩子（供知识库编辑器等模块在切视图、同步或退出前落盘内存草稿） */
export function registerBeforeFlushHook(id: string, fn: () => Promise<void> | void): () => void {
  beforeFlushHooks.set(id, fn);
  return () => {
    if (beforeFlushHooks.get(id) === fn) {
      beforeFlushHooks.delete(id);
    }
  };
}

/** 判断返回值是否为异步 Promise 对象 */
function isPromiseLike(val: unknown): val is PromiseLike<unknown> {
  return (
    val !== null &&
    (typeof val === 'object' || typeof val === 'function') &&
    typeof (val as { then?: unknown }).then === 'function'
  );
}

/** 依次执行所有已注册的草稿刷盘前置钩子（全为同步钩子或无钩子时返回 null 避免多余微任务延迟） */
function runBeforeFlushHooksSmart(): Promise<void> | null {
  if (beforeFlushHooks.size === 0) {
    return null;
  }
  const hooks = [...beforeFlushHooks.values()];
  const pending: Promise<void>[] = [];
  for (const hook of hooks) {
    try {
      const res = hook();
      if (isPromiseLike(res)) {
        pending.push(
          Promise.resolve(res).catch((err) => {
            console.error('[Anchor] Before-flush hook failed:', err);
          }),
        );
      }
    } catch (err) {
      console.error('[Anchor] Before-flush hook failed:', err);
    }
  }
  if (pending.length === 0) {
    return null;
  }
  return Promise.all(pending).then(() => undefined);
}

/** 依次执行所有已注册的草稿刷盘前置钩子 */
export async function flushRegisteredBeforeHooks(): Promise<void> {
  const pending = runBeforeFlushHooksSmart();
  if (pending) {
    await pending;
  }
}
let unlistenExternal: (() => void) | null = null;
let unlistenQuickCapture: (() => void) | null = null;
let unlistenStickies: (() => void) | null = null;
let unlistenStickyRemoved: (() => void) | null = null;
let unlistenStickyWindows: (() => void) | null = null;
let unlistenNavigateView: (() => void) | null = null;
let unlistenMobileStatus: (() => void) | null = null;
let unlistenMobileShard: (() => void) | null = null;
let unlistenOpenMobileModal: (() => void) | null = null;

function parseTags(raw: string): string[] {
  const parts = raw
    .split(/[,，;；\s]+/)
    .map((s) => s.replace(/^#/, '').trim())
    .filter(Boolean);
  return [...new Set(parts)].slice(0, 6);
}

function getShardPayload(data: WorkspaceData, shard: string): unknown {
  if (shard === 'meta') return data.meta;
  if (shard === 'tasks') return data.tasks;
  if (shard === 'projects') return data.projects;
  if (shard === 'notes') return data.notes;
  if (shard === 'stickies') return data.stickies;
  return null;
}

function allPersonalShards(): string[] {
  return ['meta', 'tasks', 'projects', 'notes', 'stickies'];
}

let lastTraySignature = '';
let traySyncTimer: ReturnType<typeof setTimeout> | null = null;
let pendingTrayArgs: { openToday: number; overdue: number; lang: Lang } | null = null;

/**
 * 差量并节流同步系统托盘统计：仅当今日待办、逾期数或界面语言实际变化时才发起跨进程更新，
 * 彻底消除每次编辑任务正文引发的托盘菜单重建开销。
 */
function syncTrayForData(data: WorkspaceData, lang: Lang, immediate = false): void {
  const t = todayStr();
  let openToday = 0;
  let overdue = 0;
  for (const k of data.tasks) {
    if (!isActive(k) || k.done || k.status === 'done') continue;
    if (!k.due || k.due <= t) {
      openToday += 1;
    }
    if (k.due && k.due < t) {
      overdue += 1;
    }
  }
  const sig = `${openToday}|${overdue}|${lang}`;
  if (sig === lastTraySignature && !pendingTrayArgs) {
    return;
  }
  pendingTrayArgs = { openToday, overdue, lang };

  const dispatch = () => {
    traySyncTimer = null;
    const args = pendingTrayArgs;
    pendingTrayArgs = null;
    if (!args) return;
    const nextSig = `${args.openToday}|${args.overdue}|${args.lang}`;
    if (nextSig === lastTraySignature) return;
    lastTraySignature = nextSig;
    void storageApi.updateTrayBadge(args.openToday, args.overdue, args.lang);
  };

  if (immediate) {
    if (traySyncTimer) {
      clearTimeout(traySyncTimer);
      traySyncTimer = null;
    }
    dispatch();
    return;
  }

  if (!traySyncTimer) {
    traySyncTimer = setTimeout(dispatch, 200);
  }
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => {
  /** 节流合并 Git 状态刷新（写盘后最多每 4 秒拉一次轻状态，跳过冗余 git log 子进程） */
  const scheduleGitStatusRefresh = () => {
    if (!isTauriRuntime() || get().config.storageMode !== 'git') return;
    const now = Date.now();
    const elapsed = now - lastGitStatusRefreshAt;
    if (elapsed >= 4000 && !gitStatusThrottleTimer) {
      lastGitStatusRefreshAt = now;
      void get().refreshGitStatus(false);
      return;
    }
    if (gitStatusThrottleTimer) return;
    const waitMs = Math.max(250, 4000 - elapsed);
    gitStatusThrottleTimer = setTimeout(() => {
      gitStatusThrottleTimer = null;
      lastGitStatusRefreshAt = Date.now();
      if (get().config.storageMode === 'git') {
        void get().refreshGitStatus(false);
      }
    }, waitMs);
  };

  const scheduleAutoPushIfEnabled = () => {
    const { config, gitStatus } = get();
    if (!isTauriRuntime() || config.storageMode !== 'git' || !config.gitAutoPush) return;
    if (!gitStatus?.isRepo || !gitStatus.remoteUrl) return;
    if (autoPushTimer) clearTimeout(autoPushTimer);
    autoPushTimer = setTimeout(() => {
      autoPushTimer = null;
      void get().syncGitNow(true);
    }, 45_000);
  };

  const schedulePersist = (shards: string[]) => {
    for (const s of shards) dirtyShards.add(s);
    set({ syncStatus: 'saving' });
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      void get().flushPendingWrites();
    }, 400);
    scheduleAutoPushIfEnabled();
  };

  const applyRolloversIfNeeded = (
    base: WorkspaceData,
  ): { next: WorkspaceData; touchedShards: string[]; rolled: number } => {
    const t = todayStr();
    const pRes = rolloverPersonalTasks(base.tasks, base.meta, t);
    if (pRes.changed) {
      return {
        next: { ...base, tasks: pRes.tasks, meta: pRes.meta },
        touchedShards: ['meta', 'tasks'],
        rolled: pRes.rolledCount,
      };
    }
    return { next: base, touchedShards: [], rolled: 0 };
  };

  const initialToday = todayStr();

  return {
    ready: false,
    today: initialToday,
    config: {
      storageMode: 'local',
      localDataDir: '',
      gitDataDir: '',
      dataDir: '',
      theme: 'system',
      uiAccent: 'brass',
      uiSkin: 'nautical',
      lang: 'zh',
      closeToTray: true,
      quickCaptureEnabled: true,
      quickCaptureShortcut: defaultQuickCaptureShortcut(),
      quickCaptureDefaultMode: 'last',
      stickyShortcutEnabled: true,
      stickyShortcut: defaultStickyShortcut(),
      gitRemoteUrl: '',
      gitBranch: 'main',
      gitAuthMode: 'system',
      gitUsername: '',
      gitToken: '',
      gitPullOnStart: false,
      gitAutoPush: false,
      gitLastSyncAt: null,
      ignoredUpdateVersion: '',
      pinnedDocs: [],
    },
    data: createEmptyWorkspace(todayStr()),
    view: 'tasks',
    inspector: null,
    commandPaletteOpen: false,
    quickCapturePreviewOpen: false,
    taskProjectFilter: '',
    activeDocPath: null,
    docRoots: [],
    focusedDocDirPath: null,
    focusedDocDirSeq: 0,
    focusedNoteId: null,
    focusedNoteSeq: 0,
    viewState: createDefaultViewState(initialToday),
    openStickyIds: [],
    syncStatus: 'idle',
    lastError: null,
    warnings: [],
    snapshots: [],
    toasts: [],
    gitStatus: null,
    gitSyncState: 'idle',
    gitLastError: null,
    updateState: { ...INITIAL_UPDATE_STATE },
    updateModalOpen: false,
    dismissedUpdateVersionInSession: null,
    lastUpdateCheckAt: 0,
    mobileModalOpen: false,
    mobileStatus: null,

    pushToast: (message, tone = 'ok', action) => {
      const id = createId();
      set((s) => ({ toasts: [...s.toasts.slice(-3), { id, message, tone, action }] }));
      setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
      }, action ? 5200 : 2600);
    },

    dismissToast: (id) => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    dismissWarning: (idx) => {
      set((s) => ({ warnings: s.warnings.filter((_, i) => i !== idx) }));
    },

    syncCurrentDate: () => {
      const nextToday = todayStr();
      const prevToday = get().today;
      if (nextToday === prevToday) return false;
      const { next, touchedShards, rolled } = applyRolloversIfNeeded(get().data);
      const prevViewState = get().viewState;
      const nextScheduleCursor =
        prevViewState.schedule.cursorDate === prevToday
          ? nextToday
          : prevViewState.schedule.cursorDate;
      const nextReviewEnd =
        prevViewState.review.customEnd === prevToday
          ? nextToday
          : prevViewState.review.customEnd;
      const nextReviewStart =
        prevViewState.review.customEnd === prevToday &&
        prevViewState.review.customStart === shiftDate(prevToday, -6)
          ? shiftDate(nextToday, -6)
          : prevViewState.review.customStart;

      set({
        today: nextToday,
        data: next,
        viewState: {
          ...prevViewState,
          schedule: {
            ...prevViewState.schedule,
            cursorDate: nextScheduleCursor,
          },
          review: {
            ...prevViewState.review,
            customStart: nextReviewStart,
            customEnd: nextReviewEnd,
          },
        },
      });
      syncTrayForData(next, get().config.lang, true);
      if (touchedShards.length > 0) {
        schedulePersist(touchedShards);
      }
      if (rolled > 0) {
        const zh = get().config.lang === 'zh';
        get().pushToast(
          zh
            ? `昨日有 ${rolled} 件待办未完成，已自动带到今天`
            : `${rolled} unfinished task(s) carried into today`,
          'info',
        );
      }
      return true;
    },

    focusNote: (noteId) => {
      set((s) => ({
        focusedNoteId: noteId,
        focusedNoteSeq: s.focusedNoteSeq + 1,
      }));
      get().setView('notes', null);
    },

    clearFocusedNote: () => {
      set({ focusedNoteId: null });
    },

    patchViewState: (section, patch) => {
      set((s) => {
        const nextSection = {
          ...s.viewState[section],
          ...patch,
        };
        if (section === 'knowledge') {
          const kb = nextSection as ViewStateSlice['knowledge'];
          const p = patch as Partial<ViewStateSlice['knowledge']>;
          if (
            typeof p.tocFloating === 'boolean' ||
            typeof p.wideWidth === 'boolean' ||
            typeof p.showLineNumbers === 'boolean' ||
            typeof p.tabsHidden === 'boolean' ||
            typeof p.formatSpaceCjkLatin === 'boolean' ||
            typeof p.sourceToolbarCollapsed === 'boolean'
          ) {
            writeSavedKnowledgePrefs({
              tocFloating: kb.tocFloating,
              wideWidth: kb.wideWidth,
              showLineNumbers: kb.showLineNumbers,
              tabsHidden: kb.tabsHidden,
              formatSpaceCjkLatin: kb.formatSpaceCjkLatin,
              sourceToolbarCollapsed: kb.sourceToolbarCollapsed,
            });
          }
        }
        return {
          viewState: {
            ...s.viewState,
            [section]: nextSection,
          },
        };
      });
    },

    resetViewState: () => {
      set((s) => ({
        viewState: createDefaultViewState(s.today),
      }));
    },

    init: async () => {
      // Run startup disk reads sequentially so macOS TCC never receives overlapping
      // concurrent folder-access requests from parallel IPC worker threads.
      const config = await storageApi.getAppConfig();
      const loaded = await storageApi.loadWorkspace();
      const snapshots = await storageApi.listSnapshots();
      const openStickyIds = await storageApi.listOpenStickyIds();

      const gitMode = config.storageMode === 'git';
      const gitStatus = gitMode ? await storageApi.gitStatus() : null;

      let effectiveConfig = config;
      if (gitMode && gitStatus?.isRepo && gitStatus.remoteUrl && !config.gitRemoteUrl) {
        const detectedBranch = !gitStatus.isDetached && gitStatus.branch ? gitStatus.branch : '';
        effectiveConfig = {
          ...config,
          gitRemoteUrl: gitStatus.remoteUrl,
          gitBranch: detectedBranch || config.gitBranch || 'main',
        };
      }

      const { next, touchedShards, rolled } = applyRolloversIfNeeded(loaded.data);
      const initDoneAt = Date.now();
      readyAt = initDoneAt;
      lastExternalRefreshAt = initDoneAt;

      set({
        ready: true,
        today: todayStr(),
        config: effectiveConfig,
        data: next,
        warnings: loaded.warnings,
        snapshots,
        openStickyIds,
        gitStatus,
        syncStatus: 'saved',
      });

      syncTrayForData(next, effectiveConfig.lang, true);
      if (isTauriRuntime() || isWebsiteDemoMode()) {
        void get().refreshDocRoots();
      }

      if (touchedShards.length > 0) {
        schedulePersist(touchedShards);
      }
      if (rolled > 0) {
        const msg =
          effectiveConfig.lang === 'zh'
            ? `昨日有 ${rolled} 件待办未完成，已自动带到今天`
            : `${rolled} unfinished task(s) carried into today`;
        get().pushToast(msg, 'info');
      }

      if (unlistenExternal) unlistenExternal();
      unlistenExternal = await storageApi.onExternalChange(() => {
        void get().handleExternalChange({ source: 'watcher' });
      });

      if (unlistenQuickCapture) unlistenQuickCapture();
      unlistenQuickCapture = await storageApi.onQuickCaptureSaved(() => {
        void get().handleExternalChange({ source: 'quick-capture' });
      });

      if (unlistenStickies) unlistenStickies();
      unlistenStickies = await storageApi.onStickiesChanged((incoming) => {
        const normalized = normalizeSticky(incoming);
        set((s) => {
          const prev = s.data.stickies || [];
          const idx = prev.findIndex((item) => item.id === normalized.id);
          let nextStickies: StickyNote[];
          if (idx === -1) {
            nextStickies = [normalized, ...prev];
          } else {
            const existing = prev[idx];
            if ((normalized.updatedAt || 0) < (existing.updatedAt || 0)) {
              return s;
            }
            nextStickies = [...prev];
            nextStickies[idx] = normalized;
          }
          return { data: { ...s.data, stickies: nextStickies } };
        });
      });

      if (unlistenStickyRemoved) unlistenStickyRemoved();
      unlistenStickyRemoved = await storageApi.onStickyRemoved((removedId) => {
        set((s) => ({
          data: {
            ...s.data,
            stickies: (s.data.stickies || []).filter((item) => item.id !== removedId),
          },
        }));
      });

      if (unlistenStickyWindows) unlistenStickyWindows();
      unlistenStickyWindows = await storageApi.onStickyWindowsChanged((ids) => {
        set({ openStickyIds: ids });
      });

      if (unlistenNavigateView) unlistenNavigateView();
      unlistenNavigateView = await storageApi.onNavigateView((targetView) => {
        get().setView(targetView);
      });

      if (unlistenMobileStatus) unlistenMobileStatus();
      unlistenMobileStatus = await storageApi.onMobileStatusChanged((mobileStatus) => {
        set({ mobileStatus });
      });

      if (unlistenMobileShard) unlistenMobileShard();
      unlistenMobileShard = await storageApi.onMobileShardUpdated((evt) => {
        set((s) => {
          if (evt.shard === 'tasks') {
            const nextTasks = mergeMobileShardItems(
              s.data.tasks,
              evt.items as Task[],
              (t) => normalizeTask(t),
            );
            const nextData = { ...s.data, tasks: nextTasks };
            syncTrayForData(nextData, s.config.lang);
            return { data: nextData };
          }
          if (evt.shard === 'projects') {
            const nextProjects = mergeMobileShardItems(s.data.projects, evt.items as Project[]);
            return { data: { ...s.data, projects: nextProjects } };
          }
          if (evt.shard === 'notes') {
            const nextNotes = mergeMobileShardItems(s.data.notes, evt.items as Note[]);
            return { data: { ...s.data, notes: nextNotes } };
          }
          return s;
        });
      });

      if (unlistenOpenMobileModal) unlistenOpenMobileModal();
      unlistenOpenMobileModal = await storageApi.onOpenMobileModal(() => {
        set({ mobileModalOpen: true });
        void get().refreshMobileStatus();
      });

      if (isTauriRuntime()) {
        void get().refreshMobileStatus();
      }

      if (
        isTauriRuntime() &&
        gitMode &&
        effectiveConfig.gitPullOnStart &&
        gitStatus?.isRepo &&
        gitStatus.remoteUrl
      ) {
        void get().pullGitOnly(true);
      }

      if (isTauriRuntime()) {
        setTimeout(() => {
          void get().checkForUpdates(true);
        }, 3000);
      }
    },

    checkForUpdates: async (silent = false) => {
      const current = get().updateState;
      if (
        current.status === 'checking' ||
        current.status === 'downloading' ||
        current.status === 'ready'
      ) {
        return;
      }
      const zh = get().config.lang === 'zh';
      set({ lastUpdateCheckAt: Date.now() });
      if (!silent) {
        set({
          updateState: {
            ...current,
            status: 'checking',
            error: null,
          },
        });
      }
      try {
        const res = await checkForAppUpdate();
        if (res.available) {
          const shouldPop =
            silent &&
            shouldShowUpdatePrompt({
              available: true,
              version: res.version,
              ignoredVersion: get().config.ignoredUpdateVersion,
              snoozedVersion: get().dismissedUpdateVersionInSession,
            });
          set((s) => ({
            updateState: {
              ...INITIAL_UPDATE_STATE,
              status: 'available',
              version: res.version,
              body: res.body,
              date: res.date,
              fallbackUrl: res.fallbackUrl,
            },
            updateModalOpen: shouldPop ? true : s.updateModalOpen,
          }));
        } else if (!silent) {
          set({
            updateState: {
              ...INITIAL_UPDATE_STATE,
              status: 'up-to-date',
              version: res.version,
              fallbackUrl: res.fallbackUrl,
            },
            updateModalOpen: false,
          });
          get().pushToast(zh ? '当前已是最新版本' : 'You are up to date');
        }
      } catch (err) {
        if (silent) return;
        const msg = err instanceof Error ? err.message : String(err);
        set({
          updateState: {
            ...get().updateState,
            status: 'error',
            error: msg,
          },
        });
      }
    },

    checkForUpdatesIfStale: async () => {
      if (!isTauriRuntime() || !get().ready) return;
      const elapsed = Date.now() - get().lastUpdateCheckAt;
      if (elapsed >= AUTO_UPDATE_INTERVAL_MS) {
        await get().checkForUpdates(true);
      }
    },

    setUpdateModalOpen: (updateModalOpen) => set({ updateModalOpen }),

    setMobileModalOpen: (mobileModalOpen) => {
      set({ mobileModalOpen });
      if (mobileModalOpen && isTauriRuntime()) {
        void get().refreshMobileStatus();
      }
    },

    refreshMobileStatus: async () => {
      try {
        const mobileStatus = await storageApi.getMobileServerStatus();
        set({ mobileStatus });
      } catch {
        // ignore in browser preview
      }
    },

    startMobileServer: async (autoStopMinutes) => {
      const mobileStatus = await storageApi.startMobileServer(autoStopMinutes);
      set((s) => ({
        mobileStatus,
        config: {
          ...s.config,
          mobileAutoStopMinutes: mobileStatus.autoStopMinutes,
        },
      }));
    },

    stopMobileServer: async () => {
      const mobileStatus = await storageApi.stopMobileServer();
      set({ mobileStatus });
    },

    retryMobileTunnel: async () => {
      const mobileStatus = await storageApi.retryMobileTunnel();
      set({ mobileStatus });
    },

    updateMobileAutoStop: async (autoStopMinutes) => {
      const mobileStatus = await storageApi.updateMobileAutoStop(autoStopMinutes);
      set((s) => ({
        mobileStatus,
        config: {
          ...s.config,
          mobileAutoStopMinutes: mobileStatus.autoStopMinutes,
        },
      }));
    },

    refreshMobilePairing: async () => {
      const mobileStatus = await storageApi.refreshMobilePairing();
      set({ mobileStatus });
    },

    revokeMobileSession: async (sessionId, revokeAll = false) => {
      const mobileStatus = await storageApi.revokeMobileSession(sessionId, revokeAll);
      set({ mobileStatus });
    },

    snoozeUpdateModal: () => {
      const ver = get().updateState.version;
      set({
        updateModalOpen: false,
        dismissedUpdateVersionInSession: ver || get().dismissedUpdateVersionInSession,
      });
    },

    skipUpdateVersion: async (version) => {
      const clean = version.trim().replace(/^v/i, '');
      set({
        updateModalOpen: false,
        dismissedUpdateVersionInSession: clean || null,
      });
      if (clean) {
        await get().updateConfig({ ignoredUpdateVersion: clean });
      }
    },

    clearIgnoredUpdateVersion: async () => {
      set({ dismissedUpdateVersionInSession: null });
      await get().updateConfig({ ignoredUpdateVersion: '' });
    },

    downloadAndInstallUpdate: async () => {
      const st = get().updateState;
      if (st.status === 'downloading' || st.status === 'ready') return;
      const zh = get().config.lang === 'zh';

      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();

      set({
        updateState: {
          ...st,
          status: 'downloading',
          downloadedBytes: 0,
          totalBytes: null,
          percent: 0,
          error: null,
        },
      });

      try {
        await downloadAndInstallPendingUpdate((downloadedBytes, totalBytes, percent) => {
          set((s) => ({
            updateState: {
              ...s.updateState,
              status: 'downloading',
              downloadedBytes,
              totalBytes,
              percent,
            },
          }));
        });
        set((s) => ({
          updateState: {
            ...s.updateState,
            status: 'ready',
            percent: 100,
            error: null,
          },
        }));
        get().pushToast(
          zh ? '更新已安装就绪，点击重启即可生效' : 'Update installed — restart to apply',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set((s) => ({
          updateState: {
            ...s.updateState,
            status: 'error',
            error: msg,
          },
        }));
        get().pushToast(zh ? `下载更新失败：${msg}` : `Update failed: ${msg}`, 'err');
      }
    },

    relaunchToApplyUpdate: async () => {
      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      try {
        await storageApi.flushAllWindows(false);
      } catch {
        // 跨窗刷盘失败不阻塞更新重启
      }
      if (get().mobileStatus?.running) {
        try {
          await storageApi.stopMobileServer();
        } catch {
          // 停服失败不阻塞更新重启
        }
      }
      await relaunchApplication();
    },

    handleExternalChange: async (opts) => {
      const source = opts?.source ?? 'manual';
      if (!get().ready) return;
      if (
        source === 'focus' &&
        !shouldRunFocusExternalSync({
          ready: get().ready,
          readyAt,
          lastRefreshAt: lastExternalRefreshAt,
          now: Date.now(),
        })
      ) {
        return;
      }
      // 存在在途写盘或待落盘覆盖导入时推迟外部重读，防止旧磁盘内容覆盖正在编辑或刚覆盖导入的内存状态
      if (writesInFlight > 0 || pendingReplaceShards.size > 0) {
        deferredExternalReload = true;
        return;
      }
      if (externalChangeInFlight) {
        return externalChangeInFlight;
      }
      const run = (async () => {
        try {
          const loaded = await storageApi.loadWorkspace();
          const hasDirty = dirtyShards.size > 0 || writesInFlight > 0;
          const nextData = hasDirty
            ? mergeWorkspaces(get().data, loaded.data)
            : loaded.data;

          set({ data: nextData });
          clearWorkspaceImageFailedKeys();
          syncTrayForData(nextData, get().config.lang);
          if (isTauriRuntime() && get().config.storageMode === 'git') {
            scheduleGitStatusRefresh();
          }
          if (dirtyShards.size > 0) {
            void get().flushPendingWrites();
          }
        } catch (err) {
          console.error('External sync failed:', err);
        } finally {
          lastExternalRefreshAt = Date.now();
          externalChangeInFlight = null;
        }
      })();
      externalChangeInFlight = run;
      return run;
    },

    flushPendingWrites: async () => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (dirtyShards.size === 0) {
        // 即使当前无新增脏片，也等待先前在途串行写入彻底完成
        await persistChain;
        return;
      }

      const task = persistChain.then(async () => {
        if (dirtyShards.size === 0) return;

        const batch = [...dirtyShards];
        dirtyShards.clear();
        const replaceSet = new Set<string>();
        for (const shard of batch) {
          if (pendingReplaceShards.delete(shard)) {
            replaceSet.add(shard);
          }
        }
        const snapshot = get().data;
        writesInFlight += 1;

        try {
          let anySnapshotCreated = false;
          for (const shard of batch) {
            const payload = getShardPayload(snapshot, shard);
            const saveRes = await storageApi.saveShard(shard, payload, snapshot, {
              replace: replaceSet.has(shard),
            });
            if (saveRes.snapshotCreated) {
              anySnapshotCreated = true;
            }
          }
          set({ syncStatus: 'saved', lastError: null });
          if (anySnapshotCreated) {
            void get().refreshSnapshots();
          }
          if (get().config.storageMode === 'git') {
            scheduleGitStatusRefresh();
          }
        } catch (err) {
          for (const shard of batch) {
            dirtyShards.add(shard);
            if (replaceSet.has(shard)) {
              pendingReplaceShards.add(shard);
            }
          }
          const msg = err instanceof Error ? err.message : String(err);
          set({ syncStatus: 'error', lastError: msg });
          get().pushToast(msg, 'err');
        } finally {
          writesInFlight = Math.max(0, writesInFlight - 1);
          if (writesInFlight === 0 && dirtyShards.size === 0 && deferredExternalReload) {
            deferredExternalReload = false;
            void get().handleExternalChange({ source: 'watcher' });
          }
        }
      });

      persistChain = task.catch(() => {
        // 错误已在上方处理并写入状态，保证后续串行队列不被永久中断
      });
      await task;
    },

    retryFailedWrites: async () => {
      await get().flushPendingWrites();
    },

    setView: (view, nextInspector = null) => {
      const seq = ++navSeq;
      if (get().view !== view) {
        const pending = runBeforeFlushHooksSmart();
        if (pending) {
          void pending.finally(() => {
            if (seq === navSeq) {
              set({ view, inspector: nextInspector });
            }
          });
          return;
        }
      }
      set({ view, inspector: nextInspector });
    },
    openInspector: (inspector) => set({ inspector }),
    setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
    setQuickCapturePreviewOpen: (quickCapturePreviewOpen) => set({ quickCapturePreviewOpen }),
    openQuickCapture: async () => {
      if (isTauriRuntime()) {
        await storageApi.toggleQuickCapture();
      } else {
        set({ quickCapturePreviewOpen: true });
      }
    },
    setTaskProjectFilter: (taskProjectFilter) => set({ taskProjectFilter }),
    setActiveDocPath: (activeDocPath) => set({ activeDocPath }),
    openDoc: (relPath) => {
      const seq = ++navSeq;
      const currentView = get().view;
      const currentPath = get().activeDocPath;
      const needsFlush = currentView !== 'knowledge' || (!!currentPath && currentPath !== relPath);
      if (needsFlush) {
        const pending = runBeforeFlushHooksSmart();
        if (pending) {
          void pending.finally(() => {
            if (seq === navSeq) {
              set({ view: 'knowledge', inspector: null, activeDocPath: relPath });
            }
          });
          return;
        }
      }
      set({ view: 'knowledge', inspector: null, activeDocPath: relPath });
    },
    refreshDocRoots: async () => {
      if (!isTauriRuntime() && !isWebsiteDemoMode()) {
        if (get().docRoots.length > 0) {
          set({ docRoots: [] });
        }
        return [];
      }
      try {
        const roots = await storageApi.listDocRoots();
        const prev = get().docRoots;
        const unchanged =
          prev.length === roots.length &&
          prev.every((item, idx) => {
            const next = roots[idx];
            return (
              item.id === next.id &&
              item.path === next.path &&
              item.kind === next.kind &&
              item.available === next.available &&
              item.name === next.name &&
              item.fileRelPath === next.fileRelPath
            );
          });
        if (!unchanged) {
          set({ docRoots: roots });
        }
        return unchanged ? prev : roots;
      } catch {
        return get().docRoots;
      }
    },
    focusDocDir: (virtualDirPath) => {
      const seq = ++navSeq;
      const currentView = get().view;
      if (currentView !== 'knowledge') {
        const pending = runBeforeFlushHooksSmart();
        if (pending) {
          void pending.finally(() => {
            if (seq === navSeq) {
              set((s) => ({
                view: 'knowledge',
                inspector: null,
                focusedDocDirPath: virtualDirPath,
                focusedDocDirSeq: s.focusedDocDirSeq + 1,
              }));
            }
          });
          return;
        }
      }
      set((s) => ({
        view: 'knowledge',
        inspector: null,
        focusedDocDirPath: virtualDirPath,
        focusedDocDirSeq: s.focusedDocDirSeq + 1,
      }));
    },
    clearFocusedDocDir: () => set({ focusedDocDirPath: null }),
    migrateAbsorbedDocRoots: (absorbed, newRootId) => {
      const pathMap = buildAbsorbedFileRootsPathMap(absorbed, newRootId);
      if (pathMap.size === 0) return;

      const remapUnique = (list: string[]): string[] => {
        const out: string[] = [];
        for (const p of list) {
          const mapped = pathMap.get(p) ?? p;
          if (!out.includes(mapped)) {
            out.push(mapped);
          }
        }
        return out;
      };

      const st = get();
      const curActive = st.activeDocPath;
      const nextActive = curActive ? (pathMap.get(curActive) ?? curActive) : null;
      const kv = st.viewState.knowledge;
      const nextOpenTabs = remapUnique(kv.openTabs);
      const nextPinnedTabs = remapUnique(kv.pinnedTabs);
      const nextSecondary = kv.secondaryDocPath
        ? (pathMap.get(kv.secondaryDocPath) ?? kv.secondaryDocPath)
        : kv.secondaryDocPath;

      set((s) => ({
        activeDocPath: nextActive,
        viewState: {
          ...s.viewState,
          knowledge: {
            ...s.viewState.knowledge,
            openTabs: nextOpenTabs,
            pinnedTabs: nextPinnedTabs,
            secondaryDocPath: nextSecondary,
          },
        },
      }));

      const curPinned = st.config.pinnedDocs ?? [];
      const nextPinned = remapUnique(curPinned);
      const pinnedChanged =
        nextPinned.length !== curPinned.length ||
        nextPinned.some((item, idx) => item !== curPinned[idx]);
      if (pinnedChanged) {
        void get().updateConfig({ pinnedDocs: nextPinned });
      }
    },
    togglePinDoc: async (relPath) => {
      const current = get().config.pinnedDocs ?? [];
      const next = current.includes(relPath)
        ? current.filter((p) => p !== relPath)
        : [relPath, ...current];
      await get().updateConfig({ pinnedDocs: next });
    },
    setDocOrder: (docOrder) => {
      const cleanOrder = filterWorkspaceDocOrder(docOrder);
      const prev = get().data;
      const next: WorkspaceData = {
        ...prev,
        meta: {
          ...prev.meta,
          docOrder: cleanOrder,
          docOrderUpdatedAt: Date.now(),
        },
      };
      set({ data: next });
      schedulePersist(['meta']);
    },

    updateConfig: async (patch) => {
      const merged: AppConfig = { ...get().config, ...patch };
      set({ config: merged });
      if (patch.lang) {
        syncTrayForData(get().data, merged.lang);
      }
      try {
        const saved = await storageApi.saveAppConfig(merged);
        set({ config: saved });
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    updateQuickCaptureShortcut: async (shortcut, enabled) => {
      const zh = get().config.lang === 'zh';
      try {
        const saved = await storageApi.updateQuickCaptureShortcut(shortcut, enabled);
        set({ config: saved });
        get().pushToast(
          enabled
            ? zh
              ? `快捷呼出已生效（${saved.quickCaptureShortcut}）`
              : `Quick capture shortcut active (${saved.quickCaptureShortcut})`
            : zh
              ? '已暂停全局快捷呼出'
              : 'Global quick capture paused',
        );
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        get().pushToast(msg, 'err');
        return { ok: false, error: msg };
      }
    },

    updateStickyShortcut: async (shortcut, enabled) => {
      const zh = get().config.lang === 'zh';
      try {
        const saved = await storageApi.updateStickyShortcut(shortcut, enabled);
        set({ config: saved });
        get().pushToast(
          enabled
            ? zh
              ? `便签全局快捷键已生效（${saved.stickyShortcut}）`
              : `Sticky shortcut active (${saved.stickyShortcut})`
            : zh
              ? '已暂停桌面便签全局快捷键'
              : 'Sticky global shortcut paused',
        );
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        get().pushToast(msg, 'err');
        return { ok: false, error: msg };
      }
    },

    updateClipboardShortcut: async (shortcut, enabled) => {
      const zh = get().config.lang === 'zh';
      try {
        const saved = await clipboardApi.updateShortcut(shortcut, enabled);
        set({ config: saved });
        get().pushToast(
          enabled
            ? zh
              ? `剪贴板晾衣绳快捷键已生效（${saved.clipboardShortcut}）`
              : `Clipboard clothesline shortcut active (${saved.clipboardShortcut})`
            : zh
              ? '已停用剪贴板历史全局快捷键'
              : 'Clipboard history shortcut disabled',
        );
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        get().pushToast(msg, 'err');
        return { ok: false, error: msg };
      }
    },

    updateScreenshotShortcut: async (shortcut, enabled) => {
      const zh = get().config.lang === 'zh';
      try {
        const saved = await screenshotApi.updateShortcut(shortcut, enabled);
        set({ config: saved });
        get().pushToast(
          enabled
            ? zh
              ? `区域截图快捷键已生效（${saved.screenshotShortcut}）`
              : `Screenshot shortcut active (${saved.screenshotShortcut})`
            : zh
              ? '已停用区域截图全局快捷键'
              : 'Screenshot shortcut disabled',
        );
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        get().pushToast(msg, 'err');
        return { ok: false, error: msg };
      }
    },

    switchDataDir: async (targetDir, mode) => {
      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      if (gitStatusThrottleTimer) {
        clearTimeout(gitStatusThrottleTimer);
        gitStatusThrottleTimer = null;
      }
      try {
        const loaded = await storageApi.switchDataDir(targetDir, mode);
        clearWorkspaceImageCache();
        const config = await storageApi.getAppConfig();
        const gitMode = config.storageMode === 'git';
        const [snapshots, gitStatus] = await Promise.all([
          storageApi.listSnapshots(),
          gitMode ? storageApi.gitStatus() : Promise.resolve(null),
        ]);
        const { next, touchedShards } = applyRolloversIfNeeded(loaded.data);
        set({
          config,
          data: next,
          snapshots,
          gitStatus,
          warnings: loaded.warnings,
          inspector: null,
          taskProjectFilter: '',
          focusedNoteId: null,
          activeDocPath: null,
          viewState: createDefaultViewState(get().today),
          syncStatus: 'saved',
        });
        syncTrayForData(next, config.lang);
        if (isTauriRuntime()) {
          void get().refreshDocRoots();
        }
        if (touchedShards.length) schedulePersist(touchedShards);
        get().pushToast(config.lang === 'zh' ? '已切换数据目录' : 'Data folder switched');
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    switchStorageMode: async (mode, migration) => {
      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      if (autoPushTimer) {
        clearTimeout(autoPushTimer);
        autoPushTimer = null;
      }
      if (gitStatusThrottleTimer) {
        clearTimeout(gitStatusThrottleTimer);
        gitStatusThrottleTimer = null;
      }
      const zh = get().config.lang === 'zh';
      try {
        const { config, workspace } = await storageApi.switchStorageMode(mode, migration);
        clearWorkspaceImageCache();
        const gitMode = config.storageMode === 'git';
        const [snapshots, gitStatus] = await Promise.all([
          storageApi.listSnapshots(),
          gitMode ? storageApi.gitStatus() : Promise.resolve(null),
        ]);
        const { next, touchedShards } = applyRolloversIfNeeded(workspace.data);
        set({
          config,
          data: next,
          snapshots,
          gitStatus,
          gitSyncState: 'idle',
          gitLastError: null,
          warnings: workspace.warnings,
          inspector: null,
          taskProjectFilter: '',
          focusedNoteId: null,
          activeDocPath: null,
          viewState: createDefaultViewState(get().today),
          syncStatus: 'saved',
        });
        syncTrayForData(next, config.lang);
        if (isTauriRuntime()) {
          void get().refreshDocRoots();
        }
        if (touchedShards.length) schedulePersist(touchedShards);
        get().pushToast(
          gitMode
            ? zh
              ? '已切换至「Git 云端存储与同步」模式，本地目录已停用'
              : 'Switched to Git Cloud Sync (local storage inactive)'
            : zh
              ? '已切换至「本地明文存储」模式，Git 同步已停用'
              : 'Switched to Local Plain-Text Storage (Git sync disabled)',
        );
        if (isTauriRuntime() && gitMode && config.gitPullOnStart && gitStatus?.isRepo && gitStatus.remoteUrl) {
          void get().pullGitOnly(true);
        }
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    refreshSnapshots: async () => {
      const snapshots = await storageApi.listSnapshots();
      set({ snapshots });
    },

    restoreSnapshot: async (dateKey) => {
      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      try {
        const loaded = await storageApi.restoreSnapshot(dateKey);
        clearWorkspaceImageCache();
        const snapshots = await storageApi.listSnapshots();
        set({ data: loaded.data, snapshots, inspector: null, warnings: loaded.warnings });
        syncTrayForData(loaded.data, get().config.lang);
        get().pushToast(
          get().config.lang === 'zh' ? `已恢复至 ${dateKey} 快照` : `Restored snapshot ${dateKey}`,
        );
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    cleanupOrphanAttachments: async () => {
      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      const zh = get().config.lang === 'zh';
      try {
        const res = await storageApi.cleanupOrphanAttachments();
        if (res.removedCount === 0) {
          get().pushToast(
            zh ? '附件目录很干净，没有孤儿文件' : 'Attachments folder is already clean',
            'info',
          );
        } else {
          const mb = (res.freedBytes / (1024 * 1024)).toFixed(2);
          get().pushToast(
            zh
              ? `已清理 ${res.removedCount} 个孤儿附件，释放 ${mb} MB`
              : `Removed ${res.removedCount} orphan file(s), freed ${mb} MB`,
          );
        }
        if (isTauriRuntime() && get().config.storageMode === 'git') void get().refreshGitStatus();
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    // ================= GIT SYNC =================
    /** 刷新当前工作区 Git 状态，支持跳过最近提交记录查询并在异步返回后复核存储模式防止污染本地模式 */
    refreshGitStatus: async (includeCommits = true) => {
      if (get().config.storageMode !== 'git') {
        set({ gitStatus: null, gitSyncState: 'idle', gitLastError: null });
        return;
      }
      const nextStatus = await storageApi.gitStatus(includeCommits);
      // 二次核查当前仍处于 Git 模式，防止在途响应覆盖已切换回本地模式的空状态
      if (get().config.storageMode !== 'git') {
        return;
      }
      lastGitStatusRefreshAt = Date.now();
      set((s) => {
        if (!includeCommits && nextStatus.recentCommits.length === 0 && s.gitStatus?.recentCommits.length) {
          return {
            gitStatus: {
              ...nextStatus,
              recentCommits: s.gitStatus.recentCommits,
            },
          };
        }
        return { gitStatus: nextStatus };
      });
    },

    bindGitRemote: async (remoteUrl, branch) => {
      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      const zh = get().config.lang === 'zh';
      set({ gitSyncState: 'syncing', gitLastError: null });
      try {
        const st = await storageApi.gitInitBind(remoteUrl, branch);
        const config = await storageApi.getAppConfig();
        set({ config, gitStatus: st, gitSyncState: 'idle' });
        get().pushToast(
          zh ? '已绑定 Git 远程仓库，可点击「立即同步」' : 'Git remote bound — ready to sync',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({ gitSyncState: 'error', gitLastError: msg });
        get().pushToast(msg, 'err');
      }
    },

    cloneGitRemote: async (remoteUrl, targetDir, branch, auth) => {
      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      const zh = get().config.lang === 'zh';
      set({ gitSyncState: 'syncing', gitLastError: null });
      try {
        const loaded = await storageApi.gitCloneIntoDir(remoteUrl, targetDir, branch, auth);
        clearWorkspaceImageCache();
        const [config, snapshots, gitStatus] = await Promise.all([
          storageApi.getAppConfig(),
          storageApi.listSnapshots(),
          storageApi.gitStatus(),
        ]);
        const { next, touchedShards } = applyRolloversIfNeeded(loaded.data);
        set({
          config,
          data: next,
          snapshots,
          gitStatus,
          warnings: loaded.warnings,
          inspector: null,
          gitSyncState: 'idle',
          syncStatus: 'saved',
        });
        syncTrayForData(next, config.lang);
        if (touchedShards.length) schedulePersist(touchedShards);
        get().pushToast(
          zh ? '已从 Git 仓库克隆并切换数据目录' : 'Cloned Git repository and switched folder',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({ gitSyncState: 'error', gitLastError: msg });
        get().pushToast(msg, 'err');
      }
    },

    pullGitOnly: async (silent = false) => {
      if (!isTauriRuntime() || get().config.storageMode !== 'git') return;
      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      set({ gitSyncState: 'syncing', gitLastError: null });
      const zh = get().config.lang === 'zh';
      try {
        const pull = await storageApi.gitPullPrepare();
        const conflictCopies = pull.conflictDocCopies ?? [];
        if (pull.outcome === 'semantic_merge' && pull.localBundle && pull.remoteBundle) {
          const merged = mergeWorkspaces(pull.localBundle.data, pull.remoteBundle.data);
          set({ data: merged });
          syncTrayForData(merged, get().config.lang);
          for (const shard of allPersonalShards()) {
            dirtyShards.add(shard);
          }
          await get().flushPendingWrites();
          if (conflictCopies.length > 0) {
            const sample = conflictCopies[0];
            const msg = zh
              ? `检测到多端分叉并已合并，同时为 ${conflictCopies.length} 篇冲突文档保留了本地副本（如 ${sample}）`
              : `Merged diverged changes and saved ${conflictCopies.length} local conflict doc copy(s) (e.g. ${sample})`;
            get().pushToast(msg, 'info');
          } else if (!silent) {
            get().pushToast(
              zh ? '检测到多端分叉，已按记录自动无损合并' : 'Auto-merged diverged changes',
            );
          }
        } else if (pull.outcome === 'updated' && pull.remoteBundle) {
          set({ data: pull.remoteBundle.data });
          syncTrayForData(pull.remoteBundle.data, get().config.lang);
          if (!silent) {
            get().pushToast(zh ? '已拉取远端 Git 最新数据' : 'Pulled latest changes from Git');
          }
        }
        if (pull.outcome === 'updated' || pull.outcome === 'semantic_merge') {
          clearWorkspaceImageFailedKeys();
        }
        const gitStatus = await storageApi.gitStatus();
        set({ gitStatus, gitSyncState: 'idle' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({ gitSyncState: 'error', gitLastError: msg });
        if (!silent) get().pushToast(msg, 'err');
      }
    },

    syncGitNow: async (silent = false) => {
      if (!isTauriRuntime() || get().config.storageMode !== 'git') return;
      if (get().gitSyncState === 'syncing') return;
      if (autoPushTimer) {
        clearTimeout(autoPushTimer);
        autoPushTimer = null;
      }

      await flushRegisteredBeforeHooks();
      await get().flushPendingWrites();
      set({ gitSyncState: 'syncing', gitLastError: null });
      const zh = get().config.lang === 'zh';

      try {
        let hadSemanticMerge = false;
        const pull = await storageApi.gitPullPrepare();
        const conflictCopies = pull.conflictDocCopies ?? [];

        if (pull.outcome === 'semantic_merge' && pull.localBundle && pull.remoteBundle) {
          hadSemanticMerge = true;
          const merged = mergeWorkspaces(pull.localBundle.data, pull.remoteBundle.data);
          set({ data: merged });
          syncTrayForData(merged, get().config.lang);
          for (const shard of allPersonalShards()) {
            dirtyShards.add(shard);
          }
          await get().flushPendingWrites();
        } else if (pull.outcome === 'updated' && pull.remoteBundle) {
          set({ data: pull.remoteBundle.data });
          syncTrayForData(pull.remoteBundle.data, get().config.lang);
        }
        if (pull.outcome === 'updated' || pull.outcome === 'semantic_merge') {
          clearWorkspaceImageFailedKeys();
        }

        const pushMsg = hadSemanticMerge
          ? 'sync(anchor): auto-merged multi-device changes'
          : undefined;
        const pushed = await storageApi.gitCommitAndPush(pushMsg);
        const config = await storageApi.getAppConfig();
        set({
          config,
          gitStatus: pushed.status,
          gitSyncState: 'idle',
          gitLastError: null,
        });

        if (conflictCopies.length > 0) {
          const sample = conflictCopies[0];
          const msg = zh
            ? `已自动解决分叉并同步，同时为 ${conflictCopies.length} 篇冲突文档保留了本地副本（如 ${sample}）`
            : `Synced after merge; saved ${conflictCopies.length} local conflict doc copy(s) (e.g. ${sample})`;
          get().pushToast(msg, 'info');
        } else if (!silent) {
          if (hadSemanticMerge) {
            get().pushToast(
              zh ? '已自动解决分叉并推送至 Git 仓库' : 'Auto-merged & synced to Git',
            );
          } else if (pushed.committed || pull.outcome === 'updated') {
            get().pushToast(zh ? 'Git 同步完成' : 'Git sync complete');
          } else {
            get().pushToast(zh ? '已是最新状态' : 'Already up to date', 'info');
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        set({ gitSyncState: 'error', gitLastError: msg });
        if (!silent) get().pushToast(msg, 'err');
      }
    },

    // ================= TASKS =================
    addTask: ({
      title = '',
      prio = 2,
      status = 'todo',
      due = todayStr(),
      startDate = '',
      startTime = '',
      endTime = '',
      projectId = '',
      note = '',
      attachments = [],
    }) => {
      const now = Date.now();
      const trimmedNote = note.trim();
      const trimmedTitle = title.trim();
      const derivedFromNote = buildTaskFieldsFromContent(trimmedNote, attachments, true).title;
      const finalTitle = trimmedTitle || derivedFromNote;
      const finalNote = trimmedNote || finalTitle;
      const raw: Task = {
        id: createId(),
        title: finalTitle,
        note: finalNote,
        prio,
        status,
        due,
        startDate: startDate || undefined,
        startTime: startTime || undefined,
        endTime: endTime || undefined,
        order: now,
        done: status === 'done',
        doneAt: status === 'done' ? now : null,
        projectId,
        rolls: 0,
        carriedDate: null,
        attachments,
        createdAt: now,
        updatedAt: now,
      };
      const prev = get().data;
      const activeProjIds = new Set(prev.projects.filter(isActive).map((p) => p.id));
      const task = normalizeTask(raw, activeProjIds);
      const projects = task.projectId
        ? prev.projects.map((p) => (p.id === task.projectId ? { ...p, updatedAt: now } : p))
        : prev.projects;
      const data: WorkspaceData = { ...prev, tasks: [task, ...prev.tasks], projects };
      set({ data });
      syncTrayForData(data, get().config.lang);
      schedulePersist(task.projectId ? ['tasks', 'projects'] : ['tasks']);
      return task;
    },

    updateTask: (id, patch) => {
      const now = Date.now();
      const prev = get().data;
      const activeProjIds = new Set(prev.projects.filter(isActive).map((p) => p.id));
      let touchedProjects = false;
      const affectedProjIds = new Set<string>();

      const tasks = prev.tasks.map((t) => {
        if (t.id !== id) return t;
        if (patch.projectId !== undefined && patch.projectId !== t.projectId) {
          touchedProjects = true;
          if (t.projectId) affectedProjIds.add(t.projectId);
          if (patch.projectId) affectedProjIds.add(patch.projectId);
        }
        const nextStatus: TaskStatus = patch.status ?? t.status ?? (t.done ? 'done' : 'todo');
        const nextDone = nextStatus === 'done';
        const merged: Task = {
          ...t,
          ...patch,
          status: nextStatus,
          done: nextDone,
          doneAt: nextDone ? (t.doneAt ?? now) : null,
          updatedAt: now,
        };
        return normalizeTask(merged, activeProjIds);
      });

      const projects = touchedProjects
        ? prev.projects.map((p) => (affectedProjIds.has(p.id) ? { ...p, updatedAt: now } : p))
        : prev.projects;

      const data: WorkspaceData = { ...prev, tasks, projects };
      set({ data });
      syncTrayForData(data, get().config.lang);
      schedulePersist(touchedProjects ? ['tasks', 'projects'] : ['tasks']);
    },

    moveTaskStatus: (id, status, order) => {
      const now = Date.now();
      const prev = get().data;
      const lang = get().config.lang;
      let projToTouch = '';
      let becameDoneTitle = '';

      const tasks = prev.tasks.map((t) => {
        if (t.id !== id) return t;
        const done = status === 'done';
        if (done && !t.done) becameDoneTitle = getTaskDisplayTitle(t, lang);
        if (t.projectId) projToTouch = t.projectId;
        return {
          ...t,
          status,
          done,
          doneAt: done ? (t.doneAt ?? now) : null,
          order: order !== undefined ? order : now,
          updatedAt: now,
        };
      });

      let projects = prev.projects;
      if (projToTouch) {
        projects = prev.projects.map((p) => {
          if (p.id === projToTouch) {
            return { ...p, updatedAt: now };
          }
          return p;
        });
      }

      const data: WorkspaceData = { ...prev, tasks, projects };
      set({ data });
      syncTrayForData(data, lang);
      schedulePersist(projToTouch ? ['tasks', 'projects'] : ['tasks']);

      if (becameDoneTitle) {
        const zh = lang === 'zh';
        get().pushToast(
          zh ? `已完成：${becameDoneTitle.slice(0, 18)}` : `Done: ${becameDoneTitle.slice(0, 22)}`,
        );
      }
    },

    reorderKanbanColumn: (status, orderedIds, movedTaskId) => {
      const now = Date.now();
      const prev = get().data;
      const lang = get().config.lang;
      const orderById = new Map<string, number>();
      const baseOrder = Math.max(now, orderedIds.length * 1000 + 10000);
      orderedIds.forEach((taskId, idx) => {
        orderById.set(taskId, baseOrder - idx * 1000);
      });

      let projToTouch = '';
      let becameDoneTitle = '';
      const tasks = prev.tasks.map((t) => {
        const nextOrder = orderById.get(t.id);
        if (nextOrder === undefined) return t;
        const isMoved = t.id === movedTaskId;
        let nextStatus: TaskStatus;
        if (isMoved) {
          nextStatus = status;
        } else if (t.status) {
          nextStatus = t.status;
        } else {
          nextStatus = t.done ? 'done' : 'todo';
        }
        const nextDone = nextStatus === 'done';
        if (isMoved && nextDone && !t.done) {
          becameDoneTitle = getTaskDisplayTitle(t, lang);
        }
        if (isMoved && t.projectId) {
          projToTouch = t.projectId;
        }
        return {
          ...t,
          status: nextStatus,
          done: nextDone,
          doneAt: nextDone ? (t.doneAt ?? now) : null,
          order: nextOrder,
          updatedAt: now,
        };
      });

      let projects = prev.projects;
      if (projToTouch) {
        projects = prev.projects.map((p) => {
          if (p.id === projToTouch) {
            return { ...p, updatedAt: now };
          }
          return p;
        });
      }

      const data: WorkspaceData = { ...prev, tasks, projects };
      set({ data });
      syncTrayForData(data, lang);
      schedulePersist(projToTouch ? ['tasks', 'projects'] : ['tasks']);

      if (becameDoneTitle) {
        const zh = lang === 'zh';
        get().pushToast(
          zh ? `已完成：${becameDoneTitle.slice(0, 18)}` : `Done: ${becameDoneTitle.slice(0, 22)}`,
        );
      }
    },

    scheduleTask: (id, schedule) => {
      get().updateTask(id, {
        startDate: schedule.startDate ?? '',
        due: schedule.due,
        startTime: schedule.startTime,
        endTime: schedule.endTime,
      });
    },

    toggleTask: (id) => {
      const now = Date.now();
      const prev = get().data;
      let projToTouch = '';
      let completedTask: Task | null = null;

      const tasks = prev.tasks.map((t) => {
        if (t.id !== id) return t;
        const done = !t.done;
        const status: TaskStatus = done ? 'done' : 'todo';
        if (t.projectId) projToTouch = t.projectId;
        const next: Task = { ...t, status, done, doneAt: done ? now : null, updatedAt: now };
        if (done) completedTask = next;
        return next;
      });

      let projects = prev.projects;
      if (projToTouch) {
        projects = prev.projects.map((p) => {
          if (p.id === projToTouch) {
            return { ...p, updatedAt: now };
          }
          return p;
        });
      }

      const data: WorkspaceData = { ...prev, tasks, projects };
      set({ data });
      syncTrayForData(data, get().config.lang);
      schedulePersist(projToTouch ? ['tasks', 'projects'] : ['tasks']);

      if (completedTask) {
        const lang = get().config.lang;
        const zh = lang === 'zh';
        const displayTitle = getTaskDisplayTitle(completedTask as Task, lang);
        get().pushToast(
          zh ? `已完成：${displayTitle.slice(0, 18)}` : `Done: ${displayTitle.slice(0, 22)}`,
        );
      }
    },

    postponeTask: (id) => {
      const now = Date.now();
      const tomorrow = shiftDate(todayStr(), 1);
      const prev = get().data;
      let targetDue = tomorrow;
      const tasks = prev.tasks.map((t) => {
        if (t.id !== id) return t;
        // 截止日在明天及之后的未来待办按当前截止日顺延 +1 天并保留原开始日期；其余待办顺延至明天
        const isFutureTask = !!t.due && t.due >= tomorrow;
        const nextDue = isFutureTask ? shiftDate(t.due, 1) : tomorrow;
        targetDue = nextDue;
        let nextStart = t.startDate;
        if (!isFutureTask && nextStart && nextStart > nextDue) {
          nextStart = '';
        }
        return {
          ...t,
          startDate: nextStart,
          due: nextDue,
          rolls: (t.rolls || 0) + 1,
          carriedDate: null,
          updatedAt: now,
        };
      });
      const data: WorkspaceData = { ...prev, tasks };
      const lang = get().config.lang;
      const zh = lang === 'zh';
      set({ data });
      syncTrayForData(data, lang);
      schedulePersist(['tasks']);
      if (targetDue === tomorrow) {
        get().pushToast(zh ? '已顺延到明天' : 'Postponed to tomorrow');
      } else {
        const shortDate = targetDue.slice(5).replace('-', '/');
        get().pushToast(zh ? `已顺延至 ${shortDate}` : `Postponed to ${shortDate}`);
      }
    },

    postponeAllOverdue: () => {
      const now = Date.now();
      const t = todayStr();
      const tomorrow = shiftDate(t, 1);
      const prev = get().data;
      let count = 0;
      const tasks = prev.tasks.map((k) => {
        if (!isActive(k) || k.done || k.status === 'done' || !k.due || k.due >= t) return k;
        count += 1;
        return {
          ...k,
          startDate: k.startDate && k.startDate > tomorrow ? '' : k.startDate,
          due: tomorrow,
          rolls: (k.rolls || 0) + 1,
          carriedDate: null,
          updatedAt: now,
        };
      });
      if (count === 0) return 0;
      const data: WorkspaceData = { ...prev, tasks };
      set({ data });
      syncTrayForData(data, get().config.lang);
      schedulePersist(['tasks']);
      get().pushToast(
        get().config.lang === 'zh'
          ? `${count} 条逾期任务已顺延到明天`
          : `${count} overdue task(s) postponed to tomorrow`,
      );
      return count;
    },

    deleteTask: (id) => {
      const now = Date.now();
      const prev = get().data;
      const tasks = prev.tasks.map((t) =>
        t.id === id ? { ...t, deletedAt: now, updatedAt: now } : t,
      );
      const data: WorkspaceData = { ...prev, tasks };
      set((s) => ({
        data,
        inspector: s.inspector?.kind === 'task' && s.inspector.id === id ? null : s.inspector,
      }));
      syncTrayForData(data, get().config.lang);
      schedulePersist(['tasks']);
      get().pushToast(get().config.lang === 'zh' ? '已删除任务' : 'Task deleted');
    },

    // ================= NOTES =================
    addNote: (text, rawTags, attachments = []) => {
      const now = Date.now();
      const note: Note = {
        id: createId(),
        text: text.trim(),
        tags: parseTags(rawTags),
        attachments,
        createdAt: now,
        updatedAt: now,
      };
      const prev = get().data;
      set({ data: { ...prev, notes: [note, ...prev.notes] } });
      schedulePersist(['notes']);
      get().pushToast(get().config.lang === 'zh' ? '已记下灵感' : 'Note saved');
      return note;
    },

    updateNote: (id, text, rawTags, attachments) => {
      const now = Date.now();
      const prev = get().data;
      const notes = prev.notes.map((n) =>
        n.id === id
          ? {
              ...n,
              text: text.trim(),
              tags: parseTags(rawTags),
              attachments: attachments ?? n.attachments,
              updatedAt: now,
            }
          : n,
      );
      set({ data: { ...prev, notes } });
      schedulePersist(['notes']);
      get().pushToast(get().config.lang === 'zh' ? '灵感已更新' : 'Note updated');
    },

    deleteNote: (id) => {
      const now = Date.now();
      const prev = get().data;
      const notes = prev.notes.map((n) =>
        n.id === id ? { ...n, deletedAt: now, updatedAt: now } : n,
      );
      set({ data: { ...prev, notes } });
      schedulePersist(['notes']);
      get().pushToast(get().config.lang === 'zh' ? '已删除灵感' : 'Note deleted');
    },

    convertNoteToTask: (id) => {
      const note = get().data.notes.find((n) => n.id === id && isActive(n));
      if (!note) return null;
      const plain = markdownToPlainText(note.text);
      const firstLine = plain.split(/\r?\n/)[0]?.trim() || plain.trim() || note.text.trim();
      const title = firstLine.slice(0, 140);
      const copiedAttachments: Attachment[] = (note.attachments || []).map((a) => ({
        ...a,
        id: createId(),
      }));
      const task = get().addTask({
        title,
        prio: 2,
        status: 'todo',
        due: todayStr(),
        note: note.text.trim() !== title ? note.text : '',
        attachments: copiedAttachments,
      });
      get().pushToast(get().config.lang === 'zh' ? '已转为今日待办' : 'Converted to today’s task');
      return task;
    },

    // ================= DESKTOP STICKY NOTES =================
    openNewDraftSticky: async (color = 'yellow', offsetFromId) => {
      if (!isTauriRuntime()) return;
      try {
        await storageApi.openNewDraftSticky(color, offsetFromId);
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    addSticky: async (input) => {
      const sticky = createStickyNote({
        title: input?.title ?? '',
        content: input?.content ?? '',
        color: input?.color ?? 'yellow',
        pinned: input?.pinned ?? true,
        autoOpen: input?.autoOpen ?? false,
      });
      // Never persist an empty sticky on desktop; open a draft window instead
      if (isTauriRuntime() && isStickyEmpty(sticky)) {
        await get().openNewDraftSticky(sticky.color, input?.offsetFromId);
        return sticky;
      }
      const prev = get().data;
      const nextData: WorkspaceData = {
        ...prev,
        stickies: [sticky, ...(prev.stickies || [])],
      };
      set({ data: nextData, syncStatus: 'saving' });
      try {
        await storageApi.upsertSticky(sticky, nextData);
        set({ syncStatus: 'saved', lastError: null });
        if (input?.openWindow !== false && isTauriRuntime()) {
          await storageApi.openStickyWindow(sticky.id, input?.offsetFromId);
        }
        scheduleAutoPushIfEnabled();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        dirtyShards.add('stickies');
        set({ syncStatus: 'error', lastError: msg });
        get().pushToast(msg, 'err');
      }
      return sticky;
    },

    updateSticky: async (id, patch) => {
      const prev = get().data;
      const target = (prev.stickies || []).find((s) => s.id === id);
      if (!target) return;
      const updated: StickyNote = {
        ...target,
        ...patch,
        updatedAt: Date.now(),
      };
      const nextData: WorkspaceData = {
        ...prev,
        stickies: (prev.stickies || []).map((s) => (s.id === id ? updated : s)),
      };
      set({ data: nextData, syncStatus: 'saving' });
      try {
        await storageApi.upsertSticky(updated, nextData);
        set({ syncStatus: 'saved', lastError: null });
        scheduleAutoPushIfEnabled();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        dirtyShards.add('stickies');
        set({ syncStatus: 'error', lastError: msg });
        get().pushToast(msg, 'err');
      }
    },

    deleteSticky: async (id) => {
      const prev = get().data;
      const target = (prev.stickies || []).find((s) => s.id === id);
      if (!target) return;
      const now = Date.now();
      const tombstoned: StickyNote = {
        ...target,
        deletedAt: now,
        updatedAt: now,
      };
      const nextData: WorkspaceData = {
        ...prev,
        stickies: (prev.stickies || []).map((s) => (s.id === id ? tombstoned : s)),
      };
      set({ data: nextData, syncStatus: 'saving' });
      try {
        await storageApi.upsertSticky(tombstoned, nextData);
        set({ syncStatus: 'saved', lastError: null });
        get().pushToast(get().config.lang === 'zh' ? '已删除便签' : 'Sticky note deleted');
        scheduleAutoPushIfEnabled();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        dirtyShards.add('stickies');
        set({ syncStatus: 'error', lastError: msg });
        get().pushToast(msg, 'err');
      }
    },

    openStickyWindow: async (id, offsetFromId) => {
      if (!isTauriRuntime()) return;
      try {
        await storageApi.openStickyWindow(id, offsetFromId);
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    closeStickyWindow: async (id) => {
      if (!isTauriRuntime()) return;
      try {
        await storageApi.closeStickyWindow(id);
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    closeAllStickyWindows: async () => {
      if (!isTauriRuntime()) return;
      try {
        await storageApi.closeAllStickyWindows();
        get().pushToast(
          get().config.lang === 'zh'
            ? '已收起全部桌面便签（内容均保留在列表中）'
            : 'Closed all desktop stickies (content preserved)',
          'info',
        );
      } catch (err) {
        get().pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
    },

    toggleStickyPinned: async (id) => {
      const target = (get().data.stickies || []).find((s) => s.id === id && isActive(s));
      if (!target) return;
      const nextPinned = !target.pinned;
      // updateSticky 会调用 upsert_sticky_cmd 同步落盘并刷新对应便签窗的置顶状态，无需再发起重复写盘
      await get().updateSticky(id, { pinned: nextPinned });
    },

    toggleStickyAutoOpen: async (id) => {
      const target = (get().data.stickies || []).find((s) => s.id === id && isActive(s));
      if (!target) return;
      const nextAutoOpen = !target.autoOpen;
      await get().updateSticky(id, { autoOpen: nextAutoOpen });
      const zh = get().config.lang === 'zh';
      get().pushToast(
        nextAutoOpen
          ? zh
            ? '已设为启动 Anchor 时自动打开'
            : 'Will auto-open on Anchor startup'
          : zh
            ? '已取消启动自动打开'
            : 'Auto-open on startup disabled',
        'info',
      );
    },

    addAttachment: (target, entityId, att) => {
      const now = Date.now();
      const prev = get().data;
      if (target === 'task') {
        const tasks = prev.tasks.map((t) =>
          t.id === entityId
            ? { ...t, attachments: [...(t.attachments || []), att], updatedAt: now }
            : t,
        );
        set({ data: { ...prev, tasks } });
        schedulePersist(['tasks']);
      } else {
        const notes = prev.notes.map((n) =>
          n.id === entityId
            ? { ...n, attachments: [...(n.attachments || []), att], updatedAt: now }
            : n,
        );
        set({ data: { ...prev, notes } });
        schedulePersist(['notes']);
      }
    },

    removeAttachment: (target, entityId, attachmentId) => {
      const now = Date.now();
      const prev = get().data;
      let removedRelPath = '';

      const strip = <T extends { id: string; attachments?: Attachment[] }>(arr: T[]) =>
        arr.map((item) => {
          if (item.id !== entityId) return item;
          const hit = (item.attachments || []).find((a) => a.id === attachmentId);
          if (hit?.relPath) removedRelPath = hit.relPath;
          return {
            ...item,
            attachments: (item.attachments || []).filter((a) => a.id !== attachmentId),
            updatedAt: now,
          };
        });

      let next: WorkspaceData;
      if (target === 'task') {
        next = { ...prev, tasks: strip(prev.tasks) };
        set({ data: next });
        schedulePersist(['tasks']);
      } else {
        next = { ...prev, notes: strip(prev.notes) };
        set({ data: next });
        schedulePersist(['notes']);
      }

      if (removedRelPath) {
        const stillReferenced =
          next.tasks.some((t) => isActive(t) && t.attachments.some((a) => a.relPath === removedRelPath)) ||
          next.notes.some((n) => isActive(n) && n.attachments.some((x) => x.relPath === removedRelPath));
        if (!stillReferenced) {
          // 先落盘已移除引用的分片，再由后端持统一写锁复核全盘任务/灵感/知识库引用后安全删盘
          void get()
            .flushPendingWrites()
            .then(() => {
              if (get().syncStatus !== 'error') {
                return storageApi.deleteAttachmentFile(removedRelPath);
              }
            });
        }
      }
    },

    // ================= PROJECTS =================
    addProject: ({ name, color }) => {
      const now = Date.now();
      const prev = get().data;
      const activeCount = prev.projects.filter(isActive).length;
      const project: Project = {
        id: createId(),
        name: name.trim(),
        color: color || pickNextProjectColor(activeCount),
        createdAt: now,
        updatedAt: now,
      };
      set({ data: { ...prev, projects: [...prev.projects, project] } });
      schedulePersist(['projects']);
      get().pushToast(get().config.lang === 'zh' ? '项目已创建' : 'Project created');
      return project;
    },

    updateProject: (id, patch) => {
      const now = Date.now();
      const prev = get().data;
      const projects = prev.projects.map((p) =>
        p.id === id ? { ...p, ...patch, updatedAt: now } : p,
      );
      set({ data: { ...prev, projects } });
      schedulePersist(['projects']);
    },

    deleteProject: (id, mode) => {
      const next = removeProjectFromWorkspace(get().data, id, mode);
      set((s) => ({
        data: next,
        taskProjectFilter: s.taskProjectFilter === id ? '' : s.taskProjectFilter,
        inspector: s.inspector?.kind === 'project' && s.inspector.id === id ? null : s.inspector,
      }));
      syncTrayForData(next, get().config.lang);
      schedulePersist(['projects', 'tasks']);
      get().pushToast(get().config.lang === 'zh' ? '项目已删除' : 'Project deleted');
    },

    // ================= BACKUP & CLEANUP =================
    buildExportPayload: () => get().data,

    markExported: () => {
      const prev = get().data;
      const next: WorkspaceData = {
        ...prev,
        meta: { ...prev.meta, lastExportAt: Date.now() },
      };
      set({ data: next });
      schedulePersist(['meta']);
    },

    importBackup: (incoming, mode) => {
      const normalized = normalizeWorkspace(incoming);
      const prev = get().data;
      const next = mode === 'replace' ? normalized : mergeWorkspaces(prev, normalized);
      set({
        data: next,
        inspector: null,
        ...(mode === 'replace'
          ? {
              taskProjectFilter: '',
              focusedNoteId: null,
              activeDocPath: null,
              viewState: createDefaultViewState(get().today),
            }
          : {}),
      });
      syncTrayForData(next, get().config.lang);
      const shards = allPersonalShards();
      if (mode === 'replace') {
        for (const shard of shards) {
          pendingReplaceShards.add(shard);
        }
      }
      schedulePersist(shards);
      if (mode === 'replace') {
        void get().flushPendingWrites();
      }
      get().pushToast(get().config.lang === 'zh' ? '导入完成' : 'Import complete');
    },

    wipeAllData: () => {
      // 统一软删除墓碑清空：保留 3 天墓碑防云端同步后历史复活，并自动关闭所有已打开的桌面便签窗
      const now = Date.now();
      const prev = get().data;
      const markTombstone = <T extends { deletedAt?: number | null; updatedAt: number }>(
        items: T[],
      ): T[] =>
        items.map((item) => {
          if (item.deletedAt) return item;
          return { ...item, deletedAt: now, updatedAt: now };
        });

      const emptyMeta = createEmptyWorkspace(todayStr()).meta;
      const wiped: WorkspaceData = {
        meta: {
          ...prev.meta,
          ...emptyMeta,
          docOrder: prev.meta.docOrder,
          docOrderUpdatedAt: prev.meta.docOrderUpdatedAt,
        },
        tasks: markTombstone(prev.tasks),
        projects: markTombstone(prev.projects),
        notes: markTombstone(prev.notes),
        stickies: markTombstone(prev.stickies),
      };
      set({
        data: wiped,
        inspector: null,
        taskProjectFilter: '',
        focusedNoteId: null,
        activeDocPath: null,
        viewState: createDefaultViewState(get().today),
      });
      syncTrayForData(wiped, get().config.lang);
      void storageApi.closeAllStickyWindows();
      schedulePersist(allPersonalShards());
      // 立即将软删除墓碑刷盘，避免在 400ms 防抖窗口内退出导致清空未落盘
      void get().flushPendingWrites();
      const zh = get().config.lang === 'zh';
      get().pushToast(
        zh
          ? '已清空全部数据（删除记录将在 3 天后自动彻底清理）'
          : 'All data cleared (tombstones purge after 3 days)',
      );
    },
  };
});
