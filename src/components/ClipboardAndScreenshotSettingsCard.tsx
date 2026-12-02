import React, { useCallback, useEffect, useState } from 'react';
import {
  Camera,
  ClipboardList,
  FolderOpen,
  PinOff,
  Plus,
  RefreshCw,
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
import type { ClipboardRetention } from '@/domain/types';
import { ShortcutRecorder } from '@/components/ShortcutRecorder';
import { clipboardApi } from '@/services/clipboard';
import { screenshotApi } from '@/services/screenshot';
import {
  defaultClipboardShortcut,
  defaultScreenshotShortcut,
  isMacPlatform,
  isTauriRuntime,
} from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';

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

export const ClipboardAndScreenshotSettingsCard: React.FC = () => {
  const config = useWorkbenchStore((s) => s.config);
  const updateConfig = useWorkbenchStore((s) => s.updateConfig);
  const updateClipboardShortcut = useWorkbenchStore((s) => s.updateClipboardShortcut);
  const updateScreenshotShortcut = useWorkbenchStore((s) => s.updateScreenshotShortcut);
  const pushToast = useWorkbenchStore((s) => s.pushToast);

  const desktop = isTauriRuntime();
  const isMac = desktop && isMacPlatform();
  const zh = config.lang === 'zh';

  const [stats, setStats] = useState<ClipboardStats | null>(null);
  const [perms, setPerms] = useState<MacosPermissionsStatus | null>(null);
  const [clearModalOpen, setClearModalOpen] = useState(false);
  const [clearIncludeFavorites, setClearIncludeFavorites] = useState(false);
  const [manualAppInput, setManualAppInput] = useState('');

  const clipboardEnabled = config.clipboardEnabled ?? true;
  const clipboardShortcut = config.clipboardShortcut || defaultClipboardShortcut();
  const clipboardRetention: ClipboardRetention = config.clipboardRetention || '7d';
  const clipboardMaxSizeMb = config.clipboardMaxSizeMb ?? 500;
  const ignoredApps = config.clipboardIgnoredApps ?? [];
  const screenshotEnabled = config.screenshotEnabled ?? true;
  const screenshotShortcut = config.screenshotShortcut || defaultScreenshotShortcut();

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
    let unlisten: (() => void) | null = null;
    clipboardApi.onUpdated((next) => setStats(next)).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [refreshStatsAndPerms]);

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

  return (
    <section className="ap-card p-5 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <ClipboardList className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          <div>
            <h2 className="text-[14.5px] font-semibold">
              {zh ? '剪贴板历史（自然悬链衣夹）与进阶截图' : 'Clipboard Clothesline & Screenshot'}
            </h2>
            <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
              {zh
                ? '仅存本机缓存目录、绝不进入 Git；仅收录文本与图片，自动跳过文件复制与密码管理器'
                : 'Stored strictly in local app cache (never in Git). Records text & images only; skips file copies & password managers.'}
            </p>
          </div>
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

      {/* Part 1: Clipboard Clothesline */}
      <div className="space-y-3.5 pt-3.5" style={{ borderTop: '1px solid var(--hairline-soft)' }}>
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

        {/* Retention & Max Cache Size */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <label className="space-y-1">
            <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-2)' }}>
              {zh ? '本地缓存保留时长' : 'Cache Retention'}
            </span>
            <select
              value={clipboardRetention}
              onChange={(e) =>
                void updateConfig({
                  clipboardRetention: e.target.value as ClipboardRetention,
                })
              }
              className="ap-input w-full text-[13px]"
            >
              {CLIPBOARD_RETENTION_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {retentionLabel(opt)}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-2)' }}>
              {zh ? '非收藏缓存容量上限' : 'Non-Starred Cache Size Limit'}
            </span>
            <select
              value={clipboardMaxSizeMb}
              onChange={(e) =>
                void updateConfig({ clipboardMaxSizeMb: Number(e.target.value) || 500 })
              }
              className="ap-input w-full text-[13px]"
            >
              {CLIPBOARD_MAX_SIZE_OPTIONS.map((mb) => (
                <option key={mb} value={mb}>
                  {mb >= 1024 ? '1 GB' : `${mb} MB`}
                  {mb === 500 ? (zh ? '（默认）' : ' (Default)') : ''}
                </option>
              ))}
            </select>
          </label>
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
      <div className="space-y-3.5 pt-4" style={{ borderTop: '1px solid var(--hairline)' }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Camera className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <h3 className="text-[14px] font-semibold">
              {zh ? '进阶区域截图与屏幕贴图' : 'Area Screenshot & Screen Pins'}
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

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-[13.5px] font-medium">
              {zh ? '启用全局截图快捷键' : 'Enable Global Screenshot Shortcut'}
            </div>
            <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
              {zh
                ? '支持自由框选、8× 放大镜按 C 取色、矩形/箭头/马赛克/文字/撤销，以及跨全屏置顶贴图'
                : 'Freeform selection, 8× color magnifier (C), rect/arrow/mosaic/text/undo, and floating screen pins.'}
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
              <div className="flex items-center gap-1.5">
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
              <div className="flex items-center gap-1.5">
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
              </div>
            </div>
          </div>
        </div>
      )}

      {/* One-Click Clear Confirmation Dialog */}
      {clearModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'rgba(15, 23, 42, 0.42)', backdropFilter: 'blur(6px)' }}
        >
          <div className="ap-card w-full max-w-[400px] p-5 space-y-3.5 shadow-2xl">
            <div className="text-[15px] font-semibold">
              {zh ? '确认一键清理剪贴板缓存？' : 'Clear Clipboard Cache?'}
            </div>
            <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
              {zh
                ? '此操作仅清理本机缓存目录中的剪贴板历史文本与图片，绝不影响你的工作区数据与 Git 仓库。默认保留「已收藏」卡片。'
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
        </div>
      )}
    </section>
  );
};
