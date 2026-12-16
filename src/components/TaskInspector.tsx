import { useMemo, useState } from 'react';
import { Calendar, ChevronUp, Clock, FastForward, MoreHorizontal, Plus, Trash2, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import {
  isActive,
  type Priority,
  type Task,
  type TaskStatus,
} from '@/domain/types';
import { getProjectColorMeta } from '@/domain/projectColor';
import {
  buildTaskFieldsFromContent,
  getTaskDisplayTitle,
  getTaskEditorContent,
} from '@/domain/taskContent';
import { shiftDate } from '@/domain/date';
import { getDict } from '@/i18n';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { CircularCheck, PRIO_COLORS } from '@/components/CircularCheck';
import { GlassSelect } from '@/components/GlassSelect';
import { InspectorDrawer } from '@/components/InspectorDrawer';
import { StatusRoute } from '@/components/StatusRoute';
import { ConfirmDialog } from '@/components/Dialogs';
import { AttachmentPanel, interceptSmartPaste } from '@/components/AttachmentPanel';
import { RichTextEditor } from '@/components/RichTextEditor';

/** 会话级富文本工具条展开状态（遵循 D5：默认收起为轻量 Aa 按钮，点开后本会话保持展开） */
let inspectorToolbarSessionOpen = false;

export const STATUS_COLORS: Record<
  TaskStatus,
  { color: string; soft: string; dot: string }
> = {
  todo: {
    color: 'var(--text-2)',
    soft: 'var(--bg-subtle)',
    dot: 'var(--status-gray)',
  },
  doing: {
    color: 'var(--status-sky)',
    soft: 'var(--status-sky-soft)',
    dot: 'var(--status-sky)',
  },
  confirm: {
    color: 'var(--status-orange)',
    soft: 'var(--status-orange-soft)',
    dot: 'var(--status-orange)',
  },
  done: {
    color: 'var(--status-green)',
    soft: 'var(--status-green-soft)',
    dot: 'var(--status-green)',
  },
};

/**
 * 任务详情核心内容区：
 * 包含 4 节点「航线状态条」、P1–P4 DIN 紧凑分段、项目/截止/时段/顺延属性网格，
 * 以及默认收起工具条为 Aa 的纯净写作与附件区。
 */
export function TaskDetailContent({
  task,
  showDeleteButton = false,
}: {
  task: Task;
  showDeleteButton?: boolean;
}) {
  const {
    today,
    lang,
    projects,
    updateTask,
    moveTaskStatus,
    deleteTask,
    addAttachment,
    removeAttachment,
  } = useWorkbenchStore(
    useShallow((s) => ({
      today: s.today,
      lang: s.config.lang,
      projects: s.data.projects,
      updateTask: s.updateTask,
      moveTaskStatus: s.moveTaskStatus,
      deleteTask: s.deleteTask,
      addAttachment: s.addAttachment,
      removeAttachment: s.removeAttachment,
    })),
  );

  const t = getDict(lang);
  const tomorrow = shiftDate(today, 1);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [expandedScheduleTaskId, setExpandedScheduleTaskId] = useState<string | null>(null);
  const [toolbarOpen, setToolbarOpen] = useState<boolean>(() => inspectorToolbarSessionOpen);

  /** 更新会话级工具条展开态 */
  const handleToolbarOpenChange = (open: boolean) => {
    inspectorToolbarSessionOpen = open;
    setToolbarOpen(open);
  };

  const activeProjects = useMemo(() => projects.filter(isActive), [projects]);
  const projectOptions = useMemo(
    () => [
      { value: '', label: t.noProject },
      ...activeProjects.map((p) => ({
        value: p.id,
        label: p.name,
        dotColor: getProjectColorMeta(p).dot,
        dotShape: 'square' as const,
      })),
    ],
    [activeProjects, t.noProject],
  );

  const status: TaskStatus = task.status || (task.done ? 'done' : 'todo');
  const hasExtendedSchedule = Boolean(task.startDate || task.startTime || task.endTime);
  const showExtendedSchedule = hasExtendedSchedule || expandedScheduleTaskId === task.id;

  const editorContent = getTaskEditorContent(task);
  const displayTitle = getTaskDisplayTitle(task, lang);

  return (
    <>
      {/* 1. 航线状态条 */}
      <div className="shrink-0">
        <div className="text-[12px] mb-1" style={{ color: 'var(--text-3)' }}>
          {t.taskStatusLabel}
        </div>
        <StatusRoute
          status={status}
          lang={lang}
          onChange={(st) => moveTaskStatus(task.id, st)}
        />
      </div>

      {/* 2. 紧凑属性网格（优先级 / 项目 / 截止 / 时段 / 顺延） */}
      <div className="shrink-0 space-y-2.5 text-[13px]">
        {/* 优先级 DIN 紧凑分段 */}
        <div className="grid grid-cols-[56px_1fr] items-center gap-2">
          <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>
            {t.prioLabel}
          </span>
          <div className="inline-flex items-center gap-1" role="group" aria-label={t.prioLabel}>
            {([1, 2, 3, 4] as Priority[]).map((p) => {
              const active = task.prio === p;
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => updateTask(task.id, { prio: p })}
                  className="ap-din h-[28px] px-2.5 rounded-[7px] text-[13px] font-semibold ap-ease"
                  style={{
                    color: active ? PRIO_COLORS[p].color : 'var(--text-3)',
                    background: active ? PRIO_COLORS[p].soft : 'transparent',
                  }}
                >
                  P{p}
                </button>
              );
            })}
          </div>
        </div>

        {/* 项目选择 */}
        <div className="grid grid-cols-[56px_1fr] items-center gap-2">
          <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>
            {lang === 'zh' ? '项目' : 'Project'}
          </span>
          <div className="min-w-0">
            <GlassSelect
              ariaLabel={t.projectLabel}
              value={task.projectId}
              onChange={(nextId) => updateTask(task.id, { projectId: nextId })}
              options={projectOptions}
              size="sm"
              className="w-full"
            />
          </div>
        </div>

        {/* 截止日期 + 今天 | 明天 */}
        <div className="grid grid-cols-[56px_1fr] items-center gap-2">
          <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>
            {lang === 'zh' ? '截止' : 'Due'}
          </span>
          <div className="flex items-center gap-1.5 min-w-0">
            <input
              type="date"
              aria-label={t.dueDateLabel}
              value={task.due}
              onChange={(e) => updateTask(task.id, { due: e.target.value })}
              className="ap-input ap-din flex-1 min-w-[114px] h-[30px] rounded-[8px] text-[12.5px] font-semibold py-0 px-2"
            />
            <div className="inline-flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() => updateTask(task.id, { startDate: '', due: today })}
                className="h-[28px] px-2 rounded-[7px] text-[12px] font-medium ap-ease"
                style={{
                  background: task.due === today ? 'var(--accent-soft)' : 'var(--hover)',
                  color: task.due === today ? 'var(--accent)' : 'var(--text-2)',
                }}
              >
                {t.scheduleToday}
              </button>
              <button
                type="button"
                onClick={() => updateTask(task.id, { startDate: '', due: tomorrow })}
                className="h-[28px] px-2 rounded-[7px] text-[12px] font-medium ap-ease"
                style={{
                  background: task.due === tomorrow ? 'var(--accent-soft)' : 'var(--hover)',
                  color: task.due === tomorrow ? 'var(--accent)' : 'var(--text-2)',
                }}
              >
                {lang === 'zh' ? '明天' : 'Tmrw'}
              </button>
            </div>
            {(task.due || task.startDate) && (
              <button
                type="button"
                title={t.clearSchedule}
                onClick={() =>
                  updateTask(task.id, {
                    startDate: '',
                    due: '',
                    startTime: undefined,
                    endTime: undefined,
                  })
                }
                className="w-[24px] h-[28px] rounded-[7px] shrink-0 inline-flex items-center justify-center ap-ease hover:bg-[var(--hover)]"
                style={{ color: 'var(--text-3)' }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 时段（可折叠） */}
        <div className="grid grid-cols-[56px_1fr] items-start gap-2">
          <span className="text-[12px] pt-1.5" style={{ color: 'var(--text-3)' }}>
            {lang === 'zh' ? '时段' : 'Time'}
          </span>
          {!showExtendedSchedule ? (
            <button
              type="button"
              onClick={() => setExpandedScheduleTaskId(task.id)}
              className="h-[28px] px-2.5 rounded-[8px] inline-flex items-center gap-1.5 text-[12px] ap-ease hover:bg-[var(--hover)] w-fit"
              style={{ color: 'var(--text-3)' }}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{lang === 'zh' ? '设置开始日期或时间段' : 'Add start date or time'}</span>
            </button>
          ) : (
            <div className="space-y-1.5 min-w-0">
              <div className="flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                <input
                  type="date"
                  aria-label={t.startDateLabel}
                  value={task.startDate || ''}
                  onChange={(e) => {
                    const nextStart = e.target.value;
                    const nextDue = task.due || nextStart;
                    updateTask(task.id, { startDate: nextStart, due: nextDue });
                  }}
                  className="ap-input ap-din flex-1 h-[28px] rounded-[7px] text-[12px] py-0 px-2"
                />
                {!hasExtendedSchedule && (
                  <button
                    type="button"
                    title={lang === 'zh' ? '收起' : 'Collapse'}
                    onClick={() => setExpandedScheduleTaskId(null)}
                    className="w-6 h-7 rounded-[7px] inline-flex items-center justify-center hover:bg-[var(--hover)]"
                    style={{ color: 'var(--text-3)' }}
                  >
                    <ChevronUp className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                <input
                  type="time"
                  aria-label={t.timeRangeLabel}
                  value={task.startTime || ''}
                  onChange={(e) =>
                    updateTask(task.id, {
                      startTime: e.target.value || undefined,
                      due: task.due || today,
                    })
                  }
                  className="ap-input ap-din flex-1 min-w-0 h-[28px] rounded-[7px] text-[12px] py-0 px-2"
                />
                <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>
                  –
                </span>
                <input
                  type="time"
                  aria-label={t.timeRangeLabel}
                  value={task.endTime || ''}
                  disabled={!task.startTime}
                  onChange={(e) =>
                    updateTask(task.id, {
                      endTime: e.target.value || undefined,
                    })
                  }
                  className="ap-input ap-din flex-1 min-w-0 h-[28px] rounded-[7px] text-[12px] py-0 px-2 disabled:opacity-45"
                />
              </div>
            </div>
          )}
        </div>

        {/* 顺延与结转记录 */}
        <div className="grid grid-cols-[56px_1fr] items-center gap-2">
          <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>
            {lang === 'zh' ? '顺延' : 'Rolls'}
          </span>
          <div className="flex items-center gap-2 text-[12.5px]">
            <span
              className="ap-din font-semibold"
              style={{ color: task.rolls > 0 ? 'var(--status-orange)' : 'var(--text-3)' }}
            >
              ↻ {task.rolls || 0}
            </span>
            {task.carriedDate === today && !task.done && (
              <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                {lang === 'zh' ? '由昨日结转' : 'Carried from yesterday'}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* 3. 纯净正文与附件写作区（遵循 D5：默认收起格式栏为轻量 Aa 按钮） */}
      <div
        className="flex-1 min-h-[180px] flex flex-col pt-3 mt-1"
        style={{ borderTop: '0.5px solid var(--line)' }}
      >
        <RichTextEditor
          key={task.id}
          variant="plain"
          showToolbar
          toolbarCollapsible
          toolbarOpen={toolbarOpen}
          onToolbarOpenChange={handleToolbarOpenChange}
          fillHeight
          debounceMs={150}
          value={editorContent}
          onChange={(nextContent) =>
            updateTask(task.id, buildTaskFieldsFromContent(nextContent, task.attachments, false))
          }
          placeholder={t.richInspectorPh}
          minHeight={120}
          dropPriority={10}
          onAddAttachment={(att) => addAttachment('task', task.id, att)}
          className="px-0.5"
        />

        <AttachmentPanel
          embedded
          attachments={task.attachments || []}
          onAdd={(att) => addAttachment('task', task.id, att)}
          onRemove={(attId) => removeAttachment('task', task.id, attId)}
        />
      </div>

      {showDeleteButton && (
        <div className="shrink-0 flex items-center justify-end">
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="h-[26px] px-2.5 rounded-[8px] text-[12px] font-medium inline-flex items-center gap-1.5 ap-ease hover:bg-[var(--status-red-soft)]"
            style={{ color: 'var(--status-red)' }}
          >
            <Trash2 className="w-3.5 h-3.5" />
            {t.delete}
          </button>
        </div>
      )}

      <ConfirmDialog
        open={confirmDelete}
        title={t.delete}
        body={
          lang === 'zh'
            ? `确定删除任务「${displayTitle}」？`
            : `Delete task "${displayTitle}"?`
        }
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        danger
        onConfirm={() => {
          deleteTask(task.id);
          setConfirmDelete(false);
        }}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}

interface TaskInspectorProps {
  task: Task | null;
  overlay?: boolean;
}

/**
 * 看板 / 日程 / 项目共用的任务悬浮玻璃详情抽屉（删除动作收入右上角更多菜单，底部放顺延与完成胶囊）。
 */
export function TaskInspector({ task, overlay = false }: TaskInspectorProps) {
  const {
    lang,
    openInspector,
    toggleTask,
    postponeTask,
    deleteTask,
    addAttachment,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      lang: s.config.lang,
      openInspector: s.openInspector,
      toggleTask: s.toggleTask,
      postponeTask: s.postponeTask,
      deleteTask: s.deleteTask,
      addAttachment: s.addAttachment,
      pushToast: s.pushToast,
    })),
  );

  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const t = getDict(lang);

  if (!task) return null;

  const displayTitle = getTaskDisplayTitle(task, lang);

  return (
    <>
      <InspectorDrawer
        title={displayTitle}
        overlay={overlay}
        onPaste={(e) => {
          if (e.defaultPrevented) return;
          interceptSmartPaste(
            e,
            (att) => addAttachment('task', task.id, att),
            pushToast,
            t.attAdded,
            t.attLargeWarn,
          );
        }}
        badge={
          <div className="relative">
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              title={lang === 'zh' ? '更多操作' : 'More'}
              className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center ap-ease hover:bg-[var(--hover)]"
              style={{ color: 'var(--text-3)' }}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
            {moreOpen && (
              <div
                className="ap-lg ap-lg-thick absolute right-0 top-8 z-40 min-w-[120px] rounded-[12px] p-1"
                onMouseLeave={() => setMoreOpen(false)}
              >
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    setConfirmDelete(true);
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
        }
        onClose={() => openInspector(null)}
        footer={
          <div className="w-full flex items-center justify-end gap-2">
            {!task.done && (
              <button
                type="button"
                onClick={() => postponeTask(task.id)}
                className="h-[34px] px-3.5 rounded-full text-[13px] font-medium inline-flex items-center gap-1.5 ap-ease hover:bg-[var(--hover)]"
                style={{ color: 'var(--text-2)' }}
              >
                <FastForward className="w-3.5 h-3.5" />
                {t.postponeTomorrow}
              </button>
            )}
            <button
              type="button"
              onClick={() => toggleTask(task.id)}
              className="ap-btn ap-btn-primary h-[34px] px-4 rounded-full"
            >
              {task.done ? t.markUndone : t.markDone}
            </button>
          </div>
        }
      >
        <div className="flex items-start gap-2.5 pb-1">
          <div className="pt-1 shrink-0">
            <CircularCheck
              checked={task.done}
              prio={task.prio}
              onChange={() => toggleTask(task.id)}
              ariaLabel={t.markDone}
            />
          </div>
          <h2
            className="text-[18px] font-semibold leading-[1.35] tracking-[-0.01em] break-words flex-1"
            style={{ color: 'var(--text-1)' }}
          >
            {displayTitle}
          </h2>
        </div>
        <TaskDetailContent task={task} showDeleteButton={false} />
      </InspectorDrawer>

      <ConfirmDialog
        open={confirmDelete}
        title={t.delete}
        body={
          lang === 'zh'
            ? `确定删除任务「${displayTitle}」？`
            : `Delete task "${displayTitle}"?`
        }
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        danger
        onConfirm={() => {
          deleteTask(task.id);
          setConfirmDelete(false);
          openInspector(null);
        }}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}
