import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowUpRight,
  BookOpen,
  Check,
  CheckSquare,
  Lightbulb,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { isActive, type Attachment, type Lang, type Note } from '@/domain/types';
import { toggleMarkdownTaskItem } from '@/domain/markdown';
import { formatClock } from '@/domain/date';
import { getDict } from '@/i18n';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { hasOpenDialog, isImeComposing } from '@/hooks/useDialogA11y';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import { EmptyState } from '@/components/EmptyState';
import { ConfirmDialog } from '@/components/Dialogs';
import { ConsolidateNotesModal } from '@/components/ConsolidateNotesModal';
import { AttachmentPanel } from '@/components/AttachmentPanel';
import { RichTextEditor } from '@/components/RichTextEditor';
import { RichTextView } from '@/components/RichTextView';

interface NoteCaptureCardProps {
  lang: Lang;
  onCreateNote: (text: string, rawTags: string, attachments: Attachment[]) => void;
}

/**
 * 顶部灵感快速录入卡片：独立托管输入正文、标签与草稿附件，
 * 避免编辑器每次击键触发下方灵感网格整体重渲染。
 */
const NoteCaptureCard = memo(function NoteCaptureCard({
  lang,
  onCreateNote,
}: NoteCaptureCardProps) {
  const t = getDict(lang);
  const [text, setText] = useState('');
  const [tags, setTags] = useState('');
  const [draftAttachments, setDraftAttachments] = useState<Attachment[]>([]);
  const formRef = useRef<HTMLFormElement | null>(null);

  // 响应 Cmd/Ctrl+N 语义新建事件，直接聚焦顶部灵感编辑器
  useEffect(() => {
    const onNewItem = () => {
      const editable = formRef.current?.querySelector<HTMLElement>('.ProseMirror');
      editable?.focus();
    };
    window.addEventListener('anchor:new-item', onNewItem);
    return () => window.removeEventListener('anchor:new-item', onNewItem);
  }, []);

  /** 提交新建灵感 */
  const submitNew = useCallback(
    (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (!text.trim() && draftAttachments.length === 0) return;
      onCreateNote(text.trim() || (draftAttachments[0]?.name ?? ''), tags, draftAttachments);
      setText('');
      setTags('');
      setDraftAttachments([]);
    },
    [draftAttachments, onCreateNote, tags, text],
  );

  return (
    <form ref={formRef} onSubmit={submitNew} className="ap-card p-4 space-y-3">
      <RichTextEditor
        value={text}
        onChange={setText}
        placeholder={t.notePh}
        minHeight={74}
        maxHeight={220}
        submitOnEnter
        onSubmit={() => submitNew()}
        onAddAttachment={(att) => setDraftAttachments((prev) => [...prev, att])}
        dropPriority={3}
      />
      <AttachmentPanel
        compact
        attachments={draftAttachments}
        onAdd={(att) => setDraftAttachments((prev) => [...prev, att])}
        onRemove={(attId) =>
          setDraftAttachments((prev) => prev.filter((a) => a.id !== attId))
        }
      />
      <div
        className="flex flex-wrap items-center gap-2.5 pt-2.5"
        style={{ borderTop: '1px solid var(--hairline-soft)' }}
      >
        <input
          type="text"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder={t.noteTagsPh}
          maxLength={120}
          className="ap-input flex-1 min-w-[200px] py-1.5 text-[13px]"
        />
        <button type="submit" className="ap-btn ap-btn-primary ap-btn-sm">
          <Plus className="w-3.5 h-3.5" />
          {t.noteSave}
        </button>
      </div>
    </form>
  );
});

interface NoteCardItemProps {
  note: Note;
  lang: Lang;
  today: string;
  batchMode: boolean;
  isEditing: boolean;
  isSelected: boolean;
  isHighlighted: boolean;
  editText: string;
  editTags: string;
  onEditTextChange: (val: string) => void;
  onEditTagsChange: (val: string) => void;
  onStartEdit: (note: Note) => void;
  onCancelEdit: () => void;
  onSaveEdit: () => void;
  onToggleSelect: (id: string) => void;
  onToggleTagFilter: (tag: string) => void;
  onToggleTaskItem: (note: Note, idx: number) => void;
  onAddAttachment: (noteId: string, att: Attachment) => void;
  onRemoveAttachment: (noteId: string, attId: string) => void;
  onConsolidateSingle: (note: Note) => void;
  onConvertToTask: (id: string) => void;
  onRequestDelete: (id: string) => void;
}

