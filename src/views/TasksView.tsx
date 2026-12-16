import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FastForward,
  Filter,
  GitBranch,
  MoreHorizontal,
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
  parseLocalDate,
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
import { GlassSelect } from '@/components/GlassSelect';
import { PageHeader } from '@/components/PageHeader';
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
import { isMacShortcutPlatform } from '@/components/docEditor/docShortcuts';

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
  const [quickExpanded, setQuickExpanded] = useState(false);
  const [quickPrio, setQuickPrio] = useState<Priority>(2);
  const [quickDue, setQuickDue] = useState(defaultDue);
  const [quickProjectId, setQuickProjectId] = useState('');

  const quickCardRef = useRef<HTMLDivElement | null>(null);
  const quickNoteRef = useRef<RichTextEditorHandle | null>(null);

  /** 向顶部快速录入草稿追加单条附件并保持展开 */
  const addDraftAttachment = useCallback((att: Attachment) => {
    setQuickExpanded(true);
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

  /** 收起顶部快建卡片（按需清空草稿）并移除内部残留焦点，避免收起态出现光标或误重开 */
  const collapseComposer = useCallback((clearDraft: boolean) => {
    if (clearDraft) {
      setQuickContent('');
      setQuickAttachments([]);
    }
    setQuickExpanded(false);
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && quickCardRef.current?.contains(activeEl)) {
      activeEl.blur();
    }
  }, []);

  /** 提交顶部快速录入的待办 */
  const submitQuickTask = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      const latestContent = quickNoteRef.current?.flush() ?? quickContent;
      const { title, note } = buildTaskFieldsFromContent(latestContent, quickAttachments, true);
      if (!title && !note && quickAttachments.length === 0) return;
      onSubmitTask({
        title,
        note,
        prio: quickPrio,
        due: quickDue,
        projectId: quickProjectId,
        attachments: quickAttachments,
      });
      collapseComposer(true);
    },
    [collapseComposer, onSubmitTask, quickAttachments, quickContent, quickDue, quickPrio, quickProjectId],
  );

  // 响应 Cmd/Ctrl+N 语义新建事件，直接展开并聚焦顶部待办编辑器
  useEffect(() => {
    const onNewItem = () => {
      setQuickExpanded(true);
      setTimeout(() => quickNoteRef.current?.focus(), 20);
    };
    window.addEventListener('anchor:new-item', onNewItem);
    return () => window.removeEventListener('anchor:new-item', onNewItem);
  }, []);

  /** 循环切换待办优先级 P1 -> P4 */
  const cyclePrio = useCallback(() => {
    setQuickPrio((p) => ((p % 4) + 1) as Priority);
  }, []);

  const hasDraft = Boolean(quickContent.trim() || quickAttachments.length > 0);
  const isOpen = quickExpanded || hasDraft || quickDragOver;

  // 仅通过真实外部点击（排除卡片内部与 GlassSelect 弹层）在无草稿时收起，彻底替代易误触发的 onBlur
  useEffect(() => {
    if (!quickExpanded || hasDraft) return;
    const handleOutsidePointerDown = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      if (quickCardRef.current?.contains(target)) return;
      if (target.closest('[data-glass-select-portal]')) return;
      collapseComposer(false);
    };
    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
    };
  }, [collapseComposer, hasDraft, quickExpanded]);

  const submitShortcutLabel = isMacShortcutPlatform() ? '⌘Enter' : 'Ctrl+Enter';
  let quickPlaceholder = 'New task…';
  if (lang === 'zh') {
    quickPlaceholder = isOpen
      ? `输入待办标题，回车换行写详情（${submitShortcutLabel} 添加）`
      : '新建待办…';
  } else if (isOpen) {
    quickPlaceholder = `Task title, Enter for details (${submitShortcutLabel} to add)`;
  }

  return (
    <div
      ref={quickCardRef}
      onFocus={() => setQuickExpanded(true)}
      onClick={() => {
        if (!isOpen) {
          setQuickExpanded(true);
          window.requestAnimationFrame(() => quickNoteRef.current?.focus());
        }
      }}
      onKeyDown={(e) => {
        if (isImeComposing(e)) return;
        if (e.key === 'Escape' && isOpen && !hasDraft) {
          e.preventDefault();
          collapseComposer(false);
        }
      }}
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
      className={`rounded-[12px] overflow-hidden transition-[border-color,box-shadow] duration-200 ${
        isOpen ? '' : 'cursor-text'
      }`}
      style={{
        background: 'var(--surface)',
        border: `0.5px solid ${
          isOpen
            ? 'color-mix(in srgb, var(--accent) 60%, var(--line))'
            : 'var(--line)'
        }`,
        boxShadow: isOpen
          ? '0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent)'
          : 'none',
      }}
    >
      <form onSubmit={submitQuickTask}>
        {/* 单行起步的待办快建入口，聚焦时弹簧展开富文本工具条与属性行 */}
        <div className={isOpen ? 'px-3.5 py-2.5 space-y-2' : 'px-3.5 py-2 flex items-center gap-2.5'}>
          {!isOpen && (
            <Plus className="w-4 h-4 shrink-0" style={{ color: 'var(--text-3)' }} />
          )}
          <div className="flex-1 min-w-0">
            <RichTextEditor
              editorRef={quickNoteRef}
              variant="plain"
              showToolbar={isOpen}
              value={quickContent}
              onChange={setQuickContent}
              placeholder={quickPlaceholder}
              minHeight={isOpen ? 64 : 24}
              maxHeight={190}
              submitOnEnter={false}
              onSubmit={submitQuickTask}
              onAddAttachment={addDraftAttachment}
            />
          </div>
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

        {/* 弹簧展开属性与提交行 */}
        <div
          className="grid"
          style={{
            gridTemplateRows: isOpen ? '1fr' : '0fr',
            transition: 'grid-template-rows 360ms var(--spring)',
          }}
        >
          <div className="overflow-hidden">
            <div
              className="px-3.5 py-2 flex items-center justify-between gap-2"
              style={{ borderTop: '0.5px solid var(--line)' }}
            >
              <div className="flex items-center gap-2 min-w-0 flex-wrap">
                <button
                  type="button"
                  onClick={cyclePrio}
                  title={t.prioLabel}
                  className="ap-din h-[26px] px-2.5 rounded-[7px] text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 ap-ease"
                  style={{
                    background: PRIO_COLORS[quickPrio].soft,
                    color: PRIO_COLORS[quickPrio].color,
                  }}
                >
                  <span
                    className="w-[7px] h-[7px] rounded-full"
                    style={{ background: PRIO_COLORS[quickPrio].color }}
                  />
                  {prioLabels[quickPrio].short}
                </button>

                <GlassSelect
                  value={quickProjectId}
                  onChange={setQuickProjectId}
                  ariaLabel={t.projectLabel}
                  size="xs"
                  menuMinWidth={168}
                  className="max-w-[148px]"
                  options={[
                    { value: '', label: t.taskGroupUncategorized },
                    ...activeProjects.map((p) => ({
                      value: p.id,
                      label: p.name,
                      dotColor: getProjectColorMeta(p).dot,
                      dotShape: 'square' as const,
                    })),
                  ]}
                />

                <input
                  type="date"
                  value={quickDue}
                  onChange={(e) => setQuickDue(e.target.value)}
                  aria-label={t.dueDateLabel}
                  className="ap-input ap-din h-[26px] py-0 px-2 text-[12px] w-[124px] rounded-[7px]"
                />
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => collapseComposer(true)}
                  className="h-[28px] px-2.5 rounded-full text-[12px] font-medium text-[var(--text-2)] hover:text-[var(--text-1)] hover:bg-[var(--bg-subtle-hover)] ap-ease"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={!hasDraft}
                  className="ap-btn ap-btn-primary h-[28px] px-3 rounded-full text-[12px] disabled:opacity-45"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t.add}
                </button>
              </div>
            </div>
          </div>
        </div>
      </form>
    </div>
  );
});

