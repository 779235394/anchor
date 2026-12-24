import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  disable as autostartDisable,
  enable as autostartEnable,
  isEnabled as autostartIsEnabledRaw,
} from '@tauri-apps/plugin-autostart';
import {
  createEmptyWorkspace,
  normalizeWorkspace,
} from '@/domain/merge';
import { todayStr } from '@/domain/date';
import type { DocEntry, DocFileContent, DocSearchHit } from '@/domain/docs';
import {
  computeAttachmentRelPath,
  getBaseName,
  isPdfDocPath,
  normalizeDocRelPath,
  stripMdExtension,
} from '@/domain/docs';
import {
  extractMarkdownDocTargets,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
  type KnowledgeGraphPayload,
} from '@/domain/knowledgeGraph';
import {
  deriveImageAltFromFileName,
  isReservedExternalPrefixOnly,
  parseVirtualDocPath,
  toVirtualDocPath,
  type DocRootInfo,
  type PickDocRootResult,
  type SystemOpenPathResult,
} from '@/domain/docRoots';
import { isWebsiteDemoMode } from '@/services/demoMode';

let demoBridgePromise: Promise<typeof import('./demoBridge')> | null = null;

/**
 * 仅在官网演示模式下动态加载演示数据与桥接模块，确保桌面端主包零加载演示代码。
 */
function loadDemoBridge(): Promise<typeof import('./demoBridge')> {
  if (!demoBridgePromise) {
    demoBridgePromise = import('./demoBridge');
  }
  return demoBridgePromise;
}
import {
  normalizePoeticSkinId,
  type AppConfig,
  type Attachment,
  type GitAuth,
  type GitConnectionResult,
  type GitStatus,
  type Lang,
  type MobileServerStatus,
  type MobileShardUpdateEvent,
  type OrphanCleanupResult,
  type SnapshotInfo,
  type StickyNote,
  type StorageMode,
  type ViewKey,
  type WorkspaceData,
  type WorkspaceLoadResult,
} from '@/domain/types';

export interface StickyBounds {
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  opacity: number;
}

export interface StoredAttachmentMeta {
  id: string;
  name: string;
  relPath: string;
  mimeType: string;
  size: number;
}

/** 统一保存/导入文档图片后的返回结果（屏蔽工作区与外部根的存储路径差异） */
export interface SavedDocImageResult {
  relMdPath: string;
  alt: string;
  dataUrl: string;
  isExternal: boolean;
}

/** 解码后端 `read_doc_asset_cmd` 返回的原生二进制帧（`[mimeLen, mimeUtf8..., rawBytes...]`） */
function decodeDocAssetFrame(buf: ArrayBuffer): { mime: string; bytes: Uint8Array } {
  const view = new Uint8Array(buf);
  if (view.byteLength < 2) {
    throw new Error('图片资源数据损坏');
  }
  const mimeLen = view[0];
  if (1 + mimeLen > view.byteLength) {
    throw new Error('图片资源头信息损坏');
  }
  const mime = new TextDecoder().decode(view.subarray(1, 1 + mimeLen)) || 'image/png';
  const bytes = view.slice(1 + mimeLen);
  return { mime, bytes };
}

/** 将二进制图片字节按分块编码为 Data URL，避免大图 `String.fromCharCode(...bytes)` 栈溢出 */
function encodeBytesToDataUrl(bytes: Uint8Array, mime: string): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

export interface GitPullResult {
  outcome: 'up_to_date' | 'updated' | 'empty_remote' | 'semantic_merge';
  hadConflict: boolean;
  localBundle: WorkspaceLoadResult | null;
  remoteBundle: WorkspaceLoadResult | null;
  /** 同步变基冲突时为两端分叉的本地文档生成的冲突副本相对路径列表 */
  conflictDocCopies: string[];
}

export interface GitPushResult {
  committed: boolean;
  pushed: boolean;
  status: GitStatus;
}

export interface LatestReleaseInfo {
  tagName: string;
  name: string;
  body: string;
  htmlUrl: string;
  publishedAt: string;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Macintosh|Mac OS X/i.test(navigator.userAgent);
}

export function defaultQuickCaptureShortcut(): string {
  return isMacPlatform() ? 'Alt+Space' : 'Alt+Shift+Space';
}

export function defaultStickyShortcut(): string {
  return 'Alt+Shift+N';
}

export function defaultClipboardShortcut(): string {
  return isMacPlatform() ? 'Alt+V' : 'Alt+Shift+V';
}

export function defaultScreenshotShortcut(): string {
  return 'Alt+Shift+A';
}

const WEB_CONFIG_KEY = 'anchor_web_config_v2';
const WEB_DATA_KEY = 'anchor_web_data_v1';

const DEFAULT_WEB_CONFIG: AppConfig = {
  storageMode: 'local',
  localDataDir: '~/Documents/Anchor (Browser Preview)',
  gitDataDir: '~/Documents/Anchor-Git (Browser Preview)',
  dataDir: '~/Documents/Anchor (Browser Preview)',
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
  clipboardEnabled: true,
  clipboardShortcut: defaultClipboardShortcut(),
  clipboardRetention: '7d',
  clipboardMaxSizeMb: 500,
  clipboardIgnoredApps: [],
  screenshotEnabled: true,
  screenshotShortcut: defaultScreenshotShortcut(),
  gitRemoteUrl: '',
  gitBranch: 'main',
  gitAuthMode: 'system',
  gitUsername: '',
  gitToken: '',
  gitPullOnStart: false,
  gitAutoPush: false,
  gitLastSyncAt: null,
  ignoredUpdateVersion: '',
  mobileAutoStopMinutes: 120,
};

interface RawWorkspaceBundle {
  meta: WorkspaceData['meta'];
  tasks: WorkspaceData['tasks'];
  projects: WorkspaceData['projects'];
  notes: WorkspaceData['notes'];
  stickies?: WorkspaceData['stickies'];
  isNewWorkspace: boolean;
  warnings: string[];
}

function hydrateBundle(raw: RawWorkspaceBundle): WorkspaceLoadResult {
  const empty = createEmptyWorkspace(todayStr());
  const data = normalizeWorkspace({
    meta: raw.meta && typeof raw.meta === 'object' ? { ...empty.meta, ...raw.meta } : empty.meta,
    tasks: Array.isArray(raw.tasks) ? raw.tasks : [],
    projects: Array.isArray(raw.projects) ? raw.projects : [],
    notes: Array.isArray(raw.notes) ? raw.notes : [],
    stickies: Array.isArray(raw.stickies) ? raw.stickies : [],
  });
  return {
    data,
    isNewWorkspace: !!raw.isNewWorkspace,
    warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
  };
}