/** 单条灵感卡片（记忆化 + 内容可见性裁剪，减少长灵感网格滚动渲染开销） */
const NoteCardItem = memo(function NoteCardItem({
  note,
  lang,
  today,
  batchMode,
  isEditing,
  isSelected,
  isHighlighted,
  editText,
  editTags,
  onEditTextChange,
  onEditTagsChange,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onToggleSelect,
  onToggleTagFilter,
  onToggleTaskItem,
  onAddAttachment,
  onRemoveAttachment,
  onConsolidateSingle,
  onConvertToTask,
  onRequestDelete,
}: NoteCardItemProps) {
  const t = getDict(lang);

  let cardStyle: React.CSSProperties | undefined;
  if (isSelected) {
    cardStyle = {
      borderColor: 'var(--accent)',
      boxShadow: '0 0 0 2px var(--accent-soft), var(--shadow-card)',
    };
  } else if (isHighlighted) {
    cardStyle = {
      borderColor: 'var(--accent)',
      boxShadow: '0 0 0 3px color-mix(in srgb, var(--accent) 32%, transparent), var(--shadow-card)',
    };
  }

  return (
    <div
      data-note-id={note.id}
      onClick={(e) => {
        if (!batchMode) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, a, input, textarea')) return;
        onToggleSelect(note.id);
      }}
      className={`ap-list-item-cv group ap-card ap-card-interactive p-4 flex flex-col justify-between gap-3 ${
        batchMode ? 'cursor-pointer select-none' : ''
      }`}
      style={cardStyle}
    >
      {isEditing ? (
        <div className="space-y-2.5">
          <RichTextEditor
            variant="input"
            value={editText}
            onChange={onEditTextChange}
            placeholder={t.richInspectorPh}
            minHeight={96}
            maxHeight={240}
            autoFocus
            onSubmit={onSaveEdit}
            dropPriority={6}
            onAddAttachment={(att) => onAddAttachment(note.id, att)}
          />
          <input
            type="text"
            value={editTags}
            onChange={(e) => onEditTagsChange(e.target.value)}
            placeholder={t.noteTagsPh}
            className="ap-input w-full py-1.5 text-[12.5px]"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={onCancelEdit}
              className="ap-btn ap-btn-sm"
            >
              <X className="w-3.5 h-3.5" />
              {t.cancel}
            </button>
            <button
              type="button"
              onClick={onSaveEdit}
              className="ap-btn ap-btn-primary ap-btn-sm"
            >
              <Check className="w-3.5 h-3.5" />
              {t.save}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-start gap-2.5">
            {batchMode && (
              <button
                type="button"
                onClick={() => onToggleSelect(note.id)}
                aria-label="Select note"
                className="mt-0.5 w-4 h-4 rounded-[4.5px] shrink-0 inline-flex items-center justify-center ap-ease"
                style={{
                  border: `1.5px solid ${isSelected ? 'var(--accent)' : 'var(--text-3)'}`,
                  background: isSelected ? 'var(--accent)' : 'transparent',
                  color: '#ffffff',
                }}
              >
                {isSelected && <Check className="w-3 h-3" strokeWidth={2.6} />}
              </button>
            )}
            <div
              onClick={() => {
                if (!batchMode) onStartEdit(note);
              }}
              className={`flex-1 min-w-0 ${batchMode ? 'cursor-pointer' : 'cursor-text'}`}
            >
              <RichTextView
                markdown={note.text}
                onToggleTaskItem={(idx) => onToggleTaskItem(note, idx)}
              />
            </div>
          </div>

          <AttachmentPanel
            compact
            attachments={note.attachments || []}
            onAdd={(att) => onAddAttachment(note.id, att)}
            onRemove={(attId) => onRemoveAttachment(note.id, attId)}
          />

          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {note.tags.map((tg) => (
                <button
                  key={tg}
                  type="button"
                  onClick={() => onToggleTagFilter(tg)}
                  className="ap-pill"
                  style={{
                    background: 'var(--accent-soft)',
                    color: 'var(--accent)',
                  }}
                >
                  #{tg}
                </button>
              ))}
            </div>

            <div
              className="flex items-center justify-between gap-2 pt-2.5"
              style={{ borderTop: '1px solid var(--hairline-soft)' }}
            >
              <span className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                {formatClock(note.createdAt, lang, today)}
              </span>
              {!batchMode && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onConsolidateSingle(note)}
                    title={t.noteConsolidateSingle}
                    className="ap-btn ap-btn-sm py-1 px-2 text-[11.5px]"
                  >
                    <BookOpen className="w-3.5 h-3.5" />
                    {t.noteConsolidateSingle}
                  </button>
                  <button
                    type="button"
                    onClick={() => onConvertToTask(note.id)}
                    title={t.convertToTask}
                    className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center ap-ease hover:bg-[var(--bg-subtle-hover)]"
                    style={{ color: 'var(--text-2)' }}
                  >
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRequestDelete(note.id)}
                    title={t.delete}
                    className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center opacity-0 group-hover:opacity-100 ap-ease hover:bg-[var(--status-red-soft)]"
                    style={{ color: 'var(--text-3)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
});

/** 灵感笔记主视图：支持顶部快录、标签检索、批量沉淀与渐进分批渲染 */
export function NotesView() {
  const {
    today,
    lang,
    notes,
    focusedNoteId,
    focusedNoteSeq,
    notesViewState,
    patchViewState,
    clearFocusedNote,
    addNote,
    updateNote,
    deleteNote,
    convertNoteToTask,
    addAttachment,
    removeAttachment,
    openDoc,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      today: s.today,
      lang: s.config.lang,
      notes: s.data.notes,
      focusedNoteId: s.focusedNoteId,
      focusedNoteSeq: s.focusedNoteSeq,
      notesViewState: s.viewState.notes,
      patchViewState: s.patchViewState,
      clearFocusedNote: s.clearFocusedNote,
      addNote: s.addNote,
      updateNote: s.updateNote,
      deleteNote: s.deleteNote,
      convertNoteToTask: s.convertNoteToTask,
      addAttachment: s.addAttachment,
      removeAttachment: s.removeAttachment,
      openDoc: s.openDoc,
      pushToast: s.pushToast,
    })),
  );
  const t = getDict(lang);

  const query = notesViewState.query;
  const tagFilter = notesViewState.activeTag;
  const setQuery = useCallback(
    (next: string) => patchViewState('notes', { query: next }),
    [patchViewState],
  );
  const setTagFilter = useCallback(
    (next: string | ((prev: string) => string)) => {
      const resolved = typeof next === 'function' ? next(useWorkbenchStore.getState().viewState.notes.activeTag) : next;
      patchViewState('notes', { activeTag: resolved });
    },
    [patchViewState],
  );
  const [highlightedNoteId, setHighlightedNoteId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [editTags, setEditTags] = useState('');
  // 用 ref 镜像当前编辑草稿，保证 saveEdit 引用稳定不击穿同屏其余 NoteCardItem 的 React.memo
  const editingIdRef = useRef<string | null>(null);
  const editTextRef = useRef('');
  const editTagsRef = useRef('');
  editingIdRef.current = editingId;
  editTextRef.current = editText;
  editTagsRef.current = editTags;
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [consolidateTargets, setConsolidateTargets] = useState<Note[] | null>(null);

  const activeNotes = useMemo(
    () =>
      notes
        .filter(isActive)
        .sort((a, b) => b.createdAt - a.createdAt),
    [notes],
  );

  const tagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const n of activeNotes) {
      for (const tg of n.tags) {
        map.set(tg, (map.get(tg) || 0) + 1);
      }
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [activeNotes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activeNotes.filter((n) => {
      if (tagFilter && !n.tags.includes(tagFilter)) return false;
      if (!q) return true;
      return (
        n.text.toLowerCase().includes(q) ||
        n.tags.some((tg) => tg.toLowerCase().includes(q))
      );
    });
  }, [activeNotes, tagFilter, query]);

  // 渐进分批渲染长灵感网格
  const {
    visibleItems: visibleNotes,
    hasMore: hasMoreNotes,
    totalCount: totalFilteredCount,
    visibleCount: visibleNotesCount,
    showAll: showAllNotes,
    sentinelRef: notesSentinelRef,
  } = useProgressiveList(filtered, {
    initialSize: 60,
    step: 60,
    resetKey: `${tagFilter}:${query}`,
  });

  /** 提交顶部灵感录入卡创建新灵感 */
  const handleCreateNote = useCallback(
    (text: string, rawTags: string, attachments: Attachment[]) => {
      addNote(text, rawTags, attachments);
    },
    [addNote],
  );

  /** 进入指定灵感卡片的行内编辑模式 */
  const startEdit = useCallback((n: Note) => {
    setEditingId(n.id);
    setEditText(n.text);
    setEditTags(n.tags.join(', '));
  }, []);

  /** 取消当前灵感卡片的行内编辑 */
  const cancelEdit = useCallback(() => {
    setEditingId(null);
  }, []);

  /** 保存当前行内编辑的灵感内容与标签（从 ref 读取草稿保持回调稳定，防止编辑击键重渲染全部卡片） */
  const saveEdit = useCallback(() => {
    const id = editingIdRef.current;
    const text = editTextRef.current;
    if (!id || !text.trim()) return;
    updateNote(id, text, editTagsRef.current);
    setEditingId(null);
  }, [updateNote]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedNotes = useMemo(
    () => activeNotes.filter((n) => selectedIdSet.has(n.id)),
    [activeNotes, selectedIdSet],
  );

  /** 批量模式下切换单条灵感的勾选状态 */
  const toggleSelectNote = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  /** 点击卡片标签时切换对应标签筛选 */
  const handleToggleTagFilter = useCallback((tg: string) => {
    setTagFilter((prev) => (prev === tg ? '' : tg));
  }, []);

  /** 直接切换灵感正文内嵌复选框的完成状态 */
  const handleToggleTaskItem = useCallback(
    (note: Note, idx: number) => {
      if (batchMode) return;
      const updated = toggleMarkdownTaskItem(note.text, idx);
      if (updated !== note.text) {
        updateNote(note.id, updated, note.tags.join(', '));
      }
    },
    [batchMode, updateNote],
  );

  /** 为指定灵感卡片新增附件 */
  const handleAddNoteAttachment = useCallback(
    (noteId: string, att: Attachment) => {
      addAttachment('note', noteId, att);
    },
    [addAttachment],
  );

  /** 移除指定灵感卡片上的单个附件 */
  const handleRemoveNoteAttachment = useCallback(
    (noteId: string, attId: string) => {
      removeAttachment('note', noteId, attId);
    },
    [removeAttachment],
  );

  /** 打开单条灵感的沉淀到知识库弹窗 */
  const handleConsolidateSingle = useCallback((note: Note) => {
    setConsolidateTargets([note]);
  }, []);

  /** 请求删除单条灵感并弹出二次确认 */
  const handleRequestDelete = useCallback((id: string) => {
    setDeleteId(id);
  }, []);

  const toggleBatchMode = () => {
    setBatchMode((prev) => {
      if (prev) setSelectedIds([]);
      else setEditingId(null);
      return !prev;
    });
  };

  // 响应从搜索面板或日程跳转定位指定灵感卡片：自动解除遮挡筛选、展开渐进列表并平滑滚动高亮
  useEffect(() => {
    if (!focusedNoteId) return;
    const targetExists = activeNotes.some((n) => n.id === focusedNoteId);
    if (!targetExists) {
      clearFocusedNote();
      return;
    }
    const inFiltered = filtered.some((n) => n.id === focusedNoteId);
    if (!inFiltered) {
      if (query || tagFilter) {
        patchViewState('notes', { query: '', activeTag: '' });
      }
      return;
    }
    const inVisible = visibleNotes.some((n) => n.id === focusedNoteId);
    if (!inVisible) {
      showAllNotes();
      return;
    }
    let highlightTimer: ReturnType<typeof setTimeout> | null = null;
    const rafId = requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(focusedNoteId)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightedNoteId(focusedNoteId);
      clearFocusedNote();
      highlightTimer = setTimeout(() => {
        setHighlightedNoteId((cur) => (cur === focusedNoteId ? null : cur));
      }, 2500);
    });
    return () => {
      cancelAnimationFrame(rafId);
      if (highlightTimer) clearTimeout(highlightTimer);
    };
  }, [
    focusedNoteId,
    focusedNoteSeq,
    activeNotes,
    filtered,
    visibleNotes,
    query,
    tagFilter,
    patchViewState,
    showAllNotes,
    clearFocusedNote,
  ]);

  useEffect(() => {
    if (!batchMode || consolidateTargets) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e) || hasOpenDialog()) return;
      if (e.key === 'Escape') {
        setBatchMode(false);
        setSelectedIds([]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [batchMode, consolidateTargets]);

  return (
    <div className="relative h-full flex flex-col overflow-hidden">
      {/* Scroll-Behind Frosted Header (cards blur smoothly beneath on scroll) */}
      <header
        data-tauri-drag-region="deep"
        className="absolute top-0 inset-x-0 z-20 shrink-0 px-7 pt-5 pb-3.5 select-none ap-header-glass"
      >
        <div className="max-w-[960px] mx-auto flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-[22px] font-semibold tracking-[-0.025em] leading-[1.25]">
              {t.notesTitle}
            </h1>
            <p className="text-[12.5px] mt-0.5" style={{ color: 'var(--text-2)' }}>
              {t.notesSub(activeNotes.length, tagCounts.length)}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {activeNotes.length > 0 && (
              <button
                type="button"
                onClick={toggleBatchMode}
                className={`ap-btn ap-btn-sm ${batchMode ? 'ap-btn-primary' : ''}`}
              >
                <CheckSquare className="w-3.5 h-3.5" />
                {batchMode ? t.noteCancelSelect : t.noteBatchSelect}
              </button>
            )}
            <div className="relative w-[220px]">
              <Search
                className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: 'var(--text-3)' }}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t.noteSearchPh}
                className="ap-input w-full pl-8 py-1.5 text-[12.5px]"
              />
            </div>
          </div>
        </div>
      </header>

      <div className={`flex-1 min-h-0 overflow-y-auto px-7 pt-[96px] ${batchMode ? 'pb-24' : 'pb-8'}`}>
        <div className="max-w-[960px] mx-auto space-y-5">
          {/* Capture Card */}
          <NoteCaptureCard lang={lang} onCreateNote={handleCreateNote} />

          {/* Tag Filter Chips */}
          {tagCounts.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => setTagFilter('')}
                className="ap-pill ap-ease"
                style={{
                  background: !tagFilter ? 'var(--accent)' : 'var(--bg-subtle)',
                  color: !tagFilter ? '#fff' : 'var(--text-2)',
                }}
              >
                {t.all} {activeNotes.length}
              </button>
              {tagCounts.map(([tag, cnt]) => {
                const on = tagFilter === tag;
                return (
                  <button
                    key={tag}
                    type="button"
                    onClick={() => setTagFilter(on ? '' : tag)}
                    className="ap-pill ap-ease"
                    style={{
                      background: on ? 'var(--accent)' : 'var(--bg-subtle)',
                      color: on ? '#fff' : 'var(--text-2)',
                    }}
                  >
                    #{tag} {cnt}
                  </button>
                );
              })}
            </div>
          )}

          {/* Notes Grid */}
          {filtered.length === 0 ? (
            <div className="ap-card">
              <EmptyState
                icon={<Lightbulb className="w-8 h-8" strokeWidth={1.5} />}
                title={t.emptyNotes}
              />
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {visibleNotes.map((note) => {
                  const isEditing = !batchMode && editingId === note.id;
                  const isSelected = batchMode && selectedIdSet.has(note.id);
                  return (
                    <NoteCardItem
                      key={note.id}
                      note={note}
                      lang={lang}
                      today={today}
                      batchMode={batchMode}
                      isEditing={isEditing}
                      isSelected={isSelected}
                      isHighlighted={highlightedNoteId === note.id}
                      editText={isEditing ? editText : ''}
                      editTags={isEditing ? editTags : ''}
                      onEditTextChange={setEditText}
                      onEditTagsChange={setEditTags}
                      onStartEdit={startEdit}
                      onCancelEdit={cancelEdit}
                      onSaveEdit={saveEdit}
                      onToggleSelect={toggleSelectNote}
                      onToggleTagFilter={handleToggleTagFilter}
                      onToggleTaskItem={handleToggleTaskItem}
                      onAddAttachment={handleAddNoteAttachment}
                      onRemoveAttachment={handleRemoveNoteAttachment}
                      onConsolidateSingle={handleConsolidateSingle}
                      onConvertToTask={convertNoteToTask}
                      onRequestDelete={handleRequestDelete}
                    />
                  );
                })}
              </div>

              {hasMoreNotes && (
                <div ref={notesSentinelRef} className="flex items-center justify-center py-2">
                  <button
                    type="button"
                    onClick={showAllNotes}
                    className="ap-btn ap-btn-sm text-[12px]"
                  >
                    {t.listShowingCount(visibleNotesCount, totalFilteredCount)}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* L3 Floating Multi-Select Action Bar (outside scroll container for 60fps backdrop blur) */}
      {batchMode && (
        <div className="absolute bottom-5 inset-x-0 z-20 px-7 pointer-events-none">
          <div className="max-w-[960px] mx-auto pointer-events-auto px-4 py-2.5 rounded-[14px] ap-glass-float flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {t.noteSelectedCount(selectedNotes.length)}
              </span>
              <button
                type="button"
                onClick={() => {
                  const filteredIds = filtered.map((n) => n.id);
                  const allSelected =
                    filteredIds.length > 0 && filteredIds.every((id) => selectedIdSet.has(id));
                  if (allSelected) {
                    setSelectedIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
                  } else {
                    setSelectedIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
                  }
                }}
                className="text-[12px] font-medium px-2 py-1 rounded-[8px] hover:bg-[var(--bg-subtle-hover)]"
                style={{ color: 'var(--accent)' }}
              >
                {t.noteSelectAllFiltered}
              </button>
              {selectedNotes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-[12px] font-medium px-2 py-1 rounded-[8px] hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--text-3)' }}
                >
                  {t.noteClearSelection}
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setBatchMode(false);
                  setSelectedIds([]);
                }}
                className="ap-btn ap-btn-sm"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={selectedNotes.length === 0}
                onClick={() => setConsolidateTargets(selectedNotes)}
                className="ap-btn ap-btn-primary ap-btn-sm disabled:opacity-45 disabled:cursor-not-allowed"
              >
                <BookOpen className="w-3.5 h-3.5" />
                {t.noteConsolidateBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConsolidateNotesModal
        notes={consolidateTargets}
        onClose={() => setConsolidateTargets(null)}
        onSuccess={(createdRelPath) => {
          setConsolidateTargets(null);
          setBatchMode(false);
          setSelectedIds([]);
          pushToast(t.noteConsolidatedToast(createdRelPath), 'ok', {
            label: t.noteOpenInKb,
            onClick: () => openDoc(createdRelPath),
          });
        }}
      />

      <ConfirmDialog
        open={!!deleteId}
        title={t.delete}
        body={lang === 'zh' ? '确定删除这条灵感？' : 'Delete this note?'}
        confirmLabel={t.delete}
        cancelLabel={t.cancel}
        danger
        onConfirm={() => {
          if (deleteId) deleteNote(deleteId);
          setDeleteId(null);
        }}
        onCancel={() => setDeleteId(null)}
      />
    </div>
  );
}
