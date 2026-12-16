import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import {
  BookMarked,
  CheckSquare,
  Download,
  ExternalLink,
  FileText,
  ImagePlus,
  Loader2,
  Plus,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import type { Attachment, Lang, Note, Task } from '@/domain/types';
import {
  buildConsolidatedNotesMarkdown,
  resolveUniqueDocRelPath,
  suggestConsolidatedDocTitle,
  type DocEntry,
} from '@/domain/docs';
import { markdownToHtml } from '@/domain/markdown';
import {
  attachmentRelPathToMobileThumbUrl,
  attachmentRelPathToMobileUrl,
} from '@/domain/mobileSync';
import { buildTaskFieldsFromContent } from '@/domain/taskContent';
import { shiftDate } from '@/domain/date';
import { useProgressiveList } from '@/hooks/useProgressiveList';
import { formatMobileApiError, mobileApi } from './api';
import type { MobileConfirmOptions } from './MobileConfirmDialog';

/** 校验外链协议是否安全（仅允许 http / https） */
function safeHttpUrl(raw?: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

interface MobileNotesTabProps {
  lang: Lang;
  today: string;
  notes: Note[];
  docsTree: DocEntry[];
  externalOpenNoteId?: string | null;
  onConsumeExternalOpenNote?: () => void;
  onNoteSaved: (note: Note) => void;
  onNoteDeleted: (note: Note) => void;
  onTaskCreated: (task: Task) => void;
  onRefreshDocsTree: () => Promise<void>;
  onOpenDocInKnowledge: (relPath: string) => void;
  onPreviewImage: (url: string) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  requestConfirm: (options: MobileConfirmOptions) => Promise<boolean>;
  onEditorOpenChange?: (open: boolean) => void;
  backHandlerRef?: MutableRefObject<(() => void) | null>;
}

/** 格式化灵感创建时间（时:分，用于按天分组后的单条时间） */
function formatNoteClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** 提取灵感本地 YYYY-MM-DD 日期键，用于按天时间流分组 */
function noteLocalDateKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 生成按天分组的小节标题（今天 / 昨天 / 日期串） */
function formatDaySectionLabel(dayKey: string, today: string, zh: boolean): string {
  const yesterday = shiftDate(today, -1);
  if (dayKey === today) {
    return zh ? `今天 · ${dayKey.slice(5)}` : `Today · ${dayKey.slice(5)}`;
  }
  if (dayKey === yesterday) {
    return zh ? `昨天 · ${dayKey.slice(5)}` : `Yesterday · ${dayKey.slice(5)}`;
  }
  return dayKey;
}

/** 解析移动端灵感编辑器标题 */
function resolveEditorTitle(editing: boolean, zh: boolean): string {
  if (editing) {
    return zh ? '编辑灵感' : 'Edit Note';
  }
  return zh ? '记一条灵感' : 'New Note';
}

interface MobileNoteCardProps {
  note: Note;
  zh: boolean;
  onEdit: (note: Note) => void;
  onPreviewImage: (url: string) => void;
  onConsolidate: (note: Note) => void;
  onConvertToTask: (note: Note) => void;
}

/** 移动端单条灵感卡片：记忆化 Markdown 解析结果并支持图片缩略图、非图文件下载与安全外链胶囊 */
const MobileNoteCard = memo(function MobileNoteCard({
  note,
  zh,
  onEdit,
  onPreviewImage,
  onConsolidate,
  onConvertToTask,
}: MobileNoteCardProps) {
  const html = useMemo(() => {
    if (!note.text.trim()) return '';
    return markdownToHtml(note.text, {
      resolveImageSrc: (src) => attachmentRelPathToMobileThumbUrl(src) ?? src,
    });
  }, [note.text]);

  const imgs = useMemo(
    () =>
      (note.attachments || [])
        .filter((a) => a.kind === 'image' && a.relPath)
        .map((a) => ({
          id: a.id,
          name: a.name,
          thumbUrl: attachmentRelPathToMobileThumbUrl(a.relPath!) || '',
          fullUrl: attachmentRelPathToMobileUrl(a.relPath!) || '',
        }))
        .filter((a) => !!a.fullUrl),
    [note.attachments],
  );

  const nonImgAttachments = useMemo(
    () =>
      (note.attachments || []).filter((a) => a.kind === 'file' || a.kind === 'link'),
    [note.attachments],
  );

  return (
    <div
      onClick={() => onEdit(note)}
      className="ap-list-item-cv ap-card p-3.5 space-y-2.5"
    >
      {html && (
        <div
          className="m-md-prose text-[14.5px]"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}

      {imgs.length > 0 && (
        <div className="grid grid-cols-3 gap-1.5">
          {imgs.map((img) => (
            <img
              key={img.id}
              src={img.thumbUrl || img.fullUrl}
              alt={img.name}
              loading="lazy"
              decoding="async"
              onClick={(e) => {
                e.stopPropagation();
                onPreviewImage(img.fullUrl);
              }}
              className="w-full aspect-square object-cover rounded-[9px]"
            />
          ))}
        </div>
      )}

      {nonImgAttachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {nonImgAttachments.map((att) => {
            const fileUrl =
              att.kind === 'file' && att.relPath
                ? attachmentRelPathToMobileUrl(att.relPath)
                : null;
            const linkUrl = att.kind === 'link' ? safeHttpUrl(att.url) : null;
            if (fileUrl) {
              return (
                <a
                  key={att.id}
                  href={fileUrl}
                  download={att.name}
                  onClick={(e) => e.stopPropagation()}
                  className="px-2.5 py-1 rounded-[8px] text-[11.5px] font-medium inline-flex items-center gap-1 max-w-full"
                  style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
                >
                  <FileText className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                  <span className="truncate max-w-[160px]">{att.name}</span>
                  <Download className="w-3 h-3 shrink-0" style={{ color: 'var(--accent)' }} />
                </a>
              );
            }
            if (linkUrl) {
              return (
                <a
                  key={att.id}
                  href={linkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="px-2.5 py-1 rounded-[8px] text-[11.5px] font-medium inline-flex items-center gap-1 max-w-full"
                  style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                >
                  <ExternalLink className="w-3 h-3 shrink-0" />
                  <span className="truncate max-w-[180px]">{att.name || linkUrl}</span>
                </a>
              );
            }
            return (
              <span
                key={att.id}
                className="px-2.5 py-1 rounded-[8px] text-[11.5px] inline-flex items-center gap-1"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-3)' }}
              >
                <FileText className="w-3 h-3 shrink-0" />
                <span className="truncate max-w-[160px]">{att.name}</span>
              </span>
            );
          })}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 pt-1.5" style={{ borderTop: '0.5px solid var(--hairline-soft)' }}>
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span className="text-[11.5px] ap-din" style={{ color: 'var(--text-3)' }}>
            {formatNoteClock(note.createdAt)}
          </span>
          {(note.tags || []).map((tg) => (
            <span
              key={tg}
              className="px-1.5 py-0.5 rounded-[6px] text-[11px] font-medium"
              style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
            >
              #{tg}
            </span>
          ))}
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onConvertToTask(note);
            }}
            className="py-1 text-[11.5px] font-medium inline-flex items-center gap-1"
            style={{ color: 'var(--accent)' }}
            title={zh ? '转为今日待办' : 'Convert to Today Task'}
          >
            <CheckSquare className="w-3.5 h-3.5" />
            {zh ? '转为待办' : 'To Task'}
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onConsolidate(note);
            }}
            className="py-1 text-[11.5px] font-medium inline-flex items-center gap-1"
            style={{ color: 'var(--text-2)' }}
            title={zh ? '存为文档' : 'Save as Doc'}
          >
            <BookMarked className="w-3.5 h-3.5" />
            {zh ? '存为文档' : 'Save as Doc'}
          </button>
        </div>
      </div>
    </div>
  );
});