export const storageApi = {
  async getAppConfig(): Promise<AppConfig> {
    if (isTauriRuntime()) {
      const cfg = await invoke<AppConfig>('get_app_config');
      return {
        ...DEFAULT_WEB_CONFIG,
        ...cfg,
        uiSkin: normalizePoeticSkinId(cfg.uiSkin),
        quickCaptureShortcut: cfg.quickCaptureShortcut || defaultQuickCaptureShortcut(),
        quickCaptureDefaultMode: cfg.quickCaptureDefaultMode || 'last',
        stickyShortcut: cfg.stickyShortcut || defaultStickyShortcut(),
        clipboardEnabled: cfg.clipboardEnabled ?? true,
        clipboardShortcut: cfg.clipboardShortcut || defaultClipboardShortcut(),
        clipboardRetention: cfg.clipboardRetention || '7d',
        clipboardMaxSizeMb: cfg.clipboardMaxSizeMb ?? 500,
        clipboardIgnoredApps: Array.isArray(cfg.clipboardIgnoredApps) ? cfg.clipboardIgnoredApps : [],
        screenshotEnabled: cfg.screenshotEnabled ?? true,
        screenshotShortcut: cfg.screenshotShortcut || defaultScreenshotShortcut(),
      };
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.getDemoConfig(DEFAULT_WEB_CONFIG);
    }
    try {
      const raw = localStorage.getItem(WEB_CONFIG_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AppConfig>;
        return {
          ...DEFAULT_WEB_CONFIG,
          ...parsed,
          uiSkin: normalizePoeticSkinId(parsed.uiSkin),
          quickCaptureShortcut: parsed.quickCaptureShortcut || defaultQuickCaptureShortcut(),
        };
      }
    } catch {
      // ignore
    }
    return { ...DEFAULT_WEB_CONFIG };
  },

  async saveAppConfig(config: AppConfig): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return invoke<AppConfig>('save_app_config_cmd', { config });
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.saveDemoConfig(config);
    }
    localStorage.setItem(WEB_CONFIG_KEY, JSON.stringify(config));
    return config;
  },

  async pickDataDir(): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string | null>('pick_data_dir');
    }
    return null;
  },

  async switchDataDir(
    targetDir: string,
    mode: 'use_existing' | 'copy_current',
  ): Promise<WorkspaceLoadResult> {
    if (isTauriRuntime()) {
      const raw = await invoke<RawWorkspaceBundle>('switch_data_dir', {
        targetDir,
        mode,
      });
      return hydrateBundle(raw);
    }
    return this.loadWorkspace();
  },

  async switchStorageMode(
    mode: StorageMode,
    migration: 'none' | 'copy_current',
  ): Promise<{ config: AppConfig; workspace: WorkspaceLoadResult }> {
    if (isTauriRuntime()) {
      const raw = await invoke<{ config: AppConfig; workspace: RawWorkspaceBundle }>(
        'switch_storage_mode_cmd',
        { mode, migration },
      );
      return {
        config: {
          ...DEFAULT_WEB_CONFIG,
          ...raw.config,
          uiSkin: normalizePoeticSkinId(raw.config.uiSkin),
        },
        workspace: hydrateBundle(raw.workspace),
      };
    }
    const current = await this.getAppConfig();
    const nextDir = mode === 'git' ? current.gitDataDir : current.localDataDir;
    const saved = await this.saveAppConfig({
      ...current,
      storageMode: mode,
      dataDir: nextDir,
    });
    const workspace = await this.loadWorkspace();
    return { config: saved, workspace };
  },

  async openDataDir(): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('open_data_dir');
    }
  },

  async loadWorkspace(): Promise<WorkspaceLoadResult> {
    if (isTauriRuntime()) {
      const raw = await invoke<RawWorkspaceBundle>('load_workspace_cmd');
      return hydrateBundle(raw);
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.loadDemoWorkspace(DEFAULT_WEB_CONFIG);
    }
    try {
      const raw = localStorage.getItem(WEB_DATA_KEY);
      if (!raw) {
        return {
          data: createEmptyWorkspace(todayStr()),
          isNewWorkspace: true,
          warnings: [],
        };
      }
      const parsed = JSON.parse(raw) as WorkspaceData;
      return {
        data: normalizeWorkspace({
          meta: parsed.meta,
          tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
          projects: Array.isArray(parsed.projects) ? parsed.projects : [],
          notes: Array.isArray(parsed.notes) ? parsed.notes : [],
          stickies: Array.isArray(parsed.stickies) ? parsed.stickies : [],
        }),
        isNewWorkspace: false,
        warnings: [],
      };
    } catch {
      return {
        data: createEmptyWorkspace(todayStr()),
        isNewWorkspace: true,
        warnings: [],
      };
    }
  },

  /** 保存数据分片；默认走后端记录级 LWW 合并，传入 `opts.replace = true` 时执行全量覆盖，并返回当日是否新建快照 */
  async saveShard(
    shard: string,
    payload: unknown,
    fullWebFallback?: WorkspaceData,
    opts?: { replace?: boolean },
  ): Promise<{ snapshotCreated?: boolean }> {
    if (isTauriRuntime()) {
      const res = await invoke<{ shard: string; savedAt: number; snapshotCreated?: boolean }>(
        'save_shard_cmd',
        {
          shard,
          payloadJson: JSON.stringify(payload),
          replace: opts?.replace ?? false,
        },
      );
      return { snapshotCreated: Boolean(res?.snapshotCreated) };
    }
    if (isWebsiteDemoMode()) {
      if (fullWebFallback) {
        const demo = await loadDemoBridge();
        demo.saveDemoWorkspace(fullWebFallback);
      }
      return { snapshotCreated: false };
    }
    if (fullWebFallback) {
      localStorage.setItem(WEB_DATA_KEY, JSON.stringify(fullWebFallback));
    }
    return { snapshotCreated: false };
  },

  /** 快捷记录浮窗原子追加单条待办或灵感至后端分片（持统一写锁，防止多窗覆写） */
  async appendQuickCaptureItem(shard: 'tasks' | 'notes', item: unknown): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('append_quick_capture_item_cmd', {
        shard,
        itemJson: JSON.stringify(item),
      });
    }
  },

  async exportMarkdownReport(weekKey: string, content: string): Promise<string> {
    if (isTauriRuntime()) {
      return invoke<string>('export_markdown_report_cmd', { weekKey, content });
    }
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${weekKey}.md`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 500);
    return `${weekKey}.md`;
  },

  async listSnapshots(): Promise<SnapshotInfo[]> {
    if (isTauriRuntime()) {
      return invoke<SnapshotInfo[]>('list_snapshots_cmd');
    }
    return [];
  },

  async restoreSnapshot(dateKey: string): Promise<WorkspaceLoadResult> {
    if (isTauriRuntime()) {
      const raw = await invoke<RawWorkspaceBundle>('restore_snapshot_cmd', { dateKey });
      return hydrateBundle(raw);
    }
    return this.loadWorkspace();
  },

  async updateTrayBadge(openToday: number, overdue: number, lang: Lang): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('update_tray_badge_cmd', { openToday, overdue, lang });
    }
  },

  async onExternalChange(cb: () => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen('workspace://external-change', () => cb());
    }
    return () => {};
  },

  async onDocsExternalChange(cb: () => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen('workspace://docs-external-change', () => cb());
    }
    return () => {};
  },

  /** 监听知识库重命名/移动后由后端自动重写相对链接的文档路径列表，供前端热刷新打开中的文档 */
  async onDocsLinksRewritten(cb: (rewrittenPaths: string[]) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<string[]>('docs:links-rewritten', (event) => {
        if (Array.isArray(event.payload)) {
          cb(event.payload);
        }
      });
    }
    return () => {};
  },

  /** 监听外部挂载根的文件系统热变更事件（携带 `rootId`，仅限桌面端） */
  async onExternalRootChange(cb: (rootId: string) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<string>('docs://external-root-change', (event) => {
        if (typeof event.payload === 'string' && event.payload) {
          cb(event.payload);
        }
      });
    }
    return () => {};
  },

  /** 监听外部挂载文件夹因体积过大触发目录树条目上限截断的通知 */
  async onExternalRootTruncated(cb: (rootId: string) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<string>('docs://external-root-truncated', (event) => {
        if (typeof event.payload === 'string' && event.payload) {
          cb(event.payload);
        }
      });
    }
    return () => {};
  },

  /** 监听运行期系统级打开事件（macOS 打开方式/程序坞拖入、Windows 单实例参数转发） */
  async onAppOpenPaths(cb: (results: SystemOpenPathResult[]) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<SystemOpenPathResult[]>('app://open-paths', (event) => {
        if (Array.isArray(event.payload) && event.payload.length > 0) {
          cb(event.payload);
        }
      });
    }
    return () => {};
  },

  /** 列出全部已挂载外部根及其当前可用状态 */
  async listDocRoots(): Promise<DocRootInfo[]> {
    if (isTauriRuntime()) {
      return invoke<DocRootInfo[]>('list_doc_roots_cmd');
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.demoListDocRoots(DEFAULT_WEB_CONFIG);
    }
    return [];
  },

  /** 打开原生选择框挂载外部文件夹 / 单个 Markdown 文件，或重新定位不可用根 */
  async pickDocRoot(
    kind: 'folder' | 'file',
    relocateId?: string,
  ): Promise<PickDocRootResult | null> {
    if (!isTauriRuntime()) return null;
    return invoke<PickDocRootResult | null>('pick_doc_root_cmd', {
      kind,
      relocateId,
    });
  },

  /** 从侧栏卸载外部根（不删除用户磁盘文件，同步清理监听、搜索索引与本机历史桶） */
  async unmountDocRoot(id: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('unmount_doc_root_cmd', { id });
  },

  /** 将已挂载的单文件根升级挂载为其所在父文件夹 */
  async mountDocRootParent(id: string): Promise<PickDocRootResult> {
    if (!isTauriRuntime()) {
      throw new Error('仅桌面端支持挂载本地文件夹');
    }
    return invoke<PickDocRootResult>('mount_doc_root_parent_cmd', { id });
  },

  /** 前端就绪后领取冷启动阶段系统传入的待打开路径结果 */
  async takePendingOpenPaths(): Promise<SystemOpenPathResult[]> {
    if (!isTauriRuntime()) return [];
    return invoke<SystemOpenPathResult[]>('take_pending_open_paths_cmd');
  },

  /** 将原生拖入外部工作区或主画布的本地路径直接原地挂载打开（绝不复制到工作区目录） */
  async openDocPaths(paths: string[]): Promise<SystemOpenPathResult[]> {
    if (!isTauriRuntime() || paths.length === 0) return [];
    return invoke<SystemOpenPathResult[]>('open_doc_paths_cmd', { paths });
  },

  // ================= KNOWLEDGE BASE / MARKDOWN DOCS =================
  /** 列出工作区或指定外部根的目录树（外部根结果自动附加 `.ext/<rootId>/` 虚拟前缀） */
  async listDocsTree(rootId?: string | null): Promise<DocEntry[]> {
    if (isTauriRuntime()) {
      const entries = await invoke<DocEntry[]>(
        'list_docs_tree_cmd',
        rootId ? { rootId } : {},
      );
      if (!rootId) return entries;
      return entries.map((e) => ({
        ...e,
        relPath: toVirtualDocPath(rootId, e.relPath),
      }));
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.demoDocsList(DEFAULT_WEB_CONFIG, rootId);
    }
    if (rootId) return [];
    return browserDocsList();
  },

  async readDocFile(virtualPath: string): Promise<DocFileContent> {
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(virtualPath);
      const res = await invoke<DocFileContent>('read_doc_file_cmd', {
        relPath: parsed.relPath,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
      return {
        ...res,
        relPath: toVirtualDocPath(parsed.rootId, res.relPath),
      };
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.demoDocsRead(virtualPath, DEFAULT_WEB_CONFIG);
    }
    return browserDocsRead(virtualPath);
  },

  /** 按需读取知识库内 PDF 文件二进制字节流（仅桌面端可用，支持工作区与外部根） */
  async readDocPdfBytes(virtualPath: string): Promise<Uint8Array> {
    if (!isTauriRuntime()) {
      throw new Error('PDF 预览仅支持桌面端本地知识库');
    }
    const parsed = parseVirtualDocPath(virtualPath);
    const buf = await invoke<ArrayBuffer>('read_doc_pdf_bytes_cmd', {
      relPath: parsed.relPath,
      ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
    });
    return new Uint8Array(buf);
  },

  /** 写入单篇知识库文档（可选 `forceSnapshot` 强制保留受保护历史快照，跳过 30 秒微小改动合并） */
  async writeDocFile(
    virtualPath: string,
    content: string,
    options?: { forceSnapshot?: boolean },
  ): Promise<DocFileContent> {
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(virtualPath);
      const saved = await invoke<DocFileContent>('write_doc_file_cmd', {
        relPath: parsed.relPath,
        content,
        forceSnapshot: options?.forceSnapshot,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
      return {
        ...saved,
        relPath: toVirtualDocPath(parsed.rootId, saved.relPath),
      };
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.demoDocsWrite(virtualPath, content, DEFAULT_WEB_CONFIG);
    }
    return browserDocsWrite(virtualPath, content);
  },

  async createDocFolder(virtualPath: string): Promise<DocEntry> {
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(virtualPath);
      const entry = await invoke<DocEntry>('create_doc_folder_cmd', {
        relPath: parsed.relPath,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
      return {
        ...entry,
        relPath: toVirtualDocPath(parsed.rootId, entry.relPath),
      };
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.demoDocsCreateFolder(virtualPath, DEFAULT_WEB_CONFIG);
    }
    return browserDocsCreateFolder(virtualPath);
  },

  async renameDocEntry(
    oldVirtualPath: string,
    newVirtualPath: string,
    options?: { moveAssets?: boolean },
  ): Promise<string> {
    if (isTauriRuntime()) {
      const oldParsed = parseVirtualDocPath(oldVirtualPath);
      const newParsed = parseVirtualDocPath(newVirtualPath);
      if (oldParsed.rootId !== newParsed.rootId) {
        throw new Error('不同文件夹之间暂不支持移动');
      }
      const renamed = await invoke<string>('rename_doc_entry_cmd', {
        oldRelPath: oldParsed.relPath,
        newRelPath: newParsed.relPath,
        ...(oldParsed.rootId ? { rootId: oldParsed.rootId } : {}),
        ...(options?.moveAssets !== undefined ? { moveAssets: options.moveAssets } : {}),
      });
      return toVirtualDocPath(oldParsed.rootId, renamed);
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.demoDocsRename(oldVirtualPath, newVirtualPath, DEFAULT_WEB_CONFIG);
    }
    return browserDocsRename(oldVirtualPath, newVirtualPath);
  },

  async deleteDocEntry(virtualPath: string): Promise<void> {
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(virtualPath);
      await invoke('delete_doc_entry_cmd', {
        relPath: parsed.relPath,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
      return;
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      demo.demoDocsDelete(virtualPath, DEFAULT_WEB_CONFIG);
      return;
    }
    browserDocsDelete(virtualPath);
  },

  async importMdFiles(targetDirVirtualPath: string): Promise<DocEntry[]> {
    if (isReservedExternalPrefixOnly(targetDirVirtualPath)) {
      throw new Error('目标目录路径无效，已阻止误导入锚点工作区');
    }
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(targetDirVirtualPath);
      const entries = await invoke<DocEntry[]>('import_md_files_cmd', {
        targetDirRelPath: parsed.relPath,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
      if (!parsed.rootId) return entries;
      return entries.map((e) => ({
        ...e,
        relPath: toVirtualDocPath(parsed.rootId, e.relPath),
      }));
    }
    return [];
  },

  async importMdFolder(targetDirVirtualPath: string): Promise<{
    rootFolderRelPath: string;
    importedDocs: DocEntry[];
    skippedCount: number;
  } | null> {
    if (isReservedExternalPrefixOnly(targetDirVirtualPath)) {
      throw new Error('目标目录路径无效，已阻止误导入锚点工作区');
    }
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(targetDirVirtualPath);
      const res = await invoke<{
        rootFolderRelPath: string;
        importedDocs: DocEntry[];
        skippedCount: number;
      } | null>('import_md_folder_cmd', {
        targetDirRelPath: parsed.relPath,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
      if (!res || !parsed.rootId) return res;
      return {
        ...res,
        rootFolderRelPath: res.rootFolderRelPath
          ? toVirtualDocPath(parsed.rootId, res.rootFolderRelPath)
          : '',
        importedDocs: res.importedDocs.map((e) => ({
          ...e,
          relPath: toVirtualDocPath(parsed.rootId, e.relPath),
        })),
      };
    }
    return null;
  },

  async importDocPaths(
    paths: string[],
    targetDirVirtualPath: string,
  ): Promise<{
    importedDocs: DocEntry[];
    importedFolders: string[];
    skippedCount: number;
  }> {
    if (isReservedExternalPrefixOnly(targetDirVirtualPath)) {
      throw new Error('目标目录路径无效，已阻止误导入锚点工作区');
    }
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(targetDirVirtualPath);
      const res = await invoke<{
        importedDocs: DocEntry[];
        importedFolders: string[];
        skippedCount: number;
      }>('import_doc_paths_cmd', {
        paths,
        targetDirRelPath: parsed.relPath,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
      if (!parsed.rootId) return res;
      return {
        ...res,
        importedDocs: res.importedDocs.map((e) => ({
          ...e,
          relPath: toVirtualDocPath(parsed.rootId, e.relPath),
        })),
        importedFolders: res.importedFolders.map((f) => toVirtualDocPath(parsed.rootId, f)),
      };
    }
    return { importedDocs: [], importedFolders: [], skippedCount: paths.length };
  },

  /** 通过系统原生对话框导出全量 JSON 备份；用户取消返回 null，浏览器环境回退下载 */
  async exportJsonBackup(defaultName: string, content: string): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string | null>('export_json_backup_cmd', { defaultName, content });
    }
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultName;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 500);
    return defaultName;
  },

  /** 在重启更新或权限重置前触发跨窗口（含全部桌面便签）落盘，不退出应用 */
  async flushAllWindows(includeMain = false): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('flush_all_windows_cmd', { includeMain });
    }
  },

  async exportDocFile(virtualPath: string): Promise<string | null> {
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(virtualPath);
      return invoke<string | null>('export_doc_file_cmd', {
        relPath: parsed.relPath,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
    }
    const file = browserDocsRead(virtualPath);
    const blob = new Blob([file.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = getBaseName(virtualPath) || 'document.md';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 500);
    return a.download;
  },

  async exportDocPdf(defaultName: string, html: string): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string | null>('export_doc_pdf_cmd', { defaultName, html });
    }
    return null;
  },

  /** 导出独立自包含 HTML 单文件（支持桌面原生保存框与浏览器下载） */
  async exportDocHtml(defaultName: string, html: string): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string | null>('export_doc_html_cmd', { defaultName, html });
    }
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultName.toLowerCase().endsWith('.html') ? defaultName : `${defaultName}.html`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 500);
    return a.download;
  },

  /** 通过原生二进制 IPC 通道导出文档高清长图 PNG */
  async exportDocPng(defaultName: string, bytes: Uint8Array): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string | null>('export_doc_png_cmd', bytes, {
        headers: {
          'x-file-name': encodeURIComponent(defaultName),
        },
      });
    }
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const blob = new Blob([copy.buffer], { type: 'image/png' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultName.toLowerCase().endsWith('.png') ? defaultName : `${defaultName}.png`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(url);
      a.remove();
    }, 500);
    return a.download;
  },

  /** 列出单篇知识库文档的本机轻量历史快照列表 */
  async listDocHistory(
    virtualPath: string,
  ): Promise<Array<{ id: string; savedAt: number; byteLen: number; preview: string }>> {
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(virtualPath);
      return invoke<Array<{ id: string; savedAt: number; byteLen: number; preview: string }>>(
        'list_doc_history_cmd',
        {
          relPath: parsed.relPath,
          ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
        },
      );
    }
    return [];
  },

  /** 读取单篇知识库文档指定历史快照正文 */
  async readDocHistory(virtualPath: string, snapshotId: string): Promise<string> {
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(virtualPath);
      return invoke<string>('read_doc_history_cmd', {
        relPath: parsed.relPath,
        snapshotId,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
    }
    return '';
  },

  /** 将文档中的外部 HTTP(S) 图片下载并转存至本地（工作区入 `attachments/`，外部根入 `<文档名>.assets/`） */
  async localizeExternalImage(
    url: string,
    targetDocVirtualPath?: string,
  ): Promise<StoredAttachmentMeta> {
    if (!isTauriRuntime()) {
      throw new Error('仅桌面客户端支持将外链图片转存至本地');
    }
    const parsed = parseVirtualDocPath(targetDocVirtualPath);
    if (parsed.rootId) {
      return invoke<StoredAttachmentMeta>('localize_external_image_cmd', {
        url,
        rootId: parsed.rootId,
        docRelPath: parsed.relPath,
      });
    }
    return invoke<StoredAttachmentMeta>('localize_external_image_cmd', { url });
  },

  /** 读取外部根文档引用的本地图片二进制字节流与 MIME 类型 */
  async readDocAssetBytes(
    docVirtualPath: string,
    src: string,
  ): Promise<{ bytes: Uint8Array; mime: string }> {
    if (!isTauriRuntime()) {
      throw new Error('仅桌面端支持读取本地图片资源');
    }
    const parsed = parseVirtualDocPath(docVirtualPath);
    if (!parsed.rootId) {
      throw new Error('工作区图片请通过 readAttachmentDataUrl 读取');
    }
    const buf = await invoke<ArrayBuffer>('read_doc_asset_cmd', {
      rootId: parsed.rootId,
      docRelPath: parsed.relPath,
      src,
    });
    return decodeDocAssetFrame(buf);
  },

  /** 读取外部根文档引用的本地图片并转换为 Data URL 供预览与离线导出使用 */
  async readDocAssetDataUrl(docVirtualPath: string, src: string): Promise<string> {
    const { bytes, mime } = await this.readDocAssetBytes(docVirtualPath, src);
    return encodeBytesToDataUrl(bytes, mime);
  },

  /** 通过原生二进制通道将图片字节写入外部根文档的 `<文档名>.assets/` 目录 */
  async saveDocAssetBytes(
    docVirtualPath: string,
    fileName: string,
    bytes: Uint8Array,
  ): Promise<string> {
    if (!isTauriRuntime()) {
      throw new Error('仅桌面端支持保存外部文档图片');
    }
    const parsed = parseVirtualDocPath(docVirtualPath);
    if (!parsed.rootId) {
      throw new Error('工作区图片请通过 saveAttachmentBytes 保存');
    }
    return invoke<string>('save_doc_asset_bytes_cmd', bytes, {
      headers: {
        'x-root-id': encodeURIComponent(parsed.rootId),
        'x-doc-rel-path': encodeURIComponent(parsed.relPath),
        'x-file-name': encodeURIComponent(fileName),
      },
    });
  },

  /** 将本地路径图片复制到外部根文档的 `<文档名>.assets/` 目录并返回相对路径 */
  async importDocAssetPath(docVirtualPath: string, srcPath: string): Promise<string> {
    if (!isTauriRuntime()) {
      throw new Error('仅桌面端支持导入外部文档图片');
    }
    const parsed = parseVirtualDocPath(docVirtualPath);
    if (!parsed.rootId) {
      throw new Error('工作区图片请通过 importAttachmentFile 导入');
    }
    return invoke<string>('import_doc_asset_path_cmd', {
      rootId: parsed.rootId,
      docRelPath: parsed.relPath,
      srcPath,
    });
  },

  /** 统一保存文档粘贴/拖入的图片字节流（工作区入 `attachments/`，外部根按 Typora 规则入 `<文档名>.assets/`） */
  async saveDocImageBytes(
    docVirtualPath: string,
    fileName: string,
    mimeType: string,
    bytes: Uint8Array,
    previewDataUrl?: string,
  ): Promise<SavedDocImageResult> {
    const parsed = parseVirtualDocPath(docVirtualPath);
    if (parsed.rootId) {
      const relMdPath = await this.saveDocAssetBytes(docVirtualPath, fileName, bytes);
      const savedName = relMdPath.split('/').pop() ?? fileName;
      const dataUrl = previewDataUrl || encodeBytesToDataUrl(bytes, mimeType || 'image/png');
      return {
        relMdPath,
        alt: deriveImageAltFromFileName(savedName) || 'image',
        dataUrl,
        isExternal: true,
      };
    }
    const meta = await this.saveAttachmentBytes(
      fileName || `image-${Date.now()}.png`,
      mimeType || 'image/png',
      bytes,
    );
    const relMdPath = computeAttachmentRelPath(parsed.relPath, meta.relPath);
    return {
      relMdPath,
      alt: fileName || 'image',
      dataUrl: previewDataUrl || encodeBytesToDataUrl(bytes, mimeType || 'image/png'),
      isExternal: false,
    };
  },

  /** 统一导入本地图片路径至当前文档所属资源目录（工作区入 `attachments/`，外部根入 `<文档名>.assets/`） */
  async importDocImagePath(
    docVirtualPath: string,
    localPath: string,
  ): Promise<SavedDocImageResult> {
    const parsed = parseVirtualDocPath(docVirtualPath);
    if (parsed.rootId) {
      const relMdPath = await this.importDocAssetPath(docVirtualPath, localPath);
      const savedName = relMdPath.split('/').pop() ?? '';
      let dataUrl = '';
      try {
        dataUrl = await this.readDocAssetDataUrl(docVirtualPath, relMdPath);
      } catch {
        dataUrl = '';
      }
      return {
        relMdPath,
        alt: deriveImageAltFromFileName(savedName) || 'image',
        dataUrl,
        isExternal: true,
      };
    }
    const meta = await this.importAttachmentFile(localPath);
    const dataUrl = await this.readAttachmentDataUrl(meta.relPath);
    const relMdPath = computeAttachmentRelPath(parsed.relPath, meta.relPath);
    return {
      relMdPath,
      alt: meta.name || 'image',
      dataUrl,
      isExternal: false,
    };
  },

  /** 调用系统原生离线 OCR 引擎提取任意图片二进制中的文字 */
  async ocrImageBytes(bytes: Uint8Array): Promise<string> {
    if (!isTauriRuntime()) {
      throw new Error('仅桌面客户端支持离线图片文字提取');
    }
    return invoke<string>('ocr_image_bytes_cmd', bytes);
  },

  /** 在 Rust 后端经安全 SSRF 防护下载外链图片并直接离线提字（彻底避免前端 CORS 拦截） */
  async ocrExternalImageUrl(url: string): Promise<string> {
    if (!isTauriRuntime()) {
      throw new Error('仅桌面客户端支持网络图片离线文字提取');
    }
    return invoke<string>('ocr_external_image_url_cmd', { url });
  },

  async revealDocEntry(virtualPath: string): Promise<void> {
    if (isTauriRuntime()) {
      const parsed = parseVirtualDocPath(virtualPath);
      await invoke('reveal_doc_entry_cmd', {
        relPath: parsed.relPath,
        ...(parsed.rootId ? { rootId: parsed.rootId } : {}),
      });
    }
  },

  /** 检索工作区或指定外部根的增量内存全文索引 */
  async searchDocs(query: string, rootId?: string | null): Promise<DocSearchHit[]> {
    if (!query.trim()) return [];
    if (isTauriRuntime()) {
      const hits = await invoke<DocSearchHit[]>('search_docs_cmd', {
        query,
        ...(rootId ? { rootId } : {}),
      });
      if (!rootId) return hits;
      return hits.map((h) => ({
        ...h,
        relPath: toVirtualDocPath(rootId, h.relPath),
      }));
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.demoDocsSearch(query, DEFAULT_WEB_CONFIG, rootId);
    }
    if (rootId) return [];
    return browserDocsSearch(query);
  },

  /** 获取同一世界多星系文档引用图谱快照（自有工作区 + 全部在线外部根） */
  async getKnowledgeGraph(): Promise<KnowledgeGraphPayload> {
    if (isTauriRuntime()) {
      return invoke<KnowledgeGraphPayload>('get_knowledge_graph_cmd');
    }
    return buildBrowserKnowledgeGraph();
  },

  // ================= QUICK CAPTURE FLOATING WINDOW & GLOBAL SHORTCUT =================
  async toggleQuickCapture(): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('toggle_quick_capture_cmd');
    }
  },

  async hideQuickCapture(): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('hide_quick_capture_cmd');
    }
  },

  async updateQuickCaptureShortcut(shortcut: string, enabled: boolean): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return invoke<AppConfig>('update_quick_capture_shortcut_cmd', { shortcut, enabled });
    }
    const current = await this.getAppConfig();
    const next: AppConfig = {
      ...current,
      quickCaptureShortcut: shortcut,
      quickCaptureEnabled: enabled,
    };
    return this.saveAppConfig(next);
  },

  async updateStickyShortcut(shortcut: string, enabled: boolean): Promise<AppConfig> {
    if (isTauriRuntime()) {
      return invoke<AppConfig>('update_sticky_shortcut_cmd', { shortcut, enabled });
    }
    const current = await this.getAppConfig();
    const next: AppConfig = {
      ...current,
      stickyShortcut: shortcut,
      stickyShortcutEnabled: enabled,
    };
    return this.saveAppConfig(next);
  },

  async notifyQuickCaptureSaved(kind: 'note' | 'task'): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('notify_quick_capture_saved_cmd', { kind });
    }
  },

  async onQuickCaptureSaved(cb: (kind: string) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<string>('workspace://quick-capture-saved', (e) => cb(e.payload));
    }
    return () => {};
  },

  async onQuickCaptureShown(cb: () => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen('quick-capture://shown', () => cb());
    }
    return () => {};
  },

  /** 监听退出前强制刷盘广播（主窗口与桌面便签共用） */
  async onFlushBeforeExit(cb: (requestId: string) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<string>('workspace://flush-before-exit', (e) => cb(e.payload));
    }
    return () => {};
  },

  /** 向后端确认指定窗口已完成退出前刷盘 */
  async confirmFlushBeforeExit(requestId: string, windowLabel: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('confirm_flush_before_exit_cmd', { requestId, windowLabel });
    }
  },

  // ================= DESKTOP STICKY NOTES =================
  async openNewDraftSticky(color?: string, offsetFromId?: string): Promise<string | null> {
    if (isTauriRuntime()) {
      return invoke<string>('open_new_draft_sticky_cmd', {
        color: color ?? 'yellow',
        offsetFromId: offsetFromId ?? null,
      });
    }
    return null;
  },

  async upsertSticky(sticky: StickyNote, fullWebFallback?: WorkspaceData): Promise<StickyNote> {
    if (isTauriRuntime()) {
      return invoke<StickyNote>('upsert_sticky_cmd', {
        stickyJson: JSON.stringify(sticky),
      });
    }
    if (fullWebFallback) {
      localStorage.setItem(WEB_DATA_KEY, JSON.stringify(fullWebFallback));
    }
    return sticky;
  },

  async openStickyWindow(stickyId: string, offsetFromId?: string): Promise<StickyBounds | null> {
    if (isTauriRuntime()) {
      return invoke<StickyBounds>('open_sticky_window_cmd', {
        stickyId,
        offsetFromId: offsetFromId ?? null,
      });
    }
    return null;
  },

  async closeStickyWindow(stickyId: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('close_sticky_window_cmd', { stickyId });
    }
  },

  async closeAllStickyWindows(): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('close_all_sticky_windows_cmd');
    }
  },

  async setStickyPinned(stickyId: string, pinned: boolean): Promise<StickyNote | null> {
    if (isTauriRuntime()) {
      return invoke<StickyNote | null>('set_sticky_pinned_cmd', { stickyId, pinned });
    }
    return null;
  },

  async setStickyOpacity(stickyId: string, opacity: number): Promise<number> {
    if (isTauriRuntime()) {
      return invoke<number>('set_sticky_opacity_cmd', { stickyId, opacity });
    }
    return opacity;
  },

  async getStickyBounds(stickyId: string): Promise<StickyBounds | null> {
    if (isTauriRuntime()) {
      return invoke<StickyBounds>('get_sticky_bounds_cmd', { stickyId });
    }
    return null;
  },

  async listOpenStickyIds(): Promise<string[]> {
    if (isTauriRuntime()) {
      return invoke<string[]>('list_open_sticky_ids_cmd');
    }
    return [];
  },

  async openStickiesInMain(): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('open_stickies_in_main_cmd');
    }
  },

  async onStickiesChanged(cb: (sticky: StickyNote) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<StickyNote>('workspace://stickies-changed', (e) => {
        if (e.payload && typeof e.payload === 'object' && e.payload.id) {
          cb(e.payload);
        }
      });
    }
    return () => {};
  },

  async onStickyRemoved(cb: (stickyId: string) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<string>('workspace://sticky-removed', (e) => {
        if (typeof e.payload === 'string' && e.payload) {
          cb(e.payload);
        }
      });
    }
    return () => {};
  },

  async onStickyWindowsChanged(cb: (openIds: string[]) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<string[]>('workspace://sticky-windows-changed', (e) => {
        if (Array.isArray(e.payload)) {
          cb(e.payload);
        }
      });
    }
    return () => {};
  },

  async onNavigateView(cb: (view: ViewKey) => void): Promise<UnlistenFn> {
    if (isTauriRuntime()) {
      return listen<ViewKey>('workspace://navigate-view', (e) => {
        if (typeof e.payload === 'string') {
          cb(e.payload);
        }
      });
    }
    return () => {};
  },

  // ================= ATTACHMENTS =================
  async pickAttachmentFiles(imagesOnly: boolean): Promise<string[]> {
    if (isTauriRuntime()) {
      return invoke<string[]>('pick_attachment_files_cmd', { imagesOnly });
    }
    return [];
  },

  async importAttachmentFile(sourcePath: string): Promise<StoredAttachmentMeta> {
    return invoke<StoredAttachmentMeta>('import_attachment_file_cmd', { sourcePath });
  },

  async tryImportLocalPath(rawPath: string): Promise<StoredAttachmentMeta | null> {
    if (!isTauriRuntime()) return null;
    return invoke<StoredAttachmentMeta | null>('try_import_local_path_cmd', { rawPath });
  },

  /** 以原生二进制 IPC 保存附件原始字节（跳过 JSON 数字数组膨胀） */
  async saveAttachmentBytes(
    fileName: string,
    mimeType: string,
    bytes: Uint8Array,
  ): Promise<StoredAttachmentMeta> {
    if (isTauriRuntime()) {
      return invoke<StoredAttachmentMeta>('save_attachment_bytes_cmd', bytes, {
        headers: {
          'x-file-name': encodeURIComponent(fileName),
          'x-mime-type': encodeURIComponent(mimeType),
        },
      });
    }
    return {
      id: `att-${Date.now().toString(36)}`,
      name: fileName,
      relPath: '',
      mimeType,
      size: bytes.length,
    };
  },

  async readAttachmentDataUrl(relPath: string): Promise<string> {
    if (isTauriRuntime() && relPath) {
      return invoke<string>('read_attachment_data_url_cmd', { relPath });
    }
    return '';
  },

  async openAttachment(att: Attachment): Promise<void> {
    if (att.kind === 'link' && att.url) {
      if (isTauriRuntime()) {
        await invoke('open_external_url_cmd', { url: att.url });
      } else {
        window.open(att.url, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    if (isTauriRuntime() && att.relPath) {
      await invoke('open_attachment_cmd', { relPath: att.relPath });
    } else if (att.dataUrl) {
      window.open(att.dataUrl, '_blank', 'noopener,noreferrer');
    }
  },

  async revealAttachment(relPath: string): Promise<void> {
    if (isTauriRuntime() && relPath) {
      await invoke('reveal_attachment_cmd', { relPath });
    }
  },

  async deleteAttachmentFile(relPath: string): Promise<void> {
    if (isTauriRuntime() && relPath) {
      await invoke('delete_attachment_file_cmd', { relPath });
    }
  },

  async cleanupOrphanAttachments(): Promise<OrphanCleanupResult> {
    if (isTauriRuntime()) {
      return invoke<OrphanCleanupResult>('cleanup_orphan_attachments_cmd');
    }
    return { removedCount: 0, freedBytes: 0 };
  },

  async openExternalUrl(url: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke('open_external_url_cmd', { url });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  },

  // ================= GIT SYNC =================
  /** 读取当前工作区 Git 状态（可选是否附带最近提交日志） */
  async gitStatus(includeCommits = true): Promise<GitStatus> {
    if (isTauriRuntime()) {
      return invoke<GitStatus>('git_status_cmd', { includeCommits });
    }
    return {
      gitAvailable: false,
      gitVersion: '',
      isRepo: false,
      remoteUrl: '',
      branch: 'main',
      isDetached: false,
      dirtyCount: 0,
      ahead: 0,
      behind: 0,
      recentCommits: [],
    };
  },

  async gitTestConnection(remoteUrl: string, auth: GitAuth): Promise<GitConnectionResult> {
    if (isTauriRuntime()) {
      return invoke<GitConnectionResult>('git_test_connection_cmd', { remoteUrl, auth });
    }
    return { ok: false, defaultBranch: 'main', message: 'Git sync requires the desktop app.' };
  },

  async gitInitBind(remoteUrl: string, branch: string): Promise<GitStatus> {
    return invoke<GitStatus>('git_init_bind_cmd', { remoteUrl, branch });
  },

  async gitCloneIntoDir(
    remoteUrl: string,
    targetDir: string,
    branch: string,
    auth: GitAuth,
  ): Promise<WorkspaceLoadResult> {
    const raw = await invoke<RawWorkspaceBundle>('git_clone_into_dir_cmd', {
      remoteUrl,
      targetDir,
      branch,
      auth,
    });
    return hydrateBundle(raw);
  },

  async gitPullPrepare(): Promise<GitPullResult> {
    const raw = await invoke<{
      outcome: GitPullResult['outcome'];
      hadConflict: boolean;
      localBundle: RawWorkspaceBundle | null;
      remoteBundle: RawWorkspaceBundle | null;
      conflictDocCopies?: string[];
    }>('git_pull_prepare_cmd');
    return {
      outcome: raw.outcome,
      hadConflict: raw.hadConflict,
      localBundle: raw.localBundle ? hydrateBundle(raw.localBundle) : null,
      remoteBundle: raw.remoteBundle ? hydrateBundle(raw.remoteBundle) : null,
      conflictDocCopies: Array.isArray(raw.conflictDocCopies) ? raw.conflictDocCopies : [],
    };
  },

  async gitCommitAndPush(message?: string): Promise<GitPushResult> {
    return invoke<GitPushResult>('git_commit_and_push_cmd', { message: message ?? null });
  },

  // ================= AUTOSTART & UPDATES =================
  async getAutostartEnabled(): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    try {
      return await autostartIsEnabledRaw();
    } catch {
      return false;
    }
  },

  async setAutostartEnabled(enabled: boolean): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    if (enabled) {
      await autostartEnable();
    } else {
      await autostartDisable();
    }
    return autostartIsEnabledRaw();
  },

  async checkLatestRelease(repoSlug = '779235394/anchor'): Promise<LatestReleaseInfo> {
    const resp = await fetch(`https://api.github.com/repos/${repoSlug}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!resp.ok) {
      throw new Error(`GitHub API ${resp.status}`);
    }
    const json = (await resp.json()) as {
      tag_name?: string;
      name?: string;
      body?: string;
      html_url?: string;
      published_at?: string;
    };
    return {
      tagName: json.tag_name || '',
      name: json.name || json.tag_name || '',
      body: json.body || '',
      htmlUrl: json.html_url || `https://github.com/${repoSlug}/releases`,
      publishedAt: json.published_at || '',
    };
  },

  // ================= MOBILE COMPANION SERVER =================
  async getMobileServerStatus(): Promise<MobileServerStatus> {
    if (isTauriRuntime()) {
      return invoke<MobileServerStatus>('get_mobile_server_status_cmd');
    }
    if (isWebsiteDemoMode()) {
      const demo = await loadDemoBridge();
      return demo.getDemoMobileServerStatus();
    }
    return {
      running: false,
      port: 21890,
      baseUrl: null,
      pairUrl: null,
      pairExpiresAt: null,
      pairConsumed: false,
      tunnel: { state: 'idle', publicUrl: null, error: null, binaryPath: null },
      sessions: [],
      autoStopMinutes: 120,
      lastActivityAt: null,
    };
  },

  async startMobileServer(autoStopMinutes?: number): Promise<MobileServerStatus> {
    if (!isTauriRuntime()) {
      throw new Error('Mobile access server requires the Anchor desktop app.');
    }
    return invoke<MobileServerStatus>('start_mobile_server_cmd', {
      autoStopMinutes: autoStopMinutes ?? null,
    });
  },

  async stopMobileServer(): Promise<MobileServerStatus> {
    if (!isTauriRuntime()) {
      return this.getMobileServerStatus();
    }
    return invoke<MobileServerStatus>('stop_mobile_server_cmd');
  },

  async retryMobileTunnel(): Promise<MobileServerStatus> {
    if (!isTauriRuntime()) {
      return this.getMobileServerStatus();
    }
    return invoke<MobileServerStatus>('retry_mobile_tunnel_cmd');
  },

  async updateMobileAutoStop(autoStopMinutes: number): Promise<MobileServerStatus> {
    if (!isTauriRuntime()) {
      return this.getMobileServerStatus();
    }
    return invoke<MobileServerStatus>('update_mobile_auto_stop_cmd', {
      autoStopMinutes,
    });
  },

  async refreshMobilePairing(): Promise<MobileServerStatus> {
    if (!isTauriRuntime()) {
      return this.getMobileServerStatus();
    }
    return invoke<MobileServerStatus>('refresh_mobile_pairing_cmd');
  },

  async revokeMobileSession(sessionId?: string, revokeAll = false): Promise<MobileServerStatus> {
    if (!isTauriRuntime()) {
      return this.getMobileServerStatus();
    }
    return invoke<MobileServerStatus>('revoke_mobile_session_cmd', {
      sessionId: sessionId ?? null,
      revokeAll,
    });
  },

  async onMobileStatusChanged(cb: (status: MobileServerStatus) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<MobileServerStatus>('mobile://status-changed', (ev) => cb(ev.payload));
  },

  async onMobileShardUpdated(cb: (evt: MobileShardUpdateEvent) => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen<MobileShardUpdateEvent>('workspace://mobile-shard-updated', (ev) =>
      cb(ev.payload),
    );
  },

  async onOpenMobileModal(cb: () => void): Promise<UnlistenFn> {
    if (!isTauriRuntime()) return () => {};
    return listen('workspace://open-mobile-modal', () => cb());
  },
};

