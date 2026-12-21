import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  CalendarDays,
  CheckCircle2,
  Lightbulb,
  Loader2,
  LogOut,
  Moon,
  RefreshCw,
  Search,
  ShieldAlert,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import {
  DEFAULT_POETIC_SKIN,
  isActive,
  normalizePoeticSkinId,
  type AccentColor,
  type Lang,
  type Note,
  type PoeticSkinId,
  type Project,
  type Task,
  type TaskStatus,
  type WorkspaceData,
} from '@/domain/types';
import { applyPoeticAppearanceToRoot } from '@/domain/poeticThemes';
import { createEmptyWorkspace, normalizeTask } from '@/domain/merge';
import type { DocEntry } from '@/domain/docs';
import { todayStr } from '@/domain/date';
import { extractPairTokenFromSearch, mergeMobileShardItems } from '@/domain/mobileSync';
import {
  formatMobileApiError,
  mobileApi,
  MOBILE_TAB_CLIENT_ID,
  MobileApiError,
  type MobileBootstrapPayload,
} from './api';
import { MobileConfirmDialog, type MobileConfirmOptions } from './MobileConfirmDialog';
import { MobileTasksTab } from './MobileTasksTab';
import { MobileScheduleTab } from './MobileScheduleTab';
import { MobileKnowledgeTab } from './MobileKnowledgeTab';
import { MobileNotesTab } from './MobileNotesTab';
import { MobileReviewTab } from './MobileReviewTab';
import { MobileTaskEditor } from './MobileTaskEditor';
import { MobileSearchModal } from './MobileSearchModal';

type MobileTab = 'tasks' | 'schedule' | 'knowledge' | 'notes' | 'review';
type AuthPhase = 'checking' | 'authenticated' | 'unauthenticated';

/** 根据手机浏览器首选语言推断初始界面语言，登录或同步桌面配置后自动对齐桌面端 */
function detectInitialMobileLang(): Lang {
  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
    if (/^en\b/i.test(navigator.language)) return 'en';
  }
  return 'zh';
}

/** 计算距离本地次日 00:00:00.200 的毫秒数，供跨午夜自动刷新定时器调度 */
function msUntilNextMidnight(): number {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 200);
  return Math.max(1000, next.getTime() - now.getTime());
}

interface ToastMsg {
  id: number;
  text: string;
  tone: 'ok' | 'err';
}

