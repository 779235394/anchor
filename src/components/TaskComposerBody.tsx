import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import {
  TASK_STATUS_ORDER,
  type Attachment,
  type Lang,
  type Priority,
  type Project,
  type TaskStatus,
} from '@/domain/types';
import { buildTaskFieldsFromContent } from '@/domain/taskContent';
import { getProjectColorMeta } from '@/domain/projectColor';
import { getDict, taskStatusLabel } from '@/i18n';
import { registerNativeDropZone } from '@/services/storage';
import { PRIO_COLORS } from '@/components/CircularCheck';
import { GlassSelect } from '@/components/GlassSelect';
import { STATUS_COLORS } from '@/components/TaskInspector';
import {
  AttachmentPanel,
  ingestBrowserFilesToAttachments,
  ingestLocalPathsToAttachments,
  interceptSmartPaste,
} from '@/components/AttachmentPanel';
import { RichTextEditor, type RichTextEditorHandle } from '@/components/RichTextEditor';

export interface TaskComposerSubmitPayload {
  title: string;
  note: string;
  prio: Priority;
  status: TaskStatus;
  startDate: string;
  due: string;
  startTime: string;
  endTime: string;
  projectId: string;
  attachments: Attachment[];
}

interface TaskComposerBodyProps {
  lang: Lang;
  activeProjects: Project[];
  initialStatus?: TaskStatus;
  /** 是否在底部属性行展示状态下拉选择器（看板与日程新建启用） */
  showStatusSelect?: boolean;
  /** 是否展示完整起止日期与时段网格（日程排期新建启用；关闭时在底部属性行展示单个截止日期） */
  showScheduleFields?: boolean;
  defaultStartDate?: string;
  defaultDue?: string;
  defaultStartTime?: string;
  defaultEndTime?: string;
  defaultPrio?: Priority;
  defaultProjectId?: string;
  autoFocus?: boolean;
  onSubmit: (payload: TaskComposerSubmitPayload) => void;
  onCancel?: () => void;
  pushToast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}

/**
 * 待办 / 任务看板 / 日程排期共享的统一任务录入表单体：
 * 与待办快建卡片保持 100% 一致的视觉语言（表面底、黄铜焦点光环、富文本工具条、
 * 附件拖拽与截图粘贴、优先级循环胶囊、GlassSelect 液态玻璃下拉框与圆角主按钮）。
 */
