import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  CheckSquare,
  FolderKanban,
  Inbox,
  Kanban,
  LayoutGrid,
  Columns3,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  isActive,
  type Project,
  type ProjectColor,
  type Task,
} from '@/domain/types';
import {
  getProjectColorMeta,
  pickNextProjectColor,
  PROJECT_COLOR_PALETTE,
} from '@/domain/projectColor';
import { humanDate } from '@/domain/date';
import { getTaskDisplayTitle } from '@/domain/taskContent';
import { getDict, taskStatusLabel } from '@/i18n';
import { useWorkbenchStore, type ProjectViewModeKey } from '@/store/workbenchStore';
import { isImeComposing, useDialogA11y } from '@/hooks/useDialogA11y';
import { CircularCheck, PRIO_COLORS } from '@/components/CircularCheck';
import { InspectorDrawer } from '@/components/InspectorDrawer';
import { PageHeader } from '@/components/PageHeader';
import { STATUS_COLORS, TaskInspector } from '@/components/TaskInspector';
import { SegmentedControl } from '@/components/SegmentedControl';
import { EmptyState } from '@/components/EmptyState';
import { ChoiceDialog, ConfirmDialog } from '@/components/Dialogs';
import { AttachmentBadges } from '@/components/AttachmentPanel';

type ProjectViewMode = ProjectViewModeKey;

const VIEW_MODE_KEY = 'anchor_projects_view_mode_v1';