const BROWSER_DOCS_KEY = 'anchor_browser_docs_v1';

interface BrowserDocsStore {
  folders: Record<string, number>;
  files: Record<string, { content: string; updatedAt: number }>;
}

function loadBrowserDocs(): BrowserDocsStore {
  try {
    const raw = localStorage.getItem(BROWSER_DOCS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BrowserDocsStore>;
      return {
        folders: parsed.folders || {},
        files: parsed.files || {},
      };
    }
  } catch {
    // ignore
  }
  return { folders: {}, files: {} };
}

function saveBrowserDocs(store: BrowserDocsStore) {
  try {
    localStorage.setItem(BROWSER_DOCS_KEY, JSON.stringify(store));
  } catch {
    // ignore
  }
}

function browserDocsList(): DocEntry[] {
  const s = loadBrowserDocs();
  const entries: DocEntry[] = [];
  for (const [relPath, updatedAt] of Object.entries(s.folders)) {
    entries.push({
      relPath,
      name: getBaseName(relPath),
      isDir: true,
      updatedAt,
      size: 0,
    });
  }
  for (const [relPath, file] of Object.entries(s.files)) {
    entries.push({
      relPath,
      name: getBaseName(relPath),
      isDir: false,
      updatedAt: file.updatedAt,
      size: file.content.length,
    });
  }
  return entries;
}

