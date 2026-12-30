import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  BarChart3,
  BookOpen,
  CalendarDays,
  Check,
  CheckCircle2,
  FolderKanban,
  GitBranch,
  Kanban,
  Lightbulb,
  Palette,
  RefreshCw,
  Search,
  Settings,
  StickyNote,
  Zap,
} from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { isActive, normalizePoeticSkinId, type ViewKey } from '@/domain/types';
import { formatDate } from '@/domain/date';
import { getPoeticThemePreset, POETIC_THEMES } from '@/domain/poeticThemes';
import { getDict } from '@/i18n';
import { isTauriRuntime } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { formatShortcutCaps } from '@/components/ShortcutRecorder';

/** 主轨净宽、外层布局占位宽度与正圆独立岛几何常量（适配 12px 清晰四字排版与同心水波湾） */
const RAIL_W = 70;
const HOLDER_W = 98;
const POD_RADIUS = 33;
const POD_DIAMETER = POD_RADIUS * 2;
const POD_CX = RAIL_W - 13;
const COVE_GAP = 4.0;
const COVE_FILLET_R = 28;
const ACTIVE_CONTENT_SHIFT_X = POD_CX - RAIL_W / 2;

type SlotZone = 'quick' | 'nav0' | 'nav1' | 'nav2' | 'foot';

interface RailSlotItem {
  id: string;
  zone: SlotZone;
  label: string;
  title: string;
  viewKey?: ViewKey;
  icon?: typeof CheckCircle2;
  spinning?: boolean;
  dotColor?: string;
  swatchColor?: string;
  iconTone?: string;
  badge?: string;
  badgeTone?: 'hot' | 'amber' | 'accent';
  disabled?: boolean;
  interactive?: boolean;
  onClick?: () => void;
}

interface SlotMotionState {
  openness: number;
  activeRatio: number;
  iconScale: number;
  iconLift: number;
}

/** 判断当前是否运行于 macOS 桌面端（用于顶部红黄绿灯避让区） */
function isMacDesktop(): boolean {
  if (!isTauriRuntime()) return false;
  return /Macintosh|Mac OS X/i.test(navigator.userAgent);
}

/** 检测系统是否开启减弱动态效果无障碍偏好 */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 将平台快捷键格式收敛为简洁 DIN 符号提示 */
function formatShortcutBadge(shortcut: string, mac: boolean): string {
  const caps = formatShortcutCaps(shortcut, mac);
  if (caps.length === 0) return '';
  return mac ? caps.join('') : caps.join('+');
}

/**
 * 生成 CAD 级三段外切真圆弧向内水波凹湾路径：
 * 入水倒角弧 R2 -> 中心同心抱岛凹弧 R1 -> 出水倒角弧 R2（G1 切线连续零折角，与正圆独立岛共享圆心）。
 */
function buildExactTangentConcavePath(
  width: number,
  height: number,
  cx: number,
  cy: number,
  r1: number,
  r2: number,
): string {
  const cornerR = 19;
  const safeH = Math.max(160, height);
  const x2 = width - r2;
  const dx = cx - x2;
  const sumR = r1 + r2;
  const dy = Math.sqrt(Math.max(1, sumR * sumR - dx * dx));

  const minCy = cornerR + dy + 2;
  const maxCy = Math.max(minCy, safeH - cornerR - dy - 2);
  const safeCy = Math.max(minCy, Math.min(maxCy, cy));
  const yStart = safeCy - dy;
  const yEnd = safeCy + dy;

  const ratio = r2 / sumR;
  const tx = x2 + ratio * dx;
  const ty1 = yStart + ratio * dy;
  const ty2 = safeCy + (safeCy - ty1);
  const largeCenter = tx > cx ? 1 : 0;

  return [
    `M ${cornerR} 0`,
    `L ${(width - cornerR).toFixed(2)} 0`,
    `Q ${width} 0 ${width} ${cornerR}`,
    `L ${width} ${yStart.toFixed(2)}`,
    `A ${r2} ${r2} 0 0 1 ${tx.toFixed(2)} ${ty1.toFixed(2)}`,
    `A ${r1} ${r1} 0 ${largeCenter} 0 ${tx.toFixed(2)} ${ty2.toFixed(2)}`,
    `A ${r2} ${r2} 0 0 1 ${width} ${yEnd.toFixed(2)}`,
    `L ${width} ${(safeH - cornerR).toFixed(2)}`,
    `Q ${width} ${safeH.toFixed(2)} ${(width - cornerR).toFixed(2)} ${safeH.toFixed(2)}`,
    `L ${cornerR} ${safeH.toFixed(2)}`,
    `Q 0 ${safeH.toFixed(2)} 0 ${(safeH - cornerR).toFixed(2)}`,
    `L 0 ${cornerR}`,
    `Q 0 0 ${cornerR} 0 Z`,
  ].join(' ');
}

/** 计算不同槽位在当前轨道高度下的基准静止高度与 12px 文字展开增量 */
function resolveSlotMetrics(zone: SlotZone, railHeight: number): {
  restH: number;
  growH: number;
  shoulderMargin: number;
} {
  const compactWindow = railHeight > 0 && railHeight < 650;
  const shoulderMargin = compactWindow ? 11.5 : 16;
  if (zone === 'quick') {
    return { restH: compactWindow ? 27 : 31, growH: 17, shoulderMargin };
  }
  if (zone === 'foot') {
    return { restH: compactWindow ? 24 : 28, growH: 16, shoulderMargin };
  }
  return { restH: compactWindow ? 27 : 32, growH: 20, shoulderMargin };
}

/** 根据徽标语义返回背景色与前景色 */
function resolveBadgePalette(tone: 'hot' | 'amber' | 'accent'): { bg: string; fg: string } {
  if (tone === 'hot') {
    return { bg: 'var(--status-red)', fg: '#FFFFFF' };
  }
  if (tone === 'amber') {
    return { bg: 'var(--status-orange)', fg: '#FFFFFF' };
  }
  return { bg: 'var(--accent)', fg: 'var(--accent-fg, #FFFFFF)' };
}