/** 移动端灵感页签：支持检索、标签过滤、渐进分批渲染、转今日待办与防丢稿底部弹出编辑器 */
export function MobileNotesTab({
  lang,
  today,
  notes,
  docsTree,
  externalOpenNoteId,
  onConsumeExternalOpenNote,
  onNoteSaved,
  onNoteDeleted,
  onTaskCreated,
  onRefreshDocsTree,
  onOpenDocInKnowledge,
  onPreviewImage,
  onToast,
  requestConfirm,
  onEditorOpenChange,
  backHandlerRef,
}: MobileNotesTabProps) {
  const zh = lang !== 'en';
  const [query, setQuery] = useState('');
  const [selectedTag, setSelectedTag] = useState('');

  // Editor sheet state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingNote, setEditingNote] = useState<Note | null>(null);
  const [draftText, setDraftText] = useState('');
  const [draftTags, setDraftTags] = useState('');
  const [draftAttachments, setDraftAttachments] = useState<Attachment[]>([]);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const initialDraftRef = useRef({ text: '', tags: '', attIds: '' });

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notes) {
      for (const tg of n.tags || []) {
        counts.set(tg, (counts.get(tg) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
  }, [notes]);

  const filteredNotes = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes
      .filter((n) => {
        if (selectedTag && !(n.tags || []).includes(selectedTag)) return false;
        if (q) {
          const hay = `${n.text}\n${(n.tags || []).join(' ')}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [notes, selectedTag, query]);

  const {
    visibleItems: visibleNotes,
    hasMore: hasMoreNotes,
    totalCount: totalFilteredCount,
    visibleCount: visibleNotesCount,
    showAll: showAllNotes,
    sentinelRef: notesSentinelRef,
  } = useProgressiveList(filteredNotes, {
    initialSize: 60,
    step: 60,
    resetKey: `${selectedTag}:${query}`,
  });

  // 按天分组，用于单列时间流小节标题渲染
  const groupedVisibleNotes = useMemo(() => {
    const groups: Array<{ dayKey: string; items: Note[] }> = [];
    for (const note of visibleNotes) {
      const key = noteLocalDateKey(note.createdAt);
      const last = groups[groups.length - 1];
      if (last && last.dayKey === key) {
        last.items.push(note);
      } else {
        groups.push({ dayKey: key, items: [note] });
      }
    }
    return groups;
  }, [visibleNotes]);

  const openNew = () => {
    const initTags = selectedTag ? `#${selectedTag}` : '';
    initialDraftRef.current = { text: '', tags: initTags, attIds: '' };
    setEditingNote(null);
    setDraftText('');
    setDraftTags(initTags);
    setDraftAttachments([]);
    setEditorOpen(true);
  };

  /** 打开既有灵感的编辑弹窗并回填文本、标签与附件 */
  const openEdit = useCallback((note: Note) => {
    const initTags = (note.tags || []).map((t) => `#${t}`).join(' ');
    const initAtts = note.attachments || [];
    initialDraftRef.current = {
      text: note.text,
      tags: initTags,
      attIds: initAtts.map((a) => a.id).join(','),
    };
    setEditingNote(note);
    setDraftText(note.text);
    setDraftTags(initTags);
    setDraftAttachments(initAtts);
    setEditorOpen(true);
  }, []);

  // 响应全局搜索跳转并直接打开目标灵感编辑抽屉
  useEffect(() => {
    if (!externalOpenNoteId) return;
    const found = notes.find((n) => n.id === externalOpenNoteId);
    onConsumeExternalOpenNote?.();
    if (found) {
      setQuery('');
      setSelectedTag('');
      openEdit(found);
    }
  }, [externalOpenNoteId, notes, onConsumeExternalOpenNote, openEdit]);

  const isEditorDirty = useMemo(() => {
    if (!editorOpen) return false;
    const init = initialDraftRef.current;
    return (
      draftText !== init.text ||
      draftTags !== init.tags ||
      draftAttachments.map((a) => a.id).join(',') !== init.attIds
    );
  }, [editorOpen, draftText, draftTags, draftAttachments]);

  /** 关闭灵感编辑抽屉前校验是否有未保存修改，防止误点遮罩丢稿 */
  const handleRequestCloseEditor = useCallback(async () => {
    if (saving) return;
    if (isEditorDirty) {
      const ok = await requestConfirm({
        title: zh ? '放弃未保存的灵感？' : 'Discard unsaved note?',
        body: zh
          ? '当前灵感内容尚未保存，关闭后修改将丢失。'
          : 'Your changes to this note have not been saved yet.',
        confirmLabel: zh ? '放弃修改' : 'Discard',
        cancelLabel: zh ? '继续编辑' : 'Keep Editing',
        danger: true,
      });
      if (!ok) return;
    }
    setEditorOpen(false);
  }, [saving, isEditorDirty, requestConfirm, zh]);

  useEffect(() => {
    onEditorOpenChange?.(editorOpen);
  }, [editorOpen, onEditorOpenChange]);

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = editorOpen
      ? () => {
          void handleRequestCloseEditor();
        }
      : null;
    return () => {
      backHandlerRef.current = null;
    };
  }, [backHandlerRef, editorOpen, handleRequestCloseEditor]);

  /** 将输入的标签字符串规范化并去重（最多 6 个） */
  const parseTagList = (raw: string): string[] => {
    const parts = raw
      .split(/[,，;；\s]+/)
      .map((s) => s.replace(/^#/, '').trim())
      .filter(Boolean);
    return [...new Set(parts)].slice(0, 6);
  };

  const handleSave = async () => {
    const tags = parseTagList(draftTags);
    if (!draftText.trim() && draftAttachments.length === 0) {
      onToast(zh ? '写点灵感内容或传张图吧' : 'Enter note text or add a photo', 'err');
      return;
    }
    setSaving(true);
    try {
      const saved = editingNote
        ? await mobileApi.updateNote(editingNote.id, {
            text: draftText,
            tags,
            attachments: draftAttachments,
          })
        : await mobileApi.createNote({
            text: draftText,
            tags,
            attachments: draftAttachments,
          });
      onNoteSaved(saved);
      setEditorOpen(false);
    } catch (err) {
      onToast(formatMobileApiError(err, lang), 'err');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (note: Note) => {
    const ok = await requestConfirm({
      title: zh ? '删除这条灵感？' : 'Delete this note?',
      body: zh ? '删除后无法恢复。' : 'This action cannot be undone.',
      confirmLabel: zh ? '删除灵感' : 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      const deleted = await mobileApi.deleteNote(note.id);
      onNoteDeleted(deleted);
      if (editingNote?.id === note.id) setEditorOpen(false);
      onToast(zh ? '灵感已删除' : 'Note deleted', 'ok');
    } catch (err) {
      onToast(formatMobileApiError(err, lang), 'err');
    }
  };

  const handleUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    setUploadPercent(0);
    try {
      const att = await mobileApi.uploadImage(file, {
        onProgress: (pct) => setUploadPercent(pct),
      });
      setDraftAttachments((prev) => [...prev, att]);
      onToast(zh ? '图片已上传' : 'Photo uploaded', 'ok');
    } catch (err) {
      onToast(formatMobileApiError(err, lang), 'err');
    } finally {
      setUploading(false);
      setUploadPercent(0);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  /** 将单条灵感快速转为一条今日待办（保留正文与全部附件） */
  const handleConvertToTask = useCallback(
    async (note: Note) => {
      const atts = note.attachments || [];
      const { title, note: cleanNote } = buildTaskFieldsFromContent(note.text, atts, true);
      if (!title && !cleanNote && atts.length === 0) {
        onToast(zh ? '灵感内容为空，无法转为待办' : 'Note is empty', 'err');
        return;
      }
      try {
        const created = await mobileApi.createTask({
          title,
          note: cleanNote,
          prio: 2,
          status: 'todo',
          due: today,
          attachments: atts,
        });
        onTaskCreated(created);
        onToast(zh ? '已转为今日待办' : 'Converted to today’s task', 'ok');
      } catch (err) {
        onToast(formatMobileApiError(err, lang), 'err');
      }
    },
    [today, lang, zh, onTaskCreated, onToast],
  );

  /** 将单条灵感一键沉淀为知识库 Markdown 文档并生成唯一路径 */
  const handleConsolidateToDoc = useCallback(
    async (note: Note) => {
      const suggested = suggestConsolidatedDocTitle([note], today, lang);
      const { relPath } = resolveUniqueDocRelPath(
        docsTree.filter((e) => !e.isDir).map((e) => e.relPath),
        zh ? '灵感沉淀' : 'Notes',
        suggested,
      );
      const md = buildConsolidatedNotesMarkdown([note], {
        title: suggested,
        targetDocRelPath: relPath,
        today,
        lang,
      });
      try {
        await mobileApi.writeDocFile({ relPath, content: md });
        await onRefreshDocsTree();
        onToast(zh ? `已存为文档：${relPath}` : `Saved as doc: ${relPath}`, 'ok');
        onOpenDocInKnowledge(relPath);
      } catch (err) {
        onToast(formatMobileApiError(err, lang), 'err');
      }
    },
    [docsTree, today, lang, onOpenDocInKnowledge, onRefreshDocsTree, onToast, zh],
  );

  /** 触发单张灵感卡片沉淀到知识库文档的稳定回调 */
  const handleCardConsolidate = useCallback(
    (note: Note) => {
      void handleConsolidateToDoc(note);
    },
    [handleConsolidateToDoc],
  );

  /** 触发单张灵感卡片转为今日待办的稳定回调 */
  const handleCardConvertToTask = useCallback(
    (note: Note) => {
      void handleConvertToTask(note);
    },
    [handleConvertToTask],
  );

  return (
    <div className="h-full flex flex-col">
      {/* Search + Tag Bar */}
      <div className="px-4 pt-2.5 pb-2 space-y-2 shrink-0">
        <div className="relative">
          <Search
            className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--text-3)' }}
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={zh ? '搜索灵感与标签…' : 'Search notes & tags…'}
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

        {allTags.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <button
              type="button"
              onClick={() => setSelectedTag('')}
              className="px-2.5 py-1 rounded-full text-[12px] font-medium shrink-0"
              style={{
                background: selectedTag === '' ? 'var(--accent)' : 'var(--bg-subtle)',
                color: selectedTag === '' ? 'var(--accent-ink)' : 'var(--text-2)',
              }}
            >
              {zh ? '全部' : 'All'}
            </button>
            {allTags.map((tg) => {
              const active = selectedTag === tg;
              return (
                <button
                  key={tg}
                  type="button"
                  onClick={() => setSelectedTag(active ? '' : tg)}
                  className="px-2.5 py-1 rounded-full text-[12px] font-medium shrink-0"
                  style={{
                    background: active ? 'var(--accent)' : 'var(--bg-subtle)',
                    color: active ? 'var(--accent-ink)' : 'var(--text-2)',
                  }}
                >
                  #{tg}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Cards Stream（按天分组单列时间流） */}
      <div className="flex-1 overflow-y-auto m-scroll px-4 pb-28 space-y-4">
        {filteredNotes.length === 0 ? (
          <div className="py-16 text-center text-[13.5px]" style={{ color: 'var(--text-3)' }}>
            {zh ? '暂无灵感记录。点右下角 + 记一条' : 'No notes yet. Tap + to add one'}
          </div>
        ) : (
          <>
            {groupedVisibleNotes.map((group) => (
              <section key={group.dayKey} className="space-y-2.5">
                <div className="flex items-center gap-2 pt-0.5">
                  <span className="text-[12px] font-semibold ap-din shrink-0" style={{ color: 'var(--text-3)' }}>
                    {formatDaySectionLabel(group.dayKey, today, zh)}
                  </span>
                  <span className="flex-1 h-px" style={{ background: 'var(--hairline-soft)' }} />
                  <span className="text-[11px] ap-din shrink-0" style={{ color: 'var(--text-4)' }}>
                    {group.items.length}
                  </span>
                </div>
                <div className="space-y-2.5">
                  {group.items.map((note) => (
                    <MobileNoteCard
                      key={note.id}
                      note={note}
                      zh={zh}
                      onEdit={openEdit}
                      onPreviewImage={onPreviewImage}
                      onConsolidate={handleCardConsolidate}
                      onConvertToTask={handleCardConvertToTask}
                    />
                  ))}
                </div>
              </section>
            ))}

            {hasMoreNotes && (
              <div ref={notesSentinelRef} className="flex items-center justify-center py-2">
                <button
                  type="button"
                  onClick={showAllNotes}
                  className="px-3 py-1.5 rounded-full text-[12px] font-medium ap-din"
                  style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
                >
                  {zh
                    ? `已显示 ${visibleNotesCount} / ${totalFilteredCount} 条 · 展开全部`
                    : `Showing ${visibleNotesCount} of ${totalFilteredCount} · Show all`}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* FAB */}
      <button
        type="button"
        onClick={openNew}
        className="ap-btn-primary fixed right-5 m-fab-bottom z-30 w-13 h-13 rounded-full inline-flex items-center justify-center"
        style={{
          boxShadow: 'var(--shadow-md)',
        }}
        aria-label={zh ? '新建灵感' : 'New note'}
      >
        <Plus className="w-6 h-6" />
      </button>

      {/* Editor Sheet */}
      {editorOpen && (
        <div
          className="fixed inset-0 z-50 flex flex-col justify-end"
          style={{ background: 'var(--backdrop-mask)' }}
          onClick={() => void handleRequestCloseEditor()}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-h-[90vh] rounded-t-[20px] flex flex-col overflow-hidden ap-lg ap-lg-thick"
            style={{ borderBottom: 'none', borderLeft: 'none', borderRight: 'none' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="px-4 py-3 flex items-center justify-between shrink-0"
              style={{ borderBottom: '1px solid var(--hairline-soft)' }}
            >
              <button
                type="button"
                onClick={() => void handleRequestCloseEditor()}
                className="px-2 py-1 text-[14px]"
                style={{ color: 'var(--text-2)' }}
              >
                {zh ? '取消' : 'Cancel'}
              </button>
              <span className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
                {resolveEditorTitle(!!editingNote, zh)}
              </span>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="ap-btn-primary px-3.5 py-1.5 rounded-[10px] text-[13.5px] font-semibold inline-flex items-center gap-1"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {zh ? '保存' : 'Save'}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto m-scroll px-4 pt-4 space-y-3.5 m-safe-panel-bottom">
              <textarea
                rows={6}
                autoFocus
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                placeholder={zh ? '随手写下想法、摘录或会议片段（支持 Markdown）…' : 'Capture an idea or excerpt…'}
                className="ap-input w-full text-[15px] leading-relaxed resize-y"
              />

              <div className="space-y-1.5">
                <div
                  className="text-[12px] font-medium inline-flex items-center gap-1"
                  style={{ color: 'var(--text-3)' }}
                >
                  <Tag className="w-3.5 h-3.5" />
                  {zh ? '标签（空格分隔，最多 6 个）' : 'Tags (space separated, max 6)'}
                </div>
                <input
                  type="text"
                  value={draftTags}
                  onChange={(e) => setDraftTags(e.target.value)}
                  placeholder={zh ? '如：#产品 #想法' : 'e.g. #idea #product'}
                  className="ap-input w-full text-[13.5px]"
                />
                {allTags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {allTags.slice(0, 10).map((tg) => (
                      <button
                        key={tg}
                        type="button"
                        onClick={() => {
                          const cur = parseTagList(draftTags);
                          if (!cur.includes(tg)) {
                            setDraftTags([...cur, tg].map((x) => `#${x}`).join(' '));
                          }
                        }}
                        className="px-2 py-0.5 rounded-full text-[11.5px]"
                        style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
                      >
                        +#{tg}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-medium" style={{ color: 'var(--text-3)' }}>
                    {zh ? `图片与附件（${draftAttachments.length}）` : `Attachments (${draftAttachments.length})`}
                  </span>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handleUpload(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileRef.current?.click()}
                    className="px-2.5 py-1 rounded-[8px] text-[12px] font-medium inline-flex items-center gap-1.5"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    {uploading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>
                          {(() => {
                            if (uploadPercent > 0) return `${uploadPercent}%`;
                            return zh ? '上传中…' : 'Uploading…';
                          })()}
                        </span>
                      </>
                    ) : (
                      <>
                        <ImagePlus className="w-3.5 h-3.5" />
                        <span>{zh ? '拍照 / 选图' : 'Add Photo'}</span>
                      </>
                    )}
                  </button>
                </div>

                {uploading && (
                  <div className="h-1.5 w-full rounded-full overflow-hidden" style={{ background: 'var(--bg-subtle)' }}>
                    <div
                      className="h-full rounded-full transition-all duration-150"
                      style={{
                        width: `${Math.max(8, uploadPercent)}%`,
                        background: 'var(--accent)',
                      }}
                    />
                  </div>
                )}

                {draftAttachments.length > 0 && (
                  <div className="grid grid-cols-3 gap-2">
                    {draftAttachments.map((att) => {
                      const imgUrl =
                        att.kind === 'image' && att.relPath
                          ? attachmentRelPathToMobileUrl(att.relPath)
                          : null;
                      const thumbUrl =
                        att.kind === 'image' && att.relPath
                          ? attachmentRelPathToMobileThumbUrl(att.relPath)
                          : null;
                      const fileUrl =
                        att.kind === 'file' && att.relPath
                          ? attachmentRelPathToMobileUrl(att.relPath)
                          : null;
                      const linkUrl = att.kind === 'link' ? safeHttpUrl(att.url) : null;
                      return (
                        <div
                          key={att.id}
                          className="relative aspect-square rounded-[10px] overflow-hidden flex items-center justify-center"
                          style={{
                            background: 'var(--bg-subtle)',
                            border: '1px solid var(--hairline-soft)',
                          }}
                        >
                          {imgUrl && (
                            <img
                              src={thumbUrl || imgUrl}
                              alt={att.name}
                              loading="lazy"
                              decoding="async"
                              onClick={() => onPreviewImage(imgUrl)}
                              className="w-full h-full object-cover"
                            />
                          )}
                          {!imgUrl && fileUrl && (
                            <a
                              href={fileUrl}
                              download={att.name}
                              className="w-full h-full p-2 flex flex-col items-center justify-center gap-1 text-center"
                              style={{ color: 'var(--text-2)' }}
                            >
                              <FileText className="w-5 h-5 shrink-0" style={{ color: 'var(--accent)' }} />
                              <span className="text-[11px] leading-tight line-clamp-2 break-all">{att.name}</span>
                              <span className="inline-flex items-center gap-0.5 text-[10px] font-medium" style={{ color: 'var(--accent)' }}>
                                <Download className="w-3 h-3" />
                                {zh ? '下载' : 'Save'}
                              </span>
                            </a>
                          )}
                          {!imgUrl && !fileUrl && linkUrl && (
                            <a
                              href={linkUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="w-full h-full p-2 flex flex-col items-center justify-center gap-1 text-center"
                              style={{ color: 'var(--text-2)' }}
                            >
                              <ExternalLink className="w-5 h-5 shrink-0" style={{ color: 'var(--accent)' }} />
                              <span className="text-[11px] leading-tight line-clamp-2 break-all">
                                {att.name || linkUrl}
                              </span>
                            </a>
                          )}
                          {!imgUrl && !fileUrl && !linkUrl && (
                            <div className="p-2 text-[11px] text-center truncate" style={{ color: 'var(--text-2)' }}>
                              {att.name}
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setDraftAttachments((prev) => prev.filter((x) => x.id !== att.id))
                            }
                            className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/60 text-white inline-flex items-center justify-center"
                            aria-label={zh ? '移除附件' : 'Remove attachment'}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {editingNote && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() =>
                      void handleConvertToTask({
                        ...editingNote,
                        text: draftText,
                        attachments: draftAttachments,
                      })
                    }
                    className="py-2.5 rounded-[12px] text-[13.5px] font-medium inline-flex items-center justify-center gap-1.5"
                    style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    <CheckSquare className="w-4 h-4" />
                    {zh ? '转今日待办' : 'To Today Task'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDelete(editingNote)}
                    className="py-2.5 rounded-[12px] text-[13.5px] font-medium inline-flex items-center justify-center gap-1.5"
                    style={{ background: 'var(--status-red-soft)', color: 'var(--status-red)' }}
                  >
                    <Trash2 className="w-4 h-4" />
                    {zh ? '删除灵感' : 'Delete Note'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
