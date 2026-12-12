import { useMemo } from 'react';
import {
  ArrowUpCircle,
  BarChart3,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  FolderKanban,
  GitBranch,
  Kanban,
  Lightbulb,
  RefreshCw,
  Search,
  Settings,
  Smartphone,
  StickyNote,
  Zap,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { isActive, type ViewKey } from '@/domain/types';
import { isStickyEmpty } from '@/domain/stickies';
import { parseLocalDate, weekdayLabel } from '@/domain/date';
import { getTaskDateRange } from '@/domain/schedule';
import { getDict } from '@/i18n';
import { isTauriRuntime } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';

function isMacDesktop(): boolean {
  if (!isTauriRuntime()) return false;
  return /Macintosh|Mac OS X/i.test(navigator.userAgent);
}

function shortFolderName(dir: string): string {
  if (!dir) return 'Local';
  const cleaned = dir.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.slice(-2).join('/');
}

export function Sidebar() {
  const {
    today,
    lang,
    dataDir,
    storageMode,
    quickCaptureShortcut,
    tasks,
    projects,
    notes,
    stickies,
    view,
    setView,
    setCommandPaletteOpen,
    openQuickCapture,
    syncStatus,
    lastError,
    retryFailedWrites,
    gitStatus,
    gitSyncState,
    gitLastError,
    syncGitNow,
    updateState,
    setUpdateModalOpen,
    relaunchToApplyUpdate,
    mobileStatus,
    setMobileModalOpen,
  } = useWorkbenchStore(
    useShallow((s) => ({
      today: s.today,
      lang: s.config.lang,
      dataDir: s.config.dataDir,
      storageMode: s.config.storageMode,
      quickCaptureShortcut: s.config.quickCaptureShortcut,
      tasks: s.data.tasks,
      projects: s.data.projects,
      notes: s.data.notes,
      stickies: s.data.stickies,
      view: s.view,
      setView: s.setView,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      openQuickCapture: s.openQuickCapture,
      syncStatus: s.syncStatus,
      lastError: s.lastError,
      retryFailedWrites: s.retryFailedWrites,
      gitStatus: s.gitStatus,
      gitSyncState: s.gitSyncState,
      gitLastError: s.gitLastError,
      syncGitNow: s.syncGitNow,
      updateState: s.updateState,
      setUpdateModalOpen: s.setUpdateModalOpen,
      relaunchToApplyUpdate: s.relaunchToApplyUpdate,
      mobileStatus: s.mobileStatus,
      setMobileModalOpen: s.setMobileModalOpen,
    })),
  );
  const t = getDict(lang);
  const macPad = isMacDesktop();

  // 单遍遍历聚合侧栏待办统计，替代原有 8 轮数组过滤并按引用记忆化缓存
  const taskStats = useMemo(() => {
    let openTodayCount = 0;
    let overdueCount = 0;
    let inProgressCount = 0;
    let scheduledTodayCount = 0;
    for (const k of tasks) {
      if (!isActive(k) || k.done) continue;
      if (!k.due || k.due <= today) {
        openTodayCount += 1;
      }
      if (k.due && k.due < today) {
        overdueCount += 1;
      }
      if (k.status === 'doing' || k.status === 'confirm') {
        inProgressCount += 1;
      }
      const range = getTaskDateRange(k);
      if (range && range.start <= today && range.end >= today) {
        scheduledTodayCount += 1;
      }
    }
    return { openTodayCount, overdueCount, inProgressCount, scheduledTodayCount };
  }, [tasks, today]);

  const activeProjectsCount = useMemo(() => {
    let count = 0;
    for (const p of projects) {
      if (isActive(p)) count += 1;
    }
    return count;
  }, [projects]);

  const activeNotesCount = useMemo(() => {
    let count = 0;
    for (const n of notes) {
      if (isActive(n)) count += 1;
    }
    return count;
  }, [notes]);

  const activeStickiesCount = useMemo(() => {
    let count = 0;
    for (const item of stickies || []) {
      if (isActive(item) && !isStickyEmpty(item)) count += 1;
    }
    return count;
  }, [stickies]);

  const { openTodayCount, overdueCount, inProgressCount, scheduledTodayCount } = taskStats;

  const todayObj = parseLocalDate(today);
  const dateSubtitle =
    lang === 'zh'
      ? `${todayObj.getMonth() + 1}月${todayObj.getDate()}日 · ${weekdayLabel(today, 'zh')}`
      : `${todayObj.toLocaleString('en-US', { month: 'short' })} ${todayObj.getDate()} · ${weekdayLabel(today, 'en')}`;

  const sections: Array<{
    label: string;
    items: Array<{
      key: ViewKey;
      name: string;
      icon: typeof CheckCircle2;
      badge?: string | number;
      hot?: boolean;
    }>;
  }> = [
    {
      label: t.groupPersonal,
      items: [
        {
          key: 'tasks',
          name: t.navTasks,
          icon: CheckCircle2,
          badge: openTodayCount || undefined,
          hot: overdueCount > 0,
        },
        {
          key: 'kanban',
          name: t.navKanban,
          icon: Kanban,
          badge: inProgressCount || undefined,
        },
        {
          key: 'schedule',
          name: t.navSchedule,
          icon: CalendarDays,
          badge: scheduledTodayCount || undefined,
        },
        {
          key: 'projects',
          name: t.navProjects,
          icon: FolderKanban,
          badge: activeProjectsCount || undefined,
        },
      ],
    },
    {
      label: t.groupRecords,
      items: [
        {
          key: 'knowledge',
          name: t.navKnowledge,
          icon: BookOpen,
        },
        {
          key: 'notes',
          name: t.navNotes,
          icon: Lightbulb,
          badge: activeNotesCount || undefined,
        },
        {
          key: 'stickies',
          name: t.navStickies,
          icon: StickyNote,
          badge: activeStickiesCount || undefined,
        },
      ],
    },
    {
      label: t.groupSystem,
      items: [
        { key: 'review', name: t.navReview, icon: BarChart3 },
        { key: 'settings', name: t.navSettings, icon: Settings },
      ],
    },
  ];

  let dotColor = 'var(--status-green)';
  let statusText = `${t.syncSaved} · ${shortFolderName(dataDir)}`;
  if (syncStatus === 'error') {
    dotColor = 'var(--status-red)';
    statusText = t.syncError;
  } else if (syncStatus === 'saving') {
    dotColor = 'var(--status-orange)';
    statusText = t.syncSaving;
  }

  return (
    <aside
      className="w-[242px] shrink-0 h-full flex flex-col select-none"
      style={{
        background: 'transparent',
      }}
    >
      {/* Top drag region (leaves clean room for macOS Overlay traffic lights) */}
      <div
        data-tauri-drag-region="deep"
        className="shrink-0 px-3.5 flex flex-col justify-end"
        style={{
          paddingTop: macPad ? 42 : 18,
          paddingBottom: 12,
        }}
      >
        <div className="flex items-center gap-2.5 px-1">
          <img
            src={`${import.meta.env.BASE_URL}app-icon.png`}
            alt={t.appName}
            draggable={false}
            className="w-8 h-8 rounded-[10px] shrink-0 object-cover"
            style={{
              boxShadow:
                '0 4px 12px color-mix(in srgb, var(--accent) 30%, transparent), inset 0 1px 0 rgba(255,255,255,0.45)',
            }}
          />
          <div className="min-w-0 flex-1">
            <div
              className="text-[15px] font-semibold tracking-[-0.02em] truncate"
              style={{ color: 'var(--text-1)' }}
            >
              {t.appName}
            </div>
            <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
              {dateSubtitle}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void openQuickCapture()}
            title={`${t.qcTestBtn} (${quickCaptureShortcut})`}
            className="w-7 h-7 rounded-[9px] inline-flex items-center justify-center ap-ease hover:scale-105 shrink-0"
            style={{
              background: 'color-mix(in srgb, var(--accent) 14%, var(--bg-card))',
              border: '1px solid color-mix(in srgb, var(--accent) 22%, transparent)',
              color: 'var(--accent)',
              boxShadow: 'var(--glass-specular)',
            }}
          >
            <Zap className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Spotlight Global Search Trigger (Translucent Glass Pill) */}
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="mt-3.5 w-full flex items-center gap-2 px-3 py-2 rounded-[11px] text-[12.5px] ap-ease hover:bg-[var(--bg-card)]"
          style={{
            background: 'color-mix(in srgb, var(--bg-card) 74%, transparent)',
            border: '1px solid var(--hairline)',
            boxShadow: '0 1px 3px rgba(15, 23, 42, 0.04), var(--glass-specular)',
            color: 'var(--text-3)',
          }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" />
          <span className="flex-1 text-left truncate">{t.searchShortcut}…</span>
          <kbd className="ap-kbd px-1.5 py-[1px] text-[10.5px] font-medium">
            {macPad ? '⌘K' : 'Ctrl+K'}
          </kbd>
        </button>
      </div>

      {/* Grouped Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-2 space-y-5">
        {sections.map((sec) => (
          <div key={sec.label} className="space-y-1">
            <div
              className="px-2.5 pb-1 text-[10.5px] font-semibold tracking-[0.08em] uppercase"
              style={{ color: 'var(--text-3)' }}
            >
              {sec.label}
            </div>
            {sec.items.map((item) => {
              const active = view === item.key;
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setView(item.key)}
                  className={`relative w-full flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] text-[13.5px] ap-ease ${
                    active ? 'ap-nav-active' : 'hover:bg-[var(--bg-subtle)]'
                  }`}
                  style={{
                    color: active ? 'var(--accent)' : 'var(--text-2)',
                    fontWeight: active ? 600 : 500,
                  }}
                >
                  {active && (
                    <span
                      className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-r-full"
                      style={{
                        background: 'var(--accent)',
                        boxShadow: '0 0 8px color-mix(in srgb, var(--accent) 55%, transparent)',
                      }}
                    />
                  )}
                  <span
                    className="w-6 h-6 rounded-[7px] inline-flex items-center justify-center shrink-0 ap-ease"
                    style={{
                      background: active ? 'var(--accent-soft)' : 'transparent',
                      color: active ? 'var(--accent)' : 'var(--text-2)',
                    }}
                  >
                    <Icon
                      className="w-[15.5px] h-[15.5px]"
                      strokeWidth={active ? 2.2 : 1.85}
                    />
                  </span>
                  <span className="flex-1 text-left truncate">{item.name}</span>
                  {item.badge !== undefined && (
                    <span
                      className="text-[11px] font-semibold px-1.5 py-[1px] rounded-full min-w-[20px] text-center"
                      style={{
                        background: item.hot
                          ? 'var(--status-red)'
                          : active
                            ? 'var(--accent)'
                            : 'var(--bg-subtle-hover)',
                        color: item.hot || active ? '#ffffff' : 'var(--text-2)',
                        boxShadow: item.hot
                          ? '0 2px 6px color-mix(in srgb, var(--status-red) 35%, transparent)'
                          : active
                            ? '0 2px 6px color-mix(in srgb, var(--accent) 32%, transparent)'
                            : 'none',
                      }}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Bottom Unified Frosted Status Dock */}
      <div className="px-3 pb-2.5 pt-1 shrink-0">
        <div className="ap-status-dock p-1.5 space-y-0.5">
        {(updateState.status === 'available' ||
          updateState.status === 'downloading' ||
          updateState.status === 'ready') && (
          <button
            type="button"
            onClick={() => {
              if (updateState.status === 'ready') {
                void relaunchToApplyUpdate();
              } else {
                setUpdateModalOpen(true);
              }
            }}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[12px] font-medium ap-ease hover:opacity-90"
            style={{
              background:
                updateState.status === 'ready'
                  ? 'var(--status-green-soft)'
                  : 'var(--accent-soft)',
              color:
                updateState.status === 'ready'
                  ? 'var(--status-green)'
                  : 'var(--accent)',
            }}
          >
            <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="flex-1 truncate text-left">
              {updateState.status === 'ready'
                ? t.sidebarUpdateReady
                : updateState.status === 'downloading'
                  ? t.sidebarUpdateDownloading(updateState.percent)
                  : t.sidebarUpdateAvail(updateState.version)}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setMobileModalOpen(true)}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[12px] ap-ease hover:bg-[var(--bg-subtle-hover)]"
          style={{
            color: mobileStatus?.running ? 'var(--status-green)' : 'var(--text-2)',
            background: mobileStatus?.running ? 'var(--status-green-soft)' : 'transparent',
          }}
        >
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
          <span className="flex-1 truncate text-left font-medium">{t.mobileNavBtn}</span>
          {mobileStatus?.running && (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold shrink-0">
              <span
                className="w-1.5 h-1.5 rounded-full animate-pulse"
                style={{ background: 'var(--status-green)' }}
              />
              {t.mobileNavRunning(mobileStatus.sessions.length)}
            </span>
          )}
        </button>

        {storageMode === 'git' && gitStatus?.isRepo && gitStatus.remoteUrl && (
          <button
            type="button"
            disabled={gitSyncState === 'syncing'}
            onClick={() => void syncGitNow(false)}
            title={gitLastError || gitStatus.remoteUrl}
            className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[12px] ap-ease hover:bg-[var(--bg-subtle-hover)] disabled:opacity-60"
            style={{
              color:
                gitSyncState === 'error'
                  ? 'var(--status-red)'
                  : gitStatus.dirtyCount > 0 || gitStatus.ahead > 0
                    ? 'var(--status-orange)'
                    : 'var(--text-2)',
            }}
          >
            <GitBranch className="w-3.5 h-3.5 shrink-0" />
            <span className="flex-1 truncate text-left font-medium">
              {gitSyncState === 'syncing'
                ? t.gitSyncing
                : gitStatus.dirtyCount > 0
                  ? t.gitDirtyCount(gitStatus.dirtyCount)
                  : t.gitSyncedClean}
            </span>
            <RefreshCw
              className={`w-3.5 h-3.5 shrink-0 ${gitSyncState === 'syncing' ? 'animate-spin' : ''}`}
            />
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            if (syncStatus === 'error') {
              void retryFailedWrites();
            } else {
              setView('settings');
            }
          }}
          title={lastError || dataDir}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[8px] text-[12px] ap-ease hover:bg-[var(--bg-subtle-hover)]"
          style={{ color: syncStatus === 'error' ? 'var(--status-red)' : 'var(--text-3)' }}
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${syncStatus === 'saving' ? 'animate-pulse' : ''}`}
            style={{ background: dotColor }}
          />
          <span className="truncate text-left">{statusText}</span>
        </button>
        </div>
      </div>
    </aside>
  );
}
