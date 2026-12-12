import { lazy, Suspense, useEffect, type ReactNode } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import type { ViewKey } from '@/domain/types';
import { flushRegisteredBeforeHooks, useWorkbenchStore } from '@/store/workbenchStore';
import { Sidebar } from '@/components/Sidebar';
import { PermissionPromptModal } from '@/components/PermissionPromptModal';
import { ToastHost } from '@/components/Dialogs';
import { AUTO_UPDATE_INTERVAL_MS } from '@/services/updater';
import { isTauriRuntime, storageApi } from '@/services/storage';
import { getDemoQueryParams, isWebsiteDemoMode } from '@/services/demoMode';
import { hasOpenDialog, isImeComposing } from '@/hooks/useDialogA11y';
import { TasksView } from '@/views/TasksView';
import '@/styles/global.css';

// 非首屏视图与低频重模态框（含二维码库与富文本编辑器）按需懒加载，缩短主窗首屏解析耗时
const KanbanView = lazy(() =>
  import('@/views/KanbanView').then((m) => ({ default: m.KanbanView })),
);
const ScheduleView = lazy(() =>
  import('@/views/ScheduleView').then((m) => ({ default: m.ScheduleView })),
);
const KnowledgeView = lazy(() =>
  import('@/views/KnowledgeView').then((m) => ({ default: m.KnowledgeView })),
);
const NotesView = lazy(() =>
  import('@/views/NotesView').then((m) => ({ default: m.NotesView })),
);
const StickiesView = lazy(() =>
  import('@/views/StickiesView').then((m) => ({ default: m.StickiesView })),
);
const ProjectsView = lazy(() =>
  import('@/views/ProjectsView').then((m) => ({ default: m.ProjectsView })),
);
const ReviewView = lazy(() =>
  import('@/views/ReviewView').then((m) => ({ default: m.ReviewView })),
);
const SettingsView = lazy(() =>
  import('@/views/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const CommandPalette = lazy(() =>
  import('@/components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
const QuickCaptureWindow = lazy(() =>
  import('@/components/QuickCaptureWindow').then((m) => ({ default: m.QuickCaptureWindow })),
);
const UpdatePromptModal = lazy(() =>
  import('@/components/UpdatePromptModal').then((m) => ({ default: m.UpdatePromptModal })),
);
const MobileAccessModal = lazy(() =>
  import('@/components/MobileAccessModal').then((m) => ({ default: m.MobileAccessModal })),
);

const VIEW_SHORTCUTS: ViewKey[] = [
  'tasks',
  'kanban',
  'schedule',
  'projects',
  'knowledge',
  'notes',
  'stickies',
  'review',
  'settings',
];

/**
 * 按当前激活视图返回对应视图节点，避免在 JSX 中堆叠条件分支。
 */
function renderActiveView(view: ViewKey): ReactNode {
  switch (view) {
    case 'tasks':
      return <TasksView />;
    case 'kanban':
      return <KanbanView />;
    case 'schedule':
      return <ScheduleView />;
    case 'knowledge':
      return <KnowledgeView />;
    case 'notes':
      return <NotesView />;
    case 'stickies':
      return <StickiesView />;
    case 'projects':
      return <ProjectsView />;
    case 'review':
      return <ReviewView />;
    case 'settings':
      return <SettingsView />;
    default:
      return <TasksView />;
  }
}

/**
 * 桌面主工作台根组件：使用细粒度状态订阅隔离数据变更引起的全局重渲染。
 */
export function App() {
  const {
    ready,
    theme,
    accent,
    lang,
    view,
    warnings,
    commandPaletteOpen,
    quickCapturePreviewOpen,
    mobileModalOpen,
    updateModalOpen,
    init,
    syncCurrentDate,
    setView,
    openInspector,
    setCommandPaletteOpen,
    setQuickCapturePreviewOpen,
    setMobileModalOpen,
    flushPendingWrites,
    handleExternalChange,
    checkForUpdates,
    checkForUpdatesIfStale,
    dismissWarning,
  } = useWorkbenchStore(
    useShallow((s) => ({
      ready: s.ready,
      theme: s.config.theme,
      accent: s.config.accent,
      lang: s.config.lang,
      view: s.view,
      warnings: s.warnings,
      commandPaletteOpen: s.commandPaletteOpen,
      quickCapturePreviewOpen: s.quickCapturePreviewOpen,
      mobileModalOpen: s.mobileModalOpen,
      updateModalOpen: s.updateModalOpen,
      init: s.init,
      syncCurrentDate: s.syncCurrentDate,
      setView: s.setView,
      openInspector: s.openInspector,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      setQuickCapturePreviewOpen: s.setQuickCapturePreviewOpen,
      setMobileModalOpen: s.setMobileModalOpen,
      flushPendingWrites: s.flushPendingWrites,
      handleExternalChange: s.handleExternalChange,
      checkForUpdates: s.checkForUpdates,
      checkForUpdatesIfStale: s.checkForUpdatesIfStale,
      dismissWarning: s.dismissWarning,
    })),
  );

  // Initialize workspace & listeners
  useEffect(() => {
    void init();
  }, [init]);

  // Apply Light / Dark / System theme + Accent color to document root
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');

    const apply = () => {
      let resolved: string = theme;
      if (theme === 'system') {
        resolved = mq.matches ? 'dark' : 'light';
      }
      root.dataset.theme = resolved;
      root.dataset.accent = accent;
      root.lang = lang === 'en' ? 'en' : 'zh-CN';
    };

    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme, accent, lang]);

  // Flush writes on hide/unload and verify external changes + stale update checks on focus
  useEffect(() => {
    const flushAllNow = async () => {
      await flushRegisteredBeforeHooks();
      await flushPendingWrites();
    };
    const onVis = () => {
      if (document.hidden) {
        void flushAllNow();
      } else {
        syncCurrentDate();
        void checkForUpdatesIfStale();
      }
    };
    const onUnload = () => {
      void flushAllNow();
    };
    const onFocus = () => {
      syncCurrentDate();
      void handleExternalChange({ source: 'focus' });
      void checkForUpdatesIfStale();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('focus', onFocus);

    let disposed = false;
    let unlistenExitFlush: (() => void) | null = null;
    if (isTauriRuntime()) {
      void storageApi
        .onFlushBeforeExit((requestId) => {
          void flushAllNow().finally(() => {
            void storageApi.confirmFlushBeforeExit(requestId, 'main');
          });
        })
        .then((fn) => {
          if (disposed) {
            fn();
          } else {
            unlistenExitFlush = fn;
          }
        });
    }

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('focus', onFocus);
      if (unlistenExitFlush) unlistenExitFlush();
    };
  }, [flushPendingWrites, handleExternalChange, checkForUpdatesIfStale, syncCurrentDate]);

  // 精确调度次日午夜 +200ms 定时刷新，解决长时间常驻后台跨天不自动更新“今天”的问题
  useEffect(() => {
    if (!ready) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNextMidnight = () => {
      const now = new Date();
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        0,
        200,
      );
      const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
      timer = setTimeout(() => {
        syncCurrentDate();
        scheduleNextMidnight();
      }, delay);
    };
    syncCurrentDate();
    scheduleNextMidnight();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [ready, syncCurrentDate]);

  // Periodic silent version check every 1 hour (desktop app only)
  useEffect(() => {
    if (!ready || !isTauriRuntime()) return;
    const timer = setInterval(() => {
      void checkForUpdates(true);
    }, AUTO_UPDATE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [ready, checkForUpdates]);

  // 官网 `?demo=1` 演示模式控制桥（桌面运行时严格关闭，按需动态导入避免混入桌面主包）
  useEffect(() => {
    if (!ready || !isWebsiteDemoMode()) return;

    let cancelled = false;
    let onMessage: ((ev: MessageEvent) => void) | null = null;

    void import('@/services/demoBridge').then((demo) => {
      if (cancelled) return;
      const initial = getDemoQueryParams();
      if (initial.view) {
        setView(initial.view);
        if (initial.view === 'knowledge') {
          useWorkbenchStore.getState().setActiveDocPath(demo.getDemoFlagshipDocPath(initial.lang));
        }
      }

      try {
        window.parent?.postMessage({ type: 'ANCHOR_DEMO_READY' }, window.location.origin);
      } catch {
        // ignore standalone preview
      }

      onMessage = (ev: MessageEvent) => {
        if (ev.origin !== window.location.origin || !ev.data || typeof ev.data !== 'object') return;
        const msg = ev.data as {
          type?: string;
          view?: ViewKey;
          theme?: 'dark' | 'light';
          accent?: 'blue' | 'indigo' | 'teal' | 'graphite';
          lang?: 'zh' | 'en';
          overlay?: 'quick-capture' | 'spotlight' | 'mobile' | 'none';
        };

        const st = useWorkbenchStore.getState();

        if (msg.type === 'ANCHOR_DEMO_SET_VIEW' && msg.view) {
          st.setCommandPaletteOpen(false);
          st.setQuickCapturePreviewOpen(false);
          st.setMobileModalOpen(false);
          st.openInspector(null);
          st.setView(msg.view);
          if (msg.view === 'knowledge') {
            st.setActiveDocPath(demo.getDemoFlagshipDocPath(st.config.lang));
          }
        } else if (msg.type === 'ANCHOR_DEMO_SET_THEME') {
          const nextCfg = {
            ...st.config,
            theme: msg.theme ?? st.config.theme,
            accent: msg.accent ?? st.config.accent,
          };
          demo.saveDemoConfig(nextCfg);
          useWorkbenchStore.setState({ config: nextCfg });
        } else if (msg.type === 'ANCHOR_DEMO_SET_LANG' && msg.lang && msg.lang !== st.config.lang) {
          const nextData = demo.resetDemoLanguage(msg.lang, st.config);
          const nextCfg = { ...st.config, lang: msg.lang };
          demo.saveDemoConfig(nextCfg);
          useWorkbenchStore.setState({
            config: nextCfg,
            data: nextData,
            activeDocPath:
              st.view === 'knowledge' ? demo.getDemoFlagshipDocPath(msg.lang) : st.activeDocPath,
          });
        } else if (msg.type === 'ANCHOR_DEMO_OPEN_OVERLAY') {
          st.setCommandPaletteOpen(msg.overlay === 'spotlight');
          st.setQuickCapturePreviewOpen(msg.overlay === 'quick-capture');
          if (msg.overlay === 'mobile') {
            useWorkbenchStore.setState({ mobileStatus: demo.getDemoMobileServerStatus() });
            st.setMobileModalOpen(true);
          } else {
            st.setMobileModalOpen(false);
          }
        }
      };

      window.addEventListener('message', onMessage);
    });

    return () => {
      cancelled = true;
      if (onMessage) {
        window.removeEventListener('message', onMessage);
      }
    };
  }, [ready, setView]);

  // 全局快捷键：Cmd/Ctrl + K（聚焦搜索）、Cmd/Ctrl + N（派发语义新建事件）、Esc、Cmd/Ctrl + 1..9 切视图
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.key === 'Escape') {
        if (hasOpenDialog()) return;
        if (mobileModalOpen) {
          setMobileModalOpen(false);
          return;
        }
        if (quickCapturePreviewOpen) {
          setQuickCapturePreviewOpen(false);
          return;
        }
        if (commandPaletteOpen) {
          setCommandPaletteOpen(false);
          return;
        }
        openInspector(null);
        return;
      }
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      const modalBlocking =
        hasOpenDialog() ||
        mobileModalOpen ||
        quickCapturePreviewOpen ||
        updateModalOpen;
      const lower = e.key.toLowerCase();
      if (lower === 'k') {
        if (modalBlocking && !commandPaletteOpen) return;
        e.preventDefault();
        setCommandPaletteOpen(!commandPaletteOpen);
        return;
      }
      if (modalBlocking || commandPaletteOpen) return;
      if (lower === 'n') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('anchor:new-item'));
        return;
      }
      const num = Number(e.key);
      if (num >= 1 && num <= VIEW_SHORTCUTS.length) {
        e.preventDefault();
        setView(VIEW_SHORTCUTS[num - 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    commandPaletteOpen,
    quickCapturePreviewOpen,
    mobileModalOpen,
    updateModalOpen,
    openInspector,
    setCommandPaletteOpen,
    setQuickCapturePreviewOpen,
    setMobileModalOpen,
    setView,
  ]);

  if (!ready) {
    return (
      <div
        data-tauri-drag-region="deep"
        className="h-full flex items-center justify-center text-[13px] select-none"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          backgroundImage: 'var(--bg-canvas-glow)',
          color: 'var(--text-3)',
        }}
      >
        Loading Anchor…
      </div>
    );
  }

  return (
    <div
      className="h-full w-full flex overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        backgroundImage: 'var(--bg-canvas-glow)',
      }}
    >
      <Sidebar />

      {/* Right Inset Floating Workspace Shell */}
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden pr-2.5 pb-2.5">
        {/* Seamless 10px Top Edge Drag Strip above the floating workspace shell */}
        <div data-tauri-drag-region="deep" className="h-2.5 shrink-0" />

        {/* Recovery warnings banner if any corrupted JSON fell back to snapshot */}
        {warnings.length > 0 && (
          <div data-tauri-drag-region="deep" className="pb-2 space-y-2 shrink-0">
            {warnings.map((w, i) => (
              <div
                key={i}
                className="px-3.5 py-2.5 rounded-[12px] flex items-center gap-2.5 text-[12.5px]"
                style={{
                  background: 'var(--status-orange-soft)',
                  border: '1px solid color-mix(in srgb, var(--status-orange) 24%, transparent)',
                  color: 'var(--status-orange)',
                }}
              >
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span className="flex-1">{w}</span>
                <button
                  type="button"
                  onClick={() => dismissWarning(i)}
                  className="p-0.5 rounded hover:opacity-75"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <main className="flex-1 min-h-0 overflow-hidden ap-workspace-shell">
          <Suspense fallback={<div className="h-full w-full" />}>
            {renderActiveView(view)}
          </Suspense>
        </main>
      </div>

      {commandPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette />
        </Suspense>
      )}
      {quickCapturePreviewOpen && (
        <Suspense fallback={null}>
          <QuickCaptureWindow onClose={() => setQuickCapturePreviewOpen(false)} />
        </Suspense>
      )}
      {updateModalOpen && (
        <Suspense fallback={null}>
          <UpdatePromptModal />
        </Suspense>
      )}
      {mobileModalOpen && (
        <Suspense fallback={null}>
          <MobileAccessModal />
        </Suspense>
      )}
      <PermissionPromptModal />
      <ToastHost />
    </div>
  );
}