function browserDocsRead(relPath: string): DocFileContent {
  const norm = normalizeDocRelPath(relPath);
  const s = loadBrowserDocs();
  const file = s.files[norm];
  if (!file) throw new Error(`Document not found: ${norm}`);
  return { relPath: norm, content: file.content, updatedAt: file.updatedAt };
}

/** 纯浏览器与官网演示沙箱环境下构建知识星球引用图谱快照 */
async function buildBrowserKnowledgeGraph(): Promise<KnowledgeGraphPayload> {
  const roots = isWebsiteDemoMode()
    ? (await loadDemoBridge()).demoListDocRoots(DEFAULT_WEB_CONFIG)
    : [];
  const docLists: Array<{
    galaxyId: string;
    name: string;
    kind: string;
    rootId: string | null;
    entries: DocEntry[];
  }> = [];

  const wsEntries = (await storageApi.listDocsTree()).filter((e) => !e.isDir);
  if (wsEntries.length > 0) {
    docLists.push({
      galaxyId: 'workspace',
      name: 'workspace',
      kind: 'workspace',
      rootId: null,
      entries: wsEntries,
    });
  }

  for (const r of roots) {
    if (!r.available) continue;
    const extEntries = (await storageApi.listDocsTree(r.id)).filter((e) => !e.isDir);
    if (extEntries.length > 0) {
      docLists.push({
        galaxyId: r.id,
        name: r.name,
        kind: r.kind,
        rootId: r.id,
        entries: extEntries,
      });
    }
  }

  const galaxies = docLists.map((g) => ({
    id: g.galaxyId,
    name: g.name,
    kind: g.kind,
    rootId: g.rootId,
    docCount: g.entries.length,
  }));
  const nodes: KnowledgeGraphNode[] = [];
  const edges: KnowledgeGraphEdge[] = [];

  for (const g of docLists) {
    const lowerMap = new Map<string, string>();
    for (const e of g.entries) {
      lowerMap.set(e.relPath.toLowerCase(), e.relPath);
    }
    const edgeWeights = new Map<string, number>();
    const outSets = new Map<string, Set<string>>();
    const inSets = new Map<string, Set<string>>();

    for (const entry of g.entries) {
      if (isPdfDocPath(entry.relPath)) continue;
      let content = '';
      try {
        content = (await storageApi.readDocFile(entry.relPath)).content;
      } catch {
        continue;
      }
      const targets = extractMarkdownDocTargets(entry.relPath, content);
      for (const rawTarget of targets) {
        const canon = lowerMap.get(rawTarget.toLowerCase());
        if (!canon || canon === entry.relPath) continue;
        const edgeKey = `${entry.relPath}\0${canon}`;
        edgeWeights.set(edgeKey, (edgeWeights.get(edgeKey) ?? 0) + 1);
        const outSet = outSets.get(entry.relPath) ?? new Set<string>();
        outSet.add(canon);
        outSets.set(entry.relPath, outSet);
        const inSet = inSets.get(canon) ?? new Set<string>();
        inSet.add(entry.relPath);
        inSets.set(canon, inSet);
      }
    }

    for (const entry of g.entries) {
      const parsed = parseVirtualDocPath(entry.relPath);
      const isPdf = isPdfDocPath(entry.relPath);
      const slashIdx = parsed.relPath.indexOf('/');
      const folder = slashIdx >= 0 ? parsed.relPath.slice(0, slashIdx) : '';
      const baseName = getBaseName(entry.relPath);
      nodes.push({
        path: entry.relPath,
        rootId: g.rootId,
        galaxyId: g.galaxyId,
        relPath: parsed.relPath,
        folder,
        title: isPdf ? baseName : stripMdExtension(baseName),
        isPdf,
        updatedAt: entry.updatedAt,
        size: entry.size,
        inDegree: inSets.get(entry.relPath)?.size ?? 0,
        outDegree: outSets.get(entry.relPath)?.size ?? 0,
      });
    }

    for (const [key, weight] of edgeWeights.entries()) {
      const [source, target] = key.split('\0');
      edges.push({ source, target, weight });
    }
  }

  return { galaxies, nodes, edges };
}