export function ProjectsView() {
  const {
    today,
    lang,
    tasks,
    projects,
    inspector,
    projectsViewState,
    patchViewState,
    openInspector,
    setView,
    setTaskProjectFilter,
    addProject,
    updateProject,
    deleteProject,
    updateTask,
    toggleTask,
  } = useWorkbenchStore(
    useShallow((s) => ({
      today: s.today,
      lang: s.config.lang,
      tasks: s.data.tasks,
      projects: s.data.projects,
      inspector: s.inspector,
      projectsViewState: s.viewState.projects,
      patchViewState: s.patchViewState,
      openInspector: s.openInspector,
      setView: s.setView,
      setTaskProjectFilter: s.setTaskProjectFilter,
      addProject: s.addProject,
      updateProject: s.updateProject,
      deleteProject: s.deleteProject,
      updateTask: s.updateTask,
      toggleTask: s.toggleTask,
    })),
  );

  const t = getDict(lang);

  const viewMode = projectsViewState.viewMode;
  const searchQuery = projectsViewState.searchQuery;
  const showDone = projectsViewState.showDone;
  const setSearchQuery = (next: string) => patchViewState('projects', { searchQuery: next });
  const setShowDone = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved =
      typeof next === 'function'
        ? next(useWorkbenchStore.getState().viewState.projects.showDone)
        : next;
    patchViewState('projects', { showDone: resolved });
  };

  // Project create modal state
  const [creatingProject, setCreatingProject] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState<ProjectColor>('blue');
  useDialogA11y(creatingProject, () => setCreatingProject(false));

  // Cross-project drag-and-drop state
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [dragOverColKey, setDragOverColKey] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<{ project: Project; linkedCount: number } | null>(
    null,
  );

  const setViewMode = (next: ProjectViewMode) => {
    patchViewState('projects', { viewMode: next });
    try {
      localStorage.setItem(VIEW_MODE_KEY, next);
    } catch {
      // ignore
    }
  };

  // 响应 Cmd/Ctrl+N 语义新建事件，打开内联项目创建条
  useEffect(() => {
    const onNewItem = () => {
      const count = useWorkbenchStore.getState().data.projects.filter(isActive).length;
      setNewColor(pickNextProjectColor(count));
      setNewName('');
      setCreatingProject(true);
    };
    window.addEventListener('anchor:new-item', onNewItem);
    return () => window.removeEventListener('anchor:new-item', onNewItem);
  }, []);

  const activeProjects = useMemo(() => projects.filter(isActive), [projects]);
  const activeTasks = useMemo(() => tasks.filter(isActive), [tasks]);

  const linkedTasksCount = useMemo(
    () => activeTasks.filter((k) => !!k.projectId).length,
    [activeTasks],
  );

  const selectedProject =
    inspector?.kind === 'project'
      ? activeProjects.find((p) => p.id === inspector.id) || null
      : null;

  const selectedTask =
    inspector?.kind === 'task'
      ? activeTasks.find((k) => k.id === inspector.id) || null
      : null;

  const q = searchQuery.trim().toLowerCase();

  const tasksByProject = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const k of activeTasks) {
      const key = k.projectId || '__none';
      const arr = map.get(key);
      if (arr) arr.push(k);
      else map.set(key, [k]);
    }
    for (const [key, list] of map.entries()) {
      list.sort((a, b) => {
        if (a.done !== b.done) return a.done ? 1 : -1;
        if (a.prio !== b.prio) return a.prio - b.prio;
        return (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99');
      });
      map.set(key, list);
    }
    return map;
  }, [activeTasks]);

  const visibleProjects = useMemo(() => {
    if (!q) return activeProjects;
    return activeProjects.filter((p) => {
      if (p.name.toLowerCase().includes(q)) return true;
      const list = tasksByProject.get(p.id) || [];
      return list.some(
        (k) =>
          k.title.toLowerCase().includes(q) ||
          getTaskDisplayTitle(k, lang).toLowerCase().includes(q) ||
          k.note.toLowerCase().includes(q),
      );
    });
  }, [activeProjects, tasksByProject, q, lang]);

  const uncategorizedTasks = useMemo(() => {
    const raw = tasksByProject.get('__none') || [];
    return raw.filter((k) => {
      if (!showDone && k.done) return false;
      if (
        q &&
        !k.title.toLowerCase().includes(q) &&
        !getTaskDisplayTitle(k, lang).toLowerCase().includes(q) &&
        !k.note.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [tasksByProject, showDone, q, lang]);

  const openCreator = () => {
    setNewColor(pickNextProjectColor(activeProjects.length));
    setNewName('');
    setCreatingProject(true);
  };

  const handleCreateProject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    addProject({ name: newName, color: newColor });
    setNewName('');
    setCreatingProject(false);
  };

  const askDelete = (project: Project) => {
    const linkedCount = (tasksByProject.get(project.id) || []).length;
    setDeleteTarget({ project, linkedCount });
  };

  const handleDropOnProject = (targetKey: string, e: React.DragEvent) => {
    e.preventDefault();
    const taskId = e.dataTransfer.getData('text/anchor-task-id') || draggingTaskId;
    setDragOverColKey(null);
    setDraggingTaskId(null);
    if (!taskId) return;
    const nextProjectId = targetKey === '__none' ? '' : targetKey;
    const task = activeTasks.find((k) => k.id === taskId);
    if (!task || task.projectId === nextProjectId) return;
    updateTask(taskId, { projectId: nextProjectId });
  };

  const renderBoardTaskCard = (task: Task) => {
    const overdue = !task.done && !!task.due && task.due < today;
    const selected = selectedTask?.id === task.id;
    const isDragging = draggingTaskId === task.id;
    let cardTitleColor = 'var(--text-1)';
    if (task.done) {
      cardTitleColor = 'var(--text-3)';
    } else if (overdue) {
      cardTitleColor = 'var(--status-red)';
    }

    return (
      <div
        key={task.id}
        data-project-card="true"
        draggable
        onDragStart={(e) => {
          setDraggingTaskId(task.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/anchor-task-id', task.id);
        }}
        onDragEnd={() => {
          setDraggingTaskId(null);
          setDragOverColKey(null);
        }}
        onClick={() => openInspector({ kind: 'task', id: task.id })}
        className="ap-subcard ap-card-interactive p-3 cursor-pointer select-none space-y-2"
        style={{
          background: selected ? 'var(--accent-soft)' : undefined,
          borderColor: selected ? 'var(--accent)' : undefined,
          opacity: isDragging ? 0.4 : 1,
        }}
      >
        <div className="flex items-start gap-2">
          <div className="mt-0.5">
            <CircularCheck
              checked={task.done}
              prio={task.prio}
              size={16}
              onChange={() => toggleTask(task.id)}
              ariaLabel={t.markDone}
            />
          </div>
          <span
            className="flex-1 text-[13px] font-medium leading-snug break-words"
            style={{
              color: cardTitleColor,
              textDecoration: task.done ? 'line-through' : 'none',
            }}
          >
            {getTaskDisplayTitle(task, lang)}
          </span>
        </div>

        {(task.due || (!task.done && (task.status === 'doing' || task.status === 'confirm')) || task.attachments.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 pl-6">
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
            {task.due && (
              <span
                className="ap-pill"
                style={{
                  background: overdue ? 'var(--status-red-soft)' : 'var(--bg-subtle)',
                  color: overdue ? 'var(--status-red)' : 'var(--text-3)',
                }}
              >
                {humanDate(task.due, lang, today)}
              </span>
            )}
            <AttachmentBadges attachments={task.attachments} />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="relative flex h-full min-w-0 overflow-hidden">
      <div
        className="flex-1 min-w-0 flex flex-col overflow-hidden"
        onClick={(e) => {
          if (!selectedTask && !selectedProject) return;
          const target = e.target as HTMLElement | null;
          if (
            target?.closest(
              '[data-project-card], button, input, select, textarea, a, [role="button"]',
            )
          ) {
            return;
          }
          openInspector(null);
        }}
      >
        <PageHeader
          title={t.projectsTitle}
          metrics={[
            { value: activeProjects.length, label: lang === 'zh' ? '个项目' : 'projects' },
            { value: linkedTasksCount, label: lang === 'zh' ? '条待办' : 'tasks' },
          ]}
          center={
            <SegmentedControl<ProjectViewMode>
              value={viewMode}
              onChange={setViewMode}
              options={[
                { value: 'board', label: t.projViewBoard },
                { value: 'grid', label: t.projViewGrid },
              ]}
            />
          }
          actions={
            <button
              type="button"
              onClick={openCreator}
              className="ap-btn ap-btn-primary h-[36px] px-4 rounded-full shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              {t.newProject}
            </button>
          }
          subbar={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-[220px]">
                <Search
                  className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: 'var(--text-3)' }}
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t.projSearchPh}
                  className="ap-input w-full pl-8 pr-7 py-1.5 text-[12.5px] rounded-full"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2"
                    style={{ color: 'var(--text-3)' }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setShowDone((v) => !v)}
                className="ap-btn ap-btn-sm rounded-full"
                style={{
                  background: showDone ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                  color: showDone ? 'var(--accent)' : 'var(--text-2)',
                }}
              >
                <CheckSquare className="w-3.5 h-3.5" />
                {t.projShowDone}
              </button>
            </div>
          }
        />

        {/* Main Content: Board Columns OR Compact Overview Grid */}
        {activeProjects.length === 0 ? (
          <div className="flex-1 p-7">
            <div className="ap-card">
              <EmptyState
                icon={<FolderKanban className="w-8 h-8" strokeWidth={1.5} />}
                title={t.emptyProjects}
                action={
                  <button
                    type="button"
                    onClick={openCreator}
                    className="ap-btn ap-btn-primary ap-btn-sm"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {t.newProject}
                  </button>
                }
              />
            </div>
          </div>
        ) : viewMode === 'board' ? (
          /* MODE A: HORIZONTAL MULTI-PROJECT KANBAN BOARD */
          <div className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden px-7 py-4">
            <div className="flex items-start gap-4 h-full">
              {visibleProjects.map((project) => {
                const c = getProjectColorMeta(project);
                const allProjTasks = tasksByProject.get(project.id) || [];
                const totalCnt = allProjTasks.length;
                const doneCnt = allProjTasks.filter((k) => k.done).length;
                const pct = totalCnt ? Math.round((doneCnt / totalCnt) * 100) : 0;

                const visibleTasks = allProjTasks.filter((k) => {
                  if (!showDone && k.done) return false;
                  if (
                    q &&
                    !project.name.toLowerCase().includes(q) &&
                    !k.title.toLowerCase().includes(q) &&
                    !getTaskDisplayTitle(k, lang).toLowerCase().includes(q) &&
                    !k.note.toLowerCase().includes(q)
                  ) {
                    return false;
                  }
                  return true;
                });

                const isDropTarget = dragOverColKey === project.id;
                const isSelectedProj = selectedProject?.id === project.id;

                return (
                  <div
                    key={project.id}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (dragOverColKey !== project.id) setDragOverColKey(project.id);
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        setDragOverColKey((prev) => (prev === project.id ? null : prev));
                      }
                    }}
                    onDrop={(e) => handleDropOnProject(project.id, e)}
                    className="w-[316px] shrink-0 max-h-full flex flex-col rounded-[14px] overflow-hidden ap-ease"
                    style={{
                      background: isDropTarget
                        ? 'color-mix(in srgb, var(--accent) 8%, transparent)'
                        : 'var(--surface)',
                      border: isDropTarget
                        ? '1.5px dashed var(--accent)'
                        : isSelectedProj
                          ? `1px solid ${c.dot}`
                          : '0.5px solid var(--line)',
                    }}
                  >
                    {/* 2px 项目色纯色顶线（去渐变） */}
                    <div className="h-[2px] w-full shrink-0" style={{ background: c.dot }} />

                    {/* 列头：名称 + DIN 完成/总数 + 水位进度条（去渐变底与发光点） */}
                    <div className="px-3.5 pt-3 pb-2.5 space-y-2 shrink-0">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => openInspector({ kind: 'project', id: project.id })}
                          className="flex items-center gap-2 min-w-0 flex-1 text-left group"
                        >
                          <span
                            className="w-[8px] h-[8px] rounded-[2px] shrink-0"
                            style={{ background: c.dot }}
                          />
                          <h3 className="text-[14px] font-semibold truncate group-hover:underline">
                            {project.name}
                          </h3>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className="ap-din text-[12.5px] font-semibold"
                            style={{ color: 'var(--text-2)' }}
                          >
                            {doneCnt}/{totalCnt}
                          </span>
                          <button
                            type="button"
                            title={t.edit}
                            onClick={() => openInspector({ kind: 'project', id: project.id })}
                            className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--hover)]"
                            style={{ color: 'var(--text-3)' }}
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* 水位进度条 */}
                      <div
                        className="h-[3px] w-full rounded-full overflow-hidden"
                        style={{ background: 'var(--line)' }}
                      >
                        <div
                          className="h-full rounded-full transition-[width] duration-300"
                          style={{
                            width: `${pct}%`,
                            background: pct === 100 && totalCnt > 0 ? 'var(--status-green)' : c.dot,
                          }}
                        />
                      </div>
                    </div>

                    {/* Scrollable Cards */}
                    <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-3 space-y-2">
                      {visibleTasks.length === 0 ? (
                        <div
                          className="px-3 py-6 rounded-[10px] text-center text-[12px]"
                          style={{ color: 'var(--text-3)' }}
                        >
                          {totalCnt > 0 && !showDone ? t.projAllClear : t.projNoLinked}
                        </div>
                      ) : (
                        visibleTasks.map((task) => renderBoardTaskCard(task))
                      )}
                    </div>
                  </div>
                );
              })}

              {/* Optional Trailing Uncategorized Column (when uncategorized tasks exist or dragging) */}
              {(uncategorizedTasks.length > 0 || draggingTaskId) && (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dragOverColKey !== '__none') setDragOverColKey('__none');
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                      setDragOverColKey((prev) => (prev === '__none' ? null : prev));
                    }
                  }}
                  onDrop={(e) => handleDropOnProject('__none', e)}
                  className="w-[316px] shrink-0 max-h-full flex flex-col rounded-[14px] overflow-hidden ap-ease ap-glass-col"
                  style={{
                    background:
                      dragOverColKey === '__none'
                        ? 'var(--accent-soft)'
                        : 'color-mix(in srgb, var(--bg-column) 52%, transparent)',
                    border:
                      dragOverColKey === '__none'
                        ? '1.5px dashed var(--accent)'
                        : '1px dashed var(--hairline)',
                  }}
                >
                  <div className="px-3.5 py-3 flex items-center justify-between gap-2 shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <Inbox className="w-4 h-4 shrink-0" style={{ color: 'var(--text-3)' }} />
                      <h3 className="text-[14.5px] font-semibold truncate" style={{ color: 'var(--text-2)' }}>
                        {t.taskGroupUncategorized}
                      </h3>
                    </div>
                    <span
                      className="text-[11.5px] font-medium px-2 py-0.5 rounded-full"
                      style={{ background: 'var(--bg-subtle)', color: 'var(--text-3)' }}
                    >
                      {uncategorizedTasks.length}
                    </span>
                  </div>
                  <div className="flex-1 min-h-0 overflow-y-auto px-2.5 pb-3 space-y-2">
                    {uncategorizedTasks.map((task) => renderBoardTaskCard(task))}
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* MODE B: COMPACT MULTI-PROJECT OVERVIEW GRID */
          <div className="flex-1 min-h-0 overflow-y-auto px-7 py-4">
            {visibleProjects.length === 0 ? (
              <div className="ap-card">
                <EmptyState
                  icon={<Search className="w-8 h-8" strokeWidth={1.5} />}
                  title={lang === 'zh' ? '没有匹配的项目或待办' : 'No matching projects or tasks'}
                  action={
                    searchQuery ? (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="ap-btn ap-btn-sm"
                      >
                        {lang === 'zh' ? '清空搜索' : 'Clear search'}
                      </button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4 pb-6">
              {visibleProjects.map((project) => {
                const c = getProjectColorMeta(project);
                const allProjTasks = tasksByProject.get(project.id) || [];
                const totalCnt = allProjTasks.length;
                const todoCnt = allProjTasks.filter((k) => !k.done && k.status === 'todo').length;
                const doingCnt = allProjTasks.filter((k) => !k.done && k.status === 'doing').length;
                const confirmCnt = allProjTasks.filter((k) => !k.done && k.status === 'confirm').length;
                const doneCnt = allProjTasks.filter((k) => k.done).length;
                const overdueCnt = allProjTasks.filter((k) => !k.done && !!k.due && k.due < today).length;
                const pct = totalCnt ? Math.round((doneCnt / totalCnt) * 100) : 0;
                const previewCandidates = allProjTasks.filter((k) => {
                  if (!showDone && k.done) return false;
                  if (
                    q &&
                    !project.name.toLowerCase().includes(q) &&
                    !k.title.toLowerCase().includes(q) &&
                    !getTaskDisplayTitle(k, lang).toLowerCase().includes(q) &&
                    !k.note.toLowerCase().includes(q)
                  ) {
                    return false;
                  }
                  return true;
                });
                const openPreview = previewCandidates.slice(0, 3);

                return (
                  <div
                    key={project.id}
                    data-project-card="true"
                    onClick={() => openInspector({ kind: 'project', id: project.id })}
                    className="ap-card ap-card-interactive overflow-hidden flex flex-col cursor-pointer"
                    style={{
                      borderColor: selectedProject?.id === project.id ? c.dot : undefined,
                    }}
                  >
                    <div className="h-[3px] w-full" style={{ background: c.dot }} />
                    <div className="p-4 flex-1 flex flex-col gap-3.5">
                      {/* Header */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ background: c.dot }}
                          />
                          <h3 className="text-[14.5px] font-semibold tracking-[-0.015em] truncate">
                            {project.name}
                          </h3>
                        </div>
                        <div className="text-right shrink-0">
                          <span
                            className="ap-din text-[22px] font-bold leading-none"
                            style={{ color: pct === 100 && totalCnt > 0 ? 'var(--status-green)' : 'var(--text-1)' }}
                          >
                            {pct}%
                          </span>
                          <span className="ap-din text-[12px] ml-1.5" style={{ color: 'var(--text-3)' }}>
                            {doneCnt}/{totalCnt}
                          </span>
                        </div>
                      </div>

                      {/* 四态分布细条 */}
                      <div
                        className="h-[4px] w-full rounded-full overflow-hidden flex gap-[1px]"
                        style={{ background: 'var(--line)' }}
                      >
                        {totalCnt > 0 && (
                          <>
                            {doneCnt > 0 && (
                              <div
                                style={{
                                  width: `${(doneCnt / totalCnt) * 100}%`,
                                  background: 'var(--status-green)',
                                }}
                              />
                            )}
                            {confirmCnt > 0 && (
                              <div
                                style={{
                                  width: `${(confirmCnt / totalCnt) * 100}%`,
                                  background: 'var(--status-orange)',
                                }}
                              />
                            )}
                            {doingCnt > 0 && (
                              <div
                                style={{
                                  width: `${(doingCnt / totalCnt) * 100}%`,
                                  background: 'var(--status-sky)',
                                }}
                              />
                            )}
                          </>
                        )}
                      </div>

                      {/* 四态 DIN 计数与逾期红字 */}
                      <div className="flex flex-wrap items-center gap-3 text-[12px]" style={{ color: 'var(--text-3)' }}>
                        <span>
                          {t.statusTodo} <b className="ap-din" style={{ color: 'var(--text-2)' }}>{todoCnt}</b>
                        </span>
                        <span>
                          {t.statusDoing} <b className="ap-din" style={{ color: 'var(--status-sky)' }}>{doingCnt}</b>
                        </span>
                        {confirmCnt > 0 && (
                          <span>
                            {t.statusConfirm} <b className="ap-din" style={{ color: 'var(--status-orange)' }}>{confirmCnt}</b>
                          </span>
                        )}
                        {overdueCnt > 0 && (
                          <span className="ml-auto font-semibold" style={{ color: 'var(--status-red)' }}>
                            {t.segOverdue} <b className="ap-din">{overdueCnt}</b>
                          </span>
                        )}
                      </div>

                      {/* Open Tasks Preview */}
                      <div className="flex-1 space-y-1" onClick={(e) => e.stopPropagation()}>
                        {openPreview.length === 0 ? (
                          <div className="text-[12px] py-1" style={{ color: totalCnt > 0 ? 'var(--status-green)' : 'var(--text-3)' }}>
                            {totalCnt > 0 ? t.projAllClear : t.projNoLinked}
                          </div>
                        ) : (
                          openPreview.map((k) => (
                            <div
                              key={k.id}
                              onClick={() => openInspector({ kind: 'task', id: k.id })}
                              className="flex items-center gap-2 py-1 text-[12.5px] rounded-[6px] px-1 -mx-1 hover:bg-[var(--bg-subtle)] cursor-pointer"
                            >
                              <CircularCheck
                                checked={k.done}
                                prio={k.prio}
                                size={15}
                                onChange={() => toggleTask(k.id)}
                              />
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ background: PRIO_COLORS[k.prio].color }}
                              />
                              <span className="flex-1 truncate">{getTaskDisplayTitle(k, lang)}</span>
                              {k.due && (
                                <span
                                  className="text-[11px] shrink-0"
                                  style={{ color: k.due < today ? 'var(--status-red)' : 'var(--text-3)' }}
                                >
                                  {humanDate(k.due, lang, today)}
                                </span>
                              )}
                            </div>
                          ))
                        )}
                      </div>

                      {/* Card Footer Actions */}
                      <div
                        className="pt-2.5 flex items-center justify-end gap-1.5"
                        style={{ borderTop: '1px solid var(--hairline-soft)' }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setTaskProjectFilter(project.id);
                            setView('kanban');
                          }}
                          className="ap-btn ap-btn-sm py-1 px-2 text-[11.5px]"
                        >
                          <Kanban className="w-3 h-3" />
                          {t.projOpenKanban}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setTaskProjectFilter(project.id);
                            setView('tasks');
                          }}
                          className="text-[12px] font-medium px-1.5 hover:opacity-80"
                          style={{ color: 'var(--accent)' }}
                        >
                          {t.projOpenTasks}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            )}
          </div>
        )}
      </div>

      {/* Right Task Inspector (L3 overlay drawer) */}
      {selectedTask && <TaskInspector task={selectedTask} overlay />}

      {/* Right Minimal Project Inspector (L3 overlay drawer) */}
      {selectedProject && (
        <InspectorDrawer
          title={t.inspector}
          overlay
          onClose={() => openInspector(null)}
          footer={
            <button
              type="button"
              onClick={() => askDelete(selectedProject)}
              className="ap-btn ap-btn-danger w-full"
            >
              <Trash2 className="w-3.5 h-3.5" />
              {t.delete}
            </button>
          }
        >
          <div className="space-y-1.5">
            <label className="text-[12px] font-medium" style={{ color: 'var(--text-2)' }}>
              {t.projNamePh}
            </label>
            <input
              type="text"
              value={selectedProject.name}
              onChange={(e) => updateProject(selectedProject.id, { name: e.target.value })}
              className="ap-input w-full"
              maxLength={80}
            />
          </div>

          <div className="space-y-2">
            <label className="text-[12px] font-medium" style={{ color: 'var(--text-2)' }}>
              {t.projColorLabel}
            </label>
            <div className="grid grid-cols-4 gap-2">
              {PROJECT_COLOR_PALETTE.map((c) => {
                const active = getProjectColorMeta(selectedProject).key === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => updateProject(selectedProject.id, { color: c.key })}
                    className="px-2.5 py-2 rounded-[9px] text-[12px] font-medium flex items-center gap-2 ap-ease"
                    style={{
                      background: active ? c.soft : 'var(--bg-subtle)',
                      color: active ? c.dot : 'var(--text-2)',
                      boxShadow: active ? `inset 0 0 0 1.5px ${c.dot}` : 'none',
                    }}
                  >
                    <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: c.dot }} />
                    <span className="truncate">{lang === 'zh' ? c.labelZh : c.labelEn}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-2 space-y-2">
            <button
              type="button"
              onClick={() => {
                setTaskProjectFilter(selectedProject.id);
                setView('tasks');
              }}
              className="ap-btn w-full justify-center"
            >
              <Columns3 className="w-3.5 h-3.5" />
              {t.projOpenTasks}
            </button>
            <button
              type="button"
              onClick={() => {
                setTaskProjectFilter(selectedProject.id);
                setView('kanban');
              }}
              className="ap-btn w-full justify-center"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              {t.projOpenKanban}
            </button>
          </div>
        </InspectorDrawer>
      )}

      {/* 统一 G3 厚玻璃新建项目弹窗（与看板 / 日程新建风格一致） */}
      {creatingProject &&
        createPortal(
          (() => {
            const activeColorMeta =
              PROJECT_COLOR_PALETTE.find((c) => c.key === newColor) ?? PROJECT_COLOR_PALETTE[0];
            return (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center p-4"
                style={{ background: 'var(--backdrop-mask)' }}
                onClick={() => setCreatingProject(false)}
              >
                <div
                  role="dialog"
                  aria-modal="true"
                  className="w-full max-w-[440px] rounded-[18px] p-5 space-y-4 ap-lg ap-lg-thick"
                  style={{ boxShadow: 'var(--shadow-modal)' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-[9px] h-[9px] rounded-[2.5px] transition-colors duration-150"
                        style={{ background: activeColorMeta.dot }}
                      />
                      <h3 className="text-[15.5px] font-semibold" style={{ color: 'var(--text-1)' }}>
                        {t.newProject}
                      </h3>
                    </div>
                    <button
                      type="button"
                      aria-label={t.close}
                      onClick={() => setCreatingProject(false)}
                      className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                      style={{ color: 'var(--text-3)' }}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <form onSubmit={handleCreateProject} className="space-y-4">
                    <div className="space-y-1.5">
                      <label className="text-[12px] font-medium block" style={{ color: 'var(--text-2)' }}>
                        {lang === 'zh' ? '项目名称' : 'Project Name'}
                      </label>
                      <div
                        className="rounded-[12px] overflow-hidden transition-[border-color,box-shadow] duration-200"
                        style={{
                          background: 'var(--surface)',
                          border: '0.5px solid color-mix(in srgb, var(--accent) 52%, var(--line))',
                          boxShadow: '0 0 0 3px color-mix(in srgb, var(--accent) 12%, transparent)',
                        }}
                      >
                        <div
                          className="h-[2.5px] w-full transition-colors duration-200"
                          style={{ background: activeColorMeta.dot }}
                        />
                        <input
                          type="text"
                          value={newName}
                          onChange={(e) => setNewName(e.target.value)}
                          onKeyDown={(e) => {
                            if (isImeComposing(e)) return;
                            if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              setCreatingProject(false);
                            }
                          }}
                          placeholder={t.projNamePh}
                          maxLength={80}
                          autoFocus
                          className="w-full px-3.5 py-2.5 bg-transparent border-0 outline-none text-[14px] font-medium placeholder:text-[var(--text-4)]"
                          style={{ color: 'var(--text-1)' }}
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="font-medium" style={{ color: 'var(--text-2)' }}>
                          {t.projColorLabel}
                        </span>
                        <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                          {lang === 'zh' ? activeColorMeta.labelZh : activeColorMeta.labelEn}
                        </span>
                      </div>
                      <div className="flex items-center gap-2.5 flex-wrap" role="radiogroup" aria-label={t.projColorLabel}>
                        {PROJECT_COLOR_PALETTE.map((c) => {
                          const active = newColor === c.key;
                          return (
                            <button
                              key={c.key}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              aria-label={lang === 'zh' ? c.labelZh : c.labelEn}
                              onClick={() => setNewColor(c.key)}
                              className="w-7 h-7 rounded-full inline-flex items-center justify-center transition-transform duration-150 cursor-pointer hover:scale-105"
                              style={{
                                background: active
                                  ? `color-mix(in srgb, ${c.dot} 18%, transparent)`
                                  : 'transparent',
                                border: active ? `1.5px solid ${c.dot}` : '1.5px solid transparent',
                              }}
                            >
                              <span
                                className="w-[15px] h-[15px] rounded-full"
                                style={{ background: c.dot }}
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setCreatingProject(false)}
                        className="ap-btn h-[32px] px-3.5 rounded-full text-[12.5px]"
                      >
                        {t.cancel}
                      </button>
                      <button
                        type="submit"
                        disabled={!newName.trim()}
                        className="ap-btn ap-btn-primary h-[32px] px-4 rounded-full text-[12.5px] disabled:opacity-45"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        {t.create}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            );
          })(),
          document.body,
        )}

      {/* Cascade Delete Dialog */}
      {deleteTarget && deleteTarget.linkedCount > 0 && (
        <ChoiceDialog<'keep' | 'deleteAll'>
          open
          title={t.projDelChoiceTitle}
          body={t.projDelChoiceBody(deleteTarget.project.name, deleteTarget.linkedCount)}
          cancelLabel={t.cancel}
          options={[
            { value: 'keep', label: t.projKeepChildren, primary: true },
            { value: 'deleteAll', label: t.projDeleteAll, danger: true },
          ]}
          onSelect={(mode) => {
            deleteProject(deleteTarget.project.id, mode);
            setDeleteTarget(null);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {deleteTarget && deleteTarget.linkedCount === 0 && (
        <ConfirmDialog
          open
          title={t.projDelChoiceTitle}
          body={
            lang === 'zh'
              ? `确定删除项目「${deleteTarget.project.name}」？`
              : `Delete project "${deleteTarget.project.name}"?`
          }
          confirmLabel={t.delete}
          cancelLabel={t.cancel}
          danger
          onConfirm={() => {
            deleteProject(deleteTarget.project.id, 'keep');
            setDeleteTarget(null);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
