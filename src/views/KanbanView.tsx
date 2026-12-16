import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowRight,
  Calendar,
  CheckSquare,
  Paperclip,
  Plus,
  Search,
  X,
} from 'lucide-react';
import {
  isActive,
  TASK_STATUS_ORDER,
  type Priority,
  type Task,
  type TaskStatus,
} from '@/domain/types';
import { humanDate } from '@/domain/date';
import { getProjectColorMeta } from '@/domain/projectColor';
import { formatTimeRange } from '@/domain/schedule';
import { countMarkdownChecklist } from '@/domain/markdown';
import { getTaskDisplayTitle } from '@/domain/taskContent';
import { getDict, taskStatusLabel } from '@/i18n';
import { useWorkbenchStore, type KanbanSchedFilterKey } from '@/store/workbenchStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { CircularCheck, PRIO_COLORS } from '@/components/CircularCheck';
import { GlassSelect } from '@/components/GlassSelect';
import { PageHeader } from '@/components/PageHeader';
import { TaskComposerBody, type TaskComposerSubmitPayload } from '@/components/TaskComposerBody';
import { STATUS_COLORS, TaskInspector } from '@/components/TaskInspector';

type ScheduleFilter = KanbanSchedFilterKey;

interface HoverTarget {
  col: TaskStatus;
  cardId: string;
  position: 'before' | 'after';
}

const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const MIN_ORDER_GAP = 1e-2;

/** 统计任务正文中的复选框进度（自动跳过围栏代码块） */
function countChecklist(md: string): { done: number; total: number } | null {
  const stats = countMarkdownChecklist(md);
  return stats.total > 0 ? stats : null;
}

function nextStatus(st: TaskStatus): TaskStatus | null {
  const idx = TASK_STATUS_ORDER.indexOf(st);
  if (idx < 0 || idx >= TASK_STATUS_ORDER.length - 1) return null;
  return TASK_STATUS_ORDER[idx + 1];
}

