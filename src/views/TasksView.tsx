import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FastForward,
  GitBranch,
  Inbox,
  Plus,
  Trash2,
} from 'lucide-react';
import { isActive, type Attachment, type Lang, type Priority, type Project, type Task } from '@/domain/types';
import { buildTaskFieldsFromContent, getTaskDisplayTitle } from '@/domain/taskContent';
import { getProjectColorMeta } from '@/domain/projectColor';
import {
  formatClock,
  formatDate,
  humanDate,
  monthEnd,
  shiftDate,
  weekEnd,
} from '@/domain/date';
import { getDict, taskStatusLabel } from '@/i18n';
import { formatTimeRange } from '@/domain/schedule';
import { registerNativeDropZone } from '@/services/storage';
import { useWorkbenchStore, type TaskSegKey } from '@/store/workbenchStore';
import { isImeComposing } from '@/hooks/useDialogA11y';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import { CircularCheck, PRIO_COLORS } from '@/components/CircularCheck';
import { SegmentedControl } from '@/components/SegmentedControl';
import { EmptyState } from '@/components/EmptyState';
import { ConfirmDialog } from '@/components/Dialogs';
import { STATUS_COLORS, TaskDetailContent } from '@/components/TaskInspector';
import {
  AttachmentBadges,
  AttachmentPanel,
  ingestBrowserFilesToAttachments,
  ingestLocalPathsToAttachments,
  interceptSmartPaste,
} from '@/components/AttachmentPanel';
import { RichTextEditor, type RichTextEditorHandle } from '@/components/RichTextEditor';

type TaskSeg = TaskSegKey;

/** 判断单条任务是否命中指定任务分段（与列表过滤口径保持一致） */
function doesTaskMatchSeg(
  task: Task,
  seg: TaskSeg,
  today: string,
  wEnd: string,
  mEnd: string,
): boolean {
  if (seg === 'all') return true;
  if (seg === 'done') return task.done;
  if (seg === 'today') {
    if (!task.done && (!task.due || task.due <= today)) return true;
    return !!(task.done && task.doneAt && formatDate(new Date(task.doneAt)) === today);
  }
  if (seg === 'overdue') return !task.done && !!task.due && task.due < today;
  if (seg === 'week') return !task.done && !!task.due && task.due > today && task.due <= wEnd;
  if (seg === 'month') return !task.done && !!task.due && task.due > wEnd && task.due <= mEnd;
  return true;
}

/** 为新创建的任务解析最匹配展示分段，用于当前分段无法展示该任务时的自动跳转 */
function resolveMatchingTaskSeg(task: Task, today: string, wEnd: string, mEnd: string): TaskSeg {
  if (task.done) return 'done';
  if (!task.due || task.due <= today) return 'today';
  if (task.due <= wEnd) return 'week';
  if (task.due <= mEnd) return 'month';
  return 'all';
}

/** 根据任务分段获取双语文案名称 */
function taskSegLabel(seg: TaskSeg, t: ReturnType<typeof getDict>): string {
  if (seg === 'today') return t.segToday;
  if (seg === 'overdue') return t.segOverdue;
  if (seg === 'week') return t.segWeek;
  if (seg === 'month') return t.segMonth;
  if (seg === 'done') return t.segDone;
  return t.segAll;
}

interface ProjectTaskGroup {
  key: string; // project.id or '__none'
  project: Project | null;
  tasks: Task[];
  totalCount: number;
  openCount: number;
}

interface TaskQuickAddCardProps {
  lang: Lang;
  defaultDue: string;
  projectFilter: string;
  activeProjects: Project[];
  onSubmitTask: (input: {
    title: string;
    note: string;
    prio: Priority;
    due: string;
    projectId: string;
    attachments: Attachment[];
  }) => void;
  pushToast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}

/**
 * 顶部待办快速录入卡片：独立托管草稿内容、优先级、截止日期与附件拖放，
 * 避免编辑器每次击键触发下方长任务列表整体重渲染。
 */