export function MobileApp() {
  const [phase, setPhase] = useState<AuthPhase>('checking');
  const [authError, setAuthError] = useState<string>('');
  const [lang, setLang] = useState<Lang>(() => detectInitialMobileLang());
  const [accent, setAccent] = useState<AccentColor>('brass');
  const [uiSkin, setUiSkin] = useState<PoeticSkinId>(DEFAULT_POETIC_SKIN);
  const [themePref, setThemePref] = useState<'system' | 'light' | 'dark'>('system');
  const [resolvedTheme, setResolvedTheme] = useState<'light' | 'dark'>(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light',
  );
  const [today, setToday] = useState<string>(() => todayStr());

  const [tab, setTab] = useState<MobileTab>('tasks');
  const [workspace, setWorkspace] = useState<WorkspaceData>(() => createEmptyWorkspace(todayStr()));
  const [docsTree, setDocsTree] = useState<DocEntry[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [sseDisconnected, setSseDisconnected] = useState(false);

  // Shared modals & overlays
  const [searchOpen, setSearchOpen] = useState(false);
  const [taskEditor, setTaskEditor] = useState<{
    open: boolean;
    task: Task | null;
    defaultDue?: string;
    defaultProjectId?: string;
    defaultStatus?: TaskStatus;
  }>({ open: false, task: null });
  const [externalProjectFilter, setExternalProjectFilter] = useState<{
    projectId: string;
    seq: number;
  } | null>(null);
  const [externalOpenNoteId, setExternalOpenNoteId] = useState<string | null>(null);
  const [externalOpenDocPath, setExternalOpenDocPath] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    options: MobileConfirmOptions | null;
  }>({ open: false, options: null });

  // 子页签编辑脏态与返回栈协同状态
  const [noteEditorOpen, setNoteEditorOpen] = useState(false);
  const [kbBackDepth, setKbBackDepth] = useState(0);

  const reloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const dirtyEventsRef = useRef<Set<string>>(new Set());
  const lastDesktopThemeRef = useRef<'system' | 'light' | 'dark' | null>(null);
  const confirmResolverRef = useRef<((confirmed: boolean) => void) | null>(null);
  const kbDirtyRef = useRef(false);
  const taskEditorBackRef = useRef<(() => void) | null>(null);
  const notesBackRef = useRef<(() => void) | null>(null);
  const knowledgeBackRef = useRef<(() => void) | null>(null);
  const historyDepthRef = useRef(0);
  const ignorePopCountRef = useRef(0);
  const langRef = useRef<Lang>(lang);
  const zhRef = useRef<boolean>(lang !== 'en');

  const zh = lang !== 'en';
  langRef.current = lang;
  zhRef.current = zh;

  /** 弹出移动端统一自绘确认对话框并返回 Promise<boolean> */
  const requestConfirm = useCallback((options: MobileConfirmOptions): Promise<boolean> => {
    if (confirmResolverRef.current) {
      confirmResolverRef.current(false);
      confirmResolverRef.current = null;
    }
    setConfirmState({ open: true, options });
    return new Promise<boolean>((resolve) => {
      confirmResolverRef.current = resolve;
    });
  }, []);

  /** 结束当前确认弹窗并向调用方派发结果 */
  const resolveConfirm = useCallback((confirmed: boolean) => {
    setConfirmState({ open: false, options: null });
    const resolver = confirmResolverRef.current;
    confirmResolverRef.current = null;
    resolver?.(confirmed);
  }, []);

  /** 将桌面端推送或拉取到的外观与语言偏好同步到移动端（桌面主题未实际变化时保留用户在移动端的手动深浅色切换） */
  const syncDesktopPrefs = useCallback((prefs?: MobileBootstrapPayload['prefs']) => {
    if (!prefs) return;
    if (prefs.lang === 'en' || prefs.lang === 'zh') {
      setLang(prefs.lang);
      langRef.current = prefs.lang;
      zhRef.current = prefs.lang !== 'en';
    }
    if (prefs.uiAccent) {
      setAccent(prefs.uiAccent);
    }
    if (prefs.uiSkin) {
      setUiSkin(normalizePoeticSkinId(prefs.uiSkin));
    }
    if (prefs.theme === 'system' || prefs.theme === 'light' || prefs.theme === 'dark') {
      if (lastDesktopThemeRef.current === null || lastDesktopThemeRef.current !== prefs.theme) {
        lastDesktopThemeRef.current = prefs.theme;
        setThemePref(prefs.theme);
      }
    }
  }, []);

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ id: Date.now(), text, tone });
    toastTimerRef.current = setTimeout(() => setToast(null), 2600);
  }, []);

  // 将当前全局诗境、明暗极性、强调色与语言双属性正交挂载到移动端根节点
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const resolved = applyPoeticAppearanceToRoot(root, {
        uiSkin,
        theme: themePref,
        uiAccent: accent,
        lang,
        prefersDark: mq.matches,
      });
      setResolvedTheme(resolved);
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [uiSkin, themePref, accent, lang]);

  const loadBootstrap = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const boot = await mobileApi.bootstrap();
      syncDesktopPrefs(boot.prefs);
      setWorkspace({
        meta: boot.meta || createEmptyWorkspace(todayStr()).meta,
        tasks: (boot.tasks || []).map((t) => normalizeTask(t)),
        projects: boot.projects || [],
        notes: boot.notes || [],
        stickies: [],
      });
      setDocsTree(boot.docsTree || []);
      setSseDisconnected(false);
    } catch (err) {
      if (err instanceof MobileApiError && err.status === 401) {
        setPhase('unauthenticated');
        setAuthError(
          zhRef.current
            ? '会话已失效或已被电脑端断开，请重新扫描桌面端二维码。'
            : 'Session expired or revoked on desktop. Please scan a fresh QR code.',
        );
      } else if (!silent) {
        showToast(formatMobileApiError(err, langRef.current), 'err');
      }
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, [showToast, syncDesktopPrefs]);

  const refreshDocsTree = useCallback(async () => {
    try {
      const tree = await mobileApi.listDocsTree();
      setDocsTree(tree);
    } catch {
      // ignore transient error
    }
  }, []);

  // Initial auth handshake: consume one-time ?pair=... via POST (never GET!) and strip URL
  useEffect(() => {
    let cancelled = false;
    const bootstrapAuth = async () => {
      const pairToken = extractPairTokenFromSearch(window.location.search);
      if (pairToken) {
        // Immediately clean URL bar so screenshots/forwards never leak pairing code
        window.history.replaceState({}, '', window.location.pathname || '/');
        try {
          const paired = await mobileApi.pair(pairToken);
          if (cancelled) return;
          sessionIdRef.current = paired.sessionId || null;
          setPhase('authenticated');
          await loadBootstrap(false);
          return;
        } catch (err) {
          if (cancelled) return;
          // Maybe the user already had a valid session cookie and re-opened an old link
          try {
            const sess = await mobileApi.checkSession();
            if (!cancelled) syncDesktopPrefs(sess.prefs);
            if (sess.authenticated && !cancelled) {
              sessionIdRef.current = sess.sessionId || null;
              setPhase('authenticated');
              await loadBootstrap(false);
              return;
            }
          } catch {
            // ignore
          }
          setAuthError(formatMobileApiError(err, langRef.current));
          setPhase('unauthenticated');
          return;
        }
      }

      try {
        const sess = await mobileApi.checkSession();
        if (cancelled) return;
        syncDesktopPrefs(sess.prefs);
        if (sess.authenticated) {
          sessionIdRef.current = sess.sessionId || null;
          setPhase('authenticated');
          await loadBootstrap(false);
        } else {
          setAuthError(
            zhRef.current
              ? '请使用手机扫描 Anchor 桌面端「手机访问」面板中的二维码接入。'
              : 'Please scan the QR code in Anchor desktop’s "Mobile Access" panel to connect.',
          );
          setPhase('unauthenticated');
        }
      } catch {
        if (!cancelled) {
          setAuthError(
            zhRef.current
              ? '无法连接到 Anchor 桌面端，请确认电脑开机且已开启「手机访问」。'
              : 'Unable to reach Anchor desktop. Ensure your computer is awake and "Mobile Access" is running.',
          );
          setPhase('unauthenticated');
        }
      }
    };
    void bootstrapAuth();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 跨午夜精准定时刷新 + 切回前台兜底检测，确保今日待办、日程高亮与复盘周期零延迟结转
  useEffect(() => {
    if (phase !== 'authenticated') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastKnownToday = todayStr();
    const checkDateRollover = () => {
      const fresh = todayStr();
      if (lastKnownToday !== fresh) {
        lastKnownToday = fresh;
        setToday(fresh);
        void loadBootstrap(true);
      }
    };
    const schedule = () => {
      timer = setTimeout(() => {
        checkDateRollover();
        schedule();
      }, msUntilNextMidnight());
    };
    schedule();
    const onWakeCheck = () => {
      if (!document.hidden) checkDateRollover();
    };
    window.addEventListener('focus', onWakeCheck);
    document.addEventListener('visibilitychange', onWakeCheck);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', onWakeCheck);
      document.removeEventListener('visibilitychange', onWakeCheck);
    };
  }, [phase, loadBootstrap]);

  // 移动端轻量返回栈：覆盖层（确认框/灯箱/搜索/编辑器/知识库深层）入栈，底部 Tab 切换不入栈
  const activeBackDepth = useMemo(() => {
    if (phase !== 'authenticated') return 0;
    let d = 0;
    if (tab === 'knowledge') d += kbBackDepth;
    if (tab === 'notes' && noteEditorOpen) d += 1;
    if (taskEditor.open) d += 1;
    if (searchOpen) d += 1;
    if (lightboxUrl) d += 1;
    if (confirmState.open) d += 1;
    return d;
  }, [
    phase,
    tab,
    kbBackDepth,
    noteEditorOpen,
    taskEditor.open,
    searchOpen,
    lightboxUrl,
    confirmState.open,
  ]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const cur = historyDepthRef.current;
    if (activeBackDepth > cur) {
      for (let i = cur + 1; i <= activeBackDepth; i += 1) {
        window.history.pushState({ anchorMobileBack: i }, '');
      }
      historyDepthRef.current = activeBackDepth;
    } else if (activeBackDepth < cur) {
      const diff = cur - activeBackDepth;
      historyDepthRef.current = activeBackDepth;
      ignorePopCountRef.current += 1;
      window.history.go(-diff);
    }
  }, [activeBackDepth]);

  const popStateActionRef = useRef<() => void>(() => {});
  popStateActionRef.current = () => {
    if (confirmState.open) {
      resolveConfirm(false);
      return;
    }
    if (lightboxUrl) {
      setLightboxUrl(null);
      return;
    }
    if (searchOpen) {
      setSearchOpen(false);
      return;
    }
    if (taskEditor.open) {
      taskEditorBackRef.current?.();
      return;
    }
    if (tab === 'notes' && noteEditorOpen) {
      notesBackRef.current?.();
      return;
    }
    if (tab === 'knowledge' && kbBackDepth > 0) {
      knowledgeBackRef.current?.();
    }
  };

  useEffect(() => {
    const onPopState = () => {
      if (ignorePopCountRef.current > 0) {
        ignorePopCountRef.current -= 1;
        return;
      }
      historyDepthRef.current = Math.max(0, historyDepthRef.current - 1);
      popStateActionRef.current();
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Live SSE sync stream from desktop (支持定向会话吊销、事件脏集合合并防吞事件、指数退避重连与重连补拉)
  useEffect(() => {
    if (phase !== 'authenticated') return;
    let disposed = false;
    let es: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelayMs = 1000;
    let hadConnectedOnce = false;
    let checkingAuth = false;

    /** 按 SSE 脏分片集合执行增量拉取，仅在整库切换或全量变更时回退至 bootstrap */
    const flushDirtyEvents = () => {
      const pending = new Set(dirtyEventsRef.current);
      dirtyEventsRef.current.clear();
      if (pending.size === 0) return;

      const needsFullBootstrap =
        pending.has('all') ||
        pending.has('workspace') ||
        pending.has('workspace-switched') ||
        pending.has('workspace-synced');

      if (needsFullBootstrap) {
        void loadBootstrap(true);
        return;
      }

      if (pending.has('tasks')) {
        void mobileApi
          .getShard<Task[]>('tasks')
          .then((res) => {
            if (disposed || !Array.isArray(res.data)) return;
            setWorkspace((prev) => ({
              ...prev,
              tasks: res.data.map((t) => normalizeTask(t)),
            }));
          })
          .catch(() => {});
      }
      if (pending.has('projects')) {
        void mobileApi
          .getShard<Project[]>('projects')
          .then((res) => {
            if (disposed || !Array.isArray(res.data)) return;
            setWorkspace((prev) => ({ ...prev, projects: res.data }));
          })
          .catch(() => {});
      }
      if (pending.has('notes')) {
        void mobileApi
          .getShard<Note[]>('notes')
          .then((res) => {
            if (disposed || !Array.isArray(res.data)) return;
            setWorkspace((prev) => ({ ...prev, notes: res.data }));
          })
          .catch(() => {});
      }
      if (pending.has('meta')) {
        void mobileApi
          .getShard<WorkspaceData['meta']>('meta')
          .then((res) => {
            if (disposed || !res.data || typeof res.data !== 'object') return;
            setWorkspace((prev) => ({ ...prev, meta: res.data }));
          })
          .catch(() => {});
      }
      if (pending.has('docs')) {
        void refreshDocsTree();
      }
      if (pending.has('prefs')) {
        void mobileApi
          .getShard<MobileBootstrapPayload['prefs']>('prefs')
          .then((res) => {
            if (disposed || !res.data) return;
            syncDesktopPrefs(res.data);
          })
          .catch(() => {});
      }
    };

    const closeCurrentStream = () => {
      if (es) {
        es.close();
        es = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer) return;
      const delay = retryDelayMs;
      retryDelayMs = Math.min(15_000, retryDelayMs * 2);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!disposed) connect();
      }, delay);
    };

    const handleDisconnect = () => {
      if (disposed) return;
      setSseDisconnected(true);
      closeCurrentStream();
      if (checkingAuth) return;
      checkingAuth = true;
      void mobileApi
        .checkSession()
        .then((sess) => {
          if (disposed) return;
          if (!sess.authenticated) {
            sessionIdRef.current = null;
            setPhase('unauthenticated');
            setAuthError(
              zhRef.current
                ? '当前会话已失效或被电脑端断开，请重新扫码配对。'
                : 'Session expired or disconnected from desktop. Scan a fresh QR code to reconnect.',
            );
            return;
          }
          if (sess.sessionId) {
            sessionIdRef.current = sess.sessionId;
          }
          scheduleReconnect();
        })
        .catch(() => {
          if (!disposed) {
            scheduleReconnect();
          }
        })
        .finally(() => {
          checkingAuth = false;
        });
    };

    const connect = () => {
      if (disposed) return;
      closeCurrentStream();
      const nextEs = new EventSource('/api/events', { withCredentials: true });
      es = nextEs;

      nextEs.onopen = () => {
        if (disposed || es !== nextEs) return;
        const isReconnect = hadConnectedOnce;
        hadConnectedOnce = true;
        retryDelayMs = 1000;
        setSseDisconnected(false);
        // 断线重连成功后自动补拉工作区与文档树，避免漏掉离线期间变更
        if (isReconnect) {
          void loadBootstrap(true);
          void refreshDocsTree();
        }
      };

      nextEs.addEventListener('sync', (ev) => {
        if (disposed || es !== nextEs) return;
        const raw = String((ev as MessageEvent).data || '');
        let kind = raw;
        let origin = '';
        if (raw.startsWith('{')) {
          try {
            const parsed = JSON.parse(raw) as { kind?: unknown; origin?: unknown };
            if (typeof parsed.kind === 'string') kind = parsed.kind;
            if (typeof parsed.origin === 'string') origin = parsed.origin;
          } catch {
            // 保留原始文本作为事件类型
          }
        }
        if (kind === 'auth-revoked' || kind.startsWith('auth-revoked:')) {
          const targetId = kind.startsWith('auth-revoked:') ? kind.slice('auth-revoked:'.length) : '';
          const myId = sessionIdRef.current || '';
          const isMe = !targetId || !myId || targetId === myId;
          if (!isMe) {
            return;
          }
          closeCurrentStream();
          sessionIdRef.current = null;
          setPhase('unauthenticated');
          setAuthError(
            zhRef.current
              ? '当前设备已被电脑端断开连接，请重新扫码配对。'
              : 'This device was disconnected from desktop. Scan a fresh QR code to reconnect.',
          );
          return;
        }
        // 本标签页自身发起的写入已在接口返回时局部合并，跳过回环重拉
        if (origin && origin === MOBILE_TAB_CLIENT_ID) {
          return;
        }
        dirtyEventsRef.current.add(kind || 'all');
        if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
        reloadTimerRef.current = setTimeout(flushDirtyEvents, 260);
      });

      nextEs.onerror = () => {
        if (disposed || es !== nextEs) return;
        handleDisconnect();
      };
    };

    const onWake = () => {
      if (disposed || document.hidden) return;
      if (!es || es.readyState === EventSource.CLOSED) {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        retryDelayMs = 1000;
        connect();
      }
    };

    connect();
    window.addEventListener('online', onWake);
    document.addEventListener('visibilitychange', onWake);

    return () => {
      disposed = true;
      closeCurrentStream();
      window.removeEventListener('online', onWake);
      document.removeEventListener('visibilitychange', onWake);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (reloadTimerRef.current) clearTimeout(reloadTimerRef.current);
      dirtyEventsRef.current.clear();
    };
  }, [phase, loadBootstrap, refreshDocsTree, syncDesktopPrefs]);

  const activeTasks = useMemo(() => workspace.tasks.filter(isActive), [workspace.tasks]);
  const activeProjects = useMemo(() => workspace.projects.filter(isActive), [workspace.projects]);
  const activeNotes = useMemo(() => workspace.notes.filter(isActive), [workspace.notes]);

  const handleTaskSaved = useCallback((saved: Task) => {
    setWorkspace((prev) => ({
      ...prev,
      tasks: mergeMobileShardItems(prev.tasks, [saved], (t) => normalizeTask(t)),
    }));
  }, []);

  const handleProjectSaved = useCallback((saved: Project) => {
    setWorkspace((prev) => ({
      ...prev,
      projects: mergeMobileShardItems(prev.projects, [saved]),
    }));
  }, []);

  const handleProjectDeleted = useCallback((projectId: string) => {
    const now = Date.now();
    setWorkspace((prev) => ({
      ...prev,
      projects: prev.projects.map((p) =>
        p.id === projectId ? { ...p, deletedAt: now, updatedAt: now } : p,
      ),
      tasks: prev.tasks.map((t) =>
        t.projectId === projectId ? { ...t, projectId: '', updatedAt: now } : t,
      ),
    }));
  }, []);

  const handleNoteSaved = useCallback((saved: Note) => {
    setWorkspace((prev) => ({
      ...prev,
      notes: mergeMobileShardItems(prev.notes, [saved]),
    }));
  }, []);

  const handleLogout = async () => {
    const ok = await requestConfirm({
      title: zh ? '退出当前手机连接？' : 'Disconnect this device?',
      body: zh ? '退出后如需再次访问，需要重新扫描桌面端二维码。' : 'You will need to scan the desktop QR code again to reconnect.',
      confirmLabel: zh ? '退出连接' : 'Disconnect',
      danger: true,
    });
    if (!ok) return;
    try {
      await mobileApi.logout();
    } catch {
      // ignore
    }
    setPhase('unauthenticated');
    setAuthError(zh ? '已安全退出连接，如需使用请重新扫码。' : 'Disconnected cleanly. Scan QR to reconnect.');
  };

  /** 切换底部页签前检查知识库未保存编辑状态，避免切换页签卸载组件导致文档草稿丢失 */
  const handleSwitchTab = async (nextTab: MobileTab) => {
    if (nextTab === tab) return;
    if (tab === 'knowledge' && kbDirtyRef.current) {
      const ok = await requestConfirm({
        title: zh ? '放弃未保存的文档修改？' : 'Discard unsaved document edits?',
        body: zh
          ? '离开知识库页签后，当前正在编辑但未保存的文档修改将会丢失。'
          : 'Leaving the Docs tab will discard your unsaved edits.',
        confirmLabel: zh ? '放弃并切换' : 'Discard & Switch',
        cancelLabel: zh ? '继续编辑' : 'Keep Editing',
        danger: true,
      });
      if (!ok) return;
      kbDirtyRef.current = false;
    }
    setTab(nextTab);
  };

  const toggleTheme = () => {
    setThemePref((cur) => {
      if (cur === 'dark') return 'light';
      if (cur === 'light') return 'dark';
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'light' : 'dark';
    });
  };

  if (phase === 'checking') {
    return (
      <div
        className="h-full w-full flex flex-col items-center justify-center gap-3 p-6 ap-contour-bg"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          color: 'var(--text-2)',
        }}
      >
        <Loader2 className="w-7 h-7 animate-spin" style={{ color: 'var(--accent)' }} />
        <div className="text-[14px] font-medium">Anchor Mobile</div>
      </div>
    );
  }

  if (phase === 'unauthenticated') {
    return (
      <div
        className="h-full w-full flex items-center justify-center p-6 ap-contour-bg"
        style={{
          backgroundColor: 'var(--bg-canvas)',
        }}
      >
        <div className="w-full max-w-[360px] rounded-[18px] p-6 text-center space-y-4 ap-lg ap-lg-thick">
          <div className="flex justify-center">
            <img
              src={`${import.meta.env.BASE_URL}app-icon.png`}
              alt="Anchor"
              className="w-14 h-14 rounded-[14px]"
              style={{ border: '1px solid var(--hairline-soft)' }}
            />
          </div>
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
              <ShieldAlert className="w-4 h-4" style={{ color: 'var(--status-orange)' }} />
              Anchor Mobile
            </div>
            <p className="text-[13.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
              {authError}
            </p>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="ap-btn-primary w-full py-2.5 rounded-[12px] text-[14px] font-semibold"
          >
            {zh ? '重试连接' : 'Retry'}
          </button>
        </div>
      </div>
    );
  }

  const tabItems: Array<{
    key: MobileTab;
    label: string;
    icon: typeof CheckCircle2;
  }> = [
    { key: 'tasks', label: zh ? '待办' : 'Tasks', icon: CheckCircle2 },
    { key: 'schedule', label: zh ? '日程' : 'Schedule', icon: CalendarDays },
    { key: 'knowledge', label: zh ? '知识库' : 'Docs', icon: BookOpen },
    { key: 'notes', label: zh ? '灵感' : 'Notes', icon: Lightbulb },
    { key: 'review', label: zh ? '复盘' : 'Review', icon: BarChart3 },
  ];

  const currentTabTitle = tabItems.find((i) => i.key === tab)?.label || 'Anchor';
  const activeTabIndex = Math.max(0, tabItems.findIndex((i) => i.key === tab));

  return (
    <div
      className="h-full w-full flex flex-col overflow-hidden relative ap-contour-bg"
      style={{
        backgroundColor: 'var(--bg-canvas)',
      }}
    >
      {/* Top App Header (G1 Frosted Glass Bar) */}
      <header
        className="px-4 pb-2.5 flex items-center justify-between gap-2 shrink-0 m-safe-header-top m-glass-bar relative z-20"
        style={{
          borderBottom: '1px solid var(--hairline-soft)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <img
            src={`${import.meta.env.BASE_URL}app-icon.png`}
            alt="Anchor"
            className="w-6 h-6 rounded-[6px] shrink-0"
          />
          <span className="text-[16px] font-bold truncate" style={{ color: 'var(--text-1)' }}>
            {currentTabTitle}
          </span>
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{
              background: sseDisconnected ? 'var(--status-orange)' : 'var(--status-green)',
            }}
            title={(() => {
              if (sseDisconnected) return zh ? '正在重连…' : 'Reconnecting…';
              return zh ? '实时同步中' : 'Live synced';
            })()}
          />
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setSearchOpen(true)}
            className="w-10 h-10 rounded-[10px] inline-flex items-center justify-center"
            style={{ color: 'var(--text-2)' }}
            aria-label={zh ? '全局搜索' : 'Global Search'}
          >
            <Search className="w-[18px] h-[18px]" />
          </button>
          <button
            type="button"
            onClick={() => void loadBootstrap(false)}
            className="w-10 h-10 rounded-[10px] inline-flex items-center justify-center"
            style={{ color: 'var(--text-2)' }}
            aria-label={zh ? '刷新数据' : 'Refresh'}
          >
            <RefreshCw className={`w-[17px] h-[17px] ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          {uiSkin === 'nautical' && (
            <button
              type="button"
              onClick={toggleTheme}
              className="w-10 h-10 rounded-[10px] inline-flex items-center justify-center"
              style={{ color: 'var(--text-2)' }}
              aria-label={zh ? '切换深浅色主题' : 'Toggle Theme'}
            >
              {resolvedTheme === 'dark' ? (
                <Sun className="w-[17px] h-[17px]" />
              ) : (
                <Moon className="w-[17px] h-[17px]" />
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-10 h-10 rounded-[10px] inline-flex items-center justify-center"
            style={{ color: 'var(--text-3)' }}
            aria-label={zh ? '退出连接' : 'Disconnect'}
          >
            <LogOut className="w-[17px] h-[17px]" />
          </button>
        </div>
      </header>

      {/* Disconnected Banner */}
      {sseDisconnected && (
        <div
          className="px-4 py-1.5 flex items-center justify-between gap-2 text-[12px] shrink-0"
          style={{
            background: 'var(--status-orange-soft)',
            color: 'var(--status-orange)',
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            {zh
              ? '与电脑实时连接中断，请确认桌面端 Anchor 运行中…'
              : 'Connection interrupted. Ensure Anchor desktop is running…'}
          </span>
          <button
            type="button"
            onClick={() => void loadBootstrap(false)}
            className="font-semibold underline shrink-0"
          >
            {zh ? '刷新' : 'Retry'}
          </button>
        </div>
      )}

      {/* Main Active Tab Body */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {tab === 'tasks' && (
          <MobileTasksTab
            lang={lang}
            today={today}
            tasks={activeTasks}
            projects={activeProjects}
            externalProjectFilter={externalProjectFilter}
            onTaskUpdated={handleTaskSaved}
            onProjectUpdated={handleProjectSaved}
            onProjectDeleted={handleProjectDeleted}
            onEditTask={(task) => setTaskEditor({ open: true, task })}
            onNewTask={(opts) =>
              setTaskEditor({
                open: true,
                task: null,
                defaultDue: opts?.due,
                defaultProjectId: opts?.projectId,
                defaultStatus: opts?.status,
              })
            }
            onToast={showToast}
            requestConfirm={requestConfirm}
          />
        )}

        {tab === 'schedule' && (
          <MobileScheduleTab
            lang={lang}
            today={today}
            tasks={activeTasks}
            projects={activeProjects}
            onTaskUpdated={handleTaskSaved}
            onEditTask={(task) => setTaskEditor({ open: true, task })}
            onNewTaskOnDate={(ymd) =>
              setTaskEditor({ open: true, task: null, defaultDue: ymd })
            }
            onToast={showToast}
          />
        )}

        {tab === 'knowledge' && (
          <MobileKnowledgeTab
            lang={lang}
            docsTree={docsTree}
            externalOpenDocPath={externalOpenDocPath}
            onConsumeExternalOpenDoc={() => setExternalOpenDocPath(null)}
            onRefreshDocsTree={refreshDocsTree}
            onPreviewImage={setLightboxUrl}
            onToast={showToast}
            requestConfirm={requestConfirm}
            onDirtyChange={(dirty) => {
              kbDirtyRef.current = dirty;
            }}
            onBackDepthChange={setKbBackDepth}
            backHandlerRef={knowledgeBackRef}
          />
        )}

        {tab === 'notes' && (
          <MobileNotesTab
            lang={lang}
            today={today}
            notes={activeNotes}
            docsTree={docsTree}
            externalOpenNoteId={externalOpenNoteId}
            onConsumeExternalOpenNote={() => setExternalOpenNoteId(null)}
            onNoteSaved={handleNoteSaved}
            onNoteDeleted={handleNoteSaved}
            onTaskCreated={handleTaskSaved}
            onRefreshDocsTree={refreshDocsTree}
            onOpenDocInKnowledge={(relPath) => {
              setExternalOpenDocPath(relPath);
              setTab('knowledge');
            }}
            onPreviewImage={setLightboxUrl}
            onToast={showToast}
            requestConfirm={requestConfirm}
            onEditorOpenChange={setNoteEditorOpen}
            backHandlerRef={notesBackRef}
          />
        )}

        {tab === 'review' && (
          <MobileReviewTab
            lang={lang}
            today={today}
            workspace={workspace}
            docsTree={docsTree}
            onRefreshDocsTree={refreshDocsTree}
            onOpenDocInKnowledge={(relPath) => {
              setExternalOpenDocPath(relPath);
              setTab('knowledge');
            }}
            onToast={showToast}
          />
        )}
      </main>

      {/* Bottom 5-Tab Bar (Floating Liquid Glass Capsule with Spring Lens) */}
      <nav
        aria-label={zh ? '主导航' : 'Primary Navigation'}
        className="m-floating-tabbar ap-lg ap-lg-thick"
      >
        <div className="relative grid grid-cols-5">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 left-0 rounded-[19px] ap-lg ap-lg-lens"
            style={{
              width: '20%',
              transform: `translate3d(${activeTabIndex * 100}%, 0, 0)`,
              transition: 'transform 420ms var(--spring)',
            }}
          />
          {tabItems.map((item) => {
            const active = tab === item.key;
            const Icon = item.icon;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => void handleSwitchTab(item.key)}
                className="relative z-10 flex flex-col items-center justify-center gap-0.5 min-h-[48px] rounded-[19px] transition-colors duration-200"
                style={{
                  color: active ? 'var(--accent)' : 'var(--text-3)',
                }}
              >
                <Icon className="w-[19px] h-[19px]" strokeWidth={active ? 2.25 : 1.75} />
                <span className={`text-[10.5px] leading-none ${active ? 'font-semibold' : 'font-medium'}`}>
                  {item.label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Shared Task Editor Drawer */}
      {taskEditor.open && (
        <MobileTaskEditor
          lang={lang}
          today={today}
          task={taskEditor.task}
          defaultDue={taskEditor.defaultDue}
          defaultProjectId={taskEditor.defaultProjectId}
          defaultStatus={taskEditor.defaultStatus}
          projects={activeProjects}
          onClose={() => setTaskEditor({ open: false, task: null })}
          onSaved={handleTaskSaved}
          onDeleted={handleTaskSaved}
          onPreviewImage={setLightboxUrl}
          onToast={showToast}
          requestConfirm={requestConfirm}
          backHandlerRef={taskEditorBackRef}
        />
      )}

      {/* Global Spotlight Search */}
      <MobileSearchModal
        open={searchOpen}
        lang={lang}
        workspace={workspace}
        onClose={() => setSearchOpen(false)}
        onSelectTask={(taskId) => {
          const found = activeTasks.find((t) => t.id === taskId);
          if (found) {
            setTab('tasks');
            setTaskEditor({ open: true, task: found });
          }
        }}
        onSelectProject={(projectId) => {
          setExternalProjectFilter({ projectId, seq: Date.now() });
          setTab('tasks');
        }}
        onSelectNote={(noteId) => {
          setExternalOpenNoteId(noteId);
          setTab('notes');
        }}
        onSelectDoc={(relPath) => {
          setExternalOpenDocPath(relPath);
          setTab('knowledge');
        }}
      />

      {/* Fullscreen Image Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/15 text-white inline-flex items-center justify-center m-safe-top"
            aria-label={zh ? '关闭预览' : 'Close preview'}
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxUrl}
            alt={zh ? '图片预览' : 'Image preview'}
            className="max-w-full max-h-[88vh] object-contain rounded-[10px]"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* Unified Mobile Confirm Dialog */}
      <MobileConfirmDialog
        open={confirmState.open}
        lang={lang}
        options={confirmState.options}
        onResolve={resolveConfirm}
      />

      {/* Toast（实色高对比反色条，不叠玻璃） */}
      {toast && (
        <div
          className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-[12px] text-[13px] font-medium pointer-events-none max-w-[88vw] truncate"
          style={{
            background: toast.tone === 'err' ? 'var(--status-red)' : 'var(--toast-bg)',
            color: toast.tone === 'err' ? '#ffffff' : 'var(--toast-fg)',
            boxShadow: 'var(--shadow-md)',
          }}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