function browserDocsWrite(relPath: string, content: string): DocFileContent {
  const norm = normalizeDocRelPath(relPath);
  const s = loadBrowserDocs();
  const now = Date.now();
  const parts = norm.split('/');
  for (let i = 1; i < parts.length; i += 1) {
    const dir = parts.slice(0, i).join('/');
    if (!s.folders[dir]) s.folders[dir] = now;
  }
  s.files[norm] = { content, updatedAt: now };
  saveBrowserDocs(s);
  return { relPath: norm, content, updatedAt: now };
}

function browserDocsCreateFolder(relPath: string): DocEntry {
  const norm = normalizeDocRelPath(relPath);
  const s = loadBrowserDocs();
  const now = Date.now();
  const parts = norm.split('/');
  for (let i = 1; i <= parts.length; i += 1) {
    const dir = parts.slice(0, i).join('/');
    if (!s.folders[dir]) s.folders[dir] = now;
  }
  saveBrowserDocs(s);
  return { relPath: norm, name: getBaseName(norm), isDir: true, updatedAt: now, size: 0 };
}

function browserDocsRename(oldRelPath: string, newRelPath: string): string {
  const oldNorm = normalizeDocRelPath(oldRelPath);
  const newNorm = normalizeDocRelPath(newRelPath);
  const s = loadBrowserDocs();
  if (s.files[oldNorm]) {
    if (s.files[newNorm] && oldNorm !== newNorm) throw new Error(`Target exists: ${newNorm}`);
    s.files[newNorm] = s.files[oldNorm];
    if (oldNorm !== newNorm) delete s.files[oldNorm];
  } else if (s.folders[oldNorm]) {
    if (newNorm.startsWith(`${oldNorm}/`)) throw new Error('Cannot move folder into itself');
    const prefix = `${oldNorm}/`;
    const nextFolders: Record<string, number> = {};
    for (const [k, v] of Object.entries(s.folders)) {
      if (k === oldNorm) nextFolders[newNorm] = v;
      else if (k.startsWith(prefix)) nextFolders[`${newNorm}/${k.slice(prefix.length)}`] = v;
      else nextFolders[k] = v;
    }
    const nextFiles: Record<string, { content: string; updatedAt: number }> = {};
    for (const [k, v] of Object.entries(s.files)) {
      if (k.startsWith(prefix)) nextFiles[`${newNorm}/${k.slice(prefix.length)}`] = v;
      else nextFiles[k] = v;
    }
    s.folders = nextFolders;
    s.files = nextFiles;
  }
  saveBrowserDocs(s);
  return newNorm;
}

