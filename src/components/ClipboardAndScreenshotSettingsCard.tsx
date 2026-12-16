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
  Languages,
  Loader2,
  PinOff,
  Plus,
  RefreshCw,
  RotateCw,
  ShieldCheck,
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

function TogglePill({
  checked,
  disabled,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onToggle}
      className="relative inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors duration-200 disabled:opacity-50"
      style={{
        background: checked ? 'var(--accent)' : 'var(--bg-muted)',
      }}
    >
      <span
        className="inline-block h-4.5 w-4.5 rounded-full bg-white shadow transition-transform duration-200"
        style={{
          transform: checked ? 'translateX(19px)' : 'translateX(3px)',
        }}
      />
    </button>
  );
}

export interface ClipboardAndScreenshotSettingsProps {
  /** 按双栏设置分类按需渲染：shortcuts 仅渲染剪贴板/截图快捷键；clipboard_screenshot 渲染策略、离线翻译与系统权限；all 渲染全部 */
  section?: 'shortcuts' | 'clipboard_screenshot' | 'all';
  /** 是否以无外框分组行呈现（融入设置双栏右侧内容区） */
  frameless?: boolean;
}

export const ClipboardAndScreenshotSettingsCard: React.FC<ClipboardAndScreenshotSettingsProps> = ({
  section = 'all',
  frameless = false,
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

  const handleToggleIgnoredApp = async (pattern: string) => {
    const clean = pattern.trim();
    if (!clean) return;
    const exists = ignoredApps.some((a) => a.toLowerCase() === clean.toLowerCase());
    const next = exists
      ? ignoredApps.filter((a) => a.toLowerCase() !== clean.toLowerCase())
      : [...ignoredApps, clean];
    await updateConfig({ clipboardIgnoredApps: next });
  };

  const handleAddManualIgnored = async () => {
    const clean = manualAppInput.trim();
    if (!clean) return;
    if (!ignoredApps.some((a) => a.toLowerCase() === clean.toLowerCase())) {
      await updateConfig({ clipboardIgnoredApps: [...ignoredApps, clean] });
    }
    setManualAppInput('');
  };

  const handleConfirmClear = async () => {
    const removed = await clipboardApi.clearHistory(clearIncludeFavorites);
    setClearModalOpen(false);
    setClearIncludeFavorites(false);
    await refreshStatsAndPerms();
    pushToast(
      zh ? `已清理 ${removed} 条剪贴板本地缓存` : `Cleared ${removed} cached clipboard items`,
    );
  };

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

  /** 重启应用使权限生效前先执行全窗刷盘并停掉移动端服务，防止丢稿与端口残留 */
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
      if (useWorkbenchStore.getState().mobileStatus?.running) {
        try {
          await storageApi.stopMobileServer();
        } catch {
          // 忽略停服异常继续重启
        }
      }
      await relaunch();
    } catch {
      setRelaunching(false);
    }
  };

  const showShortcutsPart = section === 'all' || section === 'shortcuts';
  const showDetailPart = section === 'all' || section === 'clipboard_screenshot';
  const wrapClass = frameless ? 'space-y-5' : 'ap-card p-5 space-y-5';

  return (
    <section className={wrapClass}>
      {/* 快捷键分类：剪贴板与截图 2 组开关及热键录制 */}
      {showShortcutsPart && (
        <div className="space-y-4">
          <div
            className="pt-4 space-y-3.5"
            style={{ borderTop: frameless ? '0.5px solid var(--hairline-soft)' : 'none' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ClipboardList className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                <h3 className="text-[14px] font-semibold">
                  {zh ? '剪贴板晾衣绳' : 'Clipboard Clothesline'}
                </h3>
              </div>
              <button
                type="button"
                disabled={!desktop}
                onClick={() => void clipboardApi.toggleWindow()}
                className="ap-btn ap-btn-sm"
              >
                <ClipboardList className="w-3.5 h-3.5" />
                {zh ? '呼出晾衣绳' : 'Show Clothesline'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-[13.5px] font-medium">
                  {zh ? '启用系统剪贴板监听与晾衣绳浮窗' : 'Enable Clipboard History & Clothesline'}
                </div>
                <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                  {zh
                    ? '自动收录全系统任意应用的复制内容与本软件截图，点击卡片直接粘贴回原窗口'
                    : 'Records copies across all apps & Anchor screenshots; clicking a card auto-pastes back.'}
                </div>
              </div>
              <TogglePill
                checked={clipboardEnabled}
                onToggle={() => void updateClipboardShortcut(clipboardShortcut, !clipboardEnabled)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-[13px] font-medium">
                {zh ? '呼出晾衣绳浮窗全局快捷键' : 'Clipboard Clothesline Shortcut'}
              </div>
              <ShortcutRecorder
                value={clipboardShortcut}
                defaultValue={defaultClipboardShortcut()}
                disabled={!clipboardEnabled}
                lang={config.lang}
                onChange={(next) => updateClipboardShortcut(next, clipboardEnabled)}
              />
            </div>
          </div>

          <div
            className="pt-4 space-y-3.5"
            style={{ borderTop: '0.5px solid var(--hairline-soft)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Camera className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                <h3 className="text-[14px] font-semibold">
                  {zh ? '区域截图与屏幕贴图' : 'Area Screenshot & Screen Pins'}
                </h3>
              </div>
              <button
                type="button"
                disabled={!desktop}
                onClick={() => void screenshotApi.startScreenshot()}
                className="ap-btn ap-btn-primary ap-btn-sm"
              >
                <Camera className="w-3.5 h-3.5" />
                {zh ? '立即截图' : 'Capture Now'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-[13.5px] font-medium">
                  {zh ? '启用全局截图快捷键' : 'Enable Global Screenshot Shortcut'}
                </div>
                <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                  {zh
                    ? '支持自由框选、8× 放大镜按 C 取色、标注、原位提字划选、本地离线翻译与屏幕贴图'
                    : 'Freeform selection, 8× color magnifier (C), annotations, in-place OCR text selection, offline translation, and floating screen pins.'}
                </div>
              </div>
              <TogglePill
                checked={screenshotEnabled}
                onToggle={() => void updateScreenshotShortcut(screenshotShortcut, !screenshotEnabled)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-[13px] font-medium">
                {zh ? '区域截图全局快捷键' : 'Area Screenshot Shortcut'}
              </div>
              <ShortcutRecorder
                value={screenshotShortcut}
                defaultValue={defaultScreenshotShortcut()}
                disabled={!screenshotEnabled}
                lang={config.lang}
                onChange={(next) => updateScreenshotShortcut(next, screenshotEnabled)}
              />
            </div>
          </div>
        </div>
      )}

      {/* 剪贴板与截图详情分类：策略、缓存统计、应用黑名单、离线翻译语言包与系统权限 */}
      {showDetailPart && (
        <>
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-[14.5px] font-semibold">
                  {zh ? '剪贴板缓存策略' : 'Clipboard Cache Policy'}
                </h3>
                <p className="text-[12px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                  {zh
                    ? '仅存本机缓存目录、不进入 Git；仅收录文本与图片，自动跳过文件复制与密码管理器'
                    : 'Stored strictly in local app cache (never in Git). Records text & images only; skips file copies & password managers.'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!desktop}
                  onClick={() => void clipboardApi.toggleWindow()}
                  className="ap-btn ap-btn-sm"
                >
                  <ClipboardList className="w-3.5 h-3.5" />
                  {zh ? '呼出晾衣绳' : 'Show Clothesline'}
                </button>
                <button
                  type="button"
                  disabled={!desktop}
                  onClick={() => void screenshotApi.startScreenshot()}
                  className="ap-btn ap-btn-primary ap-btn-sm"
                >
                  <Camera className="w-3.5 h-3.5" />
                  {zh ? '立即截图' : 'Capture Now'}
                </button>
              </div>
            </div>

            {/* Retention & Max Cache Size */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="space-y-1">
            <span className="text-[12.5px] font-medium block" style={{ color: 'var(--text-2)' }}>
              {zh ? '本地缓存保留时长' : 'Cache Retention'}
            </span>
            <GlassSelect
              value={clipboardRetention}
              onChange={(nextVal) =>
                void updateConfig({
                  clipboardRetention: nextVal as ClipboardRetention,
                })
              }
              ariaLabel={zh ? '本地缓存保留时长' : 'Cache Retention'}
              size="md"
              className="w-full"
              options={CLIPBOARD_RETENTION_OPTIONS.map((opt) => ({
                value: opt,
                label: retentionLabel(opt),
              }))}
            />
          </div>

          <div className="space-y-1">
            <span className="text-[12.5px] font-medium block" style={{ color: 'var(--text-2)' }}>
              {zh ? '非收藏缓存容量上限' : 'Non-Starred Cache Size Limit'}
            </span>
            <GlassSelect
              value={String(clipboardMaxSizeMb)}
              onChange={(nextVal) =>
                void updateConfig({ clipboardMaxSizeMb: Number(nextVal) || 500 })
              }
              ariaLabel={zh ? '非收藏缓存容量上限' : 'Non-Starred Cache Size Limit'}
              size="md"
              className="w-full"
              options={CLIPBOARD_MAX_SIZE_OPTIONS.map((mb) => {
                const base = mb >= 1024 ? '1 GB' : `${mb} MB`;
                let suffix = '';
                if (mb === 500) {
                  suffix = zh ? '（默认）' : ' (Default)';
                }
                return { value: String(mb), label: `${base}${suffix}` };
              })}
            />
          </div>
        </div>

        {/* Live Cache Stats & One-Click Cleanup */}
        <div
          className="rounded-xl px-3.5 py-3 flex flex-wrap items-center justify-between gap-3"
          style={{
            background: 'var(--bg-subtle)',
            border: '1px solid var(--hairline-soft)',
          }}
        >
          <div className="space-y-0.5 text-[12.5px]">
            <div className="font-medium tabular-nums">
              {zh
                ? `当前缓存：${stats?.totalCount ?? 0} 条 · ${formatByteSize(stats?.totalBytes ?? 0)}`
                : `Cached: ${stats?.totalCount ?? 0} items · ${formatByteSize(stats?.totalBytes ?? 0)}`}
              {(stats?.favoriteCount ?? 0) > 0 && (
                <span className="ml-2 text-[12px]" style={{ color: 'var(--text-3)' }}>
                  {zh
                    ? `（其中收藏 ${stats?.favoriteCount} 条 · ${formatByteSize(stats?.favoriteBytes ?? 0)}，免自动过期）`
                    : `(${stats?.favoriteCount} starred · ${formatByteSize(stats?.favoriteBytes ?? 0)}, exempt)`}
                </span>
              )}
            </div>
            {stats?.cacheDir && (
              <div className="text-[11px] font-mono truncate max-w-[440px]" style={{ color: 'var(--text-3)' }}>
                {stats.cacheDir}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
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
              className="ap-btn ap-btn-sm"
              style={{ color: 'var(--status-red)' }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              {zh ? '一键清理' : 'Clear Cache'}
            </button>
          </div>
        </div>

        {/* Ignored Apps Blacklist */}
        <div className="space-y-2 pt-1">
          <div className="text-[13px] font-medium">
            {zh ? '忽略的应用黑名单' : 'Ignored Applications'}
          </div>
          <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
            {zh
              ? '系统密码管理器（1Password / 钥匙串等）已自动屏蔽；此处可额外屏蔽指定应用'
              : 'Password managers are filtered automatically; add extra apps to exclude here.'}
          </div>

          {/* Quick-pick from recently recorded apps */}
          {stats && stats.recentApps.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                {zh ? '最近来源一键屏蔽：' : 'Recent apps:'}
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
                    className="px-2 py-0.5 rounded-full text-[11.5px] border transition-colors cursor-pointer"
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

          {/* Active ignored tags */}
          {ignoredApps.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {ignoredApps.map((app) => (
                <span
                  key={app}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[12px]"
                  style={{
                    background: 'var(--bg-muted)',
                    color: 'var(--text-1)',
                  }}
                >
                  <span>{app}</span>
                  <button
                    type="button"
                    onClick={() => void handleToggleIgnoredApp(app)}
                    className="hover:text-rose-500 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="flex items-center gap-2">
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
                zh
                  ? '输入应用名或 Bundle ID（如 com.1password.1password）'
                  : 'App name or Bundle ID (e.g. com.1password.1password)'
              }
              className="ap-input flex-1 text-[12.5px]"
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
      </div>

      {/* Part 2: Screenshot & Screen Pin */}
      <div className="space-y-3.5 pt-4" style={{ borderTop: '0.5px solid var(--hairline-soft)' }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <h3 className="text-[14px] font-semibold">
              {zh ? '截图贴图与离线翻译' : 'Screen Pins & Offline Translation'}
            </h3>
          </div>
          <button
            type="button"
            disabled={!desktop}
            onClick={() => void screenshotApi.closeAllPinWindows()}
            className="ap-btn ap-btn-sm"
          >
            <PinOff className="w-3.5 h-3.5" />
            {zh ? '关闭全部贴图' : 'Close All Pins'}
          </button>
        </div>

        {/* Sub-section: Screenshot Local OCR & Offline Language Packs */}
        <div
          className="rounded-xl p-3.5 space-y-3"
          style={{
            background: 'var(--bg-subtle)',
            border: '1px solid var(--hairline-soft)',
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Languages className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <div>
                <div className="text-[13px] font-semibold">
                  {zh ? '截图文字提取与本地离线翻译' : 'Screenshot OCR & Offline Translation'}
                </div>
                <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                  {translateInfo?.engine === 'macos_native'
                    ? zh
                      ? '当前使用 macOS 系统本地语言包（100% 离线，缺什么语言下什么包即可任意双向互转）'
                      : 'Using macOS on-device Translation language packs (100% offline bidirectional)'
                    : zh
                      ? '当前使用本地离线语言包（英语为内置枢纽，下载任意单语言包即可与已装语种 100% 离线互转）'
                      : 'Using local offline language packs (English built-in hub; download any pack for bidirectional offline translation)'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!desktop || loadingPacks}
                onClick={() => void refreshTranslatePacks()}
                className="ap-btn ap-btn-sm"
              >
                <RefreshCw className={`w-3 h-3 ${loadingPacks ? 'animate-spin' : ''}`} />
                {zh ? '刷新' : 'Refresh'}
              </button>
              {translateInfo?.engine === 'macos_native' ? (
                <button
                  type="button"
                  disabled={!desktop}
                  onClick={() =>
                    void screenshotOcrApi.openOsLanguageSettings('macos_translation', false)
                  }
                  className="ap-btn ap-btn-sm"
                >
                  <ExternalLink className="w-3 h-3" />
                  {zh ? '系统翻译语言' : 'System Settings'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!desktop}
                  onClick={() => void screenshotOcrApi.openTranslateCacheDir()}
                  className="ap-btn ap-btn-sm"
                >
                  <FolderOpen className="w-3 h-3" />
                  {zh ? '语言包目录' : 'Cache Folder'}
                </button>
              )}
            </div>
          </div>

          {/* Default Target Language Preference */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-2)' }}>
              {zh ? '默认翻译目标语言' : 'Default Translation Target'}
            </span>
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
              className="min-w-[200px]"
              options={[
                {
                  value: 'auto',
                  label: zh
                    ? '智能互译（中文→英文，其他→简体中文）'
                    : 'Smart Auto (Chinese → English, Others → Chinese)',
                },
                ...TRANSLATION_LANGUAGES.map((item) => ({
                  value: item.code,
                  label: zh ? item.labelZh : item.labelEn,
                })),
              ]}
            />
          </div>

          {/* Single-Language Pack Grid */}
          {desktop && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {TRANSLATION_LANGUAGES.map((meta) => {
                const st = langPacks.find((p) => p.lang === meta.code);
                const installed = st?.installed ?? false;
                const isHub = st?.isPivotHub ?? false;
                const liveProg = downloadProgressMap[meta.code];
                const isDownloading = Boolean(liveProg) || Boolean(st?.downloading);
                const pct = liveProg?.percent ?? st?.progress ?? 0;
                const isBusy = busyPackLang === meta.code;
                const sizeLabel =
                  st?.diskBytes && installed
                    ? formatByteSize(st.diskBytes)
                    : meta.approxDownloadMb > 0 && translateInfo?.engine !== 'macos_native'
                      ? `~${meta.approxDownloadMb} MB`
                      : null;

                return (
                  <div
                    key={meta.code}
                    className="rounded-lg px-2.5 py-2 flex items-center justify-between gap-2"
                    style={{
                      background: 'var(--bg-card)',
                      border: '1px solid var(--hairline-soft)',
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
                      <div className="text-[11px] truncate" style={{ color: 'var(--text-3)' }}>
                        {isDownloading
                          ? zh
                            ? `下载中 ${pct}%`
                            : `Downloading ${pct}%`
                          : isHub
                            ? zh
                              ? '内置中转枢纽'
                              : 'Built-in Hub'
                            : installed
                              ? sizeLabel
                                ? `${zh ? '已安装' : 'Installed'} · ${sizeLabel}`
                                : zh
                                  ? '已安装'
                                  : 'Installed'
                              : sizeLabel
                                ? `${zh ? '未下载' : 'Not installed'} · ${sizeLabel}`
                                : zh
                                  ? '未下载'
                                  : 'Not installed'}
                      </div>
                    </div>

                    <div className="shrink-0 flex items-center gap-1">
                      {isHub ? null : isDownloading ? (
                        <button
                          type="button"
                          onClick={() => void screenshotOcrApi.cancelDownload(meta.code)}
                          className="ap-btn ap-btn-sm text-[11px] px-2 py-0.5"
                        >
                          {zh ? '取消' : 'Cancel'}
                        </button>
                      ) : installed ? (
                        translateInfo?.engine === 'local_bergamot' ? (
                          <button
                            type="button"
                            disabled={isBusy}
                            title={zh ? '删除语言包释放空间' : 'Delete language pack'}
                            onClick={() => void handleDeletePack(meta.code)}
                            className="p-1 rounded-md hover:bg-rose-500/12 text-rose-500 cursor-pointer disabled:opacity-40"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        ) : null
                      ) : (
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
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Windows System OCR Language Helper */}
          {desktop && !isMac && (
            <div
              className="pt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
              style={{ borderTop: '1px solid var(--hairline-soft)', color: 'var(--text-3)' }}
            >
              <span>
                {zh
                  ? `Windows 系统 OCR 已装语种：${
                      translateInfo?.windowsOcrLanguages.length
                        ? translateInfo.windowsOcrLanguages.join(', ')
                        : '检测中'
                    }`
                  : `Windows System OCR packs: ${
                      translateInfo?.windowsOcrLanguages.length
                        ? translateInfo.windowsOcrLanguages.join(', ')
                        : 'detecting'
                    }`}
              </span>
              <button
                type="button"
                onClick={() =>
                  void screenshotOcrApi.openOsLanguageSettings('windows_language', false)
                }
                className="ap-btn ap-btn-sm text-[11px]"
              >
                <ExternalLink className="w-3 h-3" />
                {zh ? '管理 Windows 语言包' : 'Windows Languages'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Part 3: macOS Direct Permissions Panel */}
      {isMac && (
        <div className="space-y-3 pt-4" style={{ borderTop: '1px solid var(--hairline)' }}>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              <h3 className="text-[13.5px] font-semibold">
                {zh ? 'macOS 系统权限状态' : 'macOS Permissions'}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => void refreshStatsAndPerms()}
              className="ap-btn ap-btn-sm"
            >
              <RefreshCw className="w-3 h-3" />
              {zh ? '刷新状态' : 'Refresh'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {/* Screen Recording */}
            <div
              className="rounded-xl p-3 space-y-2"
              style={{
                background: 'var(--bg-subtle)',
                border: '1px solid var(--hairline-soft)',
              }}
            >
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="font-medium">{zh ? '屏幕录制（截图）' : 'Screen Recording'}</span>
                <span
                  className="text-[11.5px] font-medium"
                  style={{
                    color: perms?.screenRecording ? 'var(--status-green)' : 'var(--status-orange)',
                  }}
                >
                  {perms?.screenRecording
                    ? zh
                      ? '● 已授权'
                      : '● Granted'
                    : zh
                      ? '● 未授权'
                      : '● Needed'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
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
                  {zh ? '打开系统设置' : 'Open Settings'}
                </button>
                {!perms?.screenRecording && (
                  <>
                    <button
                      type="button"
                      disabled={resettingKind !== null}
                      onClick={() => void handleResetPermission('screen')}
                      className="ap-btn ap-btn-sm"
                    >
                      {resettingKind === 'screen' && <Loader2 className="w-3 h-3 animate-spin" />}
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
              </div>
            </div>

            {/* Accessibility */}
            <div
              className="rounded-xl p-3 space-y-2"
              style={{
                background: 'var(--bg-subtle)',
                border: '1px solid var(--hairline-soft)',
              }}
            >
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="font-medium">
                  {zh ? '辅助功能（点击直接粘贴）' : 'Accessibility (Auto-Paste)'}
                </span>
                <span
                  className="text-[11.5px] font-medium"
                  style={{
                    color: perms?.accessibility ? 'var(--status-green)' : 'var(--status-orange)',
                  }}
                >
                  {perms?.accessibility
                    ? zh
                      ? '● 已授权'
                      : '● Granted'
                    : zh
                      ? '● 未授权'
                      : '● Needed'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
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
                  {zh ? '打开系统设置' : 'Open Settings'}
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
              </div>
            </div>
          </div>

          {(!perms?.screenRecording || !perms?.accessibility) && (
            <p className="text-[11.5px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
              {zh
                ? '提示：若系统设置里 Anchor 开关已开启但此处仍显示未授权，单纯关开开关不会刷新旧版签名记录；请先点击「重置旧记录」（或在系统设置中选中 Anchor 后点列表左下角「−」移除）再重新开启。'
                : 'Tip: If Anchor is already toggled ON in System Settings yet still shows Needed, toggling the switch will not refresh a stale signature record. Click "Reset Stale" (or select Anchor and click "−" in System Settings) before re-enabling.'}
            </p>
          )}
        </div>
      )}
        </>
      )}

      {/* Clear Confirmation Dialog（Portal 挂载防层叠遮挡 + G3 厚玻璃） */}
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
                  className="accent-rose-500"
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
                  className="ap-btn ap-btn-sm"
                  style={{ background: 'var(--status-red)', color: '#ffffff' }}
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
    </section>
  );
};