const TaskQuickAddCard = memo(function TaskQuickAddCard({
  lang,
  defaultDue,
  projectFilter,
  activeProjects,
  onSubmitTask,
  pushToast,
}: TaskQuickAddCardProps) {
  const t = getDict(lang);
  const [quickContent, setQuickContent] = useState('');
  const [quickAttachments, setQuickAttachments] = useState<Attachment[]>([]);
  const [quickDragOver, setQuickDragOver] = useState(false);
  const [quickPrio, setQuickPrio] = useState<Priority>(2);
  const [quickDue, setQuickDue] = useState(defaultDue);
  const [quickProjectId, setQuickProjectId] = useState('');

  const quickCardRef = useRef<HTMLDivElement | null>(null);
  const quickNoteRef = useRef<RichTextEditorHandle | null>(null);

  /** 向顶部快速录入草稿追加单条附件 */
  const addDraftAttachment = useCallback((att: Attachment) => {
    setQuickAttachments((prev) => [...prev, att]);
  }, []);

  useEffect(() => {
    setQuickDue(defaultDue);
  }, [defaultDue]);

  // 外部项目筛选切换时同步快速录入的目标项目
  useEffect(() => {
    if (projectFilter && projectFilter !== '__none') {
      setQuickProjectId(projectFilter);
    } else if (projectFilter === '__none') {
      setQuickProjectId('');
    }
  }, [projectFilter]);

  useEffect(() => {
    return registerNativeDropZone({
      getElement: () => quickCardRef.current,
      priority: 2,
      onHoverChange: (hover) => setQuickDragOver(hover),
      onDropPaths: (paths) => {
        void ingestLocalPathsToAttachments(
          paths,
          addDraftAttachment,
          pushToast,
          t.attAdded,
          t.attLargeWarn,
        );
      },
    });
  }, [addDraftAttachment, pushToast, t.attAdded, t.attLargeWarn]);

  const prioLabels: Record<Priority, { short: string }> = {
    1: { short: t.prio1Short },
    2: { short: t.prio2Short },
    3: { short: t.prio3Short },
    4: { short: t.prio4Short },
  };

  /** 提交顶部快速录入的待办 */
  const submitQuickTask = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      const { title, note } = buildTaskFieldsFromContent(quickContent, quickAttachments, true);
      if (!title && !note && quickAttachments.length === 0) return;
      onSubmitTask({
        title,
        note,
        prio: quickPrio,
        due: quickDue,
        projectId: quickProjectId,
        attachments: quickAttachments,
      });
      setQuickContent('');
      setQuickAttachments([]);
    },
    [onSubmitTask, quickAttachments, quickContent, quickDue, quickPrio, quickProjectId],
  );

  // 响应 Cmd/Ctrl+N 语义新建事件，直接聚焦顶部待办编辑器
  useEffect(() => {
    const onNewItem = () => {
      quickNoteRef.current?.focus();
    };
    window.addEventListener('anchor:new-item', onNewItem);
    return () => window.removeEventListener('anchor:new-item', onNewItem);
  }, []);

  /** 循环切换待办优先级 P1 -> P4 */
  const cyclePrio = useCallback(() => {
    setQuickPrio((p) => ((p % 4) + 1) as Priority);
  }, []);

  return (
    <div
      ref={quickCardRef}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault();
          setQuickDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setQuickDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          setQuickDragOver(false);
          void ingestBrowserFilesToAttachments(
            e.dataTransfer.files,
            addDraftAttachment,
            pushToast,
            t.attAdded,
            t.attLargeWarn,
          );
        }
      }}
      onPaste={(e) => {
        if (e.defaultPrevented) return;
        interceptSmartPaste(
          e,
          addDraftAttachment,
          pushToast,
          t.attAdded,
          t.attLargeWarn,
        );
      }}
      className="ap-card ap-ease overflow-hidden"
      style={{
        borderColor: quickDragOver ? 'var(--accent)' : 'var(--hairline)',
        boxShadow: quickDragOver
          ? '0 0 0 3px var(--accent-soft), var(--shadow-card)'
          : undefined,
      }}
    >
      <form onSubmit={submitQuickTask}>
        {/* Unified Single-Box Task Rich Editor (First line auto-derives display title) */}
        <div className="px-3.5 py-2.5 space-y-2.5">
          <RichTextEditor
            editorRef={quickNoteRef}
            variant="plain"
            showToolbar
            value={quickContent}
            onChange={setQuickContent}
            placeholder={t.quickTaskNotePh}
            minHeight={72}
            maxHeight={190}
            onSubmit={submitQuickTask}
            onAddAttachment={addDraftAttachment}
          />
          {quickAttachments.length > 0 && (
            <AttachmentPanel
              compact
              attachments={quickAttachments}
              onAdd={addDraftAttachment}
              onRemove={(attId) =>
                setQuickAttachments((prev) => prev.filter((a) => a.id !== attId))
              }
            />
          )}
        </div>

        {/* Clean Single-Row Controls Toolbar */}
        <div
          className="px-3 py-2 flex items-center justify-between gap-2"
          style={{
            background: 'color-mix(in srgb, var(--bg-subtle) 80%, transparent)',
            borderTop: '1px solid var(--hairline-soft)',
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
            <button
              type="button"
              onClick={cyclePrio}
              title={t.prioLabel}
              className="px-2 py-1 rounded-[8px] text-[11.5px] font-medium inline-flex items-center gap-1.5 shrink-0 ap-ease"
              style={{
                background: PRIO_COLORS[quickPrio].soft,
                color: PRIO_COLORS[quickPrio].color,
              }}
            >
              <span
                className="w-2 h-2 rounded-full"
                style={{ background: PRIO_COLORS[quickPrio].color }}
              />
              {prioLabels[quickPrio].short}
            </button>

            <select
              value={quickProjectId}
              onChange={(e) => setQuickProjectId(e.target.value)}
              aria-label={t.projectLabel}
              className="ap-input py-1 pl-2.5 pr-7 text-[12px] max-w-[140px]"
              style={{ backgroundColor: 'var(--bg-card)' }}
            >
              <option value="">{t.taskGroupUncategorized}</option>
              {activeProjects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>

            <input
              type="date"
              value={quickDue}
              onChange={(e) => setQuickDue(e.target.value)}
              aria-label={t.dueDateLabel}
              className="ap-input py-1 px-2 text-[12px] w-[124px]"
              style={{ background: 'var(--bg-card)' }}
            />
          </div>

          <button
            type="submit"
            disabled={!quickContent.trim() && quickAttachments.length === 0}
            className="ap-btn ap-btn-primary ap-btn-sm disabled:opacity-45 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            {t.add}
          </button>
        </div>
      </form>
    </div>
  );
});

interface TaskRowItemProps {
  task: Task;
  isLast: boolean;
  selected: boolean;
  today: string;
  lang: Lang;
  onSelect: (taskId: string) => void;
  onToggle: (taskId: string) => void;
  onPostpone: (taskId: string) => void;
  onRequestDelete: (taskId: string) => void;
}