function browserDocsDelete(relPath: string) {
  const norm = normalizeDocRelPath(relPath);
  const s = loadBrowserDocs();
  const prefix = `${norm}/`;
  delete s.files[norm];
  delete s.folders[norm];
  for (const k of Object.keys(s.files)) {
    if (k.startsWith(prefix)) delete s.files[k];
  }
  for (const k of Object.keys(s.folders)) {
    if (k.startsWith(prefix)) delete s.folders[k];
  }
  saveBrowserDocs(s);
}

function browserDocsSearch(query: string): DocSearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const s = loadBrowserDocs();
  const hits: DocSearchHit[] = [];
  for (const [relPath, file] of Object.entries(s.files)) {
    const name = getBaseName(relPath);
    if (
      relPath.toLowerCase().includes(q) ||
      name.toLowerCase().includes(q) ||
      file.content.toLowerCase().includes(q)
    ) {
      const matchedLine =
        file.content
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => l.toLowerCase().includes(q)) ||
        file.content.split(/\r?\n/).find((l) => l.trim()) ||
        '';
      hits.push({
        relPath,
        name,
        snippet: matchedLine.slice(0, 100),
        updatedAt: file.updatedAt,
      });
    }
  }
  return hits.slice(0, 20);
}

// ================= NATIVE FILE DRAG-DROP ZONE REGISTRY =================
export interface NativeDropPoint {
  x: number;
  y: number;
}