/**
 * 常驻紧凑水波凹湾窄轨导航（款式 1 · 三圆弧相切同心水波湾 + 12px 四字正圆独立岛）：
 * - 顶部常驻立体品牌标志与 Anchor 产品名，移除展开/收起按钮（主轨净宽 70px、外层固定槽宽 98px）；
 * - 当前选中视图以直径 66px 的同心正圆液态玻璃独立岛常驻展示「图标 + 下方 12px 四字名称」；
 * - 左下角内置 11 套全局诗境主题一键速切入口，本地落盘圆点保持纯粹静默状态指示（仅报错态可点击重试）。
 */
export function Sidebar() {
  const {
    today,
    lang,
    uiSkin,
    dataDir,
    storageMode,
    quickCaptureShortcut,
    tasks,
    view,
    setView,
    updateConfig,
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
  } = useWorkbenchStore(
    useShallow((s) => ({
      today: s.today,
      lang: s.config.lang,
      uiSkin: s.config.uiSkin,
      dataDir: s.config.dataDir,
      storageMode: s.config.storageMode,
      quickCaptureShortcut: s.config.quickCaptureShortcut,
      tasks: s.data.tasks,
      view: s.view,
      setView: s.setView,
      updateConfig: s.updateConfig,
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
    })),
  );

  const t = getDict(lang);
  const zh = lang === 'zh';
  const macPad = isMacDesktop();
  const [themePopoverOpen, setThemePopoverOpen] = useState(false);

  const activeSkin = normalizePoeticSkinId(uiSkin);
  const activeSkinPreset = getPoeticThemePreset(activeSkin);

  // 单遍遍历聚合今日待办开放数、完成数与逾期数（供品牌提示与待办徽标共享）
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

  let syncDotColor = 'var(--status-green)';
  let syncFullText: string = t.syncSaved;
  let syncCompactLabel: string = t.syncSaved;
  if (syncStatus === 'error') {
    syncDotColor = 'var(--status-red)';
    syncFullText = t.syncError;
    syncCompactLabel = t.syncErrorShort;
  } else if (syncStatus === 'saving') {
    syncDotColor = 'var(--status-orange)';
    syncFullText = t.syncSaving;
    syncCompactLabel = t.syncSavingShort;
  }

  const showGitBadge = Boolean(storageMode === 'git' && gitStatus?.isRepo && gitStatus.remoteUrl);
  const gitPending = (gitStatus?.dirtyCount ?? 0) + (gitStatus?.ahead ?? 0);
  let gitTone: string | undefined;
  if (gitSyncState === 'error') {
    gitTone = 'var(--status-red)';
  } else if (gitPending > 0) {
    gitTone = 'var(--status-orange)';
  }

  const hasUpdateNotice =
    updateState.status === 'available' ||
    updateState.status === 'downloading' ||
    updateState.status === 'ready';

  let updateFullLabel = '';
  let updateShortLabel = '';
  let updateTone = 'var(--accent)';
  if (updateState.status === 'ready') {
    updateFullLabel = t.sidebarUpdateReady;
    updateShortLabel = t.sidebarUpdateShortReady;
    updateTone = 'var(--status-green)';
  } else if (updateState.status === 'downloading') {
    updateFullLabel = t.sidebarUpdateDownloading(updateState.percent);
    updateShortLabel = t.sidebarUpdateShortDl;
  } else if (updateState.status === 'available') {
    updateFullLabel = t.sidebarUpdateAvail(updateState.version);
    updateShortLabel = t.sidebarUpdateShortAvail;
  }

  const searchKbd = macPad ? '⌘K' : 'Ctrl+K';
  const captureKbd = formatShortcutBadge(quickCaptureShortcut, macPad);
  const brandTooltip = zh
    ? `Anchor（锚点） · 今日完成 ${taskStats.doneTodayCount}/${taskStats.todayTotal}`
    : `Anchor · Today ${taskStats.doneTodayCount}/${taskStats.todayTotal}`;
  const currentSkinName = zh ? activeSkinPreset.nameZh : activeSkinPreset.nameEn;

  // 组装窄轨全量交互槽位序列（快捷组 + 三组 9 视图 + 左下角主题快捷与落盘状态组）
  const railItems = useMemo<RailSlotItem[]>(() => {
    let tasksBadge: string | undefined;
    let tasksBadgeTone: 'hot' | 'accent' | undefined;
    if (taskStats.openTodayCount > 0) {
      tasksBadge = String(taskStats.openTodayCount);
      tasksBadgeTone = taskStats.overdueCount > 0 ? 'hot' : 'accent';
    }

    const list: RailSlotItem[] = [
      {
        id: 'search',
        zone: 'quick',
        label: t.sidebarQuickSearch,
        title: `${t.searchShortcut} (${searchKbd})`,
        icon: Search,
        onClick: () => setCommandPaletteOpen(true),
      },
      {
        id: 'capture',
        zone: 'quick',
        label: t.sidebarQuickCapture,
        title: captureKbd ? `${t.qcTestBtn} (${captureKbd})` : t.qcTestBtn,
        icon: Zap,
        onClick: () => {
          void openQuickCapture();
        },
      },
      {
        id: 'tasks',
        zone: 'nav0',
        viewKey: 'tasks',
        label: t.navTasks,
        title: `${t.navTasks} (${macPad ? '⌘1' : 'Ctrl+1'})`,
        icon: CheckCircle2,
        badge: tasksBadge,
        badgeTone: tasksBadgeTone,
        onClick: () => setView('tasks'),
      },
      {
        id: 'kanban',
        zone: 'nav0',
        viewKey: 'kanban',
        label: t.navKanban,
        title: `${t.navKanban} (${macPad ? '⌘2' : 'Ctrl+2'})`,
        icon: Kanban,
        onClick: () => setView('kanban'),
      },
      {
        id: 'schedule',
        zone: 'nav0',
        viewKey: 'schedule',
        label: t.navSchedule,
        title: `${t.navSchedule} (${macPad ? '⌘3' : 'Ctrl+3'})`,
        icon: CalendarDays,
        onClick: () => setView('schedule'),
      },
      {
        id: 'projects',
        zone: 'nav0',
        viewKey: 'projects',
        label: t.navProjects,
        title: `${t.navProjects} (${macPad ? '⌘4' : 'Ctrl+4'})`,
        icon: FolderKanban,
        onClick: () => setView('projects'),
      },
      {
        id: 'knowledge',
        zone: 'nav1',
        viewKey: 'knowledge',
        label: t.navKnowledgeRail,
        title: `${t.navKnowledge} (${macPad ? '⌘5' : 'Ctrl+5'})`,
        icon: BookOpen,
        onClick: () => setView('knowledge'),
      },
      {
        id: 'notes',
        zone: 'nav1',
        viewKey: 'notes',
        label: t.navNotes,
        title: `${t.navNotes} (${macPad ? '⌘6' : 'Ctrl+6'})`,
        icon: Lightbulb,
        onClick: () => setView('notes'),
      },
      {
        id: 'stickies',
        zone: 'nav1',
        viewKey: 'stickies',
        label: t.navStickies,
        title: `${t.navStickies} (${macPad ? '⌘7' : 'Ctrl+7'})`,
        icon: StickyNote,
        onClick: () => setView('stickies'),
      },
      {
        id: 'review',
        zone: 'nav2',
        viewKey: 'review',
        label: t.navReviewRail,
        title: `${t.navReviewRail} (${macPad ? '⌘8' : 'Ctrl+8'})`,
        icon: BarChart3,
        onClick: () => setView('review'),
      },
      {
        id: 'settings',
        zone: 'nav2',
        viewKey: 'settings',
        label: t.navSettingsRail,
        title: `${t.navSettings} (${macPad ? '⌘9' : 'Ctrl+9'})`,
        icon: Settings,
        onClick: () => setView('settings'),
      },
      {
        id: 'theme',
        zone: 'foot',
        label: t.sidebarThemeRail,
        title: `${t.docSkinCapsuleTitle} · ${currentSkinName}`,
        icon: Palette,
        swatchColor: activeSkinPreset.accent,
        iconTone: themePopoverOpen ? 'var(--accent)' : undefined,
        onClick: () => {
          setThemePopoverOpen((prev) => !prev);
        },
      },
    ];

    if (hasUpdateNotice) {
      list.push({
        id: 'update',
        zone: 'foot',
        label: updateShortLabel,
        title: updateFullLabel,
        icon: ArrowUpCircle,
        iconTone: updateTone,
        onClick: () => {
          if (updateState.status === 'ready') {
            void relaunchToApplyUpdate();
          } else {
            setUpdateModalOpen(true);
          }
        },
      });
    }

    if (showGitBadge) {
      const syncing = gitSyncState === 'syncing';
      let gitBadge: string | undefined;
      let gitBadgeTone: 'hot' | 'amber' | undefined;
      if (gitPending > 0) {
        gitBadge = String(gitPending);
        gitBadgeTone = gitSyncState === 'error' ? 'hot' : 'amber';
      }
      list.push({
        id: 'git',
        zone: 'foot',
        label: t.sidebarGitSync,
        title: gitLastError || gitStatus?.remoteUrl || 'Git',
        icon: syncing ? RefreshCw : GitBranch,
        spinning: syncing,
        iconTone: gitTone,
        badge: gitBadge,
        badgeTone: gitBadgeTone,
        disabled: syncing,
        onClick: () => {
          void syncGitNow(false);
        },
      });
    }

    // 本地落盘圆点：常态仅作为纯状态指示展示（不跳转设置页），仅在写盘报错时允许点击重试
    const canRetrySync = syncStatus === 'error';
    list.push({
      id: 'sync',
      zone: 'foot',
      label: syncCompactLabel,
      title: lastError || `${syncFullText} · ${dataDir}`,
      dotColor: syncDotColor,
      interactive: canRetrySync,
      onClick: canRetrySync
        ? () => {
            void retryFailedWrites();
          }
        : undefined,
    });

    return list;
  }, [
    activeSkinPreset.accent,
    captureKbd,
    currentSkinName,
    dataDir,
    gitLastError,
    gitPending,
    gitStatus?.remoteUrl,
    gitSyncState,
    gitTone,
    hasUpdateNotice,
    lastError,
    macPad,
    openQuickCapture,
    relaunchToApplyUpdate,
    retryFailedWrites,
    searchKbd,
    setCommandPaletteOpen,
    setUpdateModalOpen,
    setView,
    showGitBadge,
    syncCompactLabel,
    syncDotColor,
    syncFullText,
    syncGitNow,
    syncStatus,
    t,
    taskStats.openTodayCount,
    taskStats.overdueCount,
    themePopoverOpen,
    updateFullLabel,
    updateShortLabel,
    updateState.status,
    updateTone,
  ]);

  const railRef = useRef<HTMLElement | null>(null);
  const themePopoverRef = useRef<HTMLDivElement | null>(null);
  const waveGlassRef = useRef<HTMLDivElement | null>(null);
  const waveStrokeRef = useRef<SVGPathElement | null>(null);
  const gradRef = useRef<SVGLinearGradientElement | null>(null);
  const stop1Ref = useRef<SVGStopElement | null>(null);
  const stop2Ref = useRef<SVGStopElement | null>(null);
  const stop3Ref = useRef<SVGStopElement | null>(null);
  const activePodRef = useRef<HTMLDivElement | null>(null);
  const hoverPadRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const railItemsRef = useRef<RailSlotItem[]>(railItems);
  railItemsRef.current = railItems;
  const viewRef = useRef<ViewKey>(view);
  viewRef.current = view;

  // 切换主视图时自动收起左下角主题浮层；支持点击外部或按 Esc 键关闭
  useEffect(() => {
    setThemePopoverOpen(false);
  }, [view]);

  useEffect(() => {
    if (!themePopoverOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (themePopoverRef.current?.contains(target)) return;
      const themeBtn = btnRefs.current.get('theme');
      if (themeBtn?.contains(target)) return;
      setThemePopoverOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setThemePopoverOpen(false);
      }
    };

    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [themePopoverOpen]);

  // 按需唤醒的帧时间无关阻尼弹簧物理状态（收敛后自动休眠 0% CPU）
  const physRef = useRef({
    pointerInside: false,
    hoveredIdx: 2,
    targetContinuousFocus: 2,
    focusPos: 2,
    focusVel: 0,
    waveY: 200,
    waveVel: 0,
    hoverPresence: 0,
    hoverY: 200,
    hoverVel: 0,
    hoverH: 46,
    rafId: 0,
    lastTime: 0,
    initialized: false,
    slots: new Map<string, SlotMotionState>(),
  });

  /** 获取或初始化指定槽位 ID 的平滑动画状态 */
  const getSlotState = useCallback((id: string, isSelected: boolean): SlotMotionState => {
    const map = physRef.current.slots;
    let st = map.get(id);
    if (!st) {
      st = {
        openness: isSelected ? 1 : 0,
        activeRatio: isSelected ? 1 : 0,
        iconScale: isSelected ? 1.05 : 1,
        iconLift: isSelected ? -1 : 0,
      };
      map.set(id, st);
    }
    return st;
  }, []);

  /** 执行单帧几何与物理插值更新，返回是否仍需继续下一帧动画 */
  const stepPhysicsFrame = useCallback(
    (dt: number, instant: boolean): boolean => {
      const rail = railRef.current;
      const waveGlass = waveGlassRef.current;
      const waveStroke = waveStrokeRef.current;
      const activePod = activePodRef.current;
      const hoverPad = hoverPadRef.current;
      if (!rail || !waveGlass || !waveStroke || !activePod || !hoverPad) {
        return false;
      }

      const items = railItemsRef.current;
      const currentView = viewRef.current;
      let activeIdx = items.findIndex((x) => x.viewKey === currentView);
      if (activeIdx < 0) activeIdx = 2;

      const p = physRef.current;
      const snap = instant || prefersReducedMotion();
      let stillMoving = false;

      // 1. 连续悬停焦点二阶临界阻尼弹簧
      if (snap) {
        p.focusPos = p.targetContinuousFocus;
        p.focusVel = 0;
      } else {
        const omega = 28;
        const force = (p.targetContinuousFocus - p.focusPos) * (omega * omega);
        p.focusVel = (p.focusVel + force * dt) * Math.exp(-2 * 0.92 * omega * dt);
        p.focusPos += p.focusVel * dt;
        if (Math.abs(p.targetContinuousFocus - p.focusPos) > 0.004 || Math.abs(p.focusVel) > 0.01) {
          stillMoving = true;
        }
      }

      const railRect = rail.getBoundingClientRect();
      const railH = railRect.height || 680;

      // 2. 逐项更新高度、选中项水波缓冲肩、正圆心内偏移与未选中段多图标波浪展字
      items.forEach((item, idx) => {
        const btn = btnRefs.current.get(item.id);
        if (!btn) return;

        const isSelected = idx === activeIdx;
        const st = getSlotState(item.id, isSelected);
        const dist = Math.abs(idx - p.focusPos);
        const metrics = resolveSlotMetrics(item.zone, railH);

        let targetOpen = isSelected ? 1 : 0;
        const targetActRatio = isSelected ? 1 : 0;
        let targetScale = isSelected ? 1.05 : 1;
        let targetLift = isSelected ? -1.0 : 0;

        if (p.pointerInside && !isSelected) {
          let hoverSide = 0;
          if (p.hoveredIdx < activeIdx) {
            hoverSide = -1;
          } else if (p.hoveredIdx > activeIdx) {
            hoverSide = 1;
          }
          const itemSide = idx < activeIdx ? -1 : 1;

          if (hoverSide !== 0 && hoverSide === itemSide) {
            if (dist < 0.9) {
              const w = Math.cos((dist / 0.9) * (Math.PI / 2));
              targetOpen = Math.pow(w, 1.45);
            }
            if (dist < 1.85) {
              const w = Math.cos((dist / 1.85) * (Math.PI / 2));
              targetScale = 1 + 0.14 * (w * w);
              targetLift = -1.5 * (w * w);
            }
          }
        } else if (p.pointerInside && isSelected && p.hoveredIdx === activeIdx) {
          targetScale = 1.1;
          targetLift = -1.3;
        }

        if (snap) {
          st.openness = targetOpen;
          st.activeRatio = targetActRatio;
          st.iconScale = targetScale;
          st.iconLift = targetLift;
        } else {
          const kOpen = 1 - Math.exp(-20 * dt);
          const kWave = 1 - Math.exp(-18 * dt);
          st.openness += (targetOpen - st.openness) * kOpen;
          st.activeRatio += (targetActRatio - st.activeRatio) * kWave;
          st.iconScale += (targetScale - st.iconScale) * kOpen;
          st.iconLift += (targetLift - st.iconLift) * kOpen;

          if (
            Math.abs(targetOpen - st.openness) > 0.003 ||
            Math.abs(targetActRatio - st.activeRatio) > 0.003 ||
            Math.abs(targetScale - st.iconScale) > 0.003
          ) {
            stillMoving = true;
          }
        }

        const op = st.openness;
        const ar = st.activeRatio;
        const sc = st.iconScale;
        const lift = st.iconLift;

        const h = metrics.restH + metrics.growH * op;
        const mGap = metrics.shoulderMargin * ar;
        btn.style.height = `${h.toFixed(2)}px`;
        btn.style.marginTop = `${mGap.toFixed(2)}px`;
        btn.style.marginBottom = `${mGap.toFixed(2)}px`;

        const shiftX = ACTIVE_CONTENT_SHIFT_X * ar;
        const iconBox = btn.querySelector<HTMLElement>('[data-role="icon"]');
        const labelEl = btn.querySelector<HTMLElement>('[data-role="label"]');

        if (iconBox) {
          const hasTransform =
            Math.abs(sc - 1) > 0.002 || Math.abs(lift) > 0.02 || Math.abs(shiftX) > 0.05;
          iconBox.style.transform = hasTransform
            ? `translate3d(${shiftX.toFixed(2)}px, ${lift.toFixed(2)}px, 0) scale(${sc.toFixed(3)})`
            : 'none';

          const isHoveredNow = p.pointerInside && idx === p.hoveredIdx;
          if (item.iconTone) {
            iconBox.style.color = item.iconTone;
          } else if (isSelected || isHoveredNow) {
            iconBox.style.color = 'var(--accent)';
          } else {
            iconBox.style.color = 'var(--text-2)';
          }
        }

        if (labelEl) {
          if (op > 0.015) {
            const labelH = 14 * op;
            const mt = 3.5 * op;
            const yShift = (1 - op) * 2.5;
            const scaleVal = 0.94 + 0.06 * op;
            labelEl.style.height = `${labelH.toFixed(2)}px`;
            labelEl.style.marginTop = `${mt.toFixed(2)}px`;
            labelEl.style.opacity = Math.min(1, op * 1.1).toFixed(3);
            labelEl.style.transform = `translate3d(${shiftX.toFixed(2)}px, ${yShift.toFixed(2)}px, 0) scale(${scaleVal.toFixed(3)})`;
            if (isSelected || idx === p.hoveredIdx) {
              labelEl.style.color = 'var(--text-1)';
            } else {
              labelEl.style.color = 'var(--text-2)';
            }
          } else {
            labelEl.style.height = '0px';
            labelEl.style.marginTop = '0px';
            labelEl.style.opacity = '0';
          }
        }
      });

      // 3. 在按钮几何尺寸写入后读取选中项与悬停项的实时坐标，驱动三圆弧水波凹湾与正圆独立岛
      const freshRailRect = rail.getBoundingClientRect();
      const freshRailH = freshRailRect.height || 680;

      const showHoverPad = p.pointerInside && p.hoveredIdx !== activeIdx;
      const targetHoverOp = showHoverPad ? 1 : 0;
      if (snap) {
        p.hoverPresence = targetHoverOp;
      } else {
        p.hoverPresence += (targetHoverOp - p.hoverPresence) * (1 - Math.exp(-18 * dt));
        if (Math.abs(targetHoverOp - p.hoverPresence) > 0.004) {
          stillMoving = true;
        }
      }

      const hoveredItem = items[p.hoveredIdx];
      const hoverBtn = hoveredItem ? btnRefs.current.get(hoveredItem.id) : undefined;
      if (hoverBtn && p.hoveredIdx !== activeIdx) {
        const hRect = hoverBtn.getBoundingClientRect();
        const hTop = hRect.top - freshRailRect.top;
        const hHeight = hRect.height;
        if (snap || p.hoverPresence < 0.05) {
          p.hoverY = hTop;
          p.hoverH = hHeight;
          p.hoverVel = 0;
        } else {
          const hOmega = 32;
          const hForce = (hTop - p.hoverY) * (hOmega * hOmega);
          p.hoverVel = (p.hoverVel + hForce * dt) * Math.exp(-2 * 0.92 * hOmega * dt);
          p.hoverY += p.hoverVel * dt;
          p.hoverH += (hHeight - p.hoverH) * (1 - Math.exp(-24 * dt));
          if (Math.abs(hTop - p.hoverY) > 0.08 || Math.abs(hHeight - p.hoverH) > 0.08) {
            stillMoving = true;
          }
        }
      }
      hoverPad.style.opacity = p.hoverPresence.toFixed(3);
      hoverPad.style.height = `${p.hoverH.toFixed(2)}px`;
      hoverPad.style.transform = `translate3d(0, ${p.hoverY.toFixed(2)}px, 0)`;

      const activeItem = items[activeIdx];
      const activeBtn = activeItem ? btnRefs.current.get(activeItem.id) : undefined;
      if (activeBtn) {
        const aRect = activeBtn.getBoundingClientRect();
        const aCenterY = aRect.top - freshRailRect.top + aRect.height / 2;

        if (snap || !p.initialized) {
          p.waveY = aCenterY;
          p.waveVel = 0;
          p.initialized = true;
        } else {
          const wOmega = 30;
          const fWave = (aCenterY - p.waveY) * (wOmega * wOmega);
          p.waveVel = (p.waveVel + fWave * dt) * Math.exp(-2 * 0.92 * wOmega * dt);
          p.waveY += p.waveVel * dt;
          if (Math.abs(aCenterY - p.waveY) > 0.06 || Math.abs(p.waveVel) > 0.15) {
            stillMoving = true;
          }
        }

        // 正圆独立岛与水波凹湾严格绑定同一圆心 (POD_CX, p.waveY)
        activePod.style.width = `${POD_DIAMETER}px`;
        activePod.style.height = `${POD_DIAMETER}px`;
        activePod.style.left = `${(POD_CX - POD_RADIUS).toFixed(2)}px`;
        activePod.style.transform = `translate3d(0, ${(p.waveY - POD_RADIUS).toFixed(2)}px, 0)`;

        // 同步更新 SVG 水波凹弧同频微光渐变位置
        if (gradRef.current && stop1Ref.current && stop2Ref.current && stop3Ref.current) {
          gradRef.current.setAttribute('y2', String(freshRailH));
          const pCenter = Math.max(5, Math.min(95, (p.waveY / Math.max(1, freshRailH)) * 100));
          const pSpan = (60 / Math.max(1, freshRailH)) * 100;
          stop1Ref.current.setAttribute('offset', `${Math.max(0, pCenter - pSpan).toFixed(1)}%`);
          stop2Ref.current.setAttribute('offset', `${pCenter.toFixed(1)}%`);
          stop3Ref.current.setAttribute('offset', `${Math.min(100, pCenter + pSpan).toFixed(1)}%`);
        }

        const r1 = POD_RADIUS + COVE_GAP;
        const concavePath = buildExactTangentConcavePath(
          RAIL_W,
          freshRailH,
          POD_CX,
          p.waveY,
          r1,
          COVE_FILLET_R,
        );
        waveStroke.setAttribute('d', concavePath);
        waveGlass.style.clipPath = `path('${concavePath}')`;
      }

      return stillMoving;
    },
    [getSlotState],
  );

  /** 按需唤醒帧动画循环，弹簧全部收敛落定后自动停止循环进入零占用休眠 */
  const wakeAnimation = useCallback(() => {
    const p = physRef.current;
    if (p.rafId !== 0) return;

    p.lastTime = performance.now();
    const loop = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.001, (now - p.lastTime) / 1000));
      p.lastTime = now;
      const keepRunning = stepPhysicsFrame(dt, false);
      if (keepRunning) {
        p.rafId = requestAnimationFrame(loop);
      } else {
        p.rafId = 0;
      }
    };
    p.rafId = requestAnimationFrame(loop);
  }, [stepPhysicsFrame]);

  /** 带 3px 边界滞回防抖的指针命中解算，消除高度呼吸引发的边界震荡 */
  const resolveHoveredSlot = useCallback((clientY: number): { idx: number; continuous: number } => {
    const items = railItemsRef.current;
    const curIdx = physRef.current.hoveredIdx;
    const curItem = items[curIdx];
    const curBtn = curItem ? btnRefs.current.get(curItem.id) : undefined;

    if (curBtn) {
      const r = curBtn.getBoundingClientRect();
      if (clientY >= r.top - 3 && clientY <= r.bottom + 3) {
        const raw = ((clientY - (r.top + r.height / 2)) / Math.max(1, r.height)) * 0.44;
        const sub = Math.max(-0.36, Math.min(0.36, raw));
        return { idx: curIdx, continuous: curIdx + sub };
      }
    }

    let bestIdx = Math.max(0, Math.min(items.length - 1, curIdx));
    let bestDist = Infinity;
    let bestSub = 0;
    items.forEach((item, idx) => {
      const btn = btnRefs.current.get(item.id);
      if (!btn) return;
      const r = btn.getBoundingClientRect();
      const cy = r.top + r.height / 2;
      const d = Math.abs(clientY - cy);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
        const raw = ((clientY - cy) / Math.max(1, r.height)) * 0.44;
        bestSub = Math.max(-0.36, Math.min(0.36, raw));
      }
    });
    return { idx: bestIdx, continuous: bestIdx + bestSub };
  }, []);

  // 首帧挂载同步绘制水波凹湾与正圆独立岛，避免首屏闪烁或初始飞入跳帧
  useLayoutEffect(() => {
    stepPhysicsFrame(0.016, true);
  }, [stepPhysicsFrame]);

  // 视图切换、底部状态槽位增减或主题弹窗开关变色时唤醒帧更新
  useEffect(() => {
    wakeAnimation();
  }, [view, railItems.length, themePopoverOpen, wakeAnimation]);

  // 监听窗口高度缩放以实时重绘水波路径，并在卸载时清理帧循环
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;

    const ro = new ResizeObserver(() => {
      stepPhysicsFrame(0.016, true);
    });
    ro.observe(rail);

    return () => {
      ro.disconnect();
      if (physRef.current.rafId !== 0) {
        cancelAnimationFrame(physRef.current.rafId);
        physRef.current.rafId = 0;
      }
    };
  }, [stepPhysicsFrame]);

  /** 绑定槽位按钮 DOM 引用 */
  const bindSlotRef = (id: string, el: HTMLButtonElement | null) => {
    if (el) {
      btnRefs.current.set(id, el);
    } else {
      btnRefs.current.delete(id);
    }
  };

  /** 渲染单个窄轨交互槽位（18px 图标/状态圆点 + 正下方 12px 清晰四字标签） */
  const renderSlotButton = (item: RailSlotItem, idx: number) => {
    const isSelected = Boolean(item.viewKey && item.viewKey === view);
    const isInteractive = item.interactive !== false;
    const Icon = item.icon;
    const badgePalette = item.badgeTone ? resolveBadgePalette(item.badgeTone) : null;

    return (
      <button
        key={item.id}
        ref={(el) => bindSlotRef(item.id, el)}
        type="button"
        disabled={item.disabled}
        tabIndex={isInteractive ? 0 : -1}
        title={item.title}
        aria-label={item.title}
        aria-current={isSelected ? 'page' : undefined}
        aria-expanded={item.id === 'theme' ? themePopoverOpen : undefined}
        onClick={isInteractive ? item.onClick : undefined}
        onFocus={() => {
          if (!isInteractive) return;
          physRef.current.pointerInside = true;
          physRef.current.hoveredIdx = idx;
          physRef.current.targetContinuousFocus = idx;
          wakeAnimation();
        }}
        onBlur={() => {
          physRef.current.pointerInside = false;
          wakeAnimation();
        }}
        className={`relative w-full flex flex-col items-center justify-center z-[5] p-0 overflow-visible disabled:opacity-55 ${
          isInteractive ? 'cursor-pointer' : 'cursor-default'
        }`}
        style={{ color: 'var(--text-2)' }}
      >
        <div
          data-role="icon"
          className="relative flex items-center justify-center w-[26px] h-[22px] shrink-0 will-change-transform"
        >
          {item.dotColor && (
            <span
              className="w-[8.5px] h-[8.5px] rounded-full shrink-0"
              style={{
                background: item.dotColor,
                boxShadow: `0 0 8px color-mix(in srgb, ${item.dotColor} 45%, transparent)`,
              }}
            />
          )}

          {Icon && (
            <Icon
              className={`w-[18px] h-[18px] shrink-0 ${item.spinning ? 'animate-spin' : ''}`}
              strokeWidth={isSelected ? 2.1 : 1.85}
            />
          )}

          {item.swatchColor && (
            <span
              className="absolute -bottom-[1px] right-[1px] w-[7px] h-[7px] rounded-full pointer-events-none"
              style={{
                background: item.swatchColor,
                boxShadow: '0 0 0 1.5px var(--surface)',
              }}
            />
          )}

          {item.badge && badgePalette && (
            <span
              className="ap-din absolute -top-[4px] -right-[8px] min-w-[15px] h-[14.5px] px-[4px] rounded-full text-[10.5px] leading-[14.5px] font-bold text-center pointer-events-none"
              style={{
                background: badgePalette.bg,
                color: badgePalette.fg,
                boxShadow: '0 2px 4px rgba(0, 0, 0, 0.22)',
              }}
            >
              {item.badge}
            </span>
          )}
        </div>

        <span
          data-role="label"
          className="block w-auto text-center text-[12px] font-semibold tracking-[-0.01em] whitespace-nowrap leading-[14px] h-0 opacity-0 pointer-events-none overflow-visible"
        >
          {item.label}
        </span>
      </button>
    );
  };

  const indexedSlots = railItems.map((item, idx) => ({ item, idx }));
  const quickSlots = indexedSlots.filter((x) => x.item.zone === 'quick');
  const nav0Slots = indexedSlots.filter((x) => x.item.zone === 'nav0');
  const nav1Slots = indexedSlots.filter((x) => x.item.zone === 'nav1');
  const nav2Slots = indexedSlots.filter((x) => x.item.zone === 'nav2');
  const footSlots = indexedSlots.filter((x) => x.item.zone === 'foot');

  // 当分组细分割线紧邻当前水波凹湾的上下过渡肩时自动隐藏，保持弧线周围干净无穿插
  const hideSep0 = view === 'tasks';
  const hideSep1 = view === 'projects' || view === 'knowledge';
  const hideSep2 = view === 'stickies' || view === 'review';

  return (
    <div
      className={`relative shrink-0 h-full select-none ${themePopoverOpen ? 'z-40' : 'z-20'}`}
      style={{ width: HOLDER_W }}
    >
      {/* 侧栏底层色调衬底（native 态透出原生材质并防全屏黑边，solid 态退化为实色） */}
      <div
        data-tauri-drag-region="deep"
        className="absolute inset-0"
        style={{ background: 'var(--side-tint)' }}
      />

      {/* 三圆弧相切连续水波凹湾窄轨 + 同心正圆独立选中岛 */}
      <aside
        ref={railRef}
        onPointerEnter={(e) => {
          const hit = resolveHoveredSlot(e.clientY);
          physRef.current.pointerInside = true;
          physRef.current.hoveredIdx = hit.idx;
          physRef.current.targetContinuousFocus = hit.continuous;
          physRef.current.focusPos = hit.continuous;
          wakeAnimation();
        }}
        onPointerMove={(e) => {
          const hit = resolveHoveredSlot(e.clientY);
          physRef.current.pointerInside = true;
          physRef.current.hoveredIdx = hit.idx;
          physRef.current.targetContinuousFocus = hit.continuous;
          wakeAnimation();
        }}
        onPointerLeave={() => {
          physRef.current.pointerInside = false;
          wakeAnimation();
        }}
        className="ap-wave-rail absolute top-2 left-2 bottom-2 flex flex-col overflow-visible"
        style={{
          width: RAIL_W,
          paddingTop: macPad ? 38 : 10,
          paddingBottom: 8,
        }}
      >
        {/* 顶部拖拽避让区（覆盖 macOS 红黄绿灯空白带） */}
        <div
          data-tauri-drag-region="deep"
          className="absolute top-0 inset-x-0 z-10"
          style={{ height: macPad ? 38 : 10 }}
        />

        {/* 连续三圆弧裁剪毛玻璃实体层 */}
        <div
          ref={waveGlassRef}
          className="ap-wave-rail-glass absolute top-0 left-0 h-full pointer-events-none z-[1]"
          style={{ width: RAIL_W + 30 }}
        />

        {/* 连续水波抗锯齿边缘描边与凹湾同频感应微光弧 */}
        <svg
          aria-hidden="true"
          className="absolute top-0 left-0 h-full pointer-events-none z-[2] overflow-visible"
          style={{ width: RAIL_W + 30 }}
        >
          <defs>
            <linearGradient
              ref={gradRef}
              id="apSidebarCoveGlow"
              gradientUnits="userSpaceOnUse"
              x1="0"
              y1="0"
              x2="0"
              y2="700"
            >
              <stop offset="0%" stopColor="var(--ap-wave-stroke)" />
              <stop ref={stop1Ref} offset="20%" stopColor="var(--ap-wave-stroke)" />
              <stop ref={stop2Ref} offset="30%" stopColor="var(--ap-wave-cove-glow)" />
              <stop ref={stop3Ref} offset="40%" stopColor="var(--ap-wave-stroke)" />
              <stop offset="100%" stopColor="var(--ap-wave-stroke)" />
            </linearGradient>
          </defs>
          <path
            ref={waveStrokeRef}
            fill="none"
            stroke="url(#apSidebarCoveGlow)"
            strokeWidth="1.15"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>

        {/* 100% 同心嵌套的正圆液态玻璃独立选中岛 */}
        <div
          ref={activePodRef}
          aria-hidden="true"
          className="ap-wave-pod absolute top-0 left-0 pointer-events-none z-[3] will-change-transform"
        />

        {/* 上下未选中宽轨段内的悬停追光软垫 */}
        <div
          ref={hoverPadRef}
          aria-hidden="true"
          className="absolute left-[5px] right-[5px] top-0 h-[46px] rounded-[13px] pointer-events-none z-[3] opacity-0 will-change-transform"
          style={{ background: 'var(--ap-wave-hover-pad)' }}
        />

        {/* 顶部常驻品牌标志与产品名（挂载 deep 拖拽区，按住标志亦可平滑拖动窗口） */}
        <div
          data-tauri-drag-region="deep"
          title={brandTooltip}
          onPointerEnter={() => {
            if (physRef.current.pointerInside) {
              physRef.current.pointerInside = false;
              wakeAnimation();
            }
          }}
          className="relative z-[5] shrink-0 pt-[2px] pb-[6px] flex flex-col items-center justify-center gap-[4px]"
        >
          <img
            src={`${import.meta.env.BASE_URL}app-icon.png`}
            alt="Anchor"
            draggable={false}
            className="w-[30px] h-[30px] rounded-[8px] object-cover shrink-0"
            style={{
              border: '0.5px solid color-mix(in srgb, var(--text-1) 12%, var(--line))',
              boxShadow: '0 2px 6px rgba(0, 0, 0, 0.12)',
            }}
          />
          <span
            className="text-[12px] font-bold tracking-[0.01em] leading-none"
            style={{ color: 'var(--text-1)' }}
          >
            Anchor
          </span>
        </div>

        <hr
          className="border-0 mb-[3px] mx-[13px] shrink-0 relative z-[4]"
          style={{ height: '0.5px', background: 'var(--line)' }}
        />

        {/* 全局搜索与快速记录 */}
        <div className="shrink-0 flex flex-col gap-[1px]">
          {quickSlots.map(({ item, idx }) => renderSlotButton(item, idx))}
        </div>

        <hr
          className="border-0 my-[3px] mx-[13px] shrink-0 relative z-[4] transition-opacity duration-180"
          style={{
            height: '0.5px',
            background: 'var(--line)',
            opacity: hideSep0 ? 0 : 1,
          }}
        />

        {/* 三组 9 项核心视图导航 */}
        <nav className="flex-1 min-h-0 flex flex-col justify-start">
          <div className="flex flex-col gap-[1px]">
            {nav0Slots.map(({ item, idx }) => renderSlotButton(item, idx))}
          </div>

          <hr
            className="border-0 my-[3px] mx-[13px] shrink-0 relative z-[4] transition-opacity duration-180"
            style={{
              height: '0.5px',
              background: 'var(--line)',
              opacity: hideSep1 ? 0 : 1,
            }}
          />

          <div className="flex flex-col gap-[1px]">
            {nav1Slots.map(({ item, idx }) => renderSlotButton(item, idx))}
          </div>

          <hr
            className="border-0 my-[3px] mx-[13px] shrink-0 relative z-[4] transition-opacity duration-180"
            style={{
              height: '0.5px',
              background: 'var(--line)',
              opacity: hideSep2 ? 0 : 1,
            }}
          />

          <div className="flex flex-col gap-[1px]">
            {nav2Slots.map(({ item, idx }) => renderSlotButton(item, idx))}
          </div>
        </nav>

        {/* 左下角全局主题快捷切换、应用更新提醒、Git 同步与静默落盘状态指示 */}
        <div className="mt-auto pt-[3px] shrink-0 flex flex-col gap-[1px]">
          {footSlots.map(({ item, idx }) => renderSlotButton(item, idx))}
        </div>
      </aside>

      {/* 左下角弹出的 11 套全局诗境主题速切面板（在任意视图下均可一键换肤） */}
      {themePopoverOpen && (
        <div
          ref={themePopoverRef}
          role="dialog"
          aria-label={t.docSkinCapsuleTitle}
          className="absolute left-[84px] bottom-3 z-50 w-[236px] rounded-[13px] p-1.5 ap-glass-float"
        >
          <div
            className="px-2.5 py-1 text-[11px] font-semibold flex items-center justify-between"
            style={{ color: 'var(--text-3)' }}
          >
            <span>{t.docSkinCapsuleTitle}</span>
            <span className="ap-din opacity-75">{POETIC_THEMES.length}</span>
          </div>
          <div className="max-h-[420px] overflow-y-auto space-y-0.5 mt-0.5">
            {POETIC_THEMES.map((preset) => {
              const selected = preset.id === activeSkin;
              const groupLabel = zh ? preset.groupZh : preset.groupEn;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setThemePopoverOpen(false);
                    void updateConfig({ uiSkin: preset.id });
                  }}
                  className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left text-[12.5px] hover:bg-[var(--hover)] ap-ease"
                  style={{
                    background: selected ? 'var(--accent-soft)' : 'transparent',
                    color: selected ? 'var(--accent)' : 'var(--text-1)',
                  }}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{
                        background: preset.accent,
                        border: '1px solid rgba(128, 128, 128, 0.28)',
                      }}
                    />
                    <span className="font-medium truncate">
                      {zh ? preset.nameZh : preset.nameEn}
                    </span>
                  </span>
                  <span className="text-[11px] shrink-0" style={{ color: 'var(--text-3)' }}>
                    {selected ? (
                      <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                    ) : (
                      groupLabel
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