export function KanbanView() {
  const {
    today,
    lang,
    tasks,
    projects,
    inspector,
    kanbanViewState,
    patchViewState,
    openInspector,
    taskProjectFilter,
    setTaskProjectFilter,
    addTask,
    moveTaskStatus,
    reorderKanbanColumn,
    toggleTask,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      today: s.today,
      lang: s.config.lang,
      tasks: s.data.tasks,
      projects: s.data.projects,
      inspector: s.inspector,
      kanbanViewState: s.viewState.kanban,
      patchViewState: s.patchViewState,
      openInspector: s.openInspector,
      taskProjectFilter: s.taskProjectFilter,
      setTaskProjectFilter: s.setTaskProjectFilter,
      addTask: s.addTask,
      moveTaskStatus: s.moveTaskStatus,
      reorderKanbanColumn: s.reorderKanbanColumn,
      toggleTask: s.toggleTask,
      pushToast: s.pushToast,
    })),
  );

  const t = getDict(lang);

  const query = kanbanViewState.query;
  const prioFilter = kanbanViewState.prioFilter;
  const schedFilter = kanbanViewState.schedFilter;
  const showOlderDone = kanbanViewState.showOlderDone;
  const setQuery = (next: string) => patchViewState('kanban', { query: next });
  const setPrioFilter = (next: Priority | 0) => patchViewState('kanban', { prioFilter: next });
  const setSchedFilter = (next: ScheduleFilter) => patchViewState('kanban', { schedFilter: next });
  const setShowOlderDone = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved =
      typeof next === 'function'
        ? next(useWorkbenchStore.getState().viewState.kanban.showOlderDone)
        : next;
    patchViewState('kanban', { showOlderDone: resolved });
  };
  const [addingCol, setAddingCol] = useState<TaskStatus | null>(null);
  useDialogA11y(Boolean(addingCol), () => setAddingCol(null));

  // 响应 Cmd/Ctrl+N 语义新建事件，弹出统一风格新建任务浮层
  useEffect(() => {
    const onNewItem = () => {
      setAddingCol('todo');
    };
    window.addEventListener('anchor:new-item', onNewItem);
    return () => window.removeEventListener('anchor:new-item', onNewItem);
  }, []);

  // Drag-and-drop state
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [hoverCol, setHoverCol] = useState<TaskStatus | null>(null);
  const [hoverTarget, setHoverTarget] = useState<HoverTarget | null>(null);

  const activeTasks = useMemo(() => tasks.filter(isActive), [tasks]);
  const activeProjects = useMemo(() => projects.filter(isActive), [projects]);
  const projectMap = useMemo(
    () => new Map(activeProjects.map((p) => [p.id, p])),
    [activeProjects],
  );

  const selectedTask =
    inspector?.kind === 'task'
      ? activeTasks.find((k) => k.id === inspector.id) || null
      : null;

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activeTasks.filter((task) => {
      if (taskProjectFilter === '__none') {
        if (task.projectId) return false;
      } else if (taskProjectFilter && task.projectId !== taskProjectFilter) {
        return false;
      }
      if (prioFilter && task.prio !== prioFilter) return false;
      if (schedFilter === 'scheduled' && !task.due && !task.startDate) return false;
      if (schedFilter === 'unscheduled' && (task.due || task.startDate)) return false;
      if (schedFilter === 'overdue' && (task.done || !task.due || task.due >= today)) return false;
      if (q) {
        const projName = task.projectId ? projectMap.get(task.projectId)?.name || '' : '';
        const displayTitle = getTaskDisplayTitle(task, lang);
        const match =
          task.title.toLowerCase().includes(q) ||
          displayTitle.toLowerCase().includes(q) ||
          task.note.toLowerCase().includes(q) ||
          projName.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [activeTasks, taskProjectFilter, prioFilter, schedFilter, query, projectMap, today, lang]);

  const columns = useMemo(() => {
    const map: Record<TaskStatus, Task[]> = {
      todo: [],
      doing: [],
      confirm: [],
      done: [],
    };
    for (const task of filteredTasks) {
      const st: TaskStatus = task.status || (task.done ? 'done' : 'todo');
      map[st].push(task);
    }
    for (const st of TASK_STATUS_ORDER) {
      if (st === 'done') {
        map[st].sort((a, b) => (b.doneAt || b.updatedAt) - (a.doneAt || a.updatedAt));
      } else {
        map[st].sort((a, b) => {
          const ao = a.order ?? a.createdAt;
          const bo = b.order ?? b.createdAt;
          if (bo !== ao) return bo - ao;
          return a.prio - b.prio || b.updatedAt - a.updatedAt;
        });
      }
    }
    return map;
  }, [filteredTasks]);

  const counts = useMemo(() => {
    const open = activeTasks.filter((k) => !k.done).length;
    const doing = activeTasks.filter((k) => !k.done && k.status === 'doing').length;
    const confirm = activeTasks.filter((k) => !k.done && k.status === 'confirm').length;
    return { open, doing, confirm };
  }, [activeTasks]);

  /** 提交看板统一新建浮层中的富文本任务并关闭浮层 */
  const handleCreateFromModal = (payload: TaskComposerSubmitPayload) => {
    const created = addTask({
      title: payload.title,
      note: payload.note,
      status: payload.status,
      prio: payload.prio,
      due: payload.due,
      projectId: payload.projectId,
      attachments: payload.attachments,
    });
    setAddingCol(null);
    openInspector({ kind: 'task', id: created.id });
  };

  const handleDragStart = (e: DragEvent, taskId: string) => {
    setDraggedId(taskId);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/anchor-task-id', taskId);
    e.dataTransfer.setData('text/plain', taskId);
  };

  const handleDragEnd = () => {
    setDraggedId(null);
    setHoverCol(null);
    setHoverTarget(null);
  };

  /** 拖拽落到列空白区：已完成列直接切换完成态；其他列统一追加至列尾，必要时触发整列重编号 */
  const handleDropOnColumn = (e: DragEvent, targetCol: TaskStatus) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('text/anchor-task-id') || draggedId;
    if (!id) {
      handleDragEnd();
      return;
    }
    const draggedTask = activeTasks.find((item) => item.id === id);
    if (!draggedTask) {
      handleDragEnd();
      return;
    }
    if (targetCol === 'done') {
      const currentStatus: TaskStatus = draggedTask.status || (draggedTask.done ? 'done' : 'todo');
      if (currentStatus !== 'done') {
        moveTaskStatus(id, 'done');
      }
      handleDragEnd();
      return;
    }
    const list = columns[targetCol].filter((item) => item.id !== id);
    if (list.length === 0) {
      moveTaskStatus(id, targetCol, Date.now());
    } else {
      const last = list[list.length - 1];
      const tailOrder = (last.order ?? last.createdAt) - 1000;
      moveTaskStatus(id, targetCol, tailOrder);
    }
    handleDragEnd();
  };

  /** 拖拽落到指定卡片上半/下半区：按中线位置精确插前或插后，相邻间隔过小时自动触发整列等距重编号 */
  const handleDropOnCard = (e: DragEvent, targetCol: TaskStatus, targetTask: Task) => {
    e.preventDefault();
    e.stopPropagation();
    const id = e.dataTransfer.getData('text/anchor-task-id') || draggedId;
    if (!id || id === targetTask.id) {
      handleDragEnd();
      return;
    }
    const draggedTask = activeTasks.find((item) => item.id === id);
    if (!draggedTask) {
      handleDragEnd();
      return;
    }
    if (targetCol === 'done') {
      const currentStatus: TaskStatus = draggedTask.status || (draggedTask.done ? 'done' : 'todo');
      if (currentStatus !== 'done') {
        moveTaskStatus(id, 'done');
      }
      handleDragEnd();
      return;
    }

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    let position: 'before' | 'after';
    if (hoverTarget && hoverTarget.cardId === targetTask.id) {
      position = hoverTarget.position;
    } else if (e.clientY < rect.top + rect.height / 2) {
      position = 'before';
    } else {
      position = 'after';
    }

    const list = columns[targetCol].filter((item) => item.id !== id);
    const targetIdx = list.findIndex((item) => item.id === targetTask.id);
    if (targetIdx < 0) {
      handleDragEnd();
      return;
    }
    const insertIdx = position === 'before' ? targetIdx : targetIdx + 1;

    if (insertIdx === 0) {
      const firstOrder = list[0].order ?? list[0].createdAt;
      moveTaskStatus(id, targetCol, firstOrder + 1000);
      handleDragEnd();
      return;
    }
    if (insertIdx >= list.length) {
      const lastOrder = list[list.length - 1].order ?? list[list.length - 1].createdAt;
      moveTaskStatus(id, targetCol, lastOrder - 1000);
      handleDragEnd();
      return;
    }

    const above = list[insertIdx - 1].order ?? list[insertIdx - 1].createdAt;
    const below = list[insertIdx].order ?? list[insertIdx].createdAt;
    const gap = Math.abs(above - below);
    const mid = (above + below) / 2;
    const precisionDegraded = gap < MIN_ORDER_GAP || mid === above || mid === below;

    if (precisionDegraded) {
      const nextOrderedIds = list.map((item) => item.id);
      nextOrderedIds.splice(insertIdx, 0, id);
      reorderKanbanColumn(targetCol, nextOrderedIds, id);
    } else {
      moveTaskStatus(id, targetCol, mid);
    }
    handleDragEnd();
  };

  const nowTs = Date.now();

  return (
    <div className="relative flex h-full min-w-0 overflow-hidden">
      <div
        className="flex-1 min-w-0 h-full flex flex-col overflow-hidden"
        onClick={(e) => {
          if (!selectedTask) return;
          const target = e.target as HTMLElement | null;
          if (
            target?.closest(
              '[data-kanban-card], button, input, select, textarea, a, [role="button"]',
            )
          ) {
            return;
          }
          openInspector(null);
        }}
      >
        <PageHeader
          title={t.kanbanTitle}
          metrics={[
            { value: counts.open, label: lang === 'zh' ? '待办' : 'open' },
            ...(counts.doing > 0
              ? [{ value: counts.doing, label: lang === 'zh' ? '进行中' : 'doing' }]
              : []),
            ...(counts.confirm > 0
              ? [{ value: counts.confirm, label: lang === 'zh' ? '待确认' : 'confirm' }]
              : []),
          ]}
          actions={
            <button
              type="button"
              onClick={() => setAddingCol('todo')}
              className="ap-btn ap-btn-primary h-[36px] px-4 rounded-full"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.create}
            </button>
          }
          subbar={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-[200px]">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-3)' }}
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t.kanbanSearchPh}
                  className="ap-input w-full pl-8 py-1.5 text-[12.5px] rounded-full"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2"
                    style={{ color: 'var(--text-3)' }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <GlassSelect
                value={taskProjectFilter}
                onChange={setTaskProjectFilter}
                ariaLabel={t.projectLabel}
                variant="pill"
                size="sm"
                active={Boolean(taskProjectFilter)}
                menuMinWidth={168}
                className="min-w-[128px] max-w-[180px]"
                options={[
                  { value: '', label: `${t.all} · ${t.projectLabel}` },
                  { value: '__none', label: t.taskGroupUncategorized },
                  ...activeProjects.map((p) => ({
                    value: p.id,
                    label: p.name,
                    dotColor: getProjectColorMeta(p).dot,
                    dotShape: 'square' as const,
                  })),
                ]}
              />

              <GlassSelect
                value={String(prioFilter)}
                onChange={(nextVal) => setPrioFilter(Number(nextVal) as Priority | 0)}
                ariaLabel={t.prioLabel}
                variant="pill"
                size="sm"
                active={prioFilter !== 0}
                menuMinWidth={148}
                options={[
                  { value: '0', label: `${t.all} · ${t.prioLabel}` },
                  { value: '1', label: t.prio1Short, dotColor: PRIO_COLORS[1].color, dotShape: 'circle' },
                  { value: '2', label: t.prio2Short, dotColor: PRIO_COLORS[2].color, dotShape: 'circle' },
                  { value: '3', label: t.prio3Short, dotColor: PRIO_COLORS[3].color, dotShape: 'circle' },
                  { value: '4', label: t.prio4Short, dotColor: PRIO_COLORS[4].color, dotShape: 'circle' },
                ]}
              />

              <GlassSelect
                value={schedFilter}
                onChange={(nextVal) => setSchedFilter(nextVal as ScheduleFilter)}
                ariaLabel={t.kanbanFilterAll}
                variant="pill"
                size="sm"
                active={schedFilter !== 'all'}
                menuMinWidth={148}
                options={[
                  { value: 'all', label: t.kanbanFilterAll },
                  { value: 'scheduled', label: t.kanbanFilterScheduled },
                  { value: 'unscheduled', label: t.kanbanFilterUnscheduled },
                  { value: 'overdue', label: t.kanbanFilterOverdue },
                ]}
              />

              {(taskProjectFilter || prioFilter !== 0 || schedFilter !== 'all' || query) && (
                <button
                  type="button"
                  onClick={() => {
                    setTaskProjectFilter('');
                    setPrioFilter(0);
                    setSchedFilter('all');
                    setQuery('');
                  }}
                  className="text-[12px] font-medium px-2.5 py-1 rounded-full hover:bg-[var(--hover)]"
                  style={{ color: 'var(--accent)' }}
                >
                  {lang === 'zh' ? '重置筛选' : 'Reset'}
                </button>
              )}
            </div>
          }
        />

        {/* 4-Column Board Canvas */}
        <div className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden px-7 py-4">
          <div className="h-full grid grid-cols-4 gap-3.5 min-w-[920px]">
            {TASK_STATUS_ORDER.map((colStatus) => {
              const style = STATUS_COLORS[colStatus];
              const allColItems = columns[colStatus];
              const isDoneCol = colStatus === 'done';
              const recentDone = isDoneCol
                ? allColItems.filter(
                    (k) => nowTs - (k.doneAt || k.updatedAt) <= FOURTEEN_DAYS_MS,
                  )
                : allColItems;
              const olderCount = isDoneCol ? allColItems.length - recentDone.length : 0;
              const visibleItems =
                isDoneCol && !showOlderDone ? recentDone : allColItems;

              const isDroppingHere = hoverCol === colStatus;

              return (
                <div
                  key={colStatus}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (hoverCol !== colStatus) setHoverCol(colStatus);
                    if (hoverTarget && hoverTarget.col === colStatus) {
                      setHoverTarget(null);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      if (hoverCol === colStatus) setHoverCol(null);
                      if (hoverTarget && hoverTarget.col === colStatus) setHoverTarget(null);
                    }
                  }}
                  onDrop={(e) => handleDropOnColumn(e, colStatus)}
                  className="self-start max-h-full flex flex-col rounded-[14px] overflow-hidden ap-ease"
                  style={{
                    background: isDroppingHere
                      ? 'color-mix(in srgb, var(--accent) 8%, transparent)'
                      : 'transparent',
                    border: isDroppingHere
                      ? '1.5px dashed var(--accent)'
                      : '1px solid transparent',
                  }}
                >
                  {/* 列头：状态色方点 + 名称 + DIN 计数 + 快捷新建（无渐变底与发光点） */}
                  <div
                    className="px-2 py-2.5 shrink-0 flex items-center justify-between gap-2"
                    style={{
                      borderBottom: '0.5px solid var(--line)',
                    }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-[8px] h-[8px] rounded-[2px] shrink-0"
                        style={{ background: style.dot }}
                      />
                      <span className="text-[13.5px] font-semibold truncate" style={{ color: 'var(--text-1)' }}>
                        {taskStatusLabel(colStatus, lang)}
                      </span>
                      <span
                        className="ap-din text-[12.5px] font-semibold"
                        style={{ color: 'var(--text-3)' }}
                      >
                        {allColItems.length}
                      </span>
                    </div>
                    <button
                      type="button"
                      title={t.add}
                      onClick={() => setAddingCol(colStatus)}
                      className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center ap-ease hover:bg-[var(--hover)]"
                      style={{ color: 'var(--text-3)' }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Column Cards Scroll Area */}
                  <div className="flex-1 overflow-y-auto px-0.5 py-2.5 space-y-2">
                    {visibleItems.length === 0 ? (
                      <div
                        className="py-7 px-3 text-center text-[12px] rounded-[11px]"
                        style={{
                          color: 'var(--text-3)',
                          border: '1px dashed var(--line)',
                        }}
                      >
                        {t.kanbanEmptyCol}
                      </div>
                    ) : (
                      visibleItems.map((task) => {
                        const selected = selectedTask?.id === task.id;
                        const overdue = !task.done && !!task.due && task.due < today;
                        const proj = task.projectId ? projectMap.get(task.projectId) : null;
                        const checklist = countChecklist(task.note);
                        const next = nextStatus(colStatus);
                        const isBeingDragged = draggedId === task.id;
                        const activeHoverPos =
                          !isDoneCol &&
                          hoverTarget &&
                          hoverTarget.col === colStatus &&
                          hoverTarget.cardId === task.id &&
                          draggedId &&
                          draggedId !== task.id
                            ? hoverTarget.position
                            : null;
                        let cardBorderColor: string | undefined;
                        if (selected || activeHoverPos) {
                          cardBorderColor = 'var(--accent)';
                        }
                        let cardBoxShadow: string | undefined;
                        if (activeHoverPos === 'before') {
                          cardBoxShadow = '0 -2px 0 0 var(--accent)';
                        } else if (activeHoverPos === 'after') {
                          cardBoxShadow = '0 2px 0 0 var(--accent)';
                        } else if (isBeingDragged) {
                          cardBoxShadow = 'var(--shadow-float)';
                        }
                        const titleColor = task.done ? 'var(--text-3)' : 'var(--text-1)';

                        return (
                          <div
                            key={task.id}
                            data-kanban-card="true"
                            draggable
                            onDragStart={(e) => handleDragStart(e, task.id)}
                            onDragEnd={handleDragEnd}
                            onDragOver={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              if (hoverCol !== colStatus) setHoverCol(colStatus);
                              if (isDoneCol) {
                                if (hoverTarget) setHoverTarget(null);
                                return;
                              }
                              const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                              const pos: 'before' | 'after' =
                                e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
                              if (
                                !hoverTarget ||
                                hoverTarget.col !== colStatus ||
                                hoverTarget.cardId !== task.id ||
                                hoverTarget.position !== pos
                              ) {
                                setHoverTarget({ col: colStatus, cardId: task.id, position: pos });
                              }
                            }}
                            onDrop={(e) => handleDropOnCard(e, colStatus, task)}
                            onClick={() => openInspector({ kind: 'task', id: task.id })}
                            className={`group ap-subcard ap-card-interactive p-3 space-y-2 cursor-grab active:cursor-grabbing select-none ${
                              isBeingDragged ? 'opacity-50 rotate-[1.5deg] scale-[1.01]' : ''
                            }`}
                            style={{
                              borderColor: cardBorderColor,
                              boxShadow: cardBoxShadow,
                              transition:
                                'border-color 160ms var(--ease), background-color 160ms var(--ease), transform 280ms var(--spring)',
                            }}
                          >
                            <div className="flex items-start gap-2">
                              <div className="pt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                                <CircularCheck
                                  checked={task.done}
                                  prio={task.prio}
                                  size={17}
                                  onChange={() => toggleTask(task.id)}
                                />
                              </div>
                              <div
                                className="flex-1 min-w-0 text-[13.5px] font-medium leading-snug break-words"
                                style={{
                                  color: titleColor,
                                  textDecoration: task.done ? 'line-through' : 'none',
                                }}
                              >
                                {getTaskDisplayTitle(task, lang)}
                              </div>
                              {next && (
                                <button
                                  type="button"
                                  title={`${taskStatusLabel(next, lang)}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    moveTaskStatus(task.id, next);
                                  }}
                                  className="w-6 h-6 rounded-[6px] opacity-0 group-hover:opacity-100 inline-flex items-center justify-center ap-ease hover:bg-[var(--accent-soft)] shrink-0"
                                  style={{ color: 'var(--accent)' }}
                                >
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>

                            {/* Metadata badges */}
                            <div className="flex flex-wrap items-center gap-1.5 pl-6">
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                title={`P${task.prio}`}
                                style={{ background: PRIO_COLORS[task.prio].color }}
                              />

                              {(task.due || task.startDate) && (
                                <span
                                  className="ap-din inline-flex items-center gap-1 text-[11.5px] font-semibold px-1.5 py-[1px] rounded-[4px]"
                                  style={{
                                    background: overdue
                                      ? 'var(--status-red-soft)'
                                      : 'var(--bg-subtle)',
                                    color: overdue ? 'var(--status-red)' : 'var(--text-2)',
                                  }}
                                >
                                  <Calendar className="w-2.5 h-2.5" />
                                  {task.startDate && task.due && task.startDate !== task.due
                                    ? `${task.startDate.slice(5).replace('-', '/')}→${task.due.slice(5).replace('-', '/')}`
                                    : humanDate(task.due || task.startDate || '', lang, today)}
                                  {task.startTime
                                    ? ` ${formatTimeRange(task.startTime, task.endTime)}`
                                    : ''}
                                </span>
                              )}

                              {proj && (() => {
                                const pc = getProjectColorMeta(proj);
                                return (
                                  <span
                                    className="inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-[1px] rounded-[6px] truncate max-w-[116px]"
                                    style={{
                                      background: pc.soft,
                                      color: pc.dot,
                                    }}
                                  >
                                    <span
                                      className="w-1.5 h-1.5 rounded-full shrink-0"
                                      style={{ background: pc.dot }}
                                    />
                                    <span className="truncate">{proj.name}</span>
                                  </span>
                                );
                              })()}

                              {checklist && (
                                <span
                                  className="ap-din inline-flex items-center gap-1 text-[11.5px] font-semibold px-1.5 py-[1px] rounded-[4px]"
                                  style={{
                                    background:
                                      checklist.done === checklist.total
                                        ? 'var(--status-green-soft)'
                                        : 'var(--bg-subtle)',
                                    color:
                                      checklist.done === checklist.total
                                        ? 'var(--status-green)'
                                        : 'var(--text-3)',
                                  }}
                                >
                                  <CheckSquare className="w-2.5 h-2.5" />
                                  {checklist.done}/{checklist.total}
                                </span>
                              )}

                              {task.attachments.length > 0 && (
                                <span
                                  className="inline-flex items-center gap-0.5 text-[11px] px-1.5 py-[1px] rounded-[6px]"
                                  style={{
                                    background: 'var(--bg-subtle)',
                                    color: 'var(--text-3)',
                                  }}
                                >
                                  <Paperclip className="w-2.5 h-2.5" />
                                  {task.attachments.length}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}

                    {isDoneCol && olderCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowOlderDone((v) => !v)}
                        className="w-full py-1.5 text-[11.5px] font-medium rounded-[8px] ap-ease hover:bg-[var(--bg-subtle-hover)]"
                        style={{ color: 'var(--text-3)' }}
                      >
                        {showOlderDone
                          ? t.kanbanHideOlderDone
                          : t.kanbanShowOlderDone(olderCount)}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <TaskInspector task={selectedTask} overlay />

      {/* 看板统一风格 G3 玻璃新建任务浮层（与待办快建同源，避免窄列内挤压） */}
      {addingCol &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            style={{ background: 'var(--backdrop-mask)' }}
            onClick={() => setAddingCol(null)}
          >
            <div
              role="dialog"
              aria-modal="true"
              className="w-full max-w-[540px] rounded-[18px] p-5 space-y-3.5 ap-lg ap-lg-thick"
              style={{ boxShadow: 'var(--shadow-modal)' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className="w-[8px] h-[8px] rounded-[2px]"
                    style={{ background: STATUS_COLORS[addingCol].dot }}
                  />
                  <h3 className="text-[15.5px] font-semibold" style={{ color: 'var(--text-1)' }}>
                    {lang === 'zh'
                      ? `新建任务 · ${taskStatusLabel(addingCol, lang)}`
                      : `New Task · ${taskStatusLabel(addingCol, lang)}`}
                  </h3>
                </div>
                <button
                  type="button"
                  aria-label={t.close}
                  onClick={() => setAddingCol(null)}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--text-3)' }}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <TaskComposerBody
                key={addingCol}
                lang={lang}
                activeProjects={activeProjects}
                initialStatus={addingCol}
                showStatusSelect
                defaultDue={addingCol === 'doing' ? today : ''}
                defaultPrio={prioFilter || 2}
                defaultProjectId={taskProjectFilter === '__none' ? '' : taskProjectFilter}
                onSubmit={handleCreateFromModal}
                onCancel={() => setAddingCol(null)}
                pushToast={pushToast}
              />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