/** 计算待办行标题的展示文字颜色 */
function resolveTaskTitleColor(done: boolean, overdue: boolean): string {
  if (done) return 'var(--text-3)';
  if (overdue) return 'var(--status-red)';
  return 'var(--text-1)';
}

/** 计算待办日期胶囊的背景色与前景色 */
function resolveTaskDateBadgeColors(done: boolean, overdue: boolean): { bg: string; color: string } {
  if (done) {
    return { bg: 'var(--bg-subtle)', color: 'var(--text-3)' };
  }
  if (overdue) {
    return { bg: 'var(--status-red-soft)', color: 'var(--status-red)' };
  }
  return { bg: 'var(--bg-subtle)', color: 'var(--text-2)' };
}

/** 格式化待办日期或完成时间文案 */
function formatTaskDateLabel(task: Task, lang: Lang, today: string): string {
  if (task.done && task.doneAt) {
    return formatClock(task.doneAt, lang, today);
  }
  if (task.startDate && task.due && task.startDate !== task.due) {
    return `${task.startDate.slice(5).replace('-', '/')} → ${task.due.slice(5).replace('-', '/')}`;
  }
  return humanDate(task.due, lang, today);
}

/** 单条待办列表项（记忆化并启用内容可见性裁剪，减少长列表重排与重绘） */
const TaskRowItem = memo(function TaskRowItem({
  task,
  isLast,
  selected,
  today,
  lang,
  onSelect,
  onToggle,
  onPostpone,
  onRequestDelete,
}: TaskRowItemProps) {
  const t = getDict(lang);
  const overdue = !task.done && !!task.due && task.due < today;
  const dateColors = resolveTaskDateBadgeColors(task.done, overdue);
  const dateLabel = formatTaskDateLabel(task, lang, today);
  const timeSuffix = !task.done && task.startTime ? ` · ${formatTimeRange(task.startTime, task.endTime)}` : '';

  return (
    <div
      onClick={() => onSelect(task.id)}
      className={`ap-list-item-cv group flex items-start gap-3 px-4 py-3 cursor-pointer ap-ease ${
        selected ? '' : 'hover:bg-[var(--bg-subtle)]'
      }`}
      style={{
        background: selected
          ? 'linear-gradient(90deg, color-mix(in srgb, var(--accent) 12%, transparent) 0%, color-mix(in srgb, var(--accent) 4%, transparent) 100%)'
          : undefined,
        boxShadow: selected ? 'inset 3px 0 0 var(--accent)' : 'none',
        borderBottom: isLast ? 'none' : '1px solid var(--hairline-soft)',
      }}
    >
      <div className="mt-0.5">
        <CircularCheck
          checked={task.done}
          prio={task.prio}
          onChange={() => onToggle(task.id)}
          ariaLabel={t.markDone}
        />
      </div>

      <div className="flex-1 min-w-0">
        <div
          className="text-[13.5px] font-medium leading-snug break-words"
          style={{
            color: resolveTaskTitleColor(task.done, overdue),
            textDecoration: task.done ? 'line-through' : 'none',
          }}
        >
          {getTaskDisplayTitle(task, lang)}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 mt-1">
          {!task.done && (task.status === 'doing' || task.status === 'confirm') && (
            <span
              className="ap-pill"
              style={{
                background: STATUS_COLORS[task.status].soft,
                color: STATUS_COLORS[task.status].color,
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ background: STATUS_COLORS[task.status].dot }}
              />
              {taskStatusLabel(task.status, lang)}
            </span>
          )}

          {(task.due || task.doneAt) && (
            <span
              className="ap-pill"
              style={{
                background: dateColors.bg,
                color: dateColors.color,
              }}
            >
              {dateLabel}
              {timeSuffix}
            </span>
          )}

          {task.rolls > 0 && !task.done && (
            <span
              className="ap-pill"
              style={{
                background: 'var(--status-orange-soft)',
                color: 'var(--status-orange)',
              }}
            >
              {t.rollsBadge(task.rolls)}
            </span>
          )}

          {task.carriedDate === today && !task.done && (
            <span
              className="ap-pill"
              style={{
                background: 'var(--bg-subtle)',
                color: 'var(--text-3)',
              }}
            >
              {t.carriedBadge}
            </span>
          )}

          <AttachmentBadges attachments={task.attachments} />
        </div>
      </div>

      <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 ap-ease shrink-0">
        {!task.done && (
          <button
            type="button"
            title={t.postponeTomorrow}
            onClick={(e) => {
              e.stopPropagation();
              onPostpone(task.id);
            }}
            className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
            style={{ color: 'var(--text-3)' }}
          >
            <FastForward className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          title={t.delete}
          onClick={(e) => {
            e.stopPropagation();
            onRequestDelete(task.id);
          }}
          className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--status-red-soft)]"
          style={{ color: 'var(--text-3)' }}
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
});

/** 根据当前分段获取待办空状态文案 */
function resolveEmptyTasksTitle(seg: TaskSeg, t: ReturnType<typeof getDict>): string {
  if (seg === 'today') return t.emptyTasksToday;
  if (seg === 'overdue') return t.emptyTasksOverdue;
  return t.emptyTasksDefault;
}

/** 构造删除待办的确认弹窗说明文案 */
function formatDeleteTaskConfirmBody(target: Task | null, lang: Lang): string {
  if (!target) return '';
  const title = getTaskDisplayTitle(target, lang);
  if (lang === 'zh') {
    return `确定删除任务「${title}」？`;
  }
  return `Delete task "${title}"?`;
}

/** 待办主视图：左侧分组待办列表（支持渐进加载）与右侧常驻详情编辑器 */
export function TasksView() {
  const {
    today,
    lang,
    storageMode,
    tasks,
    projects,
    hasAnyActiveNote,
    gitStatus,
    inspector,
    tasksViewState,
    patchViewState,
    setView,
    openInspector,
    taskProjectFilter,
    setTaskProjectFilter,
    addTask,
    toggleTask,
    postponeTask,
    postponeAllOverdue,
    deleteTask,
    addAttachment,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      today: s.today,
      lang: s.config.lang,
      storageMode: s.config.storageMode,
      tasks: s.data.tasks,
      projects: s.data.projects,
      hasAnyActiveNote: s.data.notes.some(isActive),
      gitStatus: s.gitStatus,
      inspector: s.inspector,
      tasksViewState: s.viewState.tasks,
      patchViewState: s.patchViewState,
      setView: s.setView,
      openInspector: s.openInspector,
      taskProjectFilter: s.taskProjectFilter,
      setTaskProjectFilter: s.setTaskProjectFilter,
      addTask: s.addTask,
      toggleTask: s.toggleTask,
      postponeTask: s.postponeTask,
      postponeAllOverdue: s.postponeAllOverdue,
      deleteTask: s.deleteTask,
      addAttachment: s.addAttachment,
      pushToast: s.pushToast,
    })),
  );

  const t = getDict(lang);
  const wEnd = weekEnd(today, 0);
  const mEnd = monthEnd(today);

  const seg = tasksViewState.seg;
  const collapsedGroups = tasksViewState.collapsedGroups;
  const setSeg = useCallback(
    (nextSeg: TaskSeg) => patchViewState('tasks', { seg: nextSeg }),
    [patchViewState],
  );

  // Inline per-project quick add & collapse state
  const [groupAddKey, setGroupAddKey] = useState<string | null>(null);
  const [groupAddTitle, setGroupAddTitle] = useState('');
  /** 标记是否由用户在视图内主动切换了筛选条件，用以区分外部跳转携带 inspector 的场景 */
  const filterChangedByUserRef = useRef(false);
  /** 记录已对齐过外部定位的 inspector 任务编号，避免用户手动切换分段时又被拉回 */
  const lastAlignedInspectorIdRef = useRef<string | null>(null);
  /** 记录本会话在当前视图新建的任务编号，保证新建任务不受渐进截断隐藏 */
  const [recentlyCreatedIds, setRecentlyCreatedIds] = useState<Set<string>>(() => new Set());
  /** 标记由自动切换分段触发的下一次重置跳过清空 recentlyCreatedIds */
  const skipNextRecentClearRef = useRef(false);

  const [confirmRollAll, setConfirmRollAll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const activeTasks = useMemo(() => tasks.filter(isActive), [tasks]);
  const activeProjects = useMemo(() => projects.filter(isActive), [projects]);

  const workspaceCompletelyEmpty = useMemo(
    () => activeTasks.length === 0 && activeProjects.length === 0 && !hasAnyActiveNote,
    [activeTasks.length, activeProjects.length, hasAnyActiveNote],
  );

  const counts = useMemo(() => {
    let overdue = 0;
    let todayOpen = 0;
    let week = 0;
    let month = 0;
    let allOpen = 0;
    let done = 0;
    for (const k of activeTasks) {
      if (k.done) {
        done += 1;
        continue;
      }
      allOpen += 1;
      if (!k.due || k.due <= today) {
        todayOpen += 1;
        if (k.due && k.due < today) {
          overdue += 1;
        }
      } else if (k.due <= wEnd) {
        week += 1;
      } else if (k.due <= mEnd) {
        month += 1;
      }
    }
    return { overdue, todayOpen, week, month, allOpen, done };
  }, [activeTasks, today, wEnd, mEnd]);

  const filteredTasks = useMemo(() => {
    let list: Task[];
    if (seg === 'today') {
      list = activeTasks.filter(
        (k) =>
          (!k.done && (!k.due || k.due <= today)) ||
          (k.done && k.doneAt && formatDate(new Date(k.doneAt)) === today),
      );
    } else if (seg === 'overdue') {
      list = activeTasks.filter((k) => !k.done && !!k.due && k.due < today);
    } else if (seg === 'week') {
      list = activeTasks.filter((k) => !k.done && !!k.due && k.due > today && k.due <= wEnd);
    } else if (seg === 'month') {
      list = activeTasks.filter((k) => !k.done && !!k.due && k.due > wEnd && k.due <= mEnd);
    } else if (seg === 'done') {
      list = activeTasks.filter((k) => k.done);
    } else {
      list = activeTasks;
    }

    if (taskProjectFilter === '__none') {
      list = list.filter((k) => !k.projectId);
    } else if (taskProjectFilter) {
      list = list.filter((k) => k.projectId === taskProjectFilter);
    }

    return [...list].sort((a, b) => {
      if (seg === 'done') return (b.doneAt || 0) - (a.doneAt || 0);
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (a.prio !== b.prio) return a.prio - b.prio;
      return (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99');
    });
  }, [activeTasks, seg, taskProjectFilter, today, wEnd, mEnd]);

  // 切换筛选条件时清空历史新建免截断标记，避免长期使用无限堆积（自动因新建任务切分段时保留本次标记）
  useEffect(() => {
    if (skipNextRecentClearRef.current) {
      skipNextRecentClearRef.current = false;
      return;
    }
    setRecentlyCreatedIds((prev) => (prev.size > 0 ? new Set() : prev));
  }, [seg, taskProjectFilter]);

  // 先对全量筛选任务按项目归组，确保任意非空项目分组头与全量统计始终准确存在
  const allProjectGroups = useMemo<ProjectTaskGroup[]>(() => {
    const byProj = new Map<string, Task[]>();
    const activeProjectIds = new Set(activeProjects.map((p) => p.id));
    for (const task of filteredTasks) {
      const key = task.projectId && activeProjectIds.has(task.projectId) ? task.projectId : '__none';
      const arr = byProj.get(key);
      if (arr) arr.push(task);
      else byProj.set(key, [task]);
    }

    const groups: ProjectTaskGroup[] = [];
    for (const proj of activeProjects) {
      const list = byProj.get(proj.id);
      if (list && list.length > 0) {
        let openCount = 0;
        for (const item of list) {
          if (!item.done) openCount += 1;
        }
        groups.push({
          key: proj.id,
          project: proj,
          tasks: list,
          totalCount: list.length,
          openCount,
        });
        byProj.delete(proj.id);
      }
    }

    const uncategorized = byProj.get('__none');
    if (uncategorized && uncategorized.length > 0) {
      let openCount = 0;
      for (const item of uncategorized) {
        if (!item.done) openCount += 1;
      }
      groups.push({
        key: '__none',
        project: null,
        tasks: uncategorized,
        totalCount: uncategorized.length,
        openCount,
      });
    }
    return groups;
  }, [filteredTasks, activeProjects]);

  // 预先计算各组保底（每组前 3 条 + 新建任务）的必显集合与总数，供渐进加载触底步进基准使用
  const { reservedPerGroup, reservedTotalCount } = useMemo(() => {
    const MIN_PER_GROUP = 3;
    const perGroup: Set<string>[] = [];
    let total = 0;
    for (const group of allProjectGroups) {
      const picked = new Set<string>();
      for (let i = 0; i < group.tasks.length && i < MIN_PER_GROUP; i++) {
        picked.add(group.tasks[i].id);
      }
      if (recentlyCreatedIds.size > 0) {
        for (const task of group.tasks) {
          if (recentlyCreatedIds.has(task.id)) {
            picked.add(task.id);
          }
        }
      }
      perGroup.push(picked);
      total += picked.size;
    }
    return { reservedPerGroup: perGroup, reservedTotalCount: total };
  }, [allProjectGroups, recentlyCreatedIds]);

  // 渐进渲染配额控制（首屏 60 条预算，触底基于实际保底条数再净增 60 条，避免 41+ 项目时滚动停滞）
  const {
    expandedAll: expandedAllTasks,
    totalCount: totalFilteredCount,
    visibleCount: progressiveQuota,
    showAll: showAllTasks,
    sentinelRef: tasksSentinelRef,
  } = useProgressiveList(filteredTasks, {
    initialSize: 60,
    step: 60,
    resetKey: `${seg}:${taskProjectFilter}`,
    minAdvanceBase: reservedTotalCount,
  });

  // 按项目分组保底叠加全局渐进配额切片，避免低优先级分组消失或新建不可见
  const { projectGroups, visibleTasksCount } = useMemo(() => {
    if (expandedAllTasks || filteredTasks.length <= progressiveQuota) {
      return {
        projectGroups: allProjectGroups,
        visibleTasksCount: filteredTasks.length,
      };
    }

    let remaining = Math.max(0, progressiveQuota - reservedTotalCount);
    const slicedGroups: ProjectTaskGroup[] = [];
    let totalShown = 0;

    for (let gi = 0; gi < allProjectGroups.length; gi++) {
      const group = allProjectGroups[gi];
      const picked = new Set(reservedPerGroup[gi]);
      if (remaining > 0 && picked.size < group.tasks.length) {
        for (const task of group.tasks) {
          if (remaining <= 0) break;
          if (!picked.has(task.id)) {
            picked.add(task.id);
            remaining -= 1;
          }
        }
      }
      const visibleList = group.tasks.filter((task) => picked.has(task.id));
      totalShown += visibleList.length;
      slicedGroups.push({
        ...group,
        tasks: visibleList,
      });
    }

    return {
      projectGroups: slicedGroups,
      visibleTasksCount: totalShown,
    };
  }, [
    allProjectGroups,
    expandedAllTasks,
    filteredTasks.length,
    progressiveQuota,
    reservedPerGroup,
    reservedTotalCount,
  ]);

  const hasMoreTasks = !expandedAllTasks && visibleTasksCount < totalFilteredCount;

  // 外部带入 inspector 定位任务时自动调整分段与项目筛选确保目标可见；用户主动切筛选时若当前选中不在新列表中则清空选中
  useEffect(() => {
    if (filterChangedByUserRef.current) {
      filterChangedByUserRef.current = false;
      if (inspector?.kind === 'task' && !filteredTasks.some((k) => k.id === inspector.id)) {
        openInspector(null);
      }
      return;
    }
    if (inspector?.kind !== 'task') {
      lastAlignedInspectorIdRef.current = null;
      return;
    }
    if (lastAlignedInspectorIdRef.current === inspector.id) return;
    const target = activeTasks.find((k) => k.id === inspector.id);
    if (!target) return;
    lastAlignedInspectorIdRef.current = inspector.id;
    if (!doesTaskMatchSeg(target, seg, today, wEnd, mEnd)) {
      setSeg(resolveMatchingTaskSeg(target, today, wEnd, mEnd));
    }
    if (taskProjectFilter === '__none' && target.projectId) {
      setTaskProjectFilter('');
    } else if (taskProjectFilter && taskProjectFilter !== '__none' && target.projectId !== taskProjectFilter) {
      setTaskProjectFilter('');
    }
  }, [
    inspector,
    activeTasks,
    filteredTasks,
    seg,
    taskProjectFilter,
    today,
    wEnd,
    mEnd,
    openInspector,
    setSeg,
    setTaskProjectFilter,
  ]);

  // Keep a valid task selected in the permanent right detail pane whenever the list has items
  const selectedTask = useMemo(() => {
    if (inspector?.kind === 'task') {
      const exact = filteredTasks.find((k) => k.id === inspector.id);
      if (exact) return exact;
      const fallbackActive = activeTasks.find((k) => k.id === inspector.id);
      if (fallbackActive) return fallbackActive;
    }
    return filteredTasks[0] || null;
  }, [inspector, activeTasks, filteredTasks]);

  /** 根据当前任务分段推导快速录入默认截止日期，周日与月末自动钳位避免跨周或跨月 */
  const defaultDueForSeg = useCallback(
    (targetSeg: TaskSeg): string => {
      if (targetSeg === 'week') {
        const nextDay = shiftDate(today, 1);
        return nextDay <= wEnd ? nextDay : today;
      }
      if (targetSeg === 'month') {
        const nextAfterWeek = shiftDate(wEnd, 1);
        if (nextAfterWeek <= mEnd) return nextAfterWeek;
        const nextDay = shiftDate(today, 1);
        if (nextDay <= mEnd) return nextDay;
        return today;
      }
      return today;
    },
    [today, wEnd, mEnd],
  );

  const quickDefaultDue = useMemo(() => defaultDueForSeg(seg), [defaultDueForSeg, seg]);

  /** 若新创建的任务落在当前分段之外，则自动切换到匹配分段并弹出轻量提示 */
  const ensureCreatedTaskVisibleInSeg = useCallback(
    (created: Task) => {
      if (doesTaskMatchSeg(created, seg, today, wEnd, mEnd)) return;
      const targetSeg = resolveMatchingTaskSeg(created, today, wEnd, mEnd);
      skipNextRecentClearRef.current = true;
      setSeg(targetSeg);
      const label = taskSegLabel(targetSeg, t);
      pushToast(
        lang === 'zh' ? `已创建并切换至「${label}」分段` : `Created and switched to "${label}"`,
        'info',
      );
    },
    [seg, today, wEnd, mEnd, t, lang, pushToast],
  );

  /** 提交顶部快速录入待办并立即免截断置入列表且打开右侧详情 */
  const handleQuickAddSubmit = useCallback(
    (input: {
      title: string;
      note: string;
      prio: Priority;
      due: string;
      projectId: string;
      attachments: Attachment[];
    }) => {
      const created = addTask(input);
      setRecentlyCreatedIds((prev) => {
        const next = new Set(prev);
        next.add(created.id);
        return next;
      });
      ensureCreatedTaskVisibleInSeg(created);
      openInspector({ kind: 'task', id: created.id });
    },
    [addTask, ensureCreatedTaskVisibleInSeg, openInspector],
  );

  /** 在指定项目分组内快速新建待办并确保新条目立即可见 */
  const submitGroupQuickTask = (groupKey: string) => {
    const trimmed = groupAddTitle.trim();
    if (!trimmed) return;
    const created = addTask({
      title: trimmed,
      prio: 2,
      due: defaultDueForSeg(seg),
      projectId: groupKey === '__none' ? '' : groupKey,
    });
    setRecentlyCreatedIds((prev) => {
      const next = new Set(prev);
      next.add(created.id);
      return next;
    });
    ensureCreatedTaskVisibleInSeg(created);
    setGroupAddTitle('');
    setGroupAddKey(null);
    openInspector({ kind: 'task', id: created.id });
  };

  /** 切换单个项目分组的折叠展开状态 */
  const toggleGroupCollapsed = (key: string) => {
    patchViewState('tasks', {
      collapsedGroups: {
        ...collapsedGroups,
        [key]: !collapsedGroups[key],
      },
    });
  };

  /** 选中单条待办并在右侧详情抽屉展示 */
  const handleSelectTask = useCallback(
    (taskId: string) => {
      openInspector({ kind: 'task', id: taskId });
    },
    [openInspector],
  );

  /** 请求删除单条待办并弹出二次确认弹窗 */
  const handleRequestDelete = useCallback((taskId: string) => {
    setConfirmDeleteId(taskId);
  }, []);

  const deleteTarget = confirmDeleteId
    ? activeTasks.find((k) => k.id === confirmDeleteId) || null
    : null;

  let selectedStatus: Task['status'] = 'todo';
  if (selectedTask) {
    selectedStatus = selectedTask.status || (selectedTask.done ? 'done' : 'todo');
  }
  const selectedStatusStyle = STATUS_COLORS[selectedStatus];

  return (
    <div className="flex h-full min-w-0 overflow-hidden">
      {/* LEFT PANE: Categorized Tasks Grouped by Project */}
      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
        {/* Sticky Top Header & Category Filters */}
        <div
          className="px-6 pb-3.5 space-y-3 shrink-0"
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          <div
            data-tauri-drag-region="deep"
            className="pt-5 flex flex-wrap items-center justify-between gap-2.5 select-none"
          >
            <div>
              <h1 className="text-[22px] font-semibold tracking-[-0.025em] leading-tight">
                {t.tasksTitle}
              </h1>
              <p className="text-[12.5px] mt-0.5" style={{ color: 'var(--text-2)' }}>
                {t.tasksSub(counts.todayOpen, counts.overdue)}
              </p>
            </div>
            {counts.overdue > 0 && (
              <button
                type="button"
                onClick={() => setConfirmRollAll(true)}
                className="ap-btn ap-btn-danger ap-btn-sm"
              >
                <FastForward className="w-3.5 h-3.5" />
                {t.rollAllOverdue} ({counts.overdue})
              </button>
            )}
          </div>

          {/* Task Kind / Category Tabs */}
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl<TaskSeg>
              value={seg}
              onChange={(nextSeg) => {
                filterChangedByUserRef.current = true;
                setSeg(nextSeg);
              }}
              options={[
                { value: 'today', label: t.segToday, count: counts.todayOpen },
                { value: 'overdue', label: t.segOverdue, count: counts.overdue, danger: true },
                { value: 'week', label: t.segWeek, count: counts.week },
                { value: 'month', label: t.segMonth, count: counts.month },
                { value: 'all', label: t.segAll, count: counts.allOpen },
                { value: 'done', label: t.segDone, count: counts.done },
              ]}
            />
          </div>

          {/* Project Filter Chips (quick narrowing when many projects exist) */}
          {activeProjects.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  filterChangedByUserRef.current = true;
                  setTaskProjectFilter('');
                }}
                className="ap-pill ap-ease"
                style={{
                  background: !taskProjectFilter ? 'var(--accent)' : 'var(--bg-subtle)',
                  color: !taskProjectFilter ? '#fff' : 'var(--text-2)',
                }}
              >
                {t.all}
              </button>
              {activeProjects.map((p) => {
                const on = taskProjectFilter === p.id;
                const c = getProjectColorMeta(p);
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      filterChangedByUserRef.current = true;
                      setTaskProjectFilter(on ? '' : p.id);
                    }}
                    className="ap-pill ap-ease"
                    style={{
                      background: on ? c.dot : 'var(--bg-subtle)',
                      color: on ? '#fff' : 'var(--text-2)',
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: on ? '#fff' : c.dot }}
                    />
                    {p.name}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  filterChangedByUserRef.current = true;
                  setTaskProjectFilter(taskProjectFilter === '__none' ? '' : '__none');
                }}
                className="ap-pill ap-ease"
                style={{
                  background: taskProjectFilter === '__none' ? 'var(--accent)' : 'var(--bg-subtle)',
                  color: taskProjectFilter === '__none' ? '#fff' : 'var(--text-2)',
                }}
              >
                {t.taskGroupUncategorized}
              </button>
            </div>
          )}

          {/* Clean Two-Row Quick Composer with Optional Expandable Rich Notes & Attachments */}
          <TaskQuickAddCard
            lang={lang}
            defaultDue={quickDefaultDue}
            projectFilter={taskProjectFilter}
            activeProjects={activeProjects}
            onSubmitTask={handleQuickAddSubmit}
            pushToast={pushToast}
          />
        </div>

        {/* Scrollable Project-Grouped Task List */}
        <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-3.5">
          {projectGroups.length === 0 ? (
            <div className="ap-card">
              <EmptyState
                icon={<CheckCircle2 className="w-8 h-8" strokeWidth={1.5} />}
                title={resolveEmptyTasksTitle(seg, t)}
                action={
                  workspaceCompletelyEmpty && storageMode === 'git' && !gitStatus?.isRepo ? (
                    <button
                      type="button"
                      onClick={() => setView('settings')}
                      className="ap-btn ap-btn-sm"
                    >
                      <GitBranch className="w-3.5 h-3.5" />
                      {t.emptyGitHint}
                    </button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              {projectGroups.map((group) => {
                const collapsed = !!collapsedGroups[group.key];
                const colorMeta = group.project ? getProjectColorMeta(group.project) : null;

                return (
                  <section key={group.key} className="ap-card overflow-hidden">
                    {/* Project Group Header */}
                    <div
                      className="px-4 py-2.5 flex items-center justify-between gap-2 select-none"
                      style={{
                        background: colorMeta
                          ? `linear-gradient(90deg, color-mix(in srgb, ${colorMeta.dot} 9%, transparent) 0%, transparent 72%)`
                          : 'color-mix(in srgb, var(--bg-subtle) 55%, transparent)',
                        borderBottom: collapsed ? 'none' : '1px solid var(--hairline-soft)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleGroupCollapsed(group.key)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left"
                      >
                        {collapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                        )}
                        {colorMeta ? (
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{
                              background: colorMeta.dot,
                              boxShadow: `0 0 8px color-mix(in srgb, ${colorMeta.dot} 50%, transparent)`,
                            }}
                          />
                        ) : (
                          <Inbox className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                        )}
                        <span className="text-[13.5px] font-semibold truncate" style={{ color: 'var(--text-1)' }}>
                          {group.project ? group.project.name : t.taskGroupUncategorized}
                        </span>
                        <span
                          className="text-[11px] font-medium px-1.5 py-0.5 rounded-full shrink-0"
                          style={{
                            background: colorMeta ? colorMeta.soft : 'var(--bg-card)',
                            color: colorMeta ? colorMeta.dot : 'var(--text-3)',
                          }}
                        >
                          {seg === 'done'
                            ? group.totalCount
                            : `${group.openCount}/${group.totalCount}`}
                        </span>
                        {group.tasks.length < group.totalCount && (
                          <span
                            className="text-[10.5px] shrink-0"
                            style={{ color: 'var(--text-3)' }}
                          >
                            {lang === 'zh'
                              ? `已展 ${group.tasks.length}`
                              : `${group.tasks.length} shown`}
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        title={t.projAddTask}
                        onClick={() => {
                          if (collapsed) toggleGroupCollapsed(group.key);
                          setGroupAddKey(groupAddKey === group.key ? null : group.key);
                          setGroupAddTitle('');
                        }}
                        className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] shrink-0"
                        style={{ color: 'var(--text-2)' }}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Optional Inline Quick Add Inside Project Group */}
                    {!collapsed && groupAddKey === group.key && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          submitGroupQuickTask(group.key);
                        }}
                        className="px-3.5 py-2 flex items-center gap-2"
                        style={{ borderBottom: '1px solid var(--hairline-soft)' }}
                      >
                        <input
                          type="text"
                          value={groupAddTitle}
                          onChange={(e) => setGroupAddTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (isImeComposing(e)) return;
                            if (e.key === 'Escape') {
                              e.stopPropagation();
                              setGroupAddKey(null);
                              setGroupAddTitle('');
                            }
                          }}
                          placeholder={t.taskGroupAddPh}
                          className="ap-input flex-1 py-1 text-[12.5px]"
                          autoFocus
                        />
                        <button
                          type="submit"
                          disabled={!groupAddTitle.trim()}
                          className="ap-btn ap-btn-primary ap-btn-sm disabled:opacity-45"
                        >
                          {t.add}
                        </button>
                      </form>
                    )}

                    {/* Group Tasks */}
                    {!collapsed && (
                      <div>
                        {group.tasks.map((task, idx) => (
                          <TaskRowItem
                            key={task.id}
                            task={task}
                            isLast={idx === group.tasks.length - 1}
                            selected={selectedTask?.id === task.id}
                            today={today}
                            lang={lang}
                            onSelect={handleSelectTask}
                            onToggle={toggleTask}
                            onPostpone={postponeTask}
                            onRequestDelete={handleRequestDelete}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}

              {hasMoreTasks && (
                <div ref={tasksSentinelRef} className="flex items-center justify-center py-2">
                  <button
                    type="button"
                    onClick={showAllTasks}
                    className="ap-btn ap-btn-sm text-[12px]"
                  >
                    {t.listShowingCount(visibleTasksCount, totalFilteredCount)}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* RIGHT PANE: Floating Inset Porcelain/Obsidian Task Detail Card */}
      <aside
        onPaste={(e) => {
          if (!selectedTask || e.defaultPrevented) return;
          interceptSmartPaste(
            e,
            (att) => addAttachment('task', selectedTask.id, att),
            pushToast,
            t.attAdded,
            t.attLargeWarn,
          );
        }}
        className="w-[356px] lg:w-[388px] xl:w-[416px] shrink-0 my-2.5 mr-2.5 rounded-[14px] ap-card flex flex-col overflow-hidden"
      >
        {selectedTask ? (
          <>
            {/* Permanent Detail Header Bar */}
            <div
              data-tauri-drag-region="deep"
              className="px-4 py-2.5 flex items-center justify-between gap-2 shrink-0 select-none"
              style={{ borderBottom: '1px solid var(--hairline-soft)' }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <CircularCheck
                  checked={selectedTask.done}
                  prio={selectedTask.prio}
                  onChange={() => toggleTask(selectedTask.id)}
                  ariaLabel={t.markDone}
                />
                <span
                  className="ap-pill"
                  style={{
                    background: selectedStatusStyle.soft,
                    color: selectedStatusStyle.color,
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ background: selectedStatusStyle.dot }}
                  />
                  {taskStatusLabel(selectedStatus, lang)}
                </span>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {!selectedTask.done && (
                  <button
                    type="button"
                    onClick={() => postponeTask(selectedTask.id)}
                    className="ap-btn ap-btn-sm"
                  >
                    <FastForward className="w-3.5 h-3.5" />
                    {t.postponeTomorrow}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => toggleTask(selectedTask.id)}
                  className="ap-btn ap-btn-primary ap-btn-sm"
                >
                  {selectedTask.done ? t.markUndone : t.markDone}
                </button>
              </div>
            </div>

            {/* Full-Height Detail Editor Body */}
            <div className="flex-1 min-h-0 flex flex-col overflow-y-auto px-4 py-3 gap-2.5">
              <TaskDetailContent task={selectedTask} />
            </div>
          </>
        ) : (
          <div
            data-tauri-drag-region="deep"
            className="flex-1 flex flex-col items-center justify-center px-8 text-center select-none"
          >
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center mb-3"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-3)' }}
            >
              <CheckCircle2 className="w-6 h-6" strokeWidth={1.6} />
            </div>
            <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-3)' }}>
              {t.taskDetailEmpty}
            </p>
          </div>
        )}
      </aside>

      {/* Dialogs */}
      <ConfirmDialog
        open={confirmRollAll}
        title={t.rollAllOverdue}
        body={
          lang === 'zh'
            ? `将全部 ${counts.overdue} 条逾期个人待办统一顺延到明天（顺延次数 +1）？`
            : `Postpone all ${counts.overdue} overdue personal task(s) to tomorrow?`
        }
        confirmLabel={t.confirm}
        cancelLabel={t.cancel}
        onConfirm={() => {
          postponeAllOverdue();
          setConfirmRollAll(false);
        }}
        onCancel={() => setConfirmRollAll(false)}
      />

      <ConfirmDialog
        open={!!deleteTarget}
        title={t.delete}
        body={formatDeleteTaskConfirmBody(deleteTarget, lang)}
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        danger
        onConfirm={() => {
          if (deleteTarget) deleteTask(deleteTarget.id);
          setConfirmDeleteId(null);
        }}
        onCancel={() => setConfirmDeleteId(null)}
      />
    </div>
  );
}