interface TaskRowItemProps {
  task: Task;
  isFirst: boolean;
  selected: boolean;
  collapsing: boolean;
  today: string;
  lang: Lang;
  onSelect: (taskId: string) => void;
  onToggle: (taskId: string) => void;
  onPostpone: (taskId: string) => void;
  onRequestDelete: (taskId: string) => void;
}

/** 计算已逾期天数（至少为 1 天） */
function calcOverdueDays(due: string, today: string): number {
  const diffMs = parseLocalDate(today).getTime() - parseLocalDate(due).getTime();
  return Math.max(1, Math.round(diffMs / 86_400_000));
}

/** 格式化待办右侧紧凑 DIN 截止日期文案 */
function formatCompactDueLabel(task: Task, lang: Lang, today: string): string {
  if (task.done && task.doneAt) {
    return formatClock(task.doneAt, lang, today);
  }
  if (!task.due) return '';
  if (task.due === today) {
    return lang === 'zh' ? '今天' : 'Today';
  }
  if (task.due === shiftDate(today, 1)) {
    return lang === 'zh' ? '明天' : 'Tmrw';
  }
  return task.due.slice(5).replace('-', '/');
}

/**
 * 单条待办列表行（方案 C 规则）：
 * - 标题回归一级文字色（不再整行标红）；
 * - 逾期仅以行首 2px 航标红竖条 + 右侧 DIN 逾期天数（如 22d）+ 琥珀顺延次数（↻18）表达；
 * - 行间使用 0.5px 缩进细线，悬停与选中仅切换背景色。
 */
