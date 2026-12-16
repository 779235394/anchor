import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Calendar,
  Check,
  Edit3,
  FolderPlus,
  Image as ImageIcon,
  Paperclip,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  TASK_STATUS_ORDER,
  type Lang,
  type Priority,
  type Project,
  type ProjectColor,
  type Task,
  type TaskStatus,
} from '@/domain/types';
import {
  PROJECT_COLOR_PALETTE,
  getProjectColorMeta,
  pickNextProjectColor,
} from '@/domain/projectColor';
import { parseLocalDate } from '@/domain/date';
import { getTaskDisplayTitle, getTaskSecondaryPreview } from '@/domain/taskContent';
import { TodayGauge } from '@/components/TodayGauge';
import { formatMobileApiError, mobileApi } from './api';
import type { MobileConfirmOptions } from './MobileConfirmDialog';

/** 将毫秒时间戳格式化为本地 YYYY-MM-DD 日期串 */
function formatLocalYmd(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 计算逾期天数（due 早于 today 时返回正整数，否则返回 0） */
function calcOverdueDays(due: string | undefined, today: string): number {
  if (!due || due >= today) return 0;
  const diff = parseLocalDate(today).getTime() - parseLocalDate(due).getTime();
  return Math.max(0, Math.round(diff / 86_400_000));
}

type TasksSubView = 'list' | 'board' | 'projects';
type ListFilter = 'today' | 'overdue' | 'open' | 'all';

interface MobileTasksTabProps {
  lang: Lang;
  today: string;
  tasks: Task[];
  projects: Project[];
  externalProjectFilter?: { projectId: string; seq: number } | null;
  onTaskUpdated: (task: Task) => void;
  onProjectUpdated: (project: Project) => void;
  onProjectDeleted: (projectId: string) => void;
  onEditTask: (task: Task) => void;
  onNewTask: (opts?: { due?: string; projectId?: string; status?: TaskStatus }) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  requestConfirm: (options: MobileConfirmOptions) => Promise<boolean>;
}

const STATUS_META: Record<
  TaskStatus,
  { zh: string; en: string; next?: TaskStatus; nextLabelZh?: string; nextLabelEn?: string }
> = {
  todo: { zh: '待办', en: 'To Do', next: 'doing', nextLabelZh: '开始进行', nextLabelEn: 'Start' },
  doing: { zh: '进行中', en: 'Doing', next: 'confirm', nextLabelZh: '待确认', nextLabelEn: 'Review' },
  confirm: { zh: '待确认', en: 'Confirm', next: 'done', nextLabelZh: '标为完成', nextLabelEn: 'Done' },
  done: { zh: '已完成', en: 'Done', next: 'todo', nextLabelZh: '重开', nextLabelEn: 'Reopen' },
};

const PRIO_COLORS: Record<Priority, string> = {
  1: 'var(--status-red)',
  2: 'var(--status-orange)',
  3: 'var(--accent)',
  4: 'var(--status-gray)',
};

export function MobileTasksTab({
  lang,
  today,
  tasks,
  projects,
  externalProjectFilter,
  onTaskUpdated,
  onProjectUpdated,
  onProjectDeleted,
  onEditTask,
  onNewTask,
  onToast,
  requestConfirm,
}: MobileTasksTabProps) {
  const zh = lang !== 'en';

  const [subView, setSubView] = useState<TasksSubView>('list');
  const [listFilter, setListFilter] = useState<ListFilter>('today');
  const [projectFilter, setProjectFilter] = useState<string>('');
  const [boardStatus, setBoardStatus] = useState<TaskStatus>('todo');
  const [query, setQuery] = useState('');
  const [busyTaskIds, setBusyTaskIds] = useState<Record<string, boolean>>({});
  const [sonarSeqMap, setSonarSeqMap] = useState<Record<string, number>>({});
  const busyTaskRef = useRef<Set<string>>(new Set());
  const sonarTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  useEffect(() => {
    return () => {
      for (const timer of Object.values(sonarTimersRef.current)) {
        clearTimeout(timer);
      }
    };
  }, []);

  // 响应全局搜索点击项目：切回待办列表并按该项目展示全部任务
  useEffect(() => {
    if (!externalProjectFilter?.projectId) return;
    setSubView('list');
    setListFilter('all');
    setProjectFilter(externalProjectFilter.projectId);
    setQuery('');
  }, [externalProjectFilter]);

  // Project create / edit sheet state
  const [projModal, setProjModal] = useState<{
    open: boolean;
    editing: Project | null;
    name: string;
    color: ProjectColor;
  }>({ open: false, editing: null, name: '', color: 'blue' });
  const [projSaving, setProjSaving] = useState(false);

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);

  const overdueCount = useMemo(
    () =>
      tasks.filter((t) => {
        if (projectFilter && t.projectId !== projectFilter) return false;
        const open = !t.done && t.status !== 'done';
        return open && !!t.due && t.due < today;
      }).length,
    [tasks, projectFilter, today],
  );

  // 顶部「今日锚点」迷你表盘统计（今日未完成池 + 今日已完成）
  const todaySummary = useMemo(() => {
    let openToday = 0;
    let doneToday = 0;
    let overdueTotal = 0;
    for (const t of tasks) {
      const done = t.done || t.status === 'done';
      if (done) {
        const doneDay = t.doneAt ? formatLocalYmd(t.doneAt) : '';
        if (doneDay === today || (!doneDay && t.due === today)) {
          doneToday += 1;
        }
      } else {
        if (!t.due || t.due <= today) {
          openToday += 1;
        }
        if (t.due && t.due < today) {
          overdueTotal += 1;
        }
      }
    }
    return {
      open: openToday,
      done: doneToday,
      total: openToday + doneToday,
      overdue: overdueTotal,
    };
  }, [tasks, today]);

  const filteredListTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tasks
      .filter((t) => {
        if (projectFilter && t.projectId !== projectFilter) return false;
        if (listFilter === 'today') {
          const open = !t.done && t.status !== 'done';
          if (!open) return false;
          if (t.due && t.due > today) return false;
        } else if (listFilter === 'overdue') {
          const open = !t.done && t.status !== 'done';
          if (!open || !t.due || t.due >= today) return false;
        } else if (listFilter === 'open') {
          if (t.done || t.status === 'done') return false;
        }
        if (q) {
          const hay = `${t.title}\n${getTaskDisplayTitle(t, lang)}\n${t.note}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const aDone = a.done || a.status === 'done' ? 1 : 0;
        const bDone = b.done || b.status === 'done' ? 1 : 0;
        if (aDone !== bDone) return aDone - bDone;
        if (a.prio !== b.prio) return a.prio - b.prio;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
  }, [tasks, projectFilter, listFilter, query, today, lang]);

  const boardBuckets = useMemo(() => {
    const q = query.trim().toLowerCase();
    const map: Record<TaskStatus, Task[]> = { todo: [], doing: [], confirm: [], done: [] };
    for (const t of tasks) {
      if (projectFilter && t.projectId !== projectFilter) continue;
      if (q && !`${t.title}\n${getTaskDisplayTitle(t, lang)}\n${t.note}`.toLowerCase().includes(q)) continue;
      const st: TaskStatus = t.status || (t.done ? 'done' : 'todo');
      map[st].push(t);
    }
    for (const st of TASK_STATUS_ORDER) {
      map[st].sort((a, b) => a.prio - b.prio || (b.updatedAt || 0) - (a.updatedAt || 0));
    }
    return map;
  }, [tasks, projectFilter, query, lang]);

  /** 对单条任务加并发防重锁执行更新，杜绝高频连点导致状态反转错乱 */
  const runTaskMutation = async (taskId: string, fn: () => Promise<Task>) => {
    if (busyTaskRef.current.has(taskId)) return;
    busyTaskRef.current.add(taskId);
    setBusyTaskIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      const saved = await fn();
      onTaskUpdated(saved);
    } catch (err) {
      onToast(formatMobileApiError(err, lang), 'err');
    } finally {
      busyTaskRef.current.delete(taskId);
      setBusyTaskIds((prev) => {
        const next = { ...prev };
        delete next[taskId];
        return next;
      });
    }
  };

  /** 触发单条待办完成声呐波纹（900ms 后自动清理状态） */
  const triggerSonar = (taskId: string) => {
    setSonarSeqMap((prev) => ({ ...prev, [taskId]: (prev[taskId] || 0) + 1 }));
    if (sonarTimersRef.current[taskId]) {
      clearTimeout(sonarTimersRef.current[taskId]);
    }
    sonarTimersRef.current[taskId] = setTimeout(() => {
      setSonarSeqMap((prev) => {
        const next = { ...prev };
        delete next[taskId];
        return next;
      });
      delete sonarTimersRef.current[taskId];
    }, 950);
  };

  const handleToggleDone = async (task: Task) => {
    const nextDone = !(task.done || task.status === 'done');
    if (nextDone) {
      triggerSonar(task.id);
    }
    await runTaskMutation(task.id, () => mobileApi.updateTask(task.id, { done: nextDone }));
  };

  const handleMoveStatus = async (task: Task, nextStatus: TaskStatus) => {
    await runTaskMutation(task.id, () => mobileApi.updateTask(task.id, { status: nextStatus }));
  };

  const openNewProject = () => {
    setProjModal({
      open: true,
      editing: null,
      name: '',
      color: pickNextProjectColor(projects.length),
    });
  };

  const openEditProject = (proj: Project) => {
    setProjModal({
      open: true,
      editing: proj,
      name: proj.name,
      color: proj.color,
    });
  };

  const handleSaveProject = async () => {
    const clean = projModal.name.trim();
    if (!clean) {
      onToast(zh ? '请输入项目名称' : 'Enter project name', 'err');
      return;
    }
    setProjSaving(true);
    try {
      const saved = projModal.editing
        ? await mobileApi.updateProject(projModal.editing.id, {
            name: clean,
            color: projModal.color,
          })
        : await mobileApi.createProject({ name: clean, color: projModal.color });
      onProjectUpdated(saved);
      setProjModal((s) => ({ ...s, open: false }));
      onToast(zh ? '项目已保存' : 'Project saved', 'ok');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setProjSaving(false);
    }
  };

  const handleDeleteProject = async (proj: Project) => {
    const ok = await requestConfirm({
      title: zh ? `删除项目「${proj.name}」？` : `Delete project "${proj.name}"?`,
      body: zh
        ? '关联待办将保留并变为未分类，此操作不可撤销。'
        : 'Linked tasks will be kept as uncategorized. This cannot be undone.',
      confirmLabel: zh ? '删除项目' : 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await mobileApi.deleteProject(proj.id);
      if (projectFilter === proj.id) setProjectFilter('');
      onProjectDeleted(proj.id);
      onToast(zh ? '项目已删除' : 'Project deleted', 'ok');
    } catch (err) {
      onToast(formatMobileApiError(err, lang), 'err');
    }
  };

  const renderTaskRow = (task: Task, showFlowBtn = false) => {
    const done = task.done || task.status === 'done';
    const busy = !!busyTaskIds[task.id];
    const sonarSeq = sonarSeqMap[task.id] || 0;
    const st: TaskStatus = task.status || (done ? 'done' : 'todo');
    const overdueDays = done ? 0 : calcOverdueDays(task.due, today);
    const overdue = overdueDays > 0;
    const rolloverCount = task.rolls || 0;
    const proj = task.projectId ? projectMap.get(task.projectId) : undefined;
    const projMeta = proj ? getProjectColorMeta(proj) : null;
    const displayTitle = getTaskDisplayTitle(task, lang);
    const notePreview = getTaskSecondaryPreview(task);
    const imgCount = (task.attachments || []).filter((a) => a.kind === 'image').length;
    const otherAttCount = (task.attachments || []).filter((a) => a.kind !== 'image').length;
    const flowMeta = STATUS_META[st];

    let checkBg = `color-mix(in srgb, ${PRIO_COLORS[task.prio]} 10%, transparent)`;
    let checkBorder = `1.6px solid ${PRIO_COLORS[task.prio]}`;
    if (done) {
      checkBg = 'var(--status-green)';
      checkBorder = '1.6px solid var(--status-green)';
    }

    return (
      <div
        key={task.id}
        className="relative rounded-[12px] px-3 py-2.5 flex items-start gap-2 overflow-hidden"
        style={{
          background: 'var(--surface)',
          border: '0.5px solid var(--line)',
        }}
      >
        {/* 逾期任务行首 2px 航标红竖条 */}
        {overdue && (
          <span
            aria-hidden="true"
            className="absolute left-0 top-2 bottom-2 w-[2px] rounded-r-full"
            style={{ background: 'var(--status-red)' }}
          />
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleToggleDone(task)}
          className="w-10 h-10 -ml-2 -mt-1 flex items-center justify-center shrink-0 disabled:opacity-50"
          aria-label={zh ? '切换任务完成状态' : 'Toggle task completion'}
        >
          <span
            className="relative w-[20px] h-[20px] rounded-full inline-flex items-center justify-center transition-colors"
            style={{
              background: checkBg,
              border: checkBorder,
              color: '#ffffff',
            }}
          >
            {sonarSeq > 0 && (
              <span key={sonarSeq} aria-hidden="true" className="pointer-events-none">
                <span className="ap-sonar-ring" />
                <span className="ap-sonar-ring ap-sonar-ring-2" />
                <span className="ap-sonar-ring ap-sonar-ring-3" />
              </span>
            )}
            {done && <Check className="w-3 h-3" strokeWidth={3} />}
          </span>
        </button>

        <div className="min-w-0 flex-1" onClick={() => onEditTask(task)}>
          <div className="flex items-start justify-between gap-2">
            <div
              className={`text-[14.5px] font-medium leading-snug break-words min-w-0 flex-1 ${done ? 'line-through opacity-55' : ''}`}
              style={{ color: 'var(--text-1)' }}
            >
              {displayTitle}
            </div>
            {(overdue || rolloverCount > 0) && (
              <div className="flex items-center gap-1.5 shrink-0 pt-0.5 ap-din text-[12px] font-bold">
                {rolloverCount > 0 && (
                  <span style={{ color: 'var(--status-orange)' }}>↻{rolloverCount}</span>
                )}
                {overdue && (
                  <span style={{ color: 'var(--status-red)' }}>{overdueDays}d</span>
                )}
              </div>
            )}
          </div>
          {notePreview && (
            <div className="mt-0.5 text-[12.5px] truncate" style={{ color: 'var(--text-3)' }}>
              {notePreview}
            </div>
          )}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className="px-1.5 py-0.5 rounded-[6px] font-semibold ap-din"
              style={{
                background: 'var(--bg-subtle)',
                color: PRIO_COLORS[task.prio],
              }}
            >
              P{task.prio}
            </span>
            {proj && projMeta && (
              <span
                className="px-1.5 py-0.5 rounded-[6px] font-medium inline-flex items-center gap-1"
                style={{ background: projMeta.soft, color: projMeta.dot }}
              >
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: projMeta.dot }} />
                {proj.name}
              </span>
            )}
            {task.due && (
              <span
                className="px-1.5 py-0.5 rounded-[6px] inline-flex items-center gap-1 font-medium ap-din"
                style={{
                  background: overdue ? 'var(--status-red-soft)' : 'var(--bg-subtle)',
                  color: overdue ? 'var(--status-red)' : 'var(--text-2)',
                }}
              >
                <Calendar className="w-3 h-3" />
                {task.startDate && task.startDate !== task.due
                  ? `${task.startDate.slice(5)}→${task.due.slice(5)}`
                  : task.due.slice(5)}
                {task.startTime ? ` ${task.startTime}` : ''}
              </span>
            )}
            {!showFlowBtn && st !== 'todo' && st !== 'done' && (
              <span
                className="px-1.5 py-0.5 rounded-[6px] font-medium"
                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
              >
                {zh ? flowMeta.zh : flowMeta.en}
              </span>
            )}
            {imgCount > 0 && (
              <span
                className="px-1.5 py-0.5 rounded-[6px] inline-flex items-center gap-0.5 ap-din"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-3)' }}
              >
                <ImageIcon className="w-3 h-3" />
                {imgCount}
              </span>
            )}
            {otherAttCount > 0 && (
              <span
                className="px-1.5 py-0.5 rounded-[6px] inline-flex items-center gap-0.5 ap-din"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-3)' }}
              >
                <Paperclip className="w-3 h-3" />
                {otherAttCount}
              </span>
            )}
          </div>

          {showFlowBtn && flowMeta.next && (
            <div className="mt-2 pt-2 flex items-center justify-between gap-2" style={{ borderTop: '0.5px solid var(--hairline-soft)' }}>
              <div className="flex items-center gap-1">
                {TASK_STATUS_ORDER.filter((s) => s !== st).map((target) => (
                  <button
                    key={target}
                    type="button"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleMoveStatus(task, target);
                    }}
                    className="px-2 py-1 rounded-[7px] text-[11px] font-medium disabled:opacity-50"
                    style={{
                      background: target === flowMeta.next ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                      color: target === flowMeta.next ? 'var(--accent)' : 'var(--text-3)',
                    }}
                  >
                    {target === flowMeta.next && <ArrowRight className="w-3 h-3 inline mr-0.5" />}
                    {zh ? STATUS_META[target].zh : STATUS_META[target].en}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col">
      {/* Mini Today Gauge + Sub-view switcher */}
      <div className="px-4 pt-2.5 pb-2 space-y-2.5 shrink-0">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="-mb-3 -mt-1 shrink-0">
              <TodayGauge
                compact
                today={today}
                done={todaySummary.done}
                total={todaySummary.total}
                lang={lang}
              />
            </div>
            <div className="flex items-baseline gap-2.5 text-[12px] min-w-0 flex-wrap">
              <span style={{ color: 'var(--text-2)' }}>
                <span className="ap-din text-[15px] font-bold mr-0.5" style={{ color: 'var(--text-1)' }}>
                  {todaySummary.open}
                </span>
                {zh ? '今日' : 'today'}
              </span>
              {todaySummary.overdue > 0 && (
                <span style={{ color: 'var(--status-red)' }}>
                  <span className="ap-din text-[15px] font-bold mr-0.5">{todaySummary.overdue}</span>
                  {zh ? '逾期' : 'overdue'}
                </span>
              )}
              <span style={{ color: 'var(--text-3)' }}>
                <span className="ap-din text-[15px] font-bold mr-0.5" style={{ color: 'var(--text-2)' }}>
                  {todaySummary.done}
                </span>
                {zh ? '完成' : 'done'}
              </span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 p-[3px] rounded-[11px] ap-lg ap-lg-field">
          {(
            [
              { key: 'list', label: zh ? '列表' : 'List' },
              { key: 'board', label: zh ? '状态看板' : 'Board' },
              { key: 'projects', label: zh ? '项目' : 'Projects' },
            ] as const
          ).map((item) => {
            const active = subView === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setSubView(item.key)}
                className={`py-1.5 rounded-[8px] text-[13px] font-semibold transition-colors ${active ? 'ap-lg ap-lg-lens' : ''}`}
                style={{
                  color: active ? 'var(--text-1)' : 'var(--text-3)',
                }}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Search & Filters (for List & Board) */}
        {subView !== 'projects' && (
          <div className="space-y-2">
            <div className="relative">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: 'var(--text-3)' }}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={zh ? '筛选待办…' : 'Filter tasks…'}
                className="ap-input w-full pl-9 pr-8 py-2 text-[13.5px]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2"
                  style={{ color: 'var(--text-3)' }}
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {subView === 'list' && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
                {(
                  [
                    { key: 'today', label: zh ? '今日' : 'Today', badge: 0 },
                    { key: 'overdue', label: zh ? '逾期' : 'Overdue', badge: overdueCount },
                    { key: 'open', label: zh ? '未完成' : 'Open', badge: 0 },
                    { key: 'all', label: zh ? '全部' : 'All', badge: 0 },
                  ] as const
                ).map((f) => {
                  const active = listFilter === f.key;
                  let bg = 'var(--bg-subtle)';
                  let fg = 'var(--text-2)';
                  if (active) {
                    bg = f.key === 'overdue' ? 'var(--status-red)' : 'var(--accent)';
                    fg = '#ffffff';
                  } else if (f.key === 'overdue' && f.badge > 0) {
                    bg = 'var(--status-red-soft)';
                    fg = 'var(--status-red)';
                  }
                  return (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => setListFilter(f.key)}
                      className="px-3 py-1 rounded-full text-[12.5px] font-medium shrink-0 inline-flex items-center gap-1"
                      style={{ background: bg, color: fg }}
                    >
                      <span>{f.label}</span>
                      {f.badge > 0 && (
                        <span className="text-[11px] font-semibold opacity-90 ap-din">{f.badge}</span>
                      )}
                    </button>
                  );
                })}
                <span className="w-px h-4 mx-0.5 shrink-0" style={{ background: 'var(--hairline)' }} />
                <button
                  type="button"
                  onClick={() => setProjectFilter('')}
                  className="px-2.5 py-1 rounded-full text-[12px] shrink-0"
                  style={{
                    background: projectFilter === '' ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                    color: projectFilter === '' ? 'var(--accent)' : 'var(--text-2)',
                  }}
                >
                  {zh ? '全部项目' : 'All Projects'}
                </button>
                {projects.map((p) => {
                  const active = projectFilter === p.id;
                  const meta = getProjectColorMeta(p);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setProjectFilter(active ? '' : p.id)}
                      className="px-2.5 py-1 rounded-full text-[12px] font-medium inline-flex items-center gap-1 shrink-0"
                      style={{
                        background: active ? meta.dot : meta.soft,
                        color: active ? '#ffffff' : meta.dot,
                      }}
                    >
                      <span
                        className="w-1.5 h-1.5 rounded-full"
                        style={{ background: active ? '#ffffff' : meta.dot }}
                      />
                      {p.name}
                    </button>
                  );
                })}
              </div>
            )}

            {subView === 'board' && (
              <div className="grid grid-cols-4 gap-1.5">
                {TASK_STATUS_ORDER.map((st) => {
                  const active = boardStatus === st;
                  const count = boardBuckets[st].length;
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setBoardStatus(st)}
                      className="py-1.5 px-1 rounded-[10px] text-[12px] font-semibold flex items-center justify-center gap-1"
                      style={{
                        background: active ? 'var(--accent)' : 'var(--bg-subtle)',
                        color: active ? 'var(--accent-ink)' : 'var(--text-2)',
                      }}
                    >
                      <span>{zh ? STATUS_META[st].zh : STATUS_META[st].en}</span>
                      <span className="opacity-80 text-[11px] ap-din">{count}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto m-scroll px-4 pb-28 space-y-2.5">
        {subView === 'list' && (
          <>
            {filteredListTasks.length === 0 ? (
              <div className="py-16 text-center text-[13.5px]" style={{ color: 'var(--text-3)' }}>
                {zh ? '当前筛选下暂无待办，点右下角 + 新建一条吧' : 'No tasks here yet — tap + to create one'}
              </div>
            ) : (
              filteredListTasks.map((t) => renderTaskRow(t, false))
            )}
          </>
        )}

        {subView === 'board' && (
          <>
            {boardBuckets[boardStatus].length === 0 ? (
              <div className="py-16 text-center text-[13.5px]" style={{ color: 'var(--text-3)' }}>
                {zh ? '该状态下暂无任务' : 'No tasks in this column'}
              </div>
            ) : (
              boardBuckets[boardStatus].map((t) => renderTaskRow(t, true))
            )}
          </>
        )}

        {subView === 'projects' && (
          <div className="space-y-3 pt-1">
            <button
              type="button"
              onClick={openNewProject}
              className="w-full py-2.5 px-3.5 rounded-[12px] text-[13.5px] font-semibold inline-flex items-center justify-center gap-2"
              style={{
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
            >
              <FolderPlus className="w-4 h-4" />
              {zh ? '新建项目分类' : 'New Project'}
            </button>

            {projects.length === 0 ? (
              <div className="py-12 text-center text-[13.5px]" style={{ color: 'var(--text-3)' }}>
                {zh ? '还没有项目分类' : 'No projects yet'}
              </div>
            ) : (
              projects.map((p) => {
                const meta = getProjectColorMeta(p);
                const projTasks = tasks.filter((t) => t.projectId === p.id);
                const openCount = projTasks.filter((t) => !t.done && t.status !== 'done').length;
                return (
                  <div
                    key={p.id}
                    className="ap-card p-3.5 space-y-2.5"
                  >
                    <div className="flex items-center gap-2.5">
                      <span
                        className="w-3 h-3 rounded-full shrink-0"
                        style={{ background: meta.dot }}
                      />
                      <span
                        className="text-[15px] font-semibold flex-1 truncate"
                        style={{ color: 'var(--text-1)' }}
                      >
                        {p.name}
                      </span>
                      <span className="text-[12px] ap-din" style={{ color: 'var(--text-3)' }}>
                        {openCount}/{projTasks.length}
                      </span>
                      <button
                        type="button"
                        onClick={() => onNewTask({ projectId: p.id })}
                        className="p-1.5 rounded-[8px]"
                        style={{ background: meta.soft, color: meta.dot }}
                        aria-label={zh ? '在项目中新建待办' : 'Add task in project'}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditProject(p)}
                        className="p-1.5 rounded-[8px]"
                        style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
                        aria-label={zh ? '编辑项目' : 'Edit project'}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteProject(p)}
                        className="p-1.5 rounded-[8px]"
                        style={{ background: 'var(--status-red-soft)', color: 'var(--status-red)' }}
                        aria-label={zh ? '删除项目' : 'Delete project'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {projTasks.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {projTasks.slice(0, 6).map((t) => {
                          const done = t.done || t.status === 'done';
                          return (
                            <div
                              key={t.id}
                              onClick={() => onEditTask(t)}
                              className="flex items-center gap-2 py-1 px-2 rounded-[8px]"
                              style={{ background: 'var(--bg-subtle)' }}
                            >
                              <button
                                type="button"
                                disabled={!!busyTaskIds[t.id]}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleDone(t);
                                }}
                                className="w-8 h-8 -ml-1.5 -my-1 inline-flex items-center justify-center shrink-0 disabled:opacity-50"
                                aria-label={zh ? '切换任务完成状态' : 'Toggle task completion'}
                              >
                                <span
                                  className="w-4 h-4 rounded-full inline-flex items-center justify-center"
                                  style={{
                                    background: done ? meta.dot : 'transparent',
                                    border: `1.5px solid ${meta.dot}`,
                                    color: '#ffffff',
                                  }}
                                >
                                  {done && <Check className="w-2.5 h-2.5" strokeWidth={3} />}
                                </span>
                              </button>
                              <span
                                className={`text-[13px] flex-1 truncate ${done ? 'line-through opacity-55' : ''}`}
                                style={{ color: 'var(--text-1)' }}
                              >
                                {getTaskDisplayTitle(t, lang)}
                              </span>
                            </div>
                          );
                        })}
                        {projTasks.length > 6 && (
                          <button
                            type="button"
                            onClick={() => {
                              setProjectFilter(p.id);
                              setListFilter('all');
                              setSubView('list');
                            }}
                            className="text-[12px] font-medium pl-1"
                            style={{ color: meta.dot }}
                          >
                            {zh
                              ? `查看全部 ${projTasks.length} 项 →`
                              : `View all ${projTasks.length} tasks →`}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Floating Action Button */}
      {subView !== 'projects' && (
        <button
          type="button"
          onClick={() =>
            onNewTask({
              due: subView === 'list' && listFilter === 'today' ? today : '',
              projectId: projectFilter,
              status: subView === 'board' ? boardStatus : 'todo',
            })
          }
          className="ap-btn-primary fixed right-5 m-fab-bottom z-30 w-13 h-13 rounded-full inline-flex items-center justify-center"
          style={{
            boxShadow: 'var(--shadow-md)',
          }}
          aria-label={zh ? '新建待办' : 'New task'}
        >
          <Plus className="w-6 h-6" />
        </button>
      )}

      {/* Create / Edit Project Modal */}
      {projModal.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'var(--backdrop-mask)' }}
          onClick={() => setProjModal((s) => ({ ...s, open: false }))}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-[360px] rounded-[18px] p-4 space-y-4 ap-lg ap-lg-thick"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
              {(() => {
                if (projModal.editing) return zh ? '编辑项目' : 'Edit Project';
                return zh ? '新建项目' : 'New Project';
              })()}
            </div>
            <input
              type="text"
              autoFocus
              value={projModal.name}
              onChange={(e) => setProjModal((s) => ({ ...s, name: e.target.value }))}
              placeholder={zh ? '项目名称' : 'Project name'}
              className="ap-input w-full text-[14px]"
            />
            <div className="flex flex-wrap gap-2">
              {PROJECT_COLOR_PALETTE.map((c) => {
                const active = projModal.color === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setProjModal((s) => ({ ...s, color: c.key }))}
                    className="w-8 h-8 rounded-full inline-flex items-center justify-center"
                    style={{
                      background: c.dot,
                      outline: active ? '2px solid var(--text-1)' : 'none',
                      outlineOffset: 2,
                    }}
                    title={zh ? c.labelZh : c.labelEn}
                  >
                    {active && <Check className="w-4 h-4 text-white" strokeWidth={3} />}
                  </button>
                );
              })}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setProjModal((s) => ({ ...s, open: false }))}
                className="px-3.5 py-2 rounded-[10px] text-[13px]"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
              >
                {zh ? '取消' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={projSaving}
                onClick={() => void handleSaveProject()}
                className="ap-btn-primary px-4 py-2 rounded-[10px] text-[13px] font-semibold"
              >
                {zh ? '保存' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