export interface NativeDropZone {
  getElement: () => HTMLElement | null;
  priority?: number;
  /** 是否允许作为非命中区兜底目标（默认 true；仅编辑器图片区设为 false，避免拦截拖向其他区域的 .md 文件） */
  allowFallback?: boolean;
  /** 可选路径类型过滤器（返回 false 时在悬停与释放阶段均跳过该区域） */
  acceptPaths?: (paths: string[]) => boolean;
  onHoverChange?: (hovering: boolean, clientPos?: NativeDropPoint) => void;
  onDropPaths: (paths: string[], clientPos?: NativeDropPoint) => void;
}

const nativeDropZones = new Set<NativeDropZone>();
let nativeDropListening = false;

interface NativeHitResult {
  zone: NativeDropZone;
  clientPos: NativeDropPoint;
}

function hitTestZone(x: number, y: number, paths?: string[]): NativeHitResult | null {
  const dpr = window.devicePixelRatio || 1;
  const candidates: Array<{ zone: NativeDropZone; prio: number; area: number; clientPos: NativeDropPoint }> = [];
  for (const zone of nativeDropZones) {
    if (zone.acceptPaths && paths && paths.length > 0 && !zone.acceptPaths(paths)) {
      continue;
    }
    const el = zone.getElement();
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const lx = x / dpr;
    const ly = y / dpr;
    const hitScaled = lx >= rect.left && lx <= rect.right && ly >= rect.top && ly <= rect.bottom;
    const hitRaw = x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    if (hitScaled || hitRaw) {
      candidates.push({
        zone,
        prio: zone.priority ?? 0,
        area: rect.width * rect.height,
        clientPos: hitScaled ? { x: lx, y: ly } : { x, y },
      });
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.prio - a.prio || a.area - b.area);
  return { zone: candidates[0].zone, clientPos: candidates[0].clientPos };
}

function ensureNativeDropListener() {
  if (nativeDropListening || !isTauriRuntime()) return;
  nativeDropListening = true;
  let overRafId: number | null = null;
  let pendingOverPos: { x: number; y: number } | null = null;
  let activeDragPaths: string[] = [];

  /** 取消挂起的拖拽悬停 rAF 命中检测 */
  const cancelPendingOver = () => {
    if (overRafId !== null) {
      cancelAnimationFrame(overRafId);
      overRafId = null;
    }
    pendingOverPos = null;
  };

  void getCurrentWebview()
    .onDragDropEvent((event) => {
      const payload = event.payload;
      if (payload.type === 'enter' || payload.type === 'over') {
        if (payload.type === 'enter' && Array.isArray(payload.paths)) {
          activeDragPaths = payload.paths;
        }
        pendingOverPos = { x: payload.position.x, y: payload.position.y };
        if (overRafId === null) {
          overRafId = requestAnimationFrame(() => {
            overRafId = null;
            const pos = pendingOverPos;
            pendingOverPos = null;
            if (!pos) return;
            const hit = hitTestZone(pos.x, pos.y, activeDragPaths);
            for (const z of nativeDropZones) {
              if (hit && z === hit.zone) {
                z.onHoverChange?.(true, hit.clientPos);
              } else {
                z.onHoverChange?.(false);
              }
            }
          });
        }
      } else if (payload.type === 'leave') {
        cancelPendingOver();
        activeDragPaths = [];
        for (const z of nativeDropZones) {
          z.onHoverChange?.(false);
        }
      } else if (payload.type === 'drop') {
        cancelPendingOver();
        activeDragPaths = [];
        for (const z of nativeDropZones) {
          z.onHoverChange?.(false);
        }
        if (!payload.paths || payload.paths.length === 0) return;
        const hit = hitTestZone(payload.position.x, payload.position.y, payload.paths);
        if (hit) {
          hit.zone.onDropPaths(payload.paths, hit.clientPos);
          return;
        }
        const eligibleFallbacks = [...nativeDropZones]
          .filter(
            (z) =>
              z.allowFallback !== false &&
              (!z.acceptPaths || z.acceptPaths(payload.paths)),
          )
          .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
        const fallback = eligibleFallbacks[0] ?? null;
        if (fallback) {
          const dpr = window.devicePixelRatio || 1;
          fallback.onDropPaths(payload.paths, {
            x: payload.position.x / dpr,
            y: payload.position.y / dpr,
          });
        }
      }
    })
    .catch(() => {
      cancelPendingOver();
      nativeDropListening = false;
    });
}

export function registerNativeDropZone(zone: NativeDropZone): () => void {
  nativeDropZones.add(zone);
  ensureNativeDropListener();
  return () => {
    zone.onHoverChange?.(false);
    nativeDropZones.delete(zone);
  };
}