const TaskRowItem = memo(function TaskRowItem({
  task,
  isFirst,
  selected,
  collapsing,
  today,
  lang,
  onSelect,
  onToggle,
  onPostpone,
  onRequestDelete,
}: TaskRowItemProps) {
  const t = getDict(lang);
  const overdue = !task.done && !!task.due && task.due < today;
  const overdueDays = overdue ? calcOverdueDays(task.due, today) : 0;
  const compactDue = formatCompactDueLabel(task, lang, today);
  const timeSuffix = !task.done && task.startTime ? ` ${formatTimeRange(task.startTime, task.endTime)}` : '';

  return (
    <div
      className="grid"
      style={{
        gridTemplateRows: collapsing ? '0fr' : '1fr',
        opacity: collapsing ? 0 : 1,
        transition: collapsing
          ? 'grid-template-rows 380ms var(--ease), opacity 300ms var(--ease)'
          : undefined,
      }}
    >
      <div className={collapsing ? 'overflow-hidden min-h-0' : 'min-h-0'}>
    <div
      onClick={() => onSelect(task.id)}
      className={`${collapsing ? '' : 'ap-list-item-cv '}group relative grid grid-cols-[26px_1fr_auto] items-center gap-2 min-h-[46px] px-3 pl-3.5 py-1.5 rounded-[9px] cursor-default transition-colors duration-150 ${
        selected ? '' : 'hover:bg-[var(--hover)]'
      }`}
      style={{
        background: selected ? 'var(--sel)' : undefined,
      }}
    >
      {/* 行间 0.5px 细分割线 */}
      {!isFirst && !selected && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-0 left-[44px] right-[12px] group-hover:opacity-0"
          style={{ height: '0.5px', background: 'var(--line)' }}
        />
      )}

      {/* 逾期行首 2px 航标红竖条 */}
      {overdue && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-[4px] top-[12px] bottom-[12px] w-[2px] rounded-full"
          style={{ background: 'var(--status-red)' }}
        />
      )}

      <div className="flex items-center justify-center">
        <CircularCheck
          checked={task.done}
          prio={task.prio}
          onChange={() => onToggle(task.id)}
          ariaLabel={t.markDone}
        />
      </div>

      <div className="min-w-0 flex items-center gap-2">
        <span
          className="text-[14px] truncate transition-colors duration-200"
          style={{
            color: task.done ? 'var(--text-3)' : 'var(--text-1)',
            textDecoration: task.done ? 'line-through' : 'none',
          }}
        >
          {getTaskDisplayTitle(task, lang)}
        </span>
        {task.attachments && task.attachments.length > 0 && (
          <div className="shrink-0">
            <AttachmentBadges attachments={task.attachments} />
          </div>
        )}
      </div>

      {/* 右侧克制元信息区（状态点 / 顺延 DIN / 逾期天数 DIN 或截止日 + 悬停快捷操作） */}
      <div className="flex items-center gap-3 text-[12px] shrink-0">
        {!task.done && (task.status === 'doing' || task.status === 'confirm') && (
          <span
            className="inline-flex items-center gap-1.5"
            style={{ color: 'var(--text-3)' }}
          >
            <i
              className="w-[6px] h-[6px] rounded-full inline-block"
              style={{ background: STATUS_COLORS[task.status].dot }}
            />
            <span>{taskStatusLabel(task.status, lang)}</span>
          </span>
        )}

        {task.rolls > 0 && !task.done && (
          <span
            className="ap-din text-[13px] font-semibold"
            style={{ color: 'var(--status-orange)' }}
            title={t.rollsBadge(task.rolls)}
          >
            ↻{task.rolls}
          </span>
        )}

        {overdue ? (
          <span
            className="ap-din text-[15px] font-bold min-w-[32px] text-right"
            style={{ color: 'var(--status-red)' }}
            title={humanDate(task.due, lang, today)}
          >
            {overdueDays}d
          </span>
        ) : (
          compactDue && (
            <span
              className="ap-din text-[13px] font-semibold min-w-[32px] text-right"
              style={{ color: task.done ? 'var(--text-3)' : 'var(--text-2)' }}
            >
              {compactDue}
              {timeSuffix}
            </span>
          )
        )}

        <div className="hidden group-hover:flex items-center gap-0.5 ml-1">
          {!task.done && (
            <button
              type="button"
              title={t.postponeTomorrow}
              onClick={(e) => {
                e.stopPropagation();
                onPostpone(task.id);
              }}
              className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--hover)]"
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
    </div>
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
  const [detailMoreOpen, setDetailMoreOpen] = useState(false);
  /** 待办勾选完成过渡阶段（sonar 声呐与划线 -> collapsing 380ms 行高收起） */
  const [completingMap, setCompletingMap] = useState<Record<string, 'sonar' | 'collapsing'>>({});
  const completingTimersRef = useRef<Map<string, number[]>>(new Map());

  /** 清理单条任务的完成动画定时器 */
  const clearTaskCompletingTimers = useCallback((taskId: string) => {
    const timers = completingTimersRef.current.get(taskId);
    if (!timers) return;
    for (const timerId of timers) {
      window.clearTimeout(timerId);
    }
    completingTimersRef.current.delete(taskId);
  }, []);

  /** 清理全部任务的完成动画定时器并重置状态 */
  const clearAllCompletingAnimations = useCallback(() => {
    for (const timers of completingTimersRef.current.values()) {
      for (const timerId of timers) {
        window.clearTimeout(timerId);
      }
    }
    completingTimersRef.current.clear();
    setCompletingMap((prev) => (Object.keys(prev).length > 0 ? {} : prev));
  }, []);

  useEffect(() => {
    return () => {
      for (const timers of completingTimersRef.current.values()) {
        for (const timerId of timers) {
          window.clearTimeout(timerId);
        }
      }
      completingTimersRef.current.clear();
    };
  }, []);

  const activeTasks = useMemo(() => tasks.filter(isActive), [tasks]);
  const activeProjects = useMemo(() => projects.filter(isActive), [projects]);

  /** 勾选完成时触发声呐波纹 → 划线 → 380ms 平滑行高收起（尊重减弱动效设置） */
  const handleToggleTaskWithCollapse = useCallback(
    (taskId: string) => {
      const target = activeTasks.find((item) => item.id === taskId);
      const reduceMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const shouldAnimateCollapse =
        Boolean(target && !target.done) &&
        !reduceMotion &&
        seg !== 'done' &&
        seg !== 'all';

      clearTaskCompletingTimers(taskId);

      if (!shouldAnimateCollapse) {
        setCompletingMap((prev) => {
          if (!(taskId in prev)) return prev;
          const next = { ...prev };
          delete next[taskId];
          return next;
        });
        toggleTask(taskId);
        return;
      }

      setCompletingMap((prev) => ({ ...prev, [taskId]: 'sonar' }));
      toggleTask(taskId);

      const collapseTimer = window.setTimeout(() => {
        setCompletingMap((prev) => (taskId in prev ? { ...prev, [taskId]: 'collapsing' } : prev));
      }, 420);
      const finishTimer = window.setTimeout(() => {
        completingTimersRef.current.delete(taskId);
        setCompletingMap((prev) => {
          if (!(taskId in prev)) return prev;
          const next = { ...prev };
          delete next[taskId];
          return next;
        });
      }, 800);
      completingTimersRef.current.set(taskId, [collapseTimer, finishTimer]);
    },
    [activeTasks, clearTaskCompletingTimers, seg, toggleTask],
  );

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
          Boolean(completingMap[k.id]) ||
          (k.done && k.doneAt && formatDate(new Date(k.doneAt)) === today),
      );
    } else if (seg === 'overdue') {
      list = activeTasks.filter((k) => (!k.done || Boolean(completingMap[k.id])) && !!k.due && k.due < today);
    } else if (seg === 'week') {
      list = activeTasks.filter(
        (k) => (!k.done || Boolean(completingMap[k.id])) && !!k.due && k.due > today && k.due <= wEnd,
      );
    } else if (seg === 'month') {
      list = activeTasks.filter(
        (k) => (!k.done || Boolean(completingMap[k.id])) && !!k.due && k.due > wEnd && k.due <= mEnd,
      );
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
      const aDoneForSort = a.done && !completingMap[a.id];
      const bDoneForSort = b.done && !completingMap[b.id];
      if (aDoneForSort !== bDoneForSort) return aDoneForSort ? 1 : -1;
      if (a.prio !== b.prio) return a.prio - b.prio;
      return (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99');
    });
  }, [activeTasks, completingMap, seg, taskProjectFilter, today, wEnd, mEnd]);

  // 切换筛选条件时清空历史新建免截断标记与未完成的收起过渡，避免跨分段残留
  useEffect(() => {
    clearAllCompletingAnimations();
    if (skipNextRecentClearRef.current) {
      skipNextRecentClearRef.current = false;
      return;
    }
    setRecentlyCreatedIds((prev) => (prev.size > 0 ? new Set() : prev));
  }, [clearAllCompletingAnimations, seg, taskProjectFilter]);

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

  return (
    <div className="flex h-full min-w-0 overflow-hidden">
      {/* LEFT PANE: Categorized Tasks Grouped by Project */}
      <div className="relative flex-1 min-w-0 flex flex-col overflow-hidden">
        <PageHeader
          floating
          title={t.tasksTitle}
          metrics={[
            { value: counts.todayOpen },
            ...(counts.overdue > 0
              ? [{ value: counts.overdue, label: t.segOverdue, danger: true }]
              : []),
          ]}
          center={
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
          }
          actions={
            <>
              {activeProjects.length > 0 && (
                <GlassSelect
                  value={taskProjectFilter}
                  onChange={(nextVal) => {
                    filterChangedByUserRef.current = true;
                    setTaskProjectFilter(nextVal);
                  }}
                  ariaLabel={t.projectLabel}
                  variant="pill"
                  size="md"
                  align="right"
                  menuMinWidth={176}
                  active={Boolean(taskProjectFilter)}
                  className="max-w-[126px] 2xl:max-w-[164px]"
                  leadingIcon={
                    <Filter className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                  }
                  options={[
                    { value: '', label: t.projectLabel },
                    { value: '__none', label: t.taskGroupUncategorized },
                    ...activeProjects.map((p) => ({
                      value: p.id,
                      label: p.name,
                      dotColor: getProjectColorMeta(p).dot,
                      dotShape: 'square' as const,
                    })),
                  ]}
                />
              )}
              {counts.overdue > 0 && (
                <button
                  type="button"
                  title={t.rollAllOverdue}
                  onClick={() => setConfirmRollAll(true)}
                  className="ap-lg h-[36px] px-3 2xl:px-3.5 rounded-full inline-flex items-center gap-1.5 text-[12.5px] font-medium ap-ease hover:opacity-90 shrink-0"
                  style={{ color: 'var(--status-red)' }}
                >
                  <FastForward className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden 2xl:inline">{t.rollAllOverdue}</span>
                  <span className="2xl:hidden">{lang === 'zh' ? '顺延逾期' : 'Postpone'}</span>
                  <span className="ap-din font-bold">{counts.overdue}</span>
                </button>
              )}
            </>
          }
        />

        {/* Scrollable Project-Grouped Task List（顶部留白让内容从悬浮玻璃胶囊下方平滑滚过） */}
        <div className="flex-1 min-h-0 overflow-y-auto px-7 pt-[68px] pb-10 space-y-5">
          {/* 单行起步的弹簧展开待办快建条 */}
          <TaskQuickAddCard
            lang={lang}
            defaultDue={quickDefaultDue}
            projectFilter={taskProjectFilter}
            activeProjects={activeProjects}
            onSubmitTask={handleQuickAddSubmit}
            pushToast={pushToast}
          />

          {projectGroups.length === 0 ? (
            <EmptyState
              title={resolveEmptyTasksTitle(seg, t)}
              action={
                workspaceCompletelyEmpty && storageMode === 'git' && !gitStatus?.isRepo ? (
                  <button
                    type="button"
                    onClick={() => setView('settings')}
                    className="ap-btn ap-btn-sm rounded-full"
                  >
                    <GitBranch className="w-3.5 h-3.5" />
                    {t.emptyGitHint}
                  </button>
                ) : undefined
              }
            />
          ) : (
            <>
              {projectGroups.map((group) => {
                const collapsed = !!collapsedGroups[group.key];
                const colorMeta = group.project ? getProjectColorMeta(group.project) : null;

                return (
                  <section key={group.key} className="space-y-0.5">
                    {/* 吸顶小节标题：项目色方点 + 名称 + DIN 计数 + 延伸细线（无卡片外框/无渐变/无发光） */}
                    <div
                      className="sticky top-0 z-[2] h-[34px] flex items-center gap-2 select-none"
                      style={{
                        background: 'color-mix(in srgb, var(--canvas) 88%, transparent)',
                        WebkitBackdropFilter: 'blur(10px)',
                        backdropFilter: 'blur(10px)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => toggleGroupCollapsed(group.key)}
                        className="flex items-center gap-2 min-w-0 text-left"
                      >
                        {collapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                        )}
                        <span
                          className="w-[8px] h-[8px] rounded-[2px] shrink-0"
                          style={{ background: colorMeta ? colorMeta.dot : 'var(--text-3)' }}
                        />
                        <span className="text-[13px] font-semibold truncate" style={{ color: 'var(--text-1)' }}>
                          {group.project ? group.project.name : t.taskGroupUncategorized}
                        </span>
                        <span
                          className="ap-din text-[12.5px] font-semibold shrink-0"
                          style={{ color: 'var(--text-3)' }}
                        >
                          {seg === 'done' ? group.totalCount : group.openCount}
                        </span>
                      </button>

                      <span className="flex-1" style={{ height: '0.5px', background: 'var(--line)' }} />

                      <button
                        type="button"
                        title={t.projAddTask}
                        onClick={() => {
                          if (collapsed) toggleGroupCollapsed(group.key);
                          setGroupAddKey(groupAddKey === group.key ? null : group.key);
                          setGroupAddTitle('');
                        }}
                        className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--hover)] shrink-0"
                        style={{ color: 'var(--text-3)' }}
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* 组内快捷添加输入框 */}
                    {!collapsed && groupAddKey === group.key && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          submitGroupQuickTask(group.key);
                        }}
                        className="px-2 py-1.5 flex items-center gap-2"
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
                          className="ap-input flex-1 py-1 text-[13px]"
                          autoFocus
                        />
                        <button
                          type="submit"
                          disabled={!groupAddTitle.trim()}
                          className="ap-btn ap-btn-primary ap-btn-sm rounded-full disabled:opacity-45"
                        >
                          {t.add}
                        </button>
                      </form>
                    )}

                    {/* 组内待办行 */}
                    {!collapsed && (
                      <div>
                        {group.tasks.map((task, idx) => (
                          <TaskRowItem
                            key={task.id}
                            task={task}
                            isFirst={idx === 0}
                            selected={selectedTask?.id === task.id}
                            collapsing={completingMap[task.id] === 'collapsing'}
                            today={today}
                            lang={lang}
                            onSelect={handleSelectTask}
                            onToggle={handleToggleTaskWithCollapse}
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
                    className="ap-btn ap-btn-sm rounded-full text-[12px]"
                  >
                    {t.listShowingCount(visibleTasksCount, totalFilteredCount)}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* RIGHT PANE: 方案 C 常驻 G3 厚玻璃详情面板（右侧内缩 8px，圆角 18px，宽 392px） */}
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
        className="w-[336px] 2xl:w-[392px] shrink-0 m-2 rounded-[18px] ap-lg ap-lg-thick flex flex-col overflow-hidden"
      >
        {selectedTask ? (
          <>
            {/* 详情顶部：复选框 + 19px 标题 + 更多菜单（含删除） */}
            <div
              data-tauri-drag-region="deep"
              className="px-6 pt-5 pb-3 flex items-start gap-3 shrink-0 select-none"
            >
              <div className="pt-1 shrink-0">
                <CircularCheck
                  checked={selectedTask.done}
                  prio={selectedTask.prio}
                  onChange={() => handleToggleTaskWithCollapse(selectedTask.id)}
                  ariaLabel={t.markDone}
                />
              </div>
              <h2
                className="flex-1 min-w-0 text-[19px] font-semibold leading-[1.35] tracking-[-0.01em] break-words select-text"
                style={{ color: 'var(--text-1)' }}
              >
                {getTaskDisplayTitle(selectedTask, lang)}
              </h2>
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => setDetailMoreOpen((v) => !v)}
                  title={lang === 'zh' ? '更多操作' : 'More'}
                  className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center ap-ease hover:bg-[var(--hover)]"
                  style={{ color: 'var(--text-3)' }}
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
                {detailMoreOpen && (
                  <div
                    className="ap-lg ap-lg-thick absolute right-0 top-8 z-30 min-w-[120px] rounded-[12px] p-1"
                    onMouseLeave={() => setDetailMoreOpen(false)}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setDetailMoreOpen(false);
                        setConfirmDeleteId(selectedTask.id);
                      }}
                      className="w-full h-[32px] px-2.5 rounded-[8px] text-[12.5px] flex items-center gap-2 hover:bg-[var(--status-red-soft)]"
                      style={{ color: 'var(--status-red)' }}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {t.delete}
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 详情主体（航线状态条 + 属性网格 + 纯净写作区） */}
            <div className="flex-1 min-h-0 flex flex-col overflow-y-auto px-6 py-2 gap-4">
              <TaskDetailContent task={selectedTask} showDeleteButton={false} />
            </div>

            {/* 详情底部：幽灵胶囊「顺延到明天」+ 黄铜主按钮「标记完成」 */}
            <div className="px-5 py-3.5 shrink-0 flex items-center justify-end gap-2 select-none">
              {!selectedTask.done && (
                <button
                  type="button"
                  onClick={() => postponeTask(selectedTask.id)}
                  className="h-[34px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 ap-ease hover:bg-[var(--hover)]"
                  style={{ color: 'var(--text-2)' }}
                >
                  <FastForward className="w-3.5 h-3.5" />
                  {t.postponeTomorrow}
                </button>
              )}
              <button
                type="button"
                onClick={() => toggleTask(selectedTask.id)}
                className="ap-btn ap-btn-primary h-[34px] px-4 rounded-full"
              >
                {selectedTask.done ? t.markUndone : t.markDone}
              </button>
            </div>
          </>
        ) : (
          <div
            data-tauri-drag-region="deep"
            className="flex-1 flex flex-col items-center justify-center px-8 text-center select-none"
          >
            <EmptyState
              icon={<CheckCircle2 className="w-6 h-6" strokeWidth={1.6} />}
              title={t.taskDetailEmpty}
            />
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
