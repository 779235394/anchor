import { useEffect, useMemo, useRef, useState } from 'react';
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
import { formatDate } from '@/domain/date';
import { getDict } from '@/i18n';
import { isTauriRuntime } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { TodayGauge } from '@/components/TodayGauge';

/** 判断当前是否运行于 macOS 桌面端（用于顶部红黄绿灯避让区） */
function isMacDesktop(): boolean {
  if (!isTauriRuntime()) return false;
  return /Macintosh|Mac OS X/i.test(navigator.userAgent);
}

/** 将平台快捷键格式收敛为简洁 DIN 符号提示 */
function formatShortcutBadge(shortcut: string, mac: boolean): string {
  if (!shortcut) return '';
  if (!mac) return shortcut;
  return shortcut
    .replace(/Alt\+/gi, '⌥')
    .replace(/Shift\+/gi, '⇧')
    .replace(/CmdOrCtrl\+|CommandOrControl\+|Ctrl\+/gi, '⌘');
}

/**
 * 悬浮液态玻璃侧栏（方案 C）：
 * - 正常态 232px 悬浮面板（四周内缩 8px、圆角 18px），透出底层原生窗口材质；
 * - 进入知识库自动收为 48px 图标栏，鼠标移入带 140ms 防抖展开（避开左上角红黄绿灯热区），移出 100ms 收回、点击立即收回；
 * - 顶部嵌入「今日锚点」24 刻度表盘，9 项导航用 0.5px 细线分三组、仅保留待办计数，底部精简为单行状态条。
 */
