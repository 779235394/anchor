import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { relaunch } from '@tauri-apps/plugin-process';
import {
  Camera,
  CheckCircle2,
  ClipboardList,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  PinOff,
  Plus,
  RefreshCw,
  RotateCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  CLIPBOARD_MAX_SIZE_OPTIONS,
  CLIPBOARD_RETENTION_OPTIONS,
  formatByteSize,
  type ClipboardStats,
} from '@/domain/clipboard';
import type { MacosPermissionsStatus } from '@/domain/screenshot';
import {
  TRANSLATION_LANGUAGES,
  getTranslationLanguageLabel,
  type TranslationDownloadProgress,
  type TranslationEngineInfo,
  type TranslationLangCode,
  type TranslationLangPackStatus,
  type TranslationTargetPref,
} from '@/domain/screenshotOcr';
import type { ClipboardRetention } from '@/domain/types';
import { ShortcutRecorder } from '@/components/ShortcutRecorder';
import { GlassSelect } from '@/components/GlassSelect';
import { ConfirmDialog } from '@/components/Dialogs';
import {
  SettingsBlock,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
  matchesSettingsQuery,
} from '@/components/settings/SettingsPrimitives';
import { clipboardApi } from '@/services/clipboard';
import { screenshotApi } from '@/services/screenshot';
import { screenshotOcrApi } from '@/services/screenshotOcr';
import {
  defaultClipboardShortcut,
  defaultScreenshotShortcut,
  isMacPlatform,
  isTauriRuntime,
  storageApi,
} from '@/services/storage';
import { flushRegisteredBeforeHooks, useWorkbenchStore } from '@/store/workbenchStore';
import { isImeComposing, useDialogA11y } from '@/hooks/useDialogA11y';

const CACHE_GROUP_KEYWORDS =
  '剪贴板 缓存 容量 保留时长 忽略应用 黑名单 密码管理器 1Password 清理缓存 clipboard cache retention limit ignored apps blacklist clear';
const TRANSLATE_GROUP_KEYWORDS =
  '截图 贴图 文字提取 提字 离线翻译 语言包 英语 日语 韩语 法语 德语 西班牙语 俄语 繁体中文 screenshot pin ocr offline translation language pack';
const PERM_GROUP_KEYWORDS =
  '系统权限 屏幕录制 辅助功能 授权 重置旧记录 重启生效 macos permission screen recording accessibility tcc reset';

/** 判断搜索关键词是否命中「剪贴板与截图」板块下的任意分组 */
export function matchesClipboardSettingsQuery(query: string, isMac: boolean): boolean {
  if (matchesSettingsQuery(query, CACHE_GROUP_KEYWORDS)) return true;
  if (matchesSettingsQuery(query, TRANSLATE_GROUP_KEYWORDS)) return true;
  if (isMac && matchesSettingsQuery(query, PERM_GROUP_KEYWORDS)) return true;
  return false;
}

/** 格式化单语种离线翻译包的状态文案（替代原本多层嵌套三元表达式） */
function formatLangPackStatusText(opts: {
  zh: boolean;
  isDownloading: boolean;
  pct: number;
  isHub: boolean;
  installed: boolean;
  sizeLabel: string | null;
}): string {
  if (opts.isDownloading) {
    if (opts.zh) return `下载中 ${opts.pct}%`;
    return `Downloading ${opts.pct}%`;
  }
  if (opts.isHub) {
    if (opts.zh) return '内置中转枢纽';
    return 'Built-in Hub';
  }
  if (opts.installed) {
    const base = opts.zh ? '已就绪' : 'Ready';
    if (opts.sizeLabel) return `${base} · ${opts.sizeLabel}`;
    return base;
  }
  const base = opts.zh ? '未下载' : 'Not installed';
  if (opts.sizeLabel) return `${base} · ${opts.sizeLabel}`;
  return base;
}

export interface ClipboardAndScreenshotSettingsProps {
  /** 按板块渲染：shortcuts 仅输出剪贴板与截图 2 行热键；clipboard_screenshot 输出缓存、翻译与系统权限分组 */
  section?: 'shortcuts' | 'clipboard_screenshot' | 'all';
  /** 是否以无额外外框形式融入父容器 */
  frameless?: boolean;
  /** 全局设置搜索关键词 */
  searchQuery?: string;
  /** 搜索过滤态下展示的所属分类微胶囊 */
  categoryBadge?: string;
  /** 点击所属分类微胶囊切回该分类 */
  onCategoryClick?: () => void;
}

/**
 * 剪贴板历史、区域截图离线翻译与苹果桌面端权限设置组件：
 * 采用统一 SettingsGroup / SettingsRow / SettingsSwitch 实色分组规范，零卡片套卡片。
 */
