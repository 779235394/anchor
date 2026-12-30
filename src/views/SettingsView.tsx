import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  AlertCircle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Download,
  Eraser,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  FolderSync,
  GitBranch,
  GitCommitHorizontal,
  Globe,
  HardDrive,
  Link2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  StickyNote,
  Trash2,
  Upload,
  Wifi,
  X,
  Zap,
} from 'lucide-react';
import {
  normalizePoeticSkinId,
  type AccentColor,
  type GitAuth,
  type GitAuthMode,
  type GitStatus,
  type Lang,
  type QuickCaptureDefaultMode,
  type StorageMode,
  type ThemeMode,
  type WorkspaceData,
} from '@/domain/types';
import { POETIC_THEMES, getPoeticThemePreset } from '@/domain/poeticThemes';
import { formatDate, todayStr } from '@/domain/date';
import { detectMacProtectedDataDir, type MacProtectedFolder } from '@/domain/focusSync';
import { validateBackupPayload } from '@/domain/merge';
import { isImeComposing } from '@/hooks/useDialogA11y';
import { getDict } from '@/i18n';
import {
  defaultStickyShortcut,
  isMacPlatform,
  isTauriRuntime,
  storageApi,
} from '@/services/storage';
import {
  isStartupAnimationEnabled,
  setStartupAnimationEnabled,
  subscribeStartupAnimationPref,
  triggerStartupSplashReplay,
} from '@/services/startupSplash';
import { APP_VERSION, REPO_URL, WEBSITE_URL, formatBytesMb } from '@/services/updater';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { PageHeader } from '@/components/PageHeader';
import { SegmentedControl } from '@/components/SegmentedControl';
import {
  ClipboardAndScreenshotSettingsCard,
  matchesClipboardSettingsQuery,
} from '@/components/ClipboardAndScreenshotSettingsCard';
import {
  McpAgentSettingsPanel,
  matchesMcpSettingsQuery,
} from '@/components/McpAgentSettingsPanel';
import { ChoiceDialog, ConfirmDialog } from '@/components/Dialogs';
import { RichTextView } from '@/components/RichTextView';
import { ShortcutRecorder } from '@/components/ShortcutRecorder';
import { PoeticThemeThumbnail } from '@/components/PoeticThemeThumbnail';
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
  matchesSettingsQuery,
} from '@/components/settings/SettingsPrimitives';

/** 5 档系统强调色预设（通过 CSS 变量随当前深浅色实时联动） */
const ACCENTS: Array<{
  key: AccentColor;
  labelZh: string;
  labelEn: string;
  swatch: string;
}> = [
  { key: 'brass', labelZh: '黄铜', labelEn: 'Brass', swatch: 'var(--swatch-brass)' },
  { key: 'blue', labelZh: '系统蓝', labelEn: 'System Blue', swatch: 'var(--swatch-blue)' },
  { key: 'chart', labelZh: '海图蓝', labelEn: 'Chart Blue', swatch: 'var(--swatch-chart)' },
  { key: 'green', labelZh: '航标绿', labelEn: 'Beacon Green', swatch: 'var(--swatch-green)' },
  { key: 'graphite', labelZh: '石墨', labelEn: 'Graphite', swatch: 'var(--swatch-graphite)' },
];

/** 设置中心顶栏镜头 7 大高内聚板块键 */
type SettingsCategory =
  | 'general'
  | 'shortcuts'
  | 'clipboard'
  | 'storage'
  | 'backup'
  | 'agent'
  | 'about';

/**
 * 渲染原生基准主题「海月潮生」的跨双列昼夜双拼微缩图：
 * 左半展示浅色海图白纸面，右半展示深色午夜海图纸面，直观表达其独有的昼夜双态属性。
 */
function NauticalDualThumbnail() {
  return (
    <div
      className="w-full h-[46px] rounded-[7px] overflow-hidden grid grid-cols-2"
      style={{ border: '1px solid var(--hairline-soft)' }}
    >
      <div
        className="h-full p-1.5"
        style={{
          background: '#E3ECEE',
          borderRight: '0.5px solid rgba(128, 128, 128, 0.22)',
        }}
      >
        <div
          className="w-full h-full rounded-[4px] px-1.5 py-1 flex flex-col justify-between"
          style={{
            background: '#F6F9F9',
            border: '0.5px solid rgba(15, 35, 43, 0.12)',
          }}
        >
          <span
            className="block rounded-full"
            style={{ width: '54%', height: '3px', background: '#0F232B', opacity: 0.85 }}
          />
          <span
            className="block rounded-full"
            style={{ width: '84%', height: '2px', background: '#4A616A', opacity: 0.38 }}
          />
          <div
            className="w-full h-[7px] rounded-[2px]"
            style={{ background: '#EDF3F4', borderLeft: '2.5px solid #8C6829' }}
          />
        </div>
      </div>

      <div className="h-full p-1.5" style={{ background: '#151E26' }}>
        <div
          className="w-full h-full rounded-[4px] px-1.5 py-1 flex flex-col justify-between"
          style={{
            background: '#1F2A35',
            border: '0.5px solid rgba(182, 218, 240, 0.16)',
          }}
        >
          <span
            className="block rounded-full"
            style={{ width: '54%', height: '3px', background: '#EDF3F7', opacity: 0.88 }}
          />
          <span
            className="block rounded-full"
            style={{ width: '84%', height: '2px', background: '#ABBBC8', opacity: 0.36 }}
          />
          <div
            className="w-full h-[7px] rounded-[2px]"
            style={{ background: '#17212B', borderLeft: '2.5px solid #D2AA6B' }}
          />
        </div>
      </div>
    </div>
  );
}

/** 计算设置页 Git 状态胶囊的配色与展示文案（显式区分分离头指针与正常分支） */
function resolveGitStatusBadge(
  gitStatus: GitStatus,
  zh: boolean,
  t: ReturnType<typeof getDict>,
): { background: string; color: string; text: string } {
  if (!gitStatus.gitAvailable) {
    return {
      background: 'var(--status-red-soft)',
      color: 'var(--status-red)',
      text: 'Git Missing',
    };
  }
  if (!gitStatus.isRepo) {
    return {
      background: 'var(--bg-subtle)',
      color: 'var(--text-2)',
      text: gitStatus.gitVersion || 'Git Ready',
    };
  }
  let branchLabel = gitStatus.branch || 'main';
  if (gitStatus.isDetached) {
    branchLabel = zh ? 'HEAD（分离）' : 'HEAD (detached)';
  }
  const syncSuffix =
    gitStatus.dirtyCount > 0 ? t.gitDirtyCount(gitStatus.dirtyCount) : t.gitSyncedClean;
  const needsAttention = Boolean(gitStatus.isDetached) || gitStatus.dirtyCount > 0;
  return {
    background: needsAttention ? 'var(--status-orange-soft)' : 'var(--status-green-soft)',
    color: needsAttention ? 'var(--status-orange)' : 'var(--status-green)',
    text: `${branchLabel} · ${syncSuffix}`,
  };
}

/** 获取苹果桌面端受保护系统文件夹的可读名称 */
function resolveMacProtectedFolderLabel(
  folder: MacProtectedFolder | null,
  zh: boolean,
): string {
  if (!folder) return '';
  if (!zh) return folder;
  const labels: Record<MacProtectedFolder, string> = {
    Documents: '文稿 / Documents',
    Desktop: '桌面 / Desktop',
    Downloads: '下载 / Downloads',
    iCloud: 'iCloud Drive',
  };
  return labels[folder];
}