export function Sidebar() {
  const {
    today,
    lang,
    dataDir,
    storageMode,
    quickCaptureShortcut,
    tasks,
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
  const railMode = view === 'knowledge';

  const [railExpanded, setRailExpanded] = useState(false);
  const enterTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** 清理图标栏悬停展开/收回防抖定时器 */
  const clearRailTimers = () => {
    if (enterTimerRef.current) {
      clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!railMode) {
      clearRailTimers();
      setRailExpanded(false);
    }
    return () => clearRailTimers();
  }, [railMode]);

  /** 图标栏指针移入防抖（140ms 延迟，且忽略 macOS 左上角 42px 红黄绿灯热区） */
  const handleAsidePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!railMode || railExpanded) return;
    if (macPad && e.clientY < 42) {
      if (enterTimerRef.current) {
        clearTimeout(enterTimerRef.current);
        enterTimerRef.current = null;
      }
      return;
    }
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    if (!enterTimerRef.current) {
      enterTimerRef.current = setTimeout(() => {
        enterTimerRef.current = null;
        setRailExpanded(true);
      }, 140);
    }
  };

  /** 图标栏指针移出防抖（100ms 收回） */
  const handleAsidePointerLeave = () => {
    if (!railMode) return;
    if (enterTimerRef.current) {
      clearTimeout(enterTimerRef.current);
      enterTimerRef.current = null;
    }
    if (!leaveTimerRef.current) {
      leaveTimerRef.current = setTimeout(() => {
        leaveTimerRef.current = null;
        setRailExpanded(false);
      }, 100);
    }
  };

  /** 点击导航或快捷动作时立即收回浮出侧栏 */
  const collapseRailImmediately = () => {
    clearRailTimers();
    setRailExpanded(false);
  };

  // 单遍遍历聚合今日待办完成进度与逾期数（供今日锚点表盘与待办计数共享）
  const taskStats = useMemo(() => {
    let openTodayCount = 0;
    let overdueCount = 0;
    let doneTodayCount = 0;
    for (const k of tasks) {
      if (!isActive(k)) continue;
      if (k.done) {
        if (k.doneAt && formatDate(new Date(k.doneAt)) === today) {
          doneTodayCount += 1;
        }
        continue;
      }
      if (!k.due || k.due <= today) {
        openTodayCount += 1;
      }
      if (k.due && k.due < today) {
        overdueCount += 1;
      }
    }
    return {
      openTodayCount,
      overdueCount,
      doneTodayCount,
      todayTotal: openTodayCount + doneTodayCount,
    };
  }, [tasks, today]);

  const navGroups: Array<
    Array<{
      key: ViewKey;
      name: string;
      icon: typeof CheckCircle2;
      count?: number;
      hot?: boolean;
    }>
  > = [
    [
      {
        key: 'tasks',
        name: t.navTasks,
        icon: CheckCircle2,
        count: taskStats.openTodayCount || undefined,
        hot: taskStats.overdueCount > 0,
      },
      { key: 'kanban', name: t.navKanban, icon: Kanban },
      { key: 'schedule', name: t.navSchedule, icon: CalendarDays },
      { key: 'projects', name: t.navProjects, icon: FolderKanban },
    ],
    [
      { key: 'knowledge', name: t.navKnowledge, icon: BookOpen },
      { key: 'notes', name: t.navNotes, icon: Lightbulb },
      { key: 'stickies', name: t.navStickies, icon: StickyNote },
    ],
    [
      { key: 'review', name: t.navReview, icon: BarChart3 },
      { key: 'settings', name: t.navSettings, icon: Settings },
    ],
  ];

  const isCollapsed = railMode && !railExpanded;

  let syncDotColor = 'var(--status-green)';
  let syncShortText: string = t.syncSaved;
  if (syncStatus === 'error') {
    syncDotColor = 'var(--status-red)';
    syncShortText = t.syncError;
  } else if (syncStatus === 'saving') {
    syncDotColor = 'var(--status-orange)';
    syncShortText = t.syncSaving;
  }

  const showGitBadge = storageMode === 'git' && gitStatus?.isRepo && gitStatus.remoteUrl;
  const gitPending = (gitStatus?.dirtyCount ?? 0) + (gitStatus?.ahead ?? 0);
  let gitColor = 'var(--text-3)';
  if (gitSyncState === 'error') {
    gitColor = 'var(--status-red)';
  } else if (gitPending > 0) {
    gitColor = 'var(--status-orange)';
  }

  const hasUpdateNotice =
    updateState.status === 'available' ||
    updateState.status === 'downloading' ||
    updateState.status === 'ready';

  let updateLabel = '';
  if (updateState.status === 'ready') {
    updateLabel = t.sidebarUpdateReady;
  } else if (updateState.status === 'downloading') {
    updateLabel = t.sidebarUpdateDownloading(updateState.percent);
  } else if (updateState.status === 'available') {
    updateLabel = t.sidebarUpdateAvail(updateState.version);
  }

  return (
    <div
      className="relative z-20 shrink-0 h-full select-none"
      style={{
        width: railMode ? 64 : 248,
        transition: 'width 420ms var(--ease)',
      }}
    >
      {/* 侧栏底层色调衬底（native 态透出原生材质并防全屏黑边，solid 态退化为实色） */}
      <div
        data-tauri-drag-region="deep"
        className="absolute inset-0"
        style={{ background: 'var(--side-tint)' }}
      />

      {/* 悬浮液态玻璃侧栏面板（四周内缩 8px，圆角 18px） */}
      <aside
        onPointerMove={handleAsidePointerMove}
        onPointerLeave={handleAsidePointerLeave}
        className="ap-lg absolute top-2 left-2 bottom-2 rounded-[18px] flex flex-col overflow-hidden"
        style={{
          width: isCollapsed ? 48 : 232,
          paddingTop: macPad ? 42 : 12,
          paddingLeft: isCollapsed ? 5 : 10,
          paddingRight: isCollapsed ? 5 : 10,
          paddingBottom: 10,
          transition: 'width 360ms var(--ease), padding 260ms var(--ease), box-shadow 260ms var(--ease)',
          boxShadow:
            railMode && railExpanded
              ? 'var(--lg-shadow), 18px 0 40px rgba(0, 0, 0, 0.24)'
              : 'var(--lg-shadow)',
        }}
      >
        {/* 顶部拖拽避让区（覆盖 macOS 红黄绿灯空白带） */}
        <div
          data-tauri-drag-region="deep"
          className="absolute top-0 inset-x-0"
          style={{ height: macPad ? 42 : 12 }}
        />

        {/* 今日锚点 24 刻度罗盘表盘 */}
        <div data-tauri-drag-region="deep" className="shrink-0">
          <TodayGauge
            today={today}
            done={taskStats.doneTodayCount}
            total={taskStats.todayTotal}
            lang={lang}
            compact={isCollapsed}
          />
        </div>

        {/* 搜索与快速记录行 */}
        <div className="shrink-0 space-y-1">
          <button
            type="button"
            title={`${t.searchShortcut} (${macPad ? '⌘K' : 'Ctrl+K'})`}
            onClick={() => {
              collapseRailImmediately();
              setCommandPaletteOpen(true);
            }}
            className={`ap-lg ap-lg-field w-full h-[34px] rounded-[12px] flex items-center text-[13px] ap-ease ${
              isCollapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5'
            }`}
            style={{ color: 'var(--text-2)' }}
          >
            <Search className="w-[15px] h-[15px] shrink-0" strokeWidth={1.9} />
            {!isCollapsed && (
              <>
                <span className="flex-1 text-left truncate whitespace-nowrap">
                  {t.searchShortcut}
                </span>
                <kbd className="ap-din text-[11px]" style={{ color: 'var(--text-3)' }}>
                  {macPad ? '⌘K' : 'Ctrl+K'}
                </kbd>
              </>
            )}
          </button>

          <button
            type="button"
            title={`${t.qcTestBtn} (${quickCaptureShortcut})`}
            onClick={() => {
              collapseRailImmediately();
              void openQuickCapture();
            }}
            className={`w-full h-[32px] rounded-[9px] flex items-center text-[13px] ap-ease hover:bg-[var(--hover)] ${
              isCollapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5'
            }`}
            style={{ color: 'var(--text-2)' }}
          >
            <Zap className="w-[15px] h-[15px] shrink-0" strokeWidth={1.9} />
            {!isCollapsed && (
              <>
                <span className="flex-1 text-left truncate whitespace-nowrap">
                  {lang === 'zh' ? '快速记录' : 'Quick Capture'}
                </span>
                <kbd className="ap-din text-[11px]" style={{ color: 'var(--text-3)' }}>
                  {formatShortcutBadge(quickCaptureShortcut, macPad)}
                </kbd>
              </>
            )}
          </button>
        </div>

        {/* 三组 9 项导航（0.5px 细线分隔，去大写眉标与图标方块） */}
        <nav className="mt-2.5 flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
          {navGroups.map((group, groupIdx) => (
            <div key={groupIdx}>
              {groupIdx > 0 && (
                <hr
                  className="border-0 my-2"
                  style={{
                    height: '0.5px',
                    background: 'var(--line)',
                    marginLeft: isCollapsed ? 6 : 10,
                    marginRight: isCollapsed ? 6 : 10,
                  }}
                />
              )}
              <div className="space-y-0.5">
                {group.map((item) => {
                  const active = view === item.key;
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      title={isCollapsed ? item.name : undefined}
                      onClick={() => {
                        collapseRailImmediately();
                        setView(item.key);
                      }}
                      className={`relative w-full h-[34px] flex items-center text-[13.5px] transition-colors duration-150 ${
                        isCollapsed ? 'justify-center px-0' : 'gap-2.5 px-2.5'
                      } ${
                        active
                          ? 'ap-lg ap-lg-lens rounded-[11px]'
                          : 'rounded-[9px] hover:bg-[var(--hover)]'
                      }`}
                      style={{
                        color: active ? 'var(--text-1)' : 'var(--text-2)',
                        fontWeight: active ? 600 : 500,
                      }}
                    >
                      <Icon
                        className="w-[15.5px] h-[15.5px] shrink-0"
                        strokeWidth={active ? 2.1 : 1.8}
                        style={{ color: active ? 'var(--accent)' : 'currentColor' }}
                      />
                      {!isCollapsed && (
                        <>
                          <span className="flex-1 text-left truncate whitespace-nowrap">
                            {item.name}
                          </span>
                          {item.count !== undefined && (
                            <span
                              className="ap-din text-[12.5px] font-semibold shrink-0"
                              style={{
                                color: item.hot ? 'var(--status-red)' : 'var(--text-3)',
                              }}
                            >
                              {item.count}
                            </span>
                          )}
                        </>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* 底部状态条（可选黄铜更新提示行 + 单行保存/Git/手机图标状态） */}
        <div className="shrink-0 pt-2 space-y-1.5">
          {hasUpdateNotice && !isCollapsed && (
            <button
              type="button"
              onClick={() => {
                collapseRailImmediately();
                if (updateState.status === 'ready') {
                  void relaunchToApplyUpdate();
                } else {
                  setUpdateModalOpen(true);
                }
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-[9px] text-[11.5px] font-medium ap-ease hover:opacity-90"
              style={{
                background:
                  updateState.status === 'ready'
                    ? 'var(--status-green-soft)'
                    : 'var(--accent-soft)',
                color:
                  updateState.status === 'ready' ? 'var(--status-green)' : 'var(--accent)',
              }}
            >
              <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
              <span className="flex-1 truncate text-left">{updateLabel}</span>
            </button>
          )}

          <div
            className={`flex items-center text-[11.5px] whitespace-nowrap ${
              isCollapsed ? 'flex-col gap-2 px-0' : 'gap-2.5 px-2 pt-1'
            }`}
            style={{ color: 'var(--text-3)' }}
          >
            <button
              type="button"
              onClick={() => {
                collapseRailImmediately();
                if (syncStatus === 'error') {
                  void retryFailedWrites();
                } else {
                  setView('settings');
                }
              }}
              title={lastError || `${syncShortText} · ${dataDir}`}
              className="inline-flex items-center gap-1.5 min-w-0 hover:opacity-80"
              style={{ color: syncStatus === 'error' ? 'var(--status-red)' : 'var(--text-3)' }}
            >
              <span
                className="w-[7px] h-[7px] rounded-full shrink-0"
                style={{ background: syncDotColor }}
              />
              {!isCollapsed && <span className="truncate">{syncShortText}</span>}
            </button>

            {showGitBadge && (
              <button
                type="button"
                disabled={gitSyncState === 'syncing'}
                onClick={() => void syncGitNow(false)}
                title={gitLastError || gitStatus?.remoteUrl || 'Git'}
                className="inline-flex items-center gap-1 shrink-0 hover:opacity-80 disabled:opacity-55"
                style={{ color: gitColor }}
              >
                {gitSyncState === 'syncing' ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <GitBranch className="w-3.5 h-3.5 shrink-0" />
                )}
                {!isCollapsed && gitPending > 0 && (
                  <span className="ap-din font-semibold">↑{gitPending}</span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                collapseRailImmediately();
                setMobileModalOpen(true);
              }}
              title={t.mobileNavBtn}
              className={`inline-flex items-center gap-1 shrink-0 hover:opacity-80 ${
                isCollapsed ? '' : 'ml-auto'
              }`}
              style={{ color: mobileStatus?.running ? 'var(--status-green)' : 'var(--text-3)' }}
            >
              <Smartphone className="w-3.5 h-3.5 shrink-0" />
              {mobileStatus?.running && (
                <span className="inline-flex items-center gap-1">
                  <span
                    className="w-[6px] h-[6px] rounded-full shrink-0"
                    style={{ background: 'var(--status-green)' }}
                  />
                  {!isCollapsed && (
                    <span className="ap-din font-semibold">{mobileStatus.sessions.length}</span>
                  )}
                </span>
              )}
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