export const ClipboardAndScreenshotSettingsCard: React.FC<ClipboardAndScreenshotSettingsProps> = ({
  section = 'all',
  searchQuery = '',
  categoryBadge,
  onCategoryClick,
}) => {
  const config = useWorkbenchStore((s) => s.config);
  const updateConfig = useWorkbenchStore((s) => s.updateConfig);
  const updateClipboardShortcut = useWorkbenchStore((s) => s.updateClipboardShortcut);
  const updateScreenshotShortcut = useWorkbenchStore((s) => s.updateScreenshotShortcut);
  const flushPendingWrites = useWorkbenchStore((s) => s.flushPendingWrites);
  const pushToast = useWorkbenchStore((s) => s.pushToast);

  const desktop = isTauriRuntime();
  const isMac = desktop && isMacPlatform();
  const zh = config.lang === 'zh';

  const [stats, setStats] = useState<ClipboardStats | null>(null);
  const [perms, setPerms] = useState<MacosPermissionsStatus | null>(null);
  const [permExpanded, setPermExpanded] = useState(false);
  const [resettingKind, setResettingKind] = useState<'screen' | 'accessibility' | null>(null);
  const [confirmScreenReset, setConfirmScreenReset] = useState(false);
  const [relaunching, setRelaunching] = useState(false);
  const [clearModalOpen, setClearModalOpen] = useState(false);

  useDialogA11y(clearModalOpen, () => setClearModalOpen(false));
  const [clearIncludeFavorites, setClearIncludeFavorites] = useState(false);
  const [manualAppInput, setManualAppInput] = useState('');
  const [translateInfo, setTranslateInfo] = useState<TranslationEngineInfo | null>(null);
  const [langPacks, setLangPacks] = useState<TranslationLangPackStatus[]>([]);
  const [loadingPacks, setLoadingPacks] = useState(false);
  const [busyPackLang, setBusyPackLang] = useState<TranslationLangCode | null>(null);
  const [downloadProgressMap, setDownloadProgressMap] = useState<
    Record<string, TranslationDownloadProgress>
  >({});

  const clipboardEnabled = config.clipboardEnabled ?? true;
  const clipboardShortcut = config.clipboardShortcut || defaultClipboardShortcut();
  const clipboardRetention: ClipboardRetention = config.clipboardRetention || '7d';
  const clipboardMaxSizeMb = config.clipboardMaxSizeMb ?? 500;
  const ignoredApps = config.clipboardIgnoredApps ?? [];
  const screenshotEnabled = config.screenshotEnabled ?? true;
  const screenshotShortcut = config.screenshotShortcut || defaultScreenshotShortcut();
  const translateTargetPref: TranslationTargetPref =
    config.screenshotTranslateTargetLang || 'auto';

  /** 刷新离线翻译引擎信息与语言包列表状态 */
  const refreshTranslatePacks = useCallback(async () => {
    if (!desktop) return;
    setLoadingPacks(true);
    try {
      const [info, packs] = await Promise.all([
        screenshotOcrApi.getEngineInfo(true).catch(() => null),
        screenshotOcrApi.listLangPacks().catch(() => []),
      ]);
      if (info) setTranslateInfo(info);
      setLangPacks(packs);
    } finally {
      setLoadingPacks(false);
    }
  }, [desktop]);

  /** 刷新剪贴板实时缓存统计与苹果桌面端权限状态 */
  const refreshStatsAndPerms = useCallback(async () => {
    if (!desktop) return;
    const [st, pm] = await Promise.all([
      clipboardApi.getStats().catch(() => null),
      clipboardApi.checkMacosPermissions().catch(() => null),
    ]);
    if (st) setStats(st);
    if (pm) setPerms(pm);
  }, [desktop]);

  useEffect(() => {
    void refreshStatsAndPerms();
    void refreshTranslatePacks();
    let unlisten: (() => void) | null = null;
    let unlistenProgress: (() => void) | null = null;
    clipboardApi.onUpdated((next) => setStats(next)).then((fn) => {
      unlisten = fn;
    });
    screenshotOcrApi
      .onDownloadProgress((prog) => {
        setDownloadProgressMap((prev) => {
          if (prog.phase === 'done' || prog.phase === 'cancelled' || prog.phase === 'error') {
            const next = { ...prev };
            delete next[prog.lang];
            return next;
          }
          return { ...prev, [prog.lang]: prog };
        });
        if (prog.phase === 'done') {
          void refreshTranslatePacks();
        }
      })
      .then((fn) => {
        unlistenProgress = fn;
      });
    return () => {
      unlisten?.();
      unlistenProgress?.();
    };
  }, [refreshStatsAndPerms, refreshTranslatePacks]);

  /** 下载或拉起系统安装指定语种的离线翻译包 */
  const handleDownloadPack = async (langCode: TranslationLangCode) => {
    if (!desktop) return;
    setBusyPackLang(langCode);
    try {
      if (translateInfo?.engine === 'macos_native') {
        const partner: TranslationLangCode = langCode === 'zh-Hans' ? 'en' : 'zh-Hans';
        const res = await screenshotOcrApi.requestMacosDownload(langCode, partner, false);
        if (res.ok) {
          pushToast(
            zh
              ? `「${getTranslationLanguageLabel(langCode, false)}」系统翻译语言包已就绪`
              : `${getTranslationLanguageLabel(langCode, true)} language pack is ready`,
          );
        } else if (!res.cancelled && res.error) {
          pushToast(res.error);
        }
        await refreshTranslatePacks();
        return;
      }

      await screenshotOcrApi.downloadLangPack(langCode);
      pushToast(
        zh
          ? `「${getTranslationLanguageLabel(langCode, false)}」离线语言包下载完成`
          : `Downloaded ${getTranslationLanguageLabel(langCode, true)} offline pack`,
      );
      await refreshTranslatePacks();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPackLang(null);
    }
  };

  /** 删除本地 Bergamot 离线语言包释放磁盘空间 */
  const handleDeletePack = async (langCode: TranslationLangCode) => {
    if (!desktop) return;
    setBusyPackLang(langCode);
    try {
      await screenshotOcrApi.deleteLangPack(langCode);
      pushToast(
        zh
          ? `已删除「${getTranslationLanguageLabel(langCode, false)}」离线语言包`
          : `Deleted ${getTranslationLanguageLabel(langCode, true)} offline pack`,
      );
      await refreshTranslatePacks();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPackLang(null);
    }
  };

  /** 获取缓存保留时长选项的本地化标签 */
  const retentionLabel = (key: ClipboardRetention): string => {
    if (zh) {
      return {
        '24h': '保留 24 小时',
        '3d': '保留 3 天',
        '7d': '保留 7 天（默认）',
        '14d': '保留 14 天',
        '30d': '保留 30 天',
        session: '仅本次会话（退出时清空非收藏）',
      }[key];
    }
    return {
      '24h': '24 Hours',
      '3d': '3 Days',
      '7d': '7 Days (Default)',
      '14d': '14 Days',
      '30d': '30 Days',
      session: 'This Session Only (clear non-starred on exit)',
    }[key];
  };

  /** 切换指定应用在剪贴板忽略黑名单中的状态 */
  const handleToggleIgnoredApp = async (pattern: string) => {
    const clean = pattern.trim();
    if (!clean) return;
    const exists = ignoredApps.some((a) => a.toLowerCase() === clean.toLowerCase());
    const next = exists
      ? ignoredApps.filter((a) => a.toLowerCase() !== clean.toLowerCase())
      : [...ignoredApps, clean];
    await updateConfig({ clipboardIgnoredApps: next });
  };

  /** 手动输入添加忽略的应用名或包标识 */
  const handleAddManualIgnored = async () => {
    const clean = manualAppInput.trim();
    if (!clean) return;
    if (!ignoredApps.some((a) => a.toLowerCase() === clean.toLowerCase())) {
      await updateConfig({ clipboardIgnoredApps: [...ignoredApps, clean] });
    }
    setManualAppInput('');
  };

  /** 执行确认后的剪贴板本地缓存清理 */
  const handleConfirmClear = async () => {
    const removed = await clipboardApi.clearHistory(clearIncludeFavorites);
    setClearModalOpen(false);
    setClearIncludeFavorites(false);
    await refreshStatsAndPerms();
    pushToast(
      zh ? `已清理 ${removed} 条剪贴板本地缓存` : `Cleared ${removed} cached clipboard items`,
    );
  };

  /** 触发苹果桌面端系统隐私授权请求并在短暂延迟后刷新状态 */
  const handleRequestPermission = async (kind: 'screen' | 'accessibility') => {
    await clipboardApi.requestMacosPermission(kind);
    window.setTimeout(() => void refreshStatsAndPerms(), 600);
  };

  /** 执行重置 macOS 权限前先完成全窗（含知识库与桌面便签）草稿刷盘 */
  const executeResetPermission = async (kind: 'screen' | 'accessibility') => {
    if (!desktop || resettingKind) return;
    setResettingKind(kind);
    try {
      await flushRegisteredBeforeHooks();
      await flushPendingWrites();
      try {
        await storageApi.flushAllWindows(false);
      } catch {
        // 跨窗刷盘异常不阻断权限重置
      }
      await clipboardApi.resetMacosPermission(kind);
      await refreshStatsAndPerms();
      if (kind === 'screen') {
        pushToast(
          zh
            ? '已清除旧版屏幕录制权限记录，请重新点击「弹出授权」或在系统设置中开启后重启 Anchor'
            : 'Cleared stale Screen Recording record. Click Request or re-enable in System Settings, then relaunch Anchor.',
        );
      } else {
        pushToast(
          zh
            ? '已清除旧版辅助功能权限记录，请重新点击「弹出授权」或在系统设置中开启'
            : 'Cleared stale Accessibility record. Click Request or re-enable in System Settings.',
        );
      }
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err));
    } finally {
      setResettingKind(null);
    }
  };

  /** 点击重置权限按钮：屏幕录制权限重置可能触发 macOS 强杀进程，需先弹窗二次确认 */
  const handleResetPermission = (kind: 'screen' | 'accessibility') => {
    if (!desktop || resettingKind) return;
    if (kind === 'screen') {
      setConfirmScreenReset(true);
      return;
    }
    void executeResetPermission(kind);
  };

  /** 重启应用使权限生效前先执行全窗刷盘，防止丢失内存草稿 */
  const handleRelaunchForPermissions = async () => {
    if (!desktop || relaunching) return;
    setRelaunching(true);
    try {
      await flushRegisteredBeforeHooks();
      await flushPendingWrites();
      try {
        await storageApi.flushAllWindows(false);
      } catch {
        // 忽略跨窗刷盘异常继续重启
      }
      await relaunch();
    } catch {
      setRelaunching(false);
    }
  };

  const showShortcutsPart = section === 'all' || section === 'shortcuts';
  const showDetailPart = section === 'all' || section === 'clipboard_screenshot';

  // 仅渲染四合一热键矩阵中的剪贴板与截图两行（直接嵌入父级 SettingsGroup 表面）
  if (showShortcutsPart && !showDetailPart) {
    return (
      <>
        <SettingsRow
          icon={<ClipboardList className="w-4 h-4" />}
          label={zh ? '剪贴板悬链晾衣绳' : 'Clipboard Clothesline'}
          description={
            zh
              ? '呼出屏幕顶部文本与图片复制历史浮窗'
              : 'Toggle top-edge clipboard history overlay'
          }
        >
          <ShortcutRecorder
            compact
            value={clipboardShortcut}
            defaultValue={defaultClipboardShortcut()}
            disabled={!clipboardEnabled}
            lang={config.lang}
            onChange={(next) => updateClipboardShortcut(next, clipboardEnabled)}
          />
          <button
            type="button"
            disabled={!desktop}
            onClick={() => void clipboardApi.toggleWindow()}
            className="ap-btn ap-btn-sm min-w-[92px]"
          >
            {zh ? '呼出晾衣绳' : 'Clothesline'}
          </button>
          <SettingsSwitch
            checked={clipboardEnabled}
            ariaLabel={zh ? '启用剪贴板历史' : 'Enable Clipboard History'}
            onToggle={() => void updateClipboardShortcut(clipboardShortcut, !clipboardEnabled)}
          />
        </SettingsRow>

        <SettingsRow
          icon={<Camera className="w-4 h-4" />}
          label={zh ? '瞬时智能区域截图' : 'Area Screenshot & Screen Pins'}
          description={
            zh
              ? '零闪烁冻结屏幕、窗口智能预选、原位提字与跨全屏贴图'
              : 'Instant screen freeze, window snap, inline OCR & floating pins'
          }
        >
          <ShortcutRecorder
            compact
            value={screenshotShortcut}
            defaultValue={defaultScreenshotShortcut()}
            disabled={!screenshotEnabled}
            lang={config.lang}
            onChange={(next) => updateScreenshotShortcut(next, screenshotEnabled)}
          />
          <button
            type="button"
            disabled={!desktop}
            onClick={() => void screenshotApi.startScreenshot()}
            className="ap-btn ap-btn-sm min-w-[92px]"
          >
            {zh ? '立即截图' : 'Capture'}
          </button>
          <SettingsSwitch
            checked={screenshotEnabled}
            ariaLabel={zh ? '启用区域截图快捷键' : 'Enable Screenshot Shortcut'}
            onToggle={() =>
              void updateScreenshotShortcut(screenshotShortcut, !screenshotEnabled)
            }
          />
        </SettingsRow>
      </>
    );
  }

  const q = searchQuery.trim();
  const showCacheGroup = !q || matchesSettingsQuery(q, CACHE_GROUP_KEYWORDS);
  const showTranslateGroup = !q || matchesSettingsQuery(q, TRANSLATE_GROUP_KEYWORDS);
  const showPermGroup = isMac && (!q || matchesSettingsQuery(q, PERM_GROUP_KEYWORDS));

  if (!showCacheGroup && !showTranslateGroup && !showPermGroup) {
    return null;
  }

  // 计算剪贴板双段水位条百分比（普通缓存 + 收藏豁免缓存）
  const maxBytes = clipboardMaxSizeMb * 1024 * 1024;
  const totalBytes = stats?.totalBytes ?? 0;
  const favBytes = stats?.favoriteBytes ?? 0;
  const nonFavBytes = Math.max(0, totalBytes - favBytes);
  const nonFavPct = maxBytes > 0 ? Math.min(100, Math.round((nonFavBytes / maxBytes) * 100)) : 0;
  const favPct =
    maxBytes > 0 && favBytes > 0
      ? Math.min(100 - nonFavPct, Math.max(1.5, Math.round((favBytes / maxBytes) * 100)))
      : 0;
  const limitLabel = clipboardMaxSizeMb >= 1024 ? '1 GB' : `${clipboardMaxSizeMb} MB`;

  let translateEngineDesc = zh
    ? '英语为内置枢纽，下载任意单语种包即可 100% 本机离线双向互译'
    : 'English built-in hub; download any pack for 100% offline bidirectional translation';
  if (translateInfo?.engine === 'macos_native') {
    translateEngineDesc = zh
      ? '当前调用 macOS 系统设备端离线语言包，数据 100% 不出本机'
      : 'Using macOS on-device offline Translation packs (100% local)';
  }

  const allPermsReady = Boolean(perms?.screenRecording && perms?.accessibility);
  const showExpandedPermRows = !allPermsReady || permExpanded || Boolean(q);

  let screenPermText = zh ? '● 未授权' : '● Needed';
  if (perms?.screenRecording) {
    screenPermText = zh ? '● 已授权' : '● Granted';
  }
  let accessPermText = zh ? '● 未授权' : '● Needed';
  if (perms?.accessibility) {
    accessPermText = zh ? '● 已授权' : '● Granted';
  }

  let winOcrListText = zh ? '检测中' : 'detecting';
  if (translateInfo?.windowsOcrLanguages.length) {
    winOcrListText = translateInfo.windowsOcrLanguages.join(', ');
  }

  return (
    <div className="space-y-6">
      {/* 分组 1：剪贴板本地缓存与隐私过滤 */}
      {showCacheGroup && (
        <SettingsGroup
          title={zh ? '剪贴板缓存与隐私过滤' : 'Clipboard Cache & Privacy'}
          categoryBadge={categoryBadge}
          onCategoryClick={onCategoryClick}
          hint={zh ? '本机缓存隔离 · 不入 Git' : 'Local cache only · Never in Git'}
        >
          {/* 双段容量水位仪表面板 */}
          <SettingsBlock className="space-y-2.5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <div className="text-[13.5px] font-semibold" style={{ color: 'var(--text-1)' }}>
                  <span className="ap-din">{formatByteSize(totalBytes)}</span>
                  <span className="font-normal" style={{ color: 'var(--text-3)' }}>
                    {' / '}
                    <span className="ap-din">{limitLabel}</span>
                    {' · '}
                    {zh ? '共 ' : ''}
                    <span className="ap-din">{stats?.totalCount ?? 0}</span>
                    {zh ? ' 条' : ' items'}
                  </span>
                </div>
                <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                  {zh
                    ? `含收藏 ${stats?.favoriteCount ?? 0} 条（${formatByteSize(favBytes)}，永久豁免自动过期）`
                    : `${stats?.favoriteCount ?? 0} starred (${formatByteSize(favBytes)}, exempt from expiry)`}
                </div>
                {stats?.cacheDir && (
                  <div
                    className="text-[11px] font-mono truncate max-w-[460px]"
                    style={{ color: 'var(--text-3)' }}
                  >
                    {stats.cacheDir}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={!desktop}
                  onClick={() => void clipboardApi.openCacheDir()}
                  className="ap-btn ap-btn-sm"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  {zh ? '打开缓存目录' : 'Open Cache'}
                </button>
                <button
                  type="button"
                  disabled={!desktop}
                  onClick={() => {
                    setClearIncludeFavorites(false);
                    setClearModalOpen(true);
                  }}
                  className="ap-btn ap-btn-danger ap-btn-sm"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {zh ? '一键清理' : 'Clear Cache'}
                </button>
              </div>
            </div>

            <div
              className="w-full h-[6px] rounded-full overflow-hidden flex"
              style={{ background: 'var(--bg-muted)' }}
            >
              <div
                className="h-full transition-all duration-300"
                style={{ width: `${nonFavPct}%`, background: 'var(--accent)' }}
              />
              <div
                className="h-full transition-all duration-300"
                style={{ width: `${favPct}%`, background: 'var(--status-orange)' }}
              />
            </div>
          </SettingsBlock>

          <SettingsRow
            label={zh ? '本地缓存保留时长' : 'Cache Retention'}
            description={
              zh
                ? '仅收录纯文本与图像，自动跳过文件复制与密码管理器'
                : 'Records plain text & images only; skips file copies & password managers'
            }
          >
            <GlassSelect
              value={clipboardRetention}
              onChange={(nextVal) =>
                void updateConfig({
                  clipboardRetention: nextVal as ClipboardRetention,
                })
              }
              ariaLabel={zh ? '本地缓存保留时长' : 'Cache Retention'}
              size="sm"
              align="right"
              menuMinWidth={220}
              className="min-w-[172px]"
              options={CLIPBOARD_RETENTION_OPTIONS.map((opt) => ({
                value: opt,
                label: retentionLabel(opt),
              }))}
            />
          </SettingsRow>

          <SettingsRow
            label={zh ? '非收藏缓存容量上限' : 'Non-Starred Cache Size Limit'}
            description={
              zh
                ? '超出上限时按最近最少使用顺序自动回收早期非收藏记录'
                : 'Evicts oldest non-starred records first when exceeding the limit'
            }
          >
            <GlassSelect
              value={String(clipboardMaxSizeMb)}
              onChange={(nextVal) =>
                void updateConfig({ clipboardMaxSizeMb: Number(nextVal) || 500 })
              }
              ariaLabel={zh ? '非收藏缓存容量上限' : 'Non-Starred Cache Size Limit'}
              size="sm"
              align="right"
              menuMinWidth={180}
              className="min-w-[150px]"
              options={CLIPBOARD_MAX_SIZE_OPTIONS.map((mb) => {
                const base = mb >= 1024 ? '1 GB' : `${mb} MB`;
                let suffix = '';
                if (mb === 500) {
                  suffix = zh ? '（默认）' : ' (Default)';
                }
                return { value: String(mb), label: `${base}${suffix}` };
              })}
            />
          </SettingsRow>

          {/* 忽略的应用黑名单 */}
          <SettingsBlock className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[13.5px] font-medium" style={{ color: 'var(--text-1)' }}>
                  {zh ? '忽略的应用黑名单' : 'Ignored Applications'}
                </div>
                <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                  {zh
                    ? '系统密码管理器（1Password / 钥匙串等）已默认屏蔽，可在此排除其他应用'
                    : 'Password managers are filtered automatically; add extra apps to exclude here'}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  value={manualAppInput}
                  onChange={(e) => setManualAppInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleAddManualIgnored();
                    }
                  }}
                  placeholder={
                    zh ? '应用名或 Bundle ID…' : 'App name or Bundle ID…'
                  }
                  className="ap-input h-[30px] py-0 text-[12.5px] w-[196px]"
                />
                <button
                  type="button"
                  onClick={() => void handleAddManualIgnored()}
                  className="ap-btn ap-btn-sm"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {zh ? '添加' : 'Add'}
                </button>
              </div>
            </div>

            {stats && stats.recentApps.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                  {zh ? '最近来源：' : 'Recent apps:'}
                </span>
                {stats.recentApps.slice(0, 8).map((app) => {
                  const blocked = ignoredApps.some(
                    (p) =>
                      p.toLowerCase() === app.appId.toLowerCase() ||
                      p.toLowerCase() === app.appName.toLowerCase(),
                  );
                  return (
                    <button
                      key={app.appId}
                      type="button"
                      onClick={() => void handleToggleIgnoredApp(app.appId)}
                      className="px-2.5 py-0.5 rounded-full text-[11.5px] border ap-ease cursor-pointer"
                      style={{
                        background: blocked ? 'var(--status-red-soft)' : 'var(--bg-subtle)',
                        borderColor: blocked ? 'var(--status-red)' : 'var(--hairline)',
                        color: blocked ? 'var(--status-red)' : 'var(--text-2)',
                      }}
                    >
                      {blocked ? '✕ ' : '+ '}
                      {app.appName}
                    </button>
                  );
                })}
              </div>
            )}

            {ignoredApps.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                  {zh ? '已屏蔽：' : 'Ignored:'}
                </span>
                {ignoredApps.map((app) => (
                  <span
                    key={app}
                    className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11.5px]"
                    style={{
                      background: 'var(--status-red-soft)',
                      color: 'var(--status-red)',
                    }}
                  >
                    <span>{app}</span>
                    <button
                      type="button"
                      onClick={() => void handleToggleIgnoredApp(app)}
                      className="hover:opacity-75 cursor-pointer"
                      aria-label={zh ? `移除 ${app}` : `Remove ${app}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </SettingsBlock>
        </SettingsGroup>
      )}

      {/* 分组 2：截图贴图与本地离线翻译 */}
      {showTranslateGroup && (
        <SettingsGroup
          title={zh ? '截图贴图与本地离线翻译' : 'Screen Pins & Offline Translation'}
          categoryBadge={categoryBadge}
          onCategoryClick={onCategoryClick}
        >
          <SettingsRow
            label={zh ? '默认截图翻译目标语言' : 'Default Translation Target'}
            description={translateEngineDesc}
          >
            <GlassSelect
              value={translateTargetPref}
              onChange={(nextVal) =>
                void updateConfig({
                  screenshotTranslateTargetLang: nextVal as TranslationTargetPref,
                })
              }
              ariaLabel={zh ? '默认翻译目标语言' : 'Default Translation Target'}
              size="sm"
              align="right"
              menuMinWidth={240}
              className="min-w-[196px]"
              options={[
                {
                  value: 'auto',
                  label: zh
                    ? '智能互译（中→英，其他→中）'
                    : 'Smart Auto (Chinese ⇄ English)',
                },
                ...TRANSLATION_LANGUAGES.map((item) => ({
                  value: item.code,
                  label: zh ? item.labelZh : item.labelEn,
                })),
              ]}
            />
            <button
              type="button"
              disabled={!desktop}
              onClick={() => void screenshotApi.closeAllPinWindows()}
              className="ap-btn ap-btn-sm"
            >
              <PinOff className="w-3.5 h-3.5" />
              {zh ? '关闭全部贴图' : 'Close Pins'}
            </button>
          </SettingsRow>

          {/* 离线语言包管理顶栏与 9 语种无嵌套细线网格 */}
          {desktop && (
            <SettingsBlock className="p-0">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-2)' }}>
                  {zh ? '离线翻译语言包（9 语种）' : 'Offline Language Packs (9 Languages)'}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={loadingPacks}
                    onClick={() => void refreshTranslatePacks()}
                    className="ap-btn ap-btn-sm text-[11.5px]"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingPacks ? 'animate-spin' : ''}`} />
                    {zh ? '刷新' : 'Refresh'}
                  </button>
                  {translateInfo?.engine === 'macos_native' ? (
                    <button
                      type="button"
                      onClick={() =>
                        void screenshotOcrApi.openOsLanguageSettings('macos_translation', false)
                      }
                      className="ap-btn ap-btn-sm text-[11.5px]"
                    >
                      <ExternalLink className="w-3 h-3" />
                      {zh ? '系统翻译语言' : 'System Settings'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void screenshotOcrApi.openTranslateCacheDir()}
                      className="ap-btn ap-btn-sm text-[11.5px]"
                    >
                      <FolderOpen className="w-3 h-3" />
                      {zh ? '语言包目录' : 'Cache Folder'}
                    </button>
                  )}
                </div>
              </div>

              <div
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"
                style={{ borderTop: '0.5px solid var(--hairline-soft)' }}
              >
                {TRANSLATION_LANGUAGES.map((meta, idx) => {
                  const st = langPacks.find((p) => p.lang === meta.code);
                  const installed = st?.installed ?? false;
                  const isHub = st?.isPivotHub ?? false;
                  const liveProg = downloadProgressMap[meta.code];
                  const isDownloading = Boolean(liveProg) || Boolean(st?.downloading);
                  const pct = liveProg?.percent ?? st?.progress ?? 0;
                  const isBusy = busyPackLang === meta.code;

                  let sizeLabel: string | null = null;
                  if (st?.diskBytes && installed) {
                    sizeLabel = formatByteSize(st.diskBytes);
                  } else if (meta.approxDownloadMb > 0 && translateInfo?.engine !== 'macos_native') {
                    sizeLabel = `~${meta.approxDownloadMb} MB`;
                  }

                  const statusText = formatLangPackStatusText({
                    zh,
                    isDownloading,
                    pct,
                    isHub,
                    installed,
                    sizeLabel,
                  });

                  let cellAction: React.ReactNode = null;
                  if (!isHub) {
                    if (isDownloading) {
                      cellAction = (
                        <button
                          type="button"
                          onClick={() => void screenshotOcrApi.cancelDownload(meta.code)}
                          className="ap-btn ap-btn-sm text-[11px] px-2 py-0.5"
                        >
                          {zh ? '取消' : 'Cancel'}
                        </button>
                      );
                    } else if (installed) {
                      if (translateInfo?.engine === 'local_bergamot') {
                        cellAction = (
                          <button
                            type="button"
                            disabled={isBusy}
                            title={zh ? '删除语言包释放空间' : 'Delete language pack'}
                            onClick={() => void handleDeletePack(meta.code)}
                            className="p-1 rounded-[6px] hover:opacity-80 cursor-pointer disabled:opacity-40"
                            style={{ color: 'var(--status-red)' }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        );
                      }
                    } else {
                      cellAction = (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDownloadPack(meta.code)}
                          className="ap-btn ap-btn-sm text-[11px] px-2 py-0.5"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          {zh ? '下载' : 'Get'}
                        </button>
                      );
                    }
                  }

                  return (
                    <div
                      key={meta.code}
                      className="px-4 py-2.5 flex items-center justify-between gap-2"
                      style={{
                        borderRight:
                          idx % 3 !== 2 ? '0.5px solid var(--hairline-soft)' : 'none',
                        borderBottom:
                          idx < TRANSLATION_LANGUAGES.length - 3
                            ? '0.5px solid var(--hairline-soft)'
                            : 'none',
                      }}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 text-[12.5px] font-medium truncate">
                          <span>{zh ? meta.labelZh : meta.labelEn}</span>
                          {installed && (
                            <CheckCircle2
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: 'var(--status-green)' }}
                            />
                          )}
                        </div>
                        <div
                          className="text-[11px] ap-din truncate"
                          style={{ color: 'var(--text-3)' }}
                        >
                          {statusText}
                        </div>
                      </div>
                      <div className="shrink-0 flex items-center gap-1">{cellAction}</div>
                    </div>
                  );
                })}
              </div>
            </SettingsBlock>
          )}

          {/* Windows 系统原生 OCR 语言检测 */}
          {desktop && !isMac && (
            <SettingsRow
              compact
              label={
                <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>
                  {zh
                    ? `Windows 系统 OCR 已装语种：${winOcrListText}`
                    : `Windows System OCR packs: ${winOcrListText}`}
                </span>
              }
            >
              <button
                type="button"
                onClick={() =>
                  void screenshotOcrApi.openOsLanguageSettings('windows_language', false)
                }
                className="ap-btn ap-btn-sm text-[11.5px]"
              >
                <ExternalLink className="w-3 h-3" />
                {zh ? '管理 Windows 语言包' : 'Windows Languages'}
              </button>
            </SettingsRow>
          )}
        </SettingsGroup>
      )}

      {/* 分组 3：macOS 系统权限诊断（双权限已就绪时默认折叠为清爽单行） */}
      {showPermGroup && (
        <SettingsGroup
          title={zh ? 'macOS 系统权限诊断' : 'macOS Permissions'}
          categoryBadge={categoryBadge}
          onCategoryClick={onCategoryClick}
        >
          {!showExpandedPermRows ? (
            <SettingsRow
              compact
              label={
                <>
                  <span
                    className="ap-pill"
                    style={{
                      background: 'var(--status-green-soft)',
                      color: 'var(--status-green)',
                    }}
                  >
                    {zh ? '● 已全部就绪' : '● All Granted'}
                  </span>
                  <span>
                    {zh
                      ? '屏幕录制（区域截图） · 辅助功能（点击直接粘贴）'
                      : 'Screen Recording · Accessibility (Auto-Paste)'}
                  </span>
                </>
              }
            >
              <button
                type="button"
                onClick={() => void refreshStatsAndPerms()}
                className="ap-btn ap-btn-sm"
              >
                <RefreshCw className="w-3 h-3" />
                {zh ? '刷新' : 'Refresh'}
              </button>
              <button
                type="button"
                onClick={() => setPermExpanded(true)}
                className="ap-btn ap-btn-sm"
              >
                {zh ? '展开详情' : 'Details'}
              </button>
            </SettingsRow>
          ) : (
            <>
              <SettingsRow
                label={
                  <>
                    <span>{zh ? '屏幕录制（区域截图）' : 'Screen Recording'}</span>
                    <span
                      className="ap-pill"
                      style={{
                        background: perms?.screenRecording
                          ? 'var(--status-green-soft)'
                          : 'var(--status-orange-soft)',
                        color: perms?.screenRecording
                          ? 'var(--status-green)'
                          : 'var(--status-orange)',
                      }}
                    >
                      {screenPermText}
                    </span>
                  </>
                }
              >
                {!perms?.screenRecording && (
                  <button
                    type="button"
                    onClick={() => void handleRequestPermission('screen')}
                    className="ap-btn ap-btn-primary ap-btn-sm"
                  >
                    {zh ? '弹出授权' : 'Request'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void clipboardApi.openMacosPrivacySettings('screen')}
                  className="ap-btn ap-btn-sm"
                >
                  {zh ? '系统设置' : 'Open Settings'}
                </button>
                {!perms?.screenRecording && (
                  <>
                    <button
                      type="button"
                      disabled={resettingKind !== null}
                      onClick={() => void handleResetPermission('screen')}
                      className="ap-btn ap-btn-sm"
                    >
                      {resettingKind === 'screen' && (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      )}
                      {zh ? '重置旧记录' : 'Reset Stale'}
                    </button>
                    <button
                      type="button"
                      disabled={relaunching}
                      onClick={() => void handleRelaunchForPermissions()}
                      className="ap-btn ap-btn-sm"
                    >
                      <RotateCw className={`w-3 h-3 ${relaunching ? 'animate-spin' : ''}`} />
                      {zh ? '重启生效' : 'Relaunch'}
                    </button>
                  </>
                )}
              </SettingsRow>

              <SettingsRow
                label={
                  <>
                    <span>
                      {zh ? '辅助功能（点击直接粘贴）' : 'Accessibility (Auto-Paste)'}
                    </span>
                    <span
                      className="ap-pill"
                      style={{
                        background: perms?.accessibility
                          ? 'var(--status-green-soft)'
                          : 'var(--status-orange-soft)',
                        color: perms?.accessibility
                          ? 'var(--status-green)'
                          : 'var(--status-orange)',
                      }}
                    >
                      {accessPermText}
                    </span>
                  </>
                }
              >
                {!perms?.accessibility && (
                  <button
                    type="button"
                    onClick={() => void handleRequestPermission('accessibility')}
                    className="ap-btn ap-btn-primary ap-btn-sm"
                  >
                    {zh ? '弹出授权' : 'Request'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void clipboardApi.openMacosPrivacySettings('accessibility')}
                  className="ap-btn ap-btn-sm"
                >
                  {zh ? '系统设置' : 'Open Settings'}
                </button>
                {!perms?.accessibility && (
                  <button
                    type="button"
                    disabled={resettingKind !== null}
                    onClick={() => void handleResetPermission('accessibility')}
                    className="ap-btn ap-btn-sm"
                  >
                    {resettingKind === 'accessibility' && (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    )}
                    {zh ? '重置旧记录' : 'Reset Stale'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void refreshStatsAndPerms()}
                  className="ap-btn ap-btn-sm"
                >
                  <RefreshCw className="w-3 h-3" />
                  {zh ? '刷新' : 'Refresh'}
                </button>
                {allPermsReady && !q && (
                  <button
                    type="button"
                    onClick={() => setPermExpanded(false)}
                    className="ap-btn ap-btn-sm"
                  >
                    {zh ? '收起' : 'Collapse'}
                  </button>
                )}
              </SettingsRow>

              {!allPermsReady && (
                <SettingsBlock className="py-2.5">
                  <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
                    {zh
                      ? '提示：若系统设置里 Anchor 开关已开启但此处仍显示未授权，单纯关开开关不会刷新旧版签名记录；请先点击「重置旧记录」（或在系统设置中选中 Anchor 后点列表左下角「−」移除）再重新开启。'
                      : 'Tip: If Anchor is already toggled ON in System Settings yet still shows Needed, toggling the switch will not refresh a stale signature record. Click "Reset Stale" (or select Anchor and click "−" in System Settings) before re-enabling.'}
                  </p>
                </SettingsBlock>
              )}
            </>
          )}
        </SettingsGroup>
      )}

      {/* 清理剪贴板缓存确认弹窗（Portal 挂载防层叠遮挡 + G3 厚玻璃） */}
      {clearModalOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: 'var(--backdrop-mask)' }}
            onClick={() => setClearModalOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              className="ap-glass-modal rounded-[18px] w-full max-w-[400px] p-5 space-y-3.5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="text-[15px] font-semibold">
                {zh ? '确认清理剪贴板缓存？' : 'Clear Clipboard Cache?'}
              </div>
              <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                {zh
                  ? '此操作仅清理本机缓存目录中的剪贴板历史文本与图片，不影响你的工作区数据与 Git 仓库。默认保留「已收藏」卡片。'
                  : 'Deletes cached clipboard items from the local cache directory only. Starred items are preserved by default.'}
              </p>
              <label className="flex items-center gap-2 text-[12.5px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={clearIncludeFavorites}
                  onChange={(e) => setClearIncludeFavorites(e.target.checked)}
                  style={{ accentColor: 'var(--status-red)' }}
                />
                <span>
                  {zh ? '连同「已收藏」卡片一并清空' : 'Also delete starred clipboard items'}
                </span>
              </label>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setClearModalOpen(false)}
                  className="ap-btn ap-btn-sm"
                >
                  {zh ? '取消' : 'Cancel'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmClear()}
                  className="ap-btn ap-btn-danger ap-btn-sm"
                >
                  {zh ? '立即清理' : 'Clear Now'}
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}

      <ConfirmDialog
        open={confirmScreenReset}
        title={zh ? '确认重置「屏幕录制」权限记录？' : 'Reset Screen Recording Record?'}
        body={
          zh
            ? 'macOS 在重置屏幕录制权限时可能会立即终止当前应用进程。继续前会自动保存知识库与全部桌面便签草稿；若应用退出请重新打开并授权。'
            : 'macOS may immediately terminate the app when resetting Screen Recording permission. All drafts and sticky notes will be flushed first.'
        }
        confirmLabel={zh ? '保存并重置' : 'Save & Reset'}
        cancelLabel={zh ? '取消' : 'Cancel'}
        danger
        onConfirm={() => {
          setConfirmScreenReset(false);
          void executeResetPermission('screen');
        }}
        onCancel={() => setConfirmScreenReset(false)}
      />
    </div>
  );
};