export function TaskComposerBody({
  lang,
  activeProjects,
  initialStatus = 'todo',
  showStatusSelect = false,
  showScheduleFields = false,
  defaultStartDate = '',
  defaultDue = '',
  defaultStartTime = '',
  defaultEndTime = '',
  defaultPrio = 2,
  defaultProjectId = '',
  autoFocus = true,
  onSubmit,
  onCancel,
  pushToast,
}: TaskComposerBodyProps) {
  const t = getDict(lang);
  const zh = lang !== 'en';
  const cardRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<RichTextEditorHandle | null>(null);

  const [content, setContent] = useState('');
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [prio, setPrio] = useState<Priority>(defaultPrio);
  const [status, setStatus] = useState<TaskStatus>(initialStatus);
  const [startDate, setStartDate] = useState(defaultStartDate);
  const [due, setDue] = useState(defaultDue);
  const [startTime, setStartTime] = useState(defaultStartTime);
  const [endTime, setEndTime] = useState(defaultEndTime);
  const [projectId, setProjectId] = useState(defaultProjectId);
  const [dragOver, setDragOver] = useState(false);

  const prioLabels = useMemo(
    () => ({
      1: t.prio1Short,
      2: t.prio2Short,
      3: t.prio3Short,
      4: t.prio4Short,
    }),
    [t],
  );

  const statusOptions = useMemo(
    () =>
      TASK_STATUS_ORDER.map((st) => ({
        value: st,
        label: taskStatusLabel(st, lang),
        dotColor: STATUS_COLORS[st].dot,
        dotShape: 'circle' as const,
      })),
    [lang],
  );

  const projectOptions = useMemo(
    () => [
      { value: '', label: t.taskGroupUncategorized },
      ...activeProjects.map((p) => ({
        value: p.id,
        label: p.name,
        dotColor: getProjectColorMeta(p).dot,
        dotShape: 'square' as const,
      })),
    ],
    [activeProjects, t.taskGroupUncategorized],
  );

  const addDraftAttachment = useCallback((att: Attachment) => {
    setAttachments((prev) => [...prev, att]);
  }, []);

  /** 自动聚焦富文本输入区 */
  useEffect(() => {
    if (!autoFocus) return;
    const timer = window.setTimeout(() => editorRef.current?.focus(), 20);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);

  /** 注册桌面端原生文件拖入热区，直接归档为待办附件 */
  useEffect(() => {
    return registerNativeDropZone({
      getElement: () => cardRef.current,
      priority: 5,
      onHoverChange: (hover) => setDragOver(hover),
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

  /** 循环切换四象限优先级 P1 -> P4 */
  const cyclePrio = useCallback(() => {
    setPrio((cur) => ((cur % 4) + 1) as Priority);
  }, []);

  /** 校验排期时段并提交富文本待办 */
  const handleSubmit = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      const { title, note } = buildTaskFieldsFromContent(content, attachments, true);
      if (!title && !note && attachments.length === 0) return;
      if (startTime && endTime && endTime <= startTime) {
        pushToast(
          zh ? '结束时间需晚于开始时间' : 'End time must be later than start time',
          'err',
        );
        return;
      }
      onSubmit({
        title,
        note,
        prio,
        status,
        startDate,
        due,
        startTime,
        endTime: startTime ? endTime : '',
        projectId,
        attachments,
      });
    },
    [attachments, content, due, endTime, onSubmit, prio, projectId, pushToast, startDate, startTime, status, zh],
  );

  const hasDraft = Boolean(content.trim() || attachments.length > 0);

  return (
    <div
      ref={cardRef}
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer.types).includes('Files')) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          setDragOver(false);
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
      className="rounded-[12px] overflow-hidden transition-[border-color,box-shadow] duration-200"
      style={{
        background: 'var(--surface)',
        border: `0.5px solid ${
          dragOver
            ? 'var(--accent)'
            : 'color-mix(in srgb, var(--accent) 52%, var(--line))'
        }`,
        boxShadow: dragOver
          ? '0 0 0 3px color-mix(in srgb, var(--accent) 24%, transparent)'
          : '0 0 0 3px color-mix(in srgb, var(--accent) 12%, transparent)',
      }}
    >
      <form onSubmit={handleSubmit}>
        {/* 统一富文本输入与附件区 */}
        <div className="px-3.5 py-2.5 space-y-2">
          <RichTextEditor
            editorRef={editorRef}
            variant="plain"
            showToolbar
            value={content}
            onChange={setContent}
            placeholder={
              zh
                ? '首行作为标题，回车换行写详情，⌘/Ctrl+Enter 提交…'
                : 'First line as title, Enter for details, ⌘/Ctrl+Enter to submit…'
            }
            minHeight={88}
            maxHeight={220}
            submitOnEnter={false}
            onSubmit={handleSubmit}
            onAddAttachment={addDraftAttachment}
          />
          {attachments.length > 0 && (
            <AttachmentPanel
              compact
              attachments={attachments}
              onAdd={addDraftAttachment}
              onRemove={(attId) =>
                setAttachments((prev) => prev.filter((a) => a.id !== attId))
              }
            />
          )}
        </div>

        {/* 日程排期专属起止日期与时间段网格 */}
        {showScheduleFields && (
          <div
            className="px-3.5 py-2.5 space-y-2.5"
            style={{ borderTop: '0.5px solid var(--line)' }}
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-[11.5px] block" style={{ color: 'var(--text-3)' }}>
                  {t.startDateLabel}
                </label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="ap-input ap-din w-full h-[30px] text-[12.5px] py-0 px-2 rounded-[8px]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11.5px] block" style={{ color: 'var(--text-3)' }}>
                  {t.dueDateLabel}
                </label>
                <input
                  type="date"
                  value={due}
                  onChange={(e) => setDue(e.target.value)}
                  className="ap-input ap-din w-full h-[30px] text-[12.5px] py-0 px-2 rounded-[8px]"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                    {t.timeRangeLabel}
                  </label>
                  {(startTime || endTime) && (
                    <button
                      type="button"
                      onClick={() => {
                        setStartTime('');
                        setEndTime('');
                      }}
                      className="text-[11px] inline-flex items-center gap-0.5 hover:opacity-80"
                      style={{ color: 'var(--text-3)' }}
                    >
                      <X className="w-3 h-3" />
                      {zh ? '清空' : 'Clear'}
                    </button>
                  )}
                </div>
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => {
                    const nextStart = e.target.value;
                    setStartTime(nextStart);
                    if (!nextStart) setEndTime('');
                  }}
                  className="ap-input ap-din w-full h-[30px] text-[12.5px] py-0 px-2 rounded-[8px]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11.5px] block" style={{ color: 'var(--text-3)' }}>
                  &nbsp;
                </label>
                <input
                  type="time"
                  disabled={!startTime}
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="ap-input ap-din w-full h-[30px] text-[12.5px] py-0 px-2 rounded-[8px] disabled:opacity-45"
                />
              </div>
            </div>
          </div>
        )}

        {/* 底部统一属性与提交操作栏 */}
        <div
          className="px-3.5 py-2 flex items-center justify-between gap-2 flex-wrap"
          style={{ borderTop: '0.5px solid var(--line)' }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <button
              type="button"
              onClick={cyclePrio}
              title={t.prioLabel}
              className="ap-din h-[26px] px-2.5 rounded-[7px] text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 ap-ease"
              style={{
                background: PRIO_COLORS[prio].soft,
                color: PRIO_COLORS[prio].color,
              }}
            >
              <span
                className="w-[7px] h-[7px] rounded-full"
                style={{ background: PRIO_COLORS[prio].color }}
              />
              {prioLabels[prio]}
            </button>

            {showStatusSelect && (
              <GlassSelect
                value={status}
                onChange={(nextVal) => setStatus(nextVal as TaskStatus)}
                ariaLabel={t.taskStatusLabel}
                size="xs"
                menuMinWidth={136}
                options={statusOptions}
              />
            )}

            <GlassSelect
              value={projectId}
              onChange={setProjectId}
              ariaLabel={t.projectLabel}
              size="xs"
              menuMinWidth={168}
              className="max-w-[148px]"
              options={projectOptions}
            />

            {!showScheduleFields && (
              <input
                type="date"
                value={due}
                onChange={(e) => setDue(e.target.value)}
                aria-label={t.dueDateLabel}
                className="ap-input ap-din h-[26px] py-0 px-2 text-[12px] w-[124px] rounded-[7px]"
              />
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="ap-btn h-[28px] px-3 rounded-full text-[12px]"
              >
                {t.cancel}
              </button>
            )}
            <button
              type="submit"
              disabled={!hasDraft}
              className="ap-btn ap-btn-primary h-[28px] px-3.5 rounded-full text-[12px] disabled:opacity-45"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.add}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