export function SettingsView() {
  const {
    config,
    lastExportAt,
    snapshots,
    gitStatus,
    gitSyncState,
    gitLastError,
    updateState,
    updateConfig,
    updateQuickCaptureShortcut,
    updateStickyShortcut,
    openQuickCapture,
    openNewDraftSticky,
    switchDataDir,
    switchStorageMode,
    refreshSnapshots,
    refreshGitStatus,
    restoreSnapshot,
    cleanupOrphanAttachments,
    bindGitRemote,
    cloneGitRemote,
    syncGitNow,
    checkForUpdates,
    clearIgnoredUpdateVersion,
    downloadAndInstallUpdate,
    relaunchToApplyUpdate,
    buildExportPayload,
    markExported,
    importBackup,
    wipeAllData,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      config: s.config,
      lastExportAt: s.data.meta.lastExportAt,
      snapshots: s.snapshots,
      gitStatus: s.gitStatus,
      gitSyncState: s.gitSyncState,
      gitLastError: s.gitLastError,
      updateState: s.updateState,
      updateConfig: s.updateConfig,
      updateQuickCaptureShortcut: s.updateQuickCaptureShortcut,
      updateStickyShortcut: s.updateStickyShortcut,
      openQuickCapture: s.openQuickCapture,
      openNewDraftSticky: s.openNewDraftSticky,
      switchDataDir: s.switchDataDir,
      switchStorageMode: s.switchStorageMode,
      refreshSnapshots: s.refreshSnapshots,
      refreshGitStatus: s.refreshGitStatus,
      restoreSnapshot: s.restoreSnapshot,
      cleanupOrphanAttachments: s.cleanupOrphanAttachments,
      bindGitRemote: s.bindGitRemote,
      cloneGitRemote: s.cloneGitRemote,
      syncGitNow: s.syncGitNow,
      checkForUpdates: s.checkForUpdates,
      clearIgnoredUpdateVersion: s.clearIgnoredUpdateVersion,
      downloadAndInstallUpdate: s.downloadAndInstallUpdate,
      relaunchToApplyUpdate: s.relaunchToApplyUpdate,
      buildExportPayload: s.buildExportPayload,
      markExported: s.markExported,
      importBackup: s.importBackup,
      wipeAllData: s.wipeAllData,
      pushToast: s.pushToast,
    })),
  );

  // 进入设置页时按需刷新最新快照列表与完整 Git 提交历史，日常编辑期间零重复扫描
  useEffect(() => {
    void refreshSnapshots();
    if (isTauriRuntime() && config.storageMode === 'git') {
      void refreshGitStatus(true);
    }
  }, [config.storageMode, refreshSnapshots, refreshGitStatus]);

  const t = getDict(config.lang);
  const zh = config.lang === 'zh';
  const activeSkin = normalizePoeticSkinId(config.uiSkin);
  const activePreset = getPoeticThemePreset(activeSkin);
  const isNativeDynamicSkin = activeSkin === 'nautical';
  const desktop = isTauriRuntime();
  const isMac = desktop && isMacPlatform();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [activeCategory, setActiveCategory] = useState<SettingsCategory>('general');
  const [searchQuery, setSearchQuery] = useState('');
  const [gitCommitsExpanded, setGitCommitsExpanded] = useState(false);

  const [pendingDir, setPendingDir] = useState<string | null>(null);
  const [pendingStorageMode, setPendingStorageMode] = useState<StorageMode | null>(null);
  const [pendingImport, setPendingImport] = useState<WorkspaceData | null>(null);
  const [restoreKey, setRestoreKey] = useState<string | null>(null);
  const [confirmWipe, setConfirmWipe] = useState(false);

  // 开机自启状态
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);

  // Git 远端连接表单状态
  const [gitRemoteUrl, setGitRemoteUrl] = useState(config.gitRemoteUrl || '');
  const [gitBranch, setGitBranch] = useState(config.gitBranch || 'main');
  const [gitAuthMode, setGitAuthMode] = useState<GitAuthMode>(config.gitAuthMode || 'system');
  const [gitUsername, setGitUsername] = useState(config.gitUsername || '');
  const [gitToken, setGitToken] = useState(config.gitToken || '');
  const [showToken, setShowToken] = useState(false);
  const [testingGit, setTestingGit] = useState(false);
  const [bindingGit, setBindingGit] = useState(false);
  const [gitTestMsg, setGitTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // 按字段拆分配置回流同步，防止后台 gitStatus 刷新覆盖用户正在填写的未保存表单字段
  useEffect(() => {
    setGitRemoteUrl(config.gitRemoteUrl || gitStatus?.remoteUrl || '');
  }, [config.gitRemoteUrl, gitStatus?.remoteUrl]);

  useEffect(() => {
    const safeStatusBranch =
      gitStatus && !gitStatus.isDetached && gitStatus.branch ? gitStatus.branch : '';
    setGitBranch(config.gitBranch || safeStatusBranch || 'main');
  }, [config.gitBranch, gitStatus?.branch, gitStatus?.isDetached]);

  useEffect(() => {
    setGitAuthMode(config.gitAuthMode || 'system');
  }, [config.gitAuthMode]);

  useEffect(() => {
    setGitUsername(config.gitUsername || '');
  }, [config.gitUsername]);

  useEffect(() => {
    setGitToken(config.gitToken || '');
  }, [config.gitToken]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void storageApi.getAutostartEnabled().then((enabled) => {
      if (active) setAutostart(enabled);
    });
    return () => {
      active = false;
    };
  }, [desktop]);

  const [startupAnimEnabled, setStartupAnimEnabledState] = useState<boolean>(() =>
    isStartupAnimationEnabled(),
  );

  useEffect(() => {
    return subscribeStartupAnimationPref(setStartupAnimEnabledState);
  }, []);

  /** 组装当前表单中的 Git 认证信息 */
  const currentGitAuth = (): GitAuth => ({
    mode: gitAuthMode,
    username: gitUsername.trim(),
    token: gitToken.trim(),
  });

  /** 持久化当前 Git 仓库连接字段至本机配置 */
  const persistGitSettings = async () => {
    await updateConfig({
      gitRemoteUrl: gitRemoteUrl.trim(),
      gitBranch: gitBranch.trim() || 'main',
      gitAuthMode,
      gitUsername: gitUsername.trim(),
      gitToken: gitToken.trim(),
    });
  };

  /** 切换桌面端开机自动启动开关 */
  const handleToggleAutostart = async () => {
    if (!desktop) {
      setAutostart((v) => !v);
      pushToast(
        zh ? '开机自启仅在桌面端生效' : 'Launch at login applies on the desktop app',
        'info',
      );
      return;
    }
    setAutostartBusy(true);
    try {
      const next = await storageApi.setAutostartEnabled(!autostart);
      setAutostart(next);
      let msg = 'Launch at login disabled';
      if (next && zh) {
        msg = '已开启开机自动启动';
      } else if (next && !zh) {
        msg = 'Launch at login enabled';
      } else if (!next && zh) {
        msg = '已关闭开机自动启动';
      }
      pushToast(msg);
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setAutostartBusy(false);
    }
  };

  /** 测试 Git 远程仓库连通性并在返回默认分支时自动回填 */
  const handleGitTest = async () => {
    const url = gitRemoteUrl.trim();
    if (!url) {
      pushToast(
        zh ? '请先填写 Git 远程仓库地址' : 'Please enter a Git remote URL first',
        'err',
      );
      return;
    }
    setTestingGit(true);
    setGitTestMsg(null);
    try {
      await persistGitSettings();
      const res = await storageApi.gitTestConnection(url, currentGitAuth());
      if (res.ok && res.defaultBranch) {
        setGitBranch(res.defaultBranch);
        await updateConfig({ gitBranch: res.defaultBranch });
      }
      setGitTestMsg({ ok: res.ok, text: res.message });
      pushToast(res.message, res.ok ? 'ok' : 'err');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setGitTestMsg({ ok: false, text: msg });
      pushToast(msg, 'err');
    } finally {
      setTestingGit(false);
    }
  };

  /** 将当前工作区目录绑定至指定 Git 远程仓库与分支 */
  const handleGitBind = async () => {
    const url = gitRemoteUrl.trim();
    if (!url) {
      pushToast(
        zh ? '请先填写 Git 远程仓库地址' : 'Please enter a Git remote URL first',
        'err',
      );
      return;
    }
    setBindingGit(true);
    try {
      await persistGitSettings();
      await bindGitRemote(url, gitBranch.trim() || 'main');
    } finally {
      setBindingGit(false);
    }
  };

  /** 选择新目录并从远端克隆已有 Git 工作区仓库 */
  const handleGitClone = async () => {
    const url = gitRemoteUrl.trim();
    if (!url) {
      pushToast(
        zh ? '请先填写 Git 远程仓库地址' : 'Please enter a Git remote URL first',
        'err',
      );
      return;
    }
    const picked = await storageApi.pickDataDir();
    if (!picked) return;
    await persistGitSettings();
    await cloneGitRemote(url, picked, gitBranch.trim() || 'main', currentGitAuth());
  };

  /** 保存表单配置并立即执行一次 Git 双向同步 */
  const handleGitSyncNow = async () => {
    await persistGitSettings();
    await syncGitNow(false);
  };

  /** 选择并切换本地明文工作区目录 */
  const handlePickDir = async () => {
    const picked = await storageApi.pickDataDir();
    if (picked && picked !== config.dataDir) {
      setPendingDir(picked);
    }
  };

  /** 通过系统保存对话框导出全量 JSON 备份，仅在真正落盘后标记已导出并提示 */
  const handleExportJson = async () => {
    const payload = buildExportPayload();
    const content = JSON.stringify(payload, null, 2);
    const defaultName = `anchor-backup-${todayStr()}.json`;
    try {
      const savedPath = await storageApi.exportJsonBackup(defaultName, content);
      if (!savedPath) return;
      markExported();
      pushToast(zh ? '已导出全量 JSON 备份' : 'Exported JSON backup');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  /** 选择本地 JSON 备份文件并执行结构校验后再弹出导入确认框 */
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed: unknown = JSON.parse(String(reader.result || ''));
        const validated = validateBackupPayload(parsed);
        if (!validated.ok) {
          throw new Error(validated.code);
        }
        setPendingImport(validated.data);
      } catch {
        pushToast(
          zh ? '文件格式无效，请选择导出的 JSON 备份' : 'Invalid JSON backup file',
          'err',
        );
      }
    };
    reader.readAsText(file);
  };

  /** 切换顶栏设置分类：自动清空搜索过滤并回到主滚区顶部 */
  const handleSelectCategory = (cat: SettingsCategory) => {
    setActiveCategory(cat);
    if (searchQuery) {
      setSearchQuery('');
    }
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const isGitMode = config.storageMode === 'git';
  const gitConfigured =
    isGitMode && !!gitStatus?.isRepo && !!(gitStatus.remoteUrl || gitRemoteUrl.trim());
  const gitBusy = gitSyncState === 'syncing' || testingGit || bindingGit;
  const activeWorkspaceDir = isGitMode
    ? config.gitDataDir || config.dataDir || ''
    : config.localDataDir || config.dataDir || '';
  const macProtectedFolder: MacProtectedFolder | null = isMac
    ? detectMacProtectedDataDir(activeWorkspaceDir)
    : null;
  const macProtectedFolderLabel = resolveMacProtectedFolderLabel(macProtectedFolder, zh);

  const hasUpdateNotice =
    updateState.status === 'available' ||
    updateState.status === 'downloading' ||
    updateState.status === 'ready';

  const trimmedQuery = searchQuery.trim();
  const isSearching = trimmedQuery.length > 0;
  const todayKey = todayStr();

  // 各分组检索关键词匹配判定（搜索态下跨全部 6 大板块过滤，常规态下按当前激活板块展示）
  const themeNamesIndex = POETIC_THEMES.map((p) => `${p.nameZh} ${p.nameEn} ${p.groupZh}`).join(
    ' ',
  );
  const showPoeticGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '外观 主题 诗境 皮肤 明暗 浅色 深色 强调色 黄铜 theme appearance skin light dark accent',
        themeNamesIndex,
        t.poeticSkinLabel,
        t.poeticSkinDesc,
        t.themeLabel,
        t.accentLabel,
      )
    : activeCategory === 'general';

  const showDesktopGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '语言 中文 英文 开机自启 自动启动 最小化 托盘 菜单栏 开场动画 抛锚 language autostart launch tray animation splash',
        t.settingsGroupDesktop,
        t.langLabel,
        t.autostartLabel,
        t.closeToTrayLabel,
        t.startupAnimLabel,
      )
    : activeCategory === 'general';

  const showHotkeysGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '快捷键 热键 快捷记录 桌面便签 剪贴板 晾衣绳 区域截图 贴图 shortcut hotkey quick capture sticky clipboard clothesline screenshot',
        t.settingsGroupHotkeys,
        t.secQuickCapture,
        t.stickyShortcutSectionTitle,
      )
    : activeCategory === 'shortcuts';

  const showQcPrefGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '默认模式 记忆上次 灵感速记 快捷待办 default capture mode note task',
        t.settingsGroupQcPref,
        t.qcDefaultModeLabel,
      )
    : activeCategory === 'shortcuts';

  const showClipboardSection = isSearching
    ? matchesClipboardSettingsQuery(trimmedQuery, isMac)
    : activeCategory === 'clipboard';

  const showStorageEngineGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '数据存储 存储方式 本地目录 Git 云端 工作区路径 切换目录 storage mode local folder directory switch',
        t.secStorageMode,
        t.storageModeLocalTitle,
        t.storageModeGitTitle,
      )
    : activeCategory === 'storage';

  const showGitGroup =
    isGitMode &&
    (isSearching
      ? matchesSettingsQuery(
          trimmedQuery,
          'Git 远程仓库 分支 认证 私人令牌 立即同步 自动拉取 自动推送 提交记录 remote branch token sync pull push commit',
          t.gitRemoteLabel,
          t.gitPullOnStartLabel,
          t.gitAutoPushLabel,
        )
      : activeCategory === 'storage');

  const showSnapshotsGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '快照 自动恢复 回滚 7天 snapshot daily restore rollback',
        t.secSnapshots,
        t.secSnapshotsScope,
      )
    : activeCategory === 'backup';

  const showBackupGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '备份 导出 导入 JSON 合并 覆盖 清理孤儿附件 backup export import merge replace orphan attachments',
        t.secBackup,
        t.exportJsonBtn,
        t.importJsonBtn,
        t.cleanupOrphansBtn,
      )
    : activeCategory === 'backup';

  const showDangerGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '高危 清空全部数据 重置 删除 danger wipe clear all data',
        t.settingsDangerZone,
        t.wipeAllBtn,
      )
    : activeCategory === 'backup';

  const showMcpGroup = isSearching
    ? matchesMcpSettingsQuery(trimmedQuery, t)
    : activeCategory === 'agent';

  const showAboutGroup = isSearching
    ? matchesSettingsQuery(
        trimmedQuery,
        '关于 版本 检查更新 自动更新 官网 GitHub 版权 Anchor about version update website repo copyright',
        APP_VERSION,
        t.secUpdate,
        t.checkUpdateBtn,
      )
    : activeCategory === 'about';

  const hasAnyVisibleGroup =
    showPoeticGroup ||
    showDesktopGroup ||
    showHotkeysGroup ||
    showQcPrefGroup ||
    showClipboardSection ||
    showStorageEngineGroup ||
    showGitGroup ||
    showSnapshotsGroup ||
    showBackupGroup ||
    showDangerGroup ||
    showMcpGroup ||
    showAboutGroup;

  let checkUpdateBtnLabel: string = t.checkUpdateBtn;
  if (updateState.status === 'checking') {
    checkUpdateBtnLabel = t.checkingUpdate;
  } else if (updateState.status === 'ready') {
    checkUpdateBtnLabel = t.relaunchNowBtn;
  }

  let gitTestBtnText: string = t.gitTestBtn;
  if (testingGit) {
    gitTestBtnText = zh ? '测试中…' : 'Testing…';
  }

  return (
    <div className="relative h-full flex flex-col overflow-hidden">
      <PageHeader
        floating
        title={t.settingsTitle}
        center={
          <div className="max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <SegmentedControl<SettingsCategory>
              value={activeCategory}
              inactive={isSearching}
              onChange={handleSelectCategory}
              options={[
                { value: 'general', label: t.settingsCatGeneral },
                { value: 'shortcuts', label: t.settingsCatShortcuts },
                { value: 'clipboard', label: t.settingsCatClipboard },
                { value: 'storage', label: t.settingsCatStorage },
                { value: 'backup', label: t.settingsCatBackup },
                { value: 'agent', label: t.settingsCatAgent },
                {
                  value: 'about',
                  label: t.settingsCatAbout,
                  dot: hasUpdateNotice,
                },
              ]}
            />
          </div>
        }
        actions={
          <label className="ap-lg ap-lg-field h-[38px] w-[164px] xl:w-[208px] focus-within:w-[214px] xl:focus-within:w-[248px] px-3 rounded-full inline-flex items-center gap-2 ap-ease cursor-text">
            <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Escape' && searchQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearchQuery('');
                }
              }}
              placeholder={t.settingsSearchPh}
              aria-label={t.settingsSearchPh}
              className="flex-1 min-w-0 bg-transparent border-none outline-none text-[12.5px]"
              style={{ color: 'var(--text-1)' }}
            />
            {isSearching && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  searchInputRef.current?.focus();
                }}
                aria-label={t.cancel}
                className="w-4 h-4 rounded-full inline-flex items-center justify-center shrink-0 hover:opacity-80"
                style={{ background: 'var(--bg-muted)', color: 'var(--text-2)' }}
              >
                <X className="w-2.5 h-2.5" />
              </button>
            )}
          </label>
        }
      />

      {/* 真·穿底滚动主视口：居中 880px 黄金跨度实色分组面板 */}
      <div
        ref={scrollRef}
        className="flex-1 min-h-0 w-full overflow-y-auto px-6 xl:px-8 pt-[72px] pb-12"
      >
        <div className="w-full max-w-[880px] mx-auto space-y-6">
          {!hasAnyVisibleGroup && isSearching && (
            <div
              className="rounded-[14px] px-5 py-10 text-center text-[13px]"
              style={{
                background: 'var(--bg-card)',
                border: '1px solid var(--hairline)',
                color: 'var(--text-3)',
              }}
            >
              {t.settingsSearchEmpty(trimmedQuery)}
            </div>
          )}

          {/* ==================== 1. 常规与外观 ==================== */}
          {showPoeticGroup && (
            <SettingsGroup
              title={t.poeticSkinLabel}
              hint={t.poeticSkinDesc}
              categoryBadge={isSearching ? t.settingsCatGeneral : undefined}
              onCategoryClick={() => handleSelectCategory('general')}
            >
              <SettingsBlock className="space-y-3">
                {/* 当前激活诗境与原诗题记融合横幅 */}
                <div
                  className="rounded-[11px] px-3.5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  style={{
                    background: 'var(--bg-subtle)',
                    border: '0.5px solid var(--hairline-soft)',
                  }}
                >
                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      aria-hidden="true"
                      className="w-2.5 h-8 rounded-full block shrink-0"
                      style={{ background: activePreset.accent }}
                    />
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className="text-[14px] font-semibold"
                          style={{ color: 'var(--text-1)' }}
                        >
                          {zh ? activePreset.nameZh : activePreset.nameEn}
                        </span>
                        <span
                          className="text-[11px] font-medium px-2 py-0.5 rounded-full"
                          style={{
                            background: 'var(--accent-soft)',
                            color: 'var(--accent)',
                          }}
                        >
                          {zh ? activePreset.groupZh : activePreset.groupEn}
                        </span>
                      </div>
                      <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                        {zh ? activePreset.taglineZh : activePreset.taglineEn}
                      </div>
                    </div>
                  </div>

                  <div
                    className="text-[13px] leading-relaxed sm:text-right"
                    style={{
                      color: 'var(--text-1)',
                      fontFamily:
                        '"Songti SC", "STSong", "Noto Serif SC", "SimSun", Georgia, serif',
                    }}
                  >
                    {zh ? activePreset.poemZh : activePreset.poemEn}
                  </div>
                </div>

                {/* 4x3 满格对称诗境画廊（首张「海月潮生」跨双列昼夜双拼 + 10 套固定诗境 = 12 格） */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {POETIC_THEMES.map((preset) => {
                    const selected = preset.id === activeSkin;
                    const isDualBase = preset.id === 'nautical';
                    const displayName = zh ? preset.nameZh : preset.nameEn;
                    const groupName = zh ? preset.groupZh : preset.groupEn;

                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => void updateConfig({ uiSkin: preset.id })}
                        className={`text-left rounded-[10px] p-2 ap-ease flex flex-col gap-1.5 relative ${
                          isDualBase ? 'col-span-2' : ''
                        }`}
                        style={{
                          background: selected ? 'var(--bg-card)' : 'var(--bg-subtle)',
                          border: selected
                            ? '1.5px solid var(--accent)'
                            : '1px solid var(--hairline-soft)',
                          boxShadow: selected ? '0 0 0 2.5px var(--accent-soft)' : 'none',
                        }}
                        title={`${displayName} · ${zh ? preset.taglineZh : preset.taglineEn}`}
                      >
                        {isDualBase ? (
                          <NauticalDualThumbnail />
                        ) : (
                          <PoeticThemeThumbnail preset={preset} compact />
                        )}

                        <div className="flex items-center justify-between gap-1 px-0.5">
                          <div className="min-w-0 flex items-center gap-1.5 truncate">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ background: preset.accent }}
                            />
                            <span
                              className="text-[12px] font-semibold truncate"
                              style={{ color: selected ? 'var(--accent)' : 'var(--text-1)' }}
                            >
                              {displayName}
                            </span>
                            {isDualBase && (
                              <span
                                className="text-[10.5px] truncate hidden sm:inline"
                                style={{ color: 'var(--text-3)' }}
                              >
                                · {t.settingsSkinDualSub}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-[10.5px]" style={{ color: 'var(--text-3)' }}>
                              {groupName}
                            </span>
                            {selected && (
                              <span
                                className="w-3.5 h-3.5 rounded-full inline-flex items-center justify-center"
                                style={{
                                  background: 'var(--accent)',
                                  color: 'var(--accent-ink)',
                                }}
                              >
                                <Check className="w-2.5 h-2.5" strokeWidth={3} />
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </SettingsBlock>

              {/* 外观明暗模式：固定诗境下展示柔和锁定胶囊，避免整行抽走引起页面跳动 */}
              <SettingsRow label={t.themeLabel}>
                {isNativeDynamicSkin ? (
                  <SegmentedControl<ThemeMode>
                    size="sm"
                    value={config.theme}
                    onChange={(theme) => void updateConfig({ theme })}
                    options={[
                      { value: 'system', label: t.themeSystem },
                      { value: 'light', label: t.themeLight },
                      { value: 'dark', label: t.themeDark },
                    ]}
                  />
                ) : (
                  <div
                    className="px-2.5 py-1 rounded-full text-[11.5px] inline-flex items-center gap-1.5"
                    style={{ background: 'var(--bg-subtle)', color: 'var(--text-3)' }}
                  >
                    <span>{t.settingsSkinFixedLock}</span>
                    <span>·</span>
                    <button
                      type="button"
                      onClick={() => void updateConfig({ uiSkin: 'nautical' })}
                      className="font-medium hover:underline"
                      style={{ color: 'var(--accent)' }}
                    >
                      {t.settingsSkinResetDynamic}
                    </button>
                  </div>
                )}
              </SettingsRow>

              {/* 系统强调色 */}
              <SettingsRow label={t.accentLabel}>
                <div className="flex items-center gap-2.5">
                  {ACCENTS.map((a) => {
                    const active = isNativeDynamicSkin && config.uiAccent === a.key;
                    const accentLabel = zh ? a.labelZh : a.labelEn;
                    return (
                      <button
                        key={a.key}
                        type="button"
                        disabled={!isNativeDynamicSkin}
                        title={accentLabel}
                        aria-label={accentLabel}
                        onClick={() => void updateConfig({ uiAccent: a.key })}
                        className="w-[22px] h-[22px] rounded-full transition-transform hover:scale-110 disabled:opacity-35 disabled:hover:scale-100 disabled:cursor-not-allowed"
                        style={{
                          background: a.swatch,
                          outline: active ? '2px solid var(--text-1)' : 'none',
                          outlineOffset: '2px',
                        }}
                      />
                    );
                  })}
                </div>
              </SettingsRow>
            </SettingsGroup>
          )}

          {showDesktopGroup && (
            <SettingsGroup
              title={t.settingsGroupDesktop}
              categoryBadge={isSearching ? t.settingsCatGeneral : undefined}
              onCategoryClick={() => handleSelectCategory('general')}
            >
              <SettingsRow label={t.langLabel}>
                <SegmentedControl<Lang>
                  size="sm"
                  value={config.lang}
                  onChange={(lang) => void updateConfig({ lang })}
                  options={[
                    { value: 'zh', label: '简体中文' },
                    { value: 'en', label: 'English' },
                  ]}
                />
              </SettingsRow>

              <SettingsRow label={t.autostartLabel} description={t.autostartDesc}>
                <SettingsSwitch
                  checked={autostart}
                  disabled={autostartBusy}
                  ariaLabel={t.autostartLabel}
                  onToggle={() => void handleToggleAutostart()}
                />
              </SettingsRow>

              <SettingsRow label={t.closeToTrayLabel} description={t.closeToTrayDesc}>
                <SettingsSwitch
                  checked={config.closeToTray}
                  ariaLabel={t.closeToTrayLabel}
                  onToggle={() => void updateConfig({ closeToTray: !config.closeToTray })}
                />
              </SettingsRow>

              <SettingsRow label={t.startupAnimLabel} description={t.startupAnimDesc}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    triggerStartupSplashReplay();
                  }}
                  className="ap-btn ap-btn-sm"
                >
                  <Play className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                  {t.startupAnimPreviewBtn}
                </button>
                <SettingsSwitch
                  checked={startupAnimEnabled}
                  ariaLabel={t.startupAnimLabel}
                  onToggle={() => setStartupAnimationEnabled(!startupAnimEnabled)}
                />
              </SettingsRow>
            </SettingsGroup>
          )}

          {/* ==================== 2. 快捷键与小窗 ==================== */}
          {showHotkeysGroup && (
            <SettingsGroup
              title={t.settingsGroupHotkeys}
              hint={t.settingsGroupHotkeyHint}
              categoryBadge={isSearching ? t.settingsCatShortcuts : undefined}
              onCategoryClick={() => handleSelectCategory('shortcuts')}
            >
              {/* 热键 1：快捷记录悬浮小窗 */}
              <SettingsRow
                icon={<Zap className="w-4 h-4" />}
                label={zh ? '快捷记录悬浮小窗' : 'Quick Capture Window'}
                description={
                  zh
                    ? '跨全屏随时录入灵感碎片或今日待办'
                    : 'Capture quick notes or tasks above any fullscreen space'
                }
              >
                <ShortcutRecorder
                  compact
                  value={config.quickCaptureShortcut}
                  disabled={!config.quickCaptureEnabled}
                  lang={config.lang}
                  onChange={(nextShortcut) =>
                    updateQuickCaptureShortcut(nextShortcut, config.quickCaptureEnabled)
                  }
                />
                <button
                  type="button"
                  onClick={() => void openQuickCapture()}
                  className="ap-btn ap-btn-sm min-w-[92px]"
                >
                  {zh ? '呼出小窗' : 'Open'}
                </button>
                <SettingsSwitch
                  checked={config.quickCaptureEnabled}
                  ariaLabel={t.qcEnabledLabel}
                  onToggle={() =>
                    void updateQuickCaptureShortcut(
                      config.quickCaptureShortcut,
                      !config.quickCaptureEnabled,
                    )
                  }
                />
              </SettingsRow>

              {/* 热键 2：新建独立桌面便签 */}
              <SettingsRow
                icon={<StickyNote className="w-4 h-4" />}
                label={t.stickyShortcutSectionTitle}
                description={
                  zh
                    ? '任意界面直接弹出独立跨全屏置顶桌面便签'
                    : 'Pop open a floating always-on-top desktop sticky note'
                }
              >
                <ShortcutRecorder
                  compact
                  value={config.stickyShortcut}
                  defaultValue={defaultStickyShortcut()}
                  disabled={!config.stickyShortcutEnabled}
                  lang={config.lang}
                  onChange={(nextShortcut) =>
                    updateStickyShortcut(nextShortcut, config.stickyShortcutEnabled)
                  }
                />
                <button
                  type="button"
                  onClick={() => void openNewDraftSticky('yellow')}
                  className="ap-btn ap-btn-sm min-w-[92px]"
                >
                  {zh ? '新建便签' : 'New Sticky'}
                </button>
                <SettingsSwitch
                  checked={config.stickyShortcutEnabled}
                  ariaLabel={t.stickyShortcutEnabledLabel}
                  onToggle={() =>
                    void updateStickyShortcut(
                      config.stickyShortcut,
                      !config.stickyShortcutEnabled,
                    )
                  }
                />
              </SettingsRow>

              {/* 热键 3 & 4：剪贴板晾衣绳 + 瞬时区域截图 */}
              <ClipboardAndScreenshotSettingsCard section="shortcuts" frameless />

              {!desktop && (
                <SettingsBlock className="py-2.5">
                  <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                    {t.qcDesktopOnly}
                  </div>
                </SettingsBlock>
              )}
            </SettingsGroup>
          )}

          {showQcPrefGroup && (
            <SettingsGroup
              title={t.settingsGroupQcPref}
              categoryBadge={isSearching ? t.settingsCatShortcuts : undefined}
              onCategoryClick={() => handleSelectCategory('shortcuts')}
            >
              <SettingsRow label={t.qcDefaultModeLabel}>
                <SegmentedControl<QuickCaptureDefaultMode>
                  size="sm"
                  value={config.quickCaptureDefaultMode || 'last'}
                  onChange={(quickCaptureDefaultMode) =>
                    void updateConfig({ quickCaptureDefaultMode })
                  }
                  options={[
                    { value: 'last', label: t.qcModeLast },
                    { value: 'note', label: t.qcModeNote },
                    { value: 'task', label: t.qcModeTask },
                  ]}
                />
              </SettingsRow>
            </SettingsGroup>
          )}

          {/* ==================== 3. 剪贴板与截图 ==================== */}
          {showClipboardSection && (
            <ClipboardAndScreenshotSettingsCard
              section="clipboard_screenshot"
              frameless
              searchQuery={trimmedQuery}
              categoryBadge={isSearching ? t.settingsCatClipboard : undefined}
              onCategoryClick={() => handleSelectCategory('clipboard')}
            />
          )}

          {/* ==================== 4. 存储与同步 ==================== */}
          {showStorageEngineGroup && (
            <SettingsGroup
              title={t.secStorageMode}
              categoryBadge={isSearching ? t.settingsCatStorage : undefined}
              onCategoryClick={() => handleSelectCategory('storage')}
            >
              <SettingsBlock className="space-y-3">
                <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
                  {t.storageModeDesc}
                </p>

                {/* 本地明文 vs Git 云端互斥双选仪表面板 */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (isGitMode) setPendingStorageMode('local');
                    }}
                    className="p-3.5 rounded-[11px] text-left ap-ease flex flex-col gap-1.5"
                    style={{
                      background: !isGitMode ? 'var(--sel)' : 'var(--bg-subtle)',
                      border: !isGitMode
                        ? '1.5px solid var(--accent)'
                        : '1px solid var(--hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center gap-2 text-[13.5px] font-semibold"
                        style={{ color: !isGitMode ? 'var(--accent)' : 'var(--text-1)' }}
                      >
                        <HardDrive className="w-4 h-4 shrink-0" />
                        {t.storageModeLocalTitle}
                      </span>
                      {!isGitMode && (
                        <span
                          className="ap-pill"
                          style={{
                            background: 'var(--status-green-soft)',
                            color: 'var(--status-green)',
                          }}
                        >
                          {t.storageModeActiveBadge}
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                      {t.storageModeLocalDesc}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (!isGitMode) setPendingStorageMode('git');
                    }}
                    className="p-3.5 rounded-[11px] text-left ap-ease flex flex-col gap-1.5"
                    style={{
                      background: isGitMode ? 'var(--sel)' : 'var(--bg-subtle)',
                      border: isGitMode
                        ? '1.5px solid var(--accent)'
                        : '1px solid var(--hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="inline-flex items-center gap-2 text-[13.5px] font-semibold"
                        style={{ color: isGitMode ? 'var(--accent)' : 'var(--text-1)' }}
                      >
                        <GitBranch className="w-4 h-4 shrink-0" />
                        {t.storageModeGitTitle}
                      </span>
                      {isGitMode && (
                        <span
                          className="ap-pill"
                          style={{
                            background: 'var(--status-green-soft)',
                            color: 'var(--status-green)',
                          }}
                        >
                          {t.storageModeActiveBadge}
                        </span>
                      )}
                    </div>
                    <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                      {t.storageModeGitDesc}
                    </p>
                  </button>
                </div>

                {/* 当前激活工作区路径栏 */}
                <div className="space-y-1.5 pt-0.5">
                  <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                    {isGitMode ? t.storageModeGitDirLabel : t.currentDirLabel}
                  </div>
                  <div
                    className="px-3 py-2 rounded-[9px] flex flex-wrap items-center justify-between gap-2.5"
                    style={{
                      background: 'var(--bg-subtle)',
                      border: '0.5px solid var(--hairline-soft)',
                    }}
                  >
                    <span
                      className="text-[12.5px] font-mono break-all flex-1 min-w-0"
                      style={{ color: 'var(--text-1)' }}
                    >
                      {activeWorkspaceDir || '—'}
                    </span>
                    {desktop && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void storageApi.openDataDir()}
                          className="ap-btn ap-btn-sm"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                          {t.openDirBtn}
                        </button>
                        {!isGitMode && (
                          <button
                            type="button"
                            onClick={() => void handlePickDir()}
                            className="ap-btn ap-btn-primary ap-btn-sm"
                          >
                            <FolderSync className="w-3.5 h-3.5" />
                            {t.switchDirBtn}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {!isGitMode && (
                  <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                    {t.storageModeLocalGitOff}
                  </div>
                )}

                {macProtectedFolder && (
                  <div
                    className="px-3.5 py-2.5 rounded-[10px] flex items-start gap-2.5 text-[12px] leading-relaxed"
                    style={{
                      background: 'var(--status-orange-soft)',
                      border:
                        '1px solid color-mix(in srgb, var(--status-orange) 24%, transparent)',
                      color: 'var(--text-2)',
                    }}
                  >
                    <AlertCircle
                      className="w-4 h-4 shrink-0 mt-0.5"
                      style={{ color: 'var(--status-orange)' }}
                    />
                    <div className="space-y-0.5">
                      <div className="font-medium" style={{ color: 'var(--status-orange)' }}>
                        {t.macProtectedDirTitle(macProtectedFolderLabel)}
                      </div>
                      <div>{t.macProtectedDirDesc}</div>
                    </div>
                  </div>
                )}
              </SettingsBlock>
            </SettingsGroup>
          )}

          {/* Git 远端仓库连接与自动化分组 */}
          {showGitGroup && (
            <SettingsGroup
              title={t.secGit}
              categoryBadge={isSearching ? t.settingsCatStorage : undefined}
              onCategoryClick={() => handleSelectCategory('storage')}
            >
              {desktop && gitStatus && !gitStatus.gitAvailable && (
                <SettingsBlock
                  className="py-2.5"
                  style={{ background: 'var(--status-red-soft)' }}
                >
                  <div
                    className="flex items-center gap-2 text-[12px]"
                    style={{ color: 'var(--status-red)' }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{t.gitNotInstalled}</span>
                  </div>
                </SettingsBlock>
              )}

              {!desktop && (
                <SettingsBlock className="py-2.5">
                  <div className="text-[12px]" style={{ color: 'var(--text-2)' }}>
                    {zh
                      ? '当前为浏览器预览模式，Git 同步需在 macOS / Windows 桌面客户端中使用本机 Git 执行。'
                      : 'Browser preview mode: Git sync runs via local Git CLI inside the desktop app.'}
                  </div>
                </SettingsBlock>
              )}

              <SettingsBlock className="space-y-3">
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                  <div className="md:col-span-3 space-y-1">
                    <label
                      className="text-[12px] font-medium block"
                      style={{ color: 'var(--text-2)' }}
                    >
                      {t.gitRemoteLabel}
                    </label>
                    <input
                      type="text"
                      value={gitRemoteUrl}
                      onChange={(e) => setGitRemoteUrl(e.target.value)}
                      placeholder={t.gitRemotePh}
                      className="ap-input w-full font-mono text-[12.5px]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      className="text-[12px] font-medium block"
                      style={{ color: 'var(--text-2)' }}
                    >
                      {t.gitBranchLabel}
                    </label>
                    <input
                      type="text"
                      value={gitBranch}
                      onChange={(e) => setGitBranch(e.target.value)}
                      placeholder="main"
                      className="ap-input w-full font-mono text-[12.5px]"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-2)' }}>
                    {t.gitAuthLabel}
                  </span>
                  <SegmentedControl<GitAuthMode>
                    size="sm"
                    value={gitAuthMode}
                    onChange={(mode) => {
                      setGitAuthMode(mode);
                      void updateConfig({ gitAuthMode: mode });
                    }}
                    options={[
                      { value: 'system', label: t.gitAuthSystem },
                      { value: 'https_token', label: t.gitAuthToken },
                    ]}
                  />
                </div>

                {gitAuthMode === 'https_token' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    <input
                      type="text"
                      value={gitUsername}
                      onChange={(e) => setGitUsername(e.target.value)}
                      onBlur={() => void persistGitSettings()}
                      placeholder={t.gitUserPh}
                      className="ap-input w-full text-[12.5px]"
                    />
                    <div className="relative w-full">
                      <input
                        type={showToken ? 'text' : 'password'}
                        value={gitToken}
                        onChange={(e) => setGitToken(e.target.value)}
                        onBlur={() => void persistGitSettings()}
                        placeholder={t.gitTokenPh}
                        className="ap-input w-full text-[12.5px] pr-9 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setShowToken((v) => !v)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded"
                        style={{ color: 'var(--text-3)' }}
                        aria-label={showToken ? 'Hide token' : 'Show token'}
                      >
                        {showToken ? (
                          <EyeOff className="w-3.5 h-3.5" />
                        ) : (
                          <Eye className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </SettingsBlock>

              {/* 同步实时状态与操作按钮行 */}
              <SettingsRow
                label={
                  <>
                    {desktop &&
                      gitStatus &&
                      (() => {
                        const badge = resolveGitStatusBadge(gitStatus, zh, t);
                        return (
                          <span
                            className="ap-pill"
                            style={{ background: badge.background, color: badge.color }}
                          >
                            {badge.text}
                          </span>
                        );
                      })()}
                    {config.gitLastSyncAt && (
                      <span
                        className="text-[11.5px] font-normal ap-din"
                        style={{ color: 'var(--text-3)' }}
                      >
                        {zh ? '上次同步 ' : 'Last sync '}
                        {new Date(config.gitLastSyncAt).toLocaleString()}
                      </span>
                    )}
                  </>
                }
              >
                <button
                  type="button"
                  disabled={!desktop || gitBusy}
                  onClick={() => void handleGitTest()}
                  className="ap-btn ap-btn-sm disabled:opacity-50"
                >
                  <Wifi className="w-3.5 h-3.5" />
                  {gitTestBtnText}
                </button>
                <button
                  type="button"
                  disabled={!desktop || gitBusy}
                  onClick={() => void handleGitBind()}
                  className="ap-btn ap-btn-sm disabled:opacity-50"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  {t.gitBindBtn}
                </button>
                <button
                  type="button"
                  disabled={!desktop || gitBusy}
                  onClick={() => void handleGitClone()}
                  className="ap-btn ap-btn-sm disabled:opacity-50"
                >
                  <CloudDownload className="w-3.5 h-3.5" />
                  {t.gitCloneBtn}
                </button>
                <button
                  type="button"
                  disabled={!desktop || gitBusy || !gitConfigured}
                  onClick={() => void handleGitSyncNow()}
                  className="ap-btn ap-btn-primary ap-btn-sm disabled:opacity-50"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${gitSyncState === 'syncing' ? 'animate-spin' : ''}`}
                  />
                  {gitSyncState === 'syncing' ? t.gitSyncing : t.gitSyncNowBtn}
                </button>
              </SettingsRow>

              {gitTestMsg && (
                <SettingsBlock
                  className="py-2.5"
                  style={{
                    background: gitTestMsg.ok
                      ? 'var(--status-green-soft)'
                      : 'var(--status-red-soft)',
                  }}
                >
                  <div
                    className="flex items-center gap-2 text-[12px]"
                    style={{
                      color: gitTestMsg.ok ? 'var(--status-green)' : 'var(--status-red)',
                    }}
                  >
                    {gitTestMsg.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="break-all">{gitTestMsg.text}</span>
                  </div>
                </SettingsBlock>
              )}

              {gitLastError && (
                <SettingsBlock
                  className="py-2.5"
                  style={{ background: 'var(--status-red-soft)' }}
                >
                  <div
                    className="flex items-center gap-2 text-[12px]"
                    style={{ color: 'var(--status-red)' }}
                  >
                    <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    <span className="break-all">{gitLastError}</span>
                  </div>
                </SettingsBlock>
              )}

              <SettingsRow label={t.gitPullOnStartLabel} description={t.gitPullOnStartDesc}>
                <SettingsSwitch
                  checked={config.gitPullOnStart}
                  ariaLabel={t.gitPullOnStartLabel}
                  onToggle={() => void updateConfig({ gitPullOnStart: !config.gitPullOnStart })}
                />
              </SettingsRow>

              <SettingsRow label={t.gitAutoPushLabel} description={t.gitAutoPushDesc}>
                <SettingsSwitch
                  checked={config.gitAutoPush}
                  ariaLabel={t.gitAutoPushLabel}
                  onToggle={() => void updateConfig({ gitAutoPush: !config.gitAutoPush })}
                />
              </SettingsRow>

              {/* 可折叠近期提交记录 */}
              {gitStatus && gitStatus.recentCommits.length > 0 && (
                <SettingsBlock className="py-2.5 space-y-2">
                  <button
                    type="button"
                    onClick={() => setGitCommitsExpanded((v) => !v)}
                    className="w-full flex items-center justify-between gap-2 text-[12.5px] font-medium text-left"
                    style={{ color: 'var(--text-2)' }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <GitCommitHorizontal className="w-3.5 h-3.5" />
                      <span>{t.gitRecentCommits}</span>
                      <span className="ap-din text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                        ({Math.min(6, gitStatus.recentCommits.length)})
                      </span>
                    </span>
                    <span
                      className="inline-flex items-center gap-1 text-[11.5px]"
                      style={{ color: 'var(--accent)' }}
                    >
                      {gitCommitsExpanded ? (
                        <>
                          <span>{zh ? '收起' : 'Collapse'}</span>
                          <ChevronUp className="w-3.5 h-3.5" />
                        </>
                      ) : (
                        <>
                          <span>{zh ? '展开' : 'Expand'}</span>
                          <ChevronDown className="w-3.5 h-3.5" />
                        </>
                      )}
                    </span>
                  </button>

                  {gitCommitsExpanded && (
                    <div
                      className="rounded-[9px] px-3 py-1 ap-divide"
                      style={{ background: 'var(--bg-subtle)' }}
                    >
                      {gitStatus.recentCommits.slice(0, 6).map((c) => (
                        <div key={c.hash} className="py-1.5 flex items-center gap-2.5 text-[12px]">
                          <span
                            className="font-mono text-[11px] px-1.5 py-0.5 rounded-[4px] shrink-0"
                            style={{ background: 'var(--bg-card)', color: 'var(--accent)' }}
                          >
                            {c.hash}
                          </span>
                          <span className="truncate flex-1" style={{ color: 'var(--text-1)' }}>
                            {c.message}
                          </span>
                          <span
                            className="text-[11px] ap-din shrink-0"
                            style={{ color: 'var(--text-3)' }}
                          >
                            {c.date.slice(0, 16)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </SettingsBlock>
              )}
            </SettingsGroup>
          )}

          {/* ==================== 5. 快照与备份 ==================== */}
          {showSnapshotsGroup && (
            <SettingsGroup
              title={t.secSnapshots}
              categoryBadge={isSearching ? t.settingsCatBackup : undefined}
              onCategoryClick={() => handleSelectCategory('backup')}
            >
              <SettingsBlock className="py-2.5">
                <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
                  {t.secSnapshotsScope}
                </p>
              </SettingsBlock>

              {snapshots.length === 0 ? (
                <SettingsBlock className="py-4">
                  <p className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
                    {t.noSnapshots}
                  </p>
                </SettingsBlock>
              ) : (
                snapshots.map((snap) => {
                  const isTodaySnap = snap.dateKey === todayKey;
                  return (
                    <SettingsRow
                      key={snap.dateKey}
                      compact
                      label={
                        <>
                          <span className="font-semibold ap-din">{snap.dateKey}</span>
                          {isTodaySnap && (
                            <span
                              className="px-1.5 py-0.5 rounded-full text-[10.5px] font-medium"
                              style={{
                                background: 'var(--accent-soft)',
                                color: 'var(--accent)',
                              }}
                            >
                              {zh ? '今天' : 'Today'}
                            </span>
                          )}
                          <span
                            className="text-[12px] font-normal ap-din"
                            style={{ color: 'var(--text-3)' }}
                          >
                            ({snap.fileCount} {zh ? '个分片' : 'files'})
                          </span>
                        </>
                      }
                    >
                      <button
                        type="button"
                        onClick={() => setRestoreKey(snap.dateKey)}
                        className="ap-btn ap-btn-sm"
                      >
                        {t.restoreBtn}
                      </button>
                    </SettingsRow>
                  );
                })
              )}
            </SettingsGroup>
          )}

          {showBackupGroup && (
            <SettingsGroup
              title={t.secBackup}
              categoryBadge={isSearching ? t.settingsCatBackup : undefined}
              onCategoryClick={() => handleSelectCategory('backup')}
            >
              <SettingsRow
                label={t.exportJsonBtn}
                description={
                  <>
                    <span>{t.settingsExportDesc}</span>
                    {lastExportAt && (
                      <span className="ml-1.5 ap-din">
                        ({zh ? '上次导出：' : 'Last: '}
                        {formatDate(new Date(lastExportAt))})
                      </span>
                    )}
                  </>
                }
              >
                <button
                  type="button"
                  onClick={() => void handleExportJson()}
                  className="ap-btn ap-btn-primary ap-btn-sm"
                >
                  <Download className="w-3.5 h-3.5" />
                  {t.exportJsonBtn}
                </button>
              </SettingsRow>

              <SettingsRow label={t.importJsonBtn} description={t.settingsImportDesc}>
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="ap-btn ap-btn-sm"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {t.importJsonBtn}
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={handleFileChange}
                />
              </SettingsRow>

              <SettingsRow label={t.cleanupOrphansBtn} description={t.settingsOrphansDesc}>
                <button
                  type="button"
                  onClick={() => void cleanupOrphanAttachments()}
                  className="ap-btn ap-btn-sm"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  {t.cleanupOrphansBtn}
                </button>
              </SettingsRow>
            </SettingsGroup>
          )}

          {/* 高危操作区（独立物理隔离防误触） */}
          {showDangerGroup && (
            <SettingsGroup
              danger
              title={t.settingsDangerZone}
              categoryBadge={isSearching ? t.settingsCatBackup : undefined}
              onCategoryClick={() => handleSelectCategory('backup')}
            >
              <SettingsRow danger label={t.wipeAllBtn} description={t.settingsWipeDesc}>
                <button
                  type="button"
                  onClick={() => setConfirmWipe(true)}
                  className="ap-btn ap-btn-danger ap-btn-sm"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {t.wipeAllBtn}
                </button>
              </SettingsRow>
            </SettingsGroup>
          )}

          {/* ==================== 6. 智能体接入 ==================== */}
          {showMcpGroup && (
            <McpAgentSettingsPanel
              searchQuery={trimmedQuery}
              categoryBadge={isSearching ? t.settingsCatAgent : undefined}
              onCategoryClick={() => handleSelectCategory('agent')}
            />
          )}

          {/* ==================== 7. 更新与关于 ==================== */}
          {showAboutGroup && (
            <SettingsGroup
              id="settings-update-section"
              title={t.secUpdate}
              categoryBadge={isSearching ? t.settingsCatAbout : undefined}
              onCategoryClick={() => handleSelectCategory('about')}
            >
              {/* 品牌关于铭牌头 */}
              <SettingsBlock className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <img
                    src="/app-icon.png"
                    alt="Anchor"
                    className="w-[52px] h-[52px] rounded-[13px] shrink-0 object-cover"
                    style={{ border: '0.5px solid var(--hairline)' }}
                  />
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="text-[16px] font-bold tracking-[-0.01em]"
                        style={{ color: 'var(--text-1)' }}
                      >
                        Anchor
                      </span>
                      <span
                        className="ap-pill text-[11px] font-semibold ap-din"
                        style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                      >
                        v{APP_VERSION}
                      </span>
                      {updateState.status === 'up-to-date' && (
                        <span
                          className="ap-pill"
                          style={{
                            background: 'var(--status-green-soft)',
                            color: 'var(--status-green)',
                          }}
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          {t.alreadyLatest}
                        </span>
                      )}
                    </div>
                    <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                      {t.aboutProductDesc}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={
                    updateState.status === 'checking' ||
                    updateState.status === 'downloading' ||
                    updateState.status === 'ready'
                  }
                  onClick={() => void checkForUpdates(false)}
                  className="ap-btn ap-btn-sm disabled:opacity-50 shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      updateState.status === 'checking' ? 'animate-spin' : ''
                    }`}
                  />
                  {checkUpdateBtnLabel}
                </button>
              </SettingsBlock>

              {config.ignoredUpdateVersion && (
                <SettingsRow
                  compact
                  label={
                    <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>
                      {t.updateSkippedNotice(config.ignoredUpdateVersion)}
                    </span>
                  }
                >
                  <button
                    type="button"
                    onClick={() => void clearIgnoredUpdateVersion()}
                    className="text-[12px] font-medium hover:underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    {t.updateClearSkipped}
                  </button>
                </SettingsRow>
              )}

              {(updateState.status === 'available' || updateState.status === 'downloading') && (
                <SettingsBlock
                  className="space-y-3"
                  style={{ background: 'var(--accent-soft)' }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold"
                      style={{ color: 'var(--accent)' }}
                    >
                      <ArrowUpCircle className="w-4 h-4 shrink-0" />
                      {t.newVersionFound(updateState.version)}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void storageApi.openExternalUrl(updateState.fallbackUrl)}
                        className="ap-btn ap-btn-sm"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {t.openReleaseFallbackBtn}
                      </button>
                      {desktop && (
                        <button
                          type="button"
                          disabled={updateState.status === 'downloading'}
                          onClick={() => void downloadAndInstallUpdate()}
                          className="ap-btn ap-btn-primary ap-btn-sm disabled:opacity-60"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {updateState.status === 'downloading'
                            ? t.downloadingUpdate
                            : t.downloadUpdateBtn}
                        </button>
                      )}
                    </div>
                  </div>

                  {updateState.status === 'downloading' && (
                    <div className="space-y-1.5">
                      <div
                        className="h-2 w-full rounded-full overflow-hidden"
                        style={{ background: 'var(--bg-card)' }}
                      >
                        <div
                          className="h-full rounded-full transition-all duration-200"
                          style={{
                            width: `${Math.max(4, updateState.percent)}%`,
                            background: 'var(--accent)',
                          }}
                        />
                      </div>
                      <div
                        className="flex items-center justify-between text-[11.5px] ap-din"
                        style={{ color: 'var(--text-2)' }}
                      >
                        <span>
                          {formatBytesMb(updateState.downloadedBytes)}
                          {updateState.totalBytes
                            ? ` / ${formatBytesMb(updateState.totalBytes)}`
                            : ''}
                        </span>
                        <span className="font-semibold">{updateState.percent}%</span>
                      </div>
                    </div>
                  )}

                  {updateState.body && (
                    <div
                      className="rounded-[9px] px-3.5 py-2.5 max-h-[200px] overflow-y-auto text-[12.5px]"
                      style={{ background: 'var(--bg-card)' }}
                    >
                      <RichTextView markdown={updateState.body} />
                    </div>
                  )}
                </SettingsBlock>
              )}

              {updateState.status === 'ready' && (
                <SettingsBlock style={{ background: 'var(--status-green-soft)' }}>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div
                      className="flex items-center gap-2 text-[13px] font-medium"
                      style={{ color: 'var(--status-green)' }}
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{t.installReadyMsg}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void relaunchToApplyUpdate()}
                      className="ap-btn ap-btn-primary ap-btn-sm"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      {t.relaunchNowBtn}
                    </button>
                  </div>
                </SettingsBlock>
              )}

              {updateState.status === 'error' && (
                <SettingsBlock
                  className="space-y-2.5"
                  style={{ background: 'var(--status-orange-soft)' }}
                >
                  <div
                    className="flex items-start gap-2 text-[12px]"
                    style={{ color: 'var(--status-orange)' }}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="break-all">
                      {zh ? '更新检查或下载失败：' : 'Update failed: '}
                      {updateState.error}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void checkForUpdates(false)}
                      className="ap-btn ap-btn-sm"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      {t.retryUpdateBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() => void storageApi.openExternalUrl(updateState.fallbackUrl)}
                      className="ap-btn ap-btn-sm"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      {t.openReleaseFallbackBtn}
                    </button>
                  </div>
                </SettingsBlock>
              )}

              <SettingsRow
                label={t.aboutWebsiteBtn}
                description={
                  <span className="font-mono text-[11.5px]">{WEBSITE_URL}</span>
                }
              >
                <button
                  type="button"
                  onClick={() => void storageApi.openExternalUrl(WEBSITE_URL)}
                  className="ap-btn ap-btn-sm"
                >
                  <Globe className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                  <span>{t.aboutWebsiteBtn}</span>
                  <ExternalLink className="w-3 h-3 opacity-70" />
                </button>
                <button
                  type="button"
                  onClick={() => void storageApi.openExternalUrl(REPO_URL)}
                  className="ap-btn ap-btn-sm"
                >
                  <GitBranch className="w-3.5 h-3.5" />
                  <span>{t.aboutGithubBtn}</span>
                  <ExternalLink className="w-3 h-3 opacity-70" />
                </button>
              </SettingsRow>

              <SettingsBlock className="py-2.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                <span style={{ color: 'var(--text-3)' }}>{t.copyrightText}</span>
                <span style={{ color: 'var(--text-3)' }}>{t.updateAutoCheckHint}</span>
              </SettingsBlock>
            </SettingsGroup>
          )}
        </div>
      </div>

      {/* 存储切换、目录切换、导入合并与快照/清空确认弹窗 */}
      <ChoiceDialog<'none' | 'copy_current'>
        open={!!pendingStorageMode}
        title={t.storageSwitchTitle(pendingStorageMode === 'git')}
        body={
          pendingStorageMode
            ? t.storageSwitchBody(
                pendingStorageMode === 'git',
                pendingStorageMode === 'git'
                  ? config.gitDataDir || 'Anchor-Git'
                  : config.localDataDir || 'Anchor',
              )
            : ''
        }
        cancelLabel={t.cancel}
        options={[
          { value: 'none', label: t.storageSwitchDirect, primary: true },
          { value: 'copy_current', label: t.storageSwitchMigrate },
        ]}
        onSelect={(migration) => {
          if (pendingStorageMode) void switchStorageMode(pendingStorageMode, migration);
          setPendingStorageMode(null);
        }}
        onCancel={() => setPendingStorageMode(null)}
      />

      <ChoiceDialog<'use_existing' | 'copy_current'>
        open={!!pendingDir}
        title={t.switchDirBtn}
        body={(() => {
          if (!pendingDir) return '';
          if (zh) {
            return `即将切换数据目录至：\n${pendingDir}\n\n请选择「使用目标目录已有数据」（适合同步另一台电脑的数据）或「迁移当前数据到新目录」。`;
          }
          return `Switch data folder to:\n${pendingDir}\n\nLoad existing files there, or copy your current workspace into it?`;
        })()}
        cancelLabel={t.cancel}
        options={[
          {
            value: 'use_existing',
            label: zh ? '使用目标目录数据' : 'Use existing folder',
            primary: true,
          },
          {
            value: 'copy_current',
            label: zh ? '迁移当前数据过去' : 'Copy current data',
          },
        ]}
        onSelect={(mode) => {
          if (pendingDir) void switchDataDir(pendingDir, mode);
          setPendingDir(null);
        }}
        onCancel={() => setPendingDir(null)}
      />

      <ChoiceDialog<'merge' | 'replace'>
        open={!!pendingImport}
        title={t.importJsonBtn}
        body={
          zh
            ? '请选择导入方式：「合并」将按记录 ID 保留最新修改；「覆盖」会完全替换为备份文件内容。'
            : 'Choose Merge (keep latest by record ID) or Replace (overwrite current workspace).'
        }
        cancelLabel={t.cancel}
        options={[
          { value: 'merge', label: zh ? '智能合并' : 'Merge', primary: true },
          { value: 'replace', label: zh ? '完全覆盖' : 'Replace', danger: true },
        ]}
        onSelect={(mode) => {
          if (pendingImport) importBackup(pendingImport, mode);
          setPendingImport(null);
        }}
        onCancel={() => setPendingImport(null)}
      />

      <ConfirmDialog
        open={!!restoreKey}
        title={t.restoreBtn}
        body={(() => {
          if (!restoreKey) return '';
          if (zh) {
            return `确定恢复至 ${restoreKey} 的自动快照？恢复前会自动备份当前实时数据。`;
          }
          return `Restore snapshot from ${restoreKey}? Current data will be backed up first.`;
        })()}
        confirmLabel={t.confirm}
        cancelLabel={t.cancel}
        onConfirm={() => {
          if (restoreKey) void restoreSnapshot(restoreKey);
          setRestoreKey(null);
        }}
        onCancel={() => setRestoreKey(null)}
      />

      <ConfirmDialog
        open={confirmWipe}
        title={t.wipeAllBtn}
        body={
          zh
            ? '这将清空全部待办、项目、灵感与桌面便签（已打开的便签窗口会自动关闭，删除记录将在 3 天后自动彻底清理；知识库文档与每日自动快照仍会保留）。确定继续？'
            : 'This clears all active tasks, projects, notes, and sticky notes (open sticky windows will close and deletion tombstones are purged after 3 days; Knowledge Base docs and daily snapshots remain intact). Continue?'
        }
        confirmLabel={t.wipeAllBtn}
        cancelLabel={t.cancel}
        danger
        onConfirm={() => {
          wipeAllData();
          setConfirmWipe(false);
        }}
        onCancel={() => setConfirmWipe(false)}
      />
    </div>
  );
}
