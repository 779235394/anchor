import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Extension, wrappingInputRule, type Editor } from '@tiptap/core';
import {
  chainCommands,
  createParagraphNear,
  liftEmptyBlock,
  newlineInCode,
  splitBlock as pmSplitBlock,
} from '@tiptap/pm/commands';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Bold,
  Check,
  CheckSquare,
  Code,
  ExternalLink,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  Link2,
  List,
  ListOrdered,
  Paperclip,
  Quote,
  Strikethrough,
  Unlink,
} from 'lucide-react';
import type { Attachment } from '@/domain/types';
import {
  markdownToHtml,
  sanitizeHref,
  tiptapJsonToMarkdown,
  tiptapSliceToPlainText,
  type RichTextNode,
} from '@/domain/markdown';
import { getDict } from '@/i18n';
import { registerNativeDropZone, storageApi } from '@/services/storage';
import { registerBeforeFlushHook, useWorkbenchStore } from '@/store/workbenchStore';
import { isImeComposing } from '@/hooks/useDialogA11y';
import {
  ingestBrowserFilesToAttachments,
  ingestLocalPathsToAttachments,
  interceptSmartPaste,
} from './AttachmentPanel';
import {
  EditorToolbarBtn,
  ToolbarTooltipPortal,
  useToolbarTooltip,
} from './EditorToolbarTooltip';
import { stepCurrentHeadingLevel } from './docEditor/docEditorPlugins';
import {
  isBlockedNonTyporaEditorShortcut,
  resolveDocEditorShortcut,
  withShortcutTitle,
} from './docEditor/docShortcuts';

export interface RichTextEditorHandle {
  focus: () => void;
  /** 立即同步刷出防抖队列中的最新 Markdown，供提交或切页前调用防丢字 */
  flush: () => string;
}

interface RichTextEditorProps {
  id?: string;
  value: string;
  onChange: (markdown: string) => void;
  placeholder?: string;
  minHeight?: number;
  maxHeight?: number;
  /** Stretch to fill remaining vertical flex height instead of capping at `maxHeight`. */
  fillHeight?: boolean;
  submitOnEnter?: boolean;
  onSubmit?: () => void;
  onAddAttachment?: (att: Attachment) => void;
  dropPriority?: number;
  autoFocus?: boolean;
  variant?: 'plain' | 'input';
  showToolbar?: boolean;
  /** 允许把常驻工具条默认收起为轻量 Aa 开关按钮（遵循 D5 会话级展开规范） */
  toolbarCollapsible?: boolean;
  /** 外部受控的工具条展开状态（搭配 toolbarCollapsible 使用） */
  toolbarOpen?: boolean;
  /** 外部受控工具条展开切换回调 */
  onToolbarOpenChange?: (open: boolean) => void;
  /** 受控回调防抖毫秒数（默认 `0` 即时回调；高频持久化编辑器传 `150` 降低级联重渲染，失焦/提交/卸载/退出前强制同步刷盘） */
  debounceMs?: number;
  /** Copy/cut strictly as verbatim `text/plain` without `text/html` or double-newline inflation. */
  plainTextCopy?: boolean;
  className?: string;
  editorRef?: MutableRefObject<RichTextEditorHandle | null>;
}

interface BubblePos {
  top: number;
  left: number;
}

/**
 * 订阅 TipTap 选区与事务变更的轻量版本号 Hook，仅用于工具栏激活高亮局部刷新，
 * 避免外层编辑器壳体在每次敲键时整棵重渲染。
 */
function useEditorToolbarTick(editor: Editor | null): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!editor) return;
    let rafId: number | null = null;
    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setTick((n) => (n + 1) & 0x7fffffff);
      });
    };
    editor.on('selectionUpdate', schedule);
    editor.on('transaction', schedule);
    return () => {
      editor.off('selectionUpdate', schedule);
      editor.off('transaction', schedule);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [editor]);
  return tick;
}

/** 切换轻量富文本编辑器内当前光标所在任务清单项的勾选态 */
function toggleRichTaskItemChecked(editor: Editor): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const node = $from.node(d);
    if (node.type.name === 'taskItem') {
      const pos = $from.before(d);
      const tr = state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        checked: !Boolean(node.attrs.checked),
      });
      editor.view.dispatch(tr);
      return true;
    }
  }
  return false;
}

/**
 * 常驻富文本排版工具栏独立子组件：自行响应选区激活态，零触发主编辑器重渲染。
 */
function PermanentRichToolbar({
  editor,
  variant,
  openLinkSignal,
  t,
  pushToast,
}: {
  editor: Editor;
  variant: 'plain' | 'input';
  openLinkSignal: number;
  t: ReturnType<typeof getDict>;
  pushToast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}) {
  useEditorToolbarTick(editor);
  const [toolbarEditingLink, setToolbarEditingLink] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');
  const activeLinkHref = editor.getAttributes('link').href as string | undefined;

  useEffect(() => {
    if (openLinkSignal === 0) return;
    const prev = (editor.getAttributes('link').href as string | undefined) || '';
    setLinkDraft(prev);
    setToolbarEditingLink(true);
  }, [editor, openLinkSignal]);

  return (
    <div
      className={`shrink-0 flex flex-wrap items-center gap-0.5 ${
        variant === 'input' ? 'px-2 py-1.5' : 'pb-1.5 mb-1.5'
      }`}
      style={{
        background: variant === 'input' ? 'var(--bg-card)' : 'transparent',
        borderBottom: '1px solid var(--hairline-soft)',
      }}
      onMouseDown={(e) => {
        if ((e.target as HTMLElement).tagName !== 'INPUT') {
          e.preventDefault();
        }
      }}
    >
      <ToolbarBtn
        compact
        active={editor.isActive('bold')}
        title={withShortcutTitle(t.richBold, 'bold')}
        onClick={() => editor.chain().focus().toggleBold().run()}
      >
        <Bold className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('italic')}
        title={withShortcutTitle(t.richItalic, 'italic')}
        onClick={() => editor.chain().focus().toggleItalic().run()}
      >
        <Italic className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('strike')}
        title={withShortcutTitle(t.richStrike, 'strike')}
        onClick={() => editor.chain().focus().toggleStrike().run()}
      >
        <Strikethrough className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('highlight')}
        title={withShortcutTitle(t.richHighlight, 'highlight')}
        onClick={() => editor.chain().focus().toggleHighlight().run()}
      >
        <Highlighter className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('code')}
        title={withShortcutTitle(t.richCode, 'code')}
        onClick={() => editor.chain().focus().toggleCode().run()}
      >
        <Code className="w-3.5 h-3.5" />
      </ToolbarBtn>

      <span className="w-[1px] h-3.5 mx-1" style={{ background: 'var(--hairline)' }} />

      <ToolbarBtn
        compact
        active={editor.isActive('heading', { level: 2 })}
        title={withShortcutTitle(t.richHeading2, 'heading2')}
        onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
      >
        <Heading2 className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('heading', { level: 3 })}
        title={withShortcutTitle(t.richHeading3, 'heading3')}
        onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
      >
        <Heading3 className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('taskList')}
        title={withShortcutTitle(t.richChecklist, 'taskList')}
        onClick={() => editor.chain().focus().toggleTaskList().run()}
      >
        <CheckSquare className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('bulletList')}
        title={withShortcutTitle(t.richBullet, 'bulletList')}
        onClick={() => editor.chain().focus().toggleBulletList().run()}
      >
        <List className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('orderedList')}
        title={withShortcutTitle(t.richOrdered, 'orderedList')}
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
      >
        <ListOrdered className="w-3.5 h-3.5" />
      </ToolbarBtn>
      <ToolbarBtn
        compact
        active={editor.isActive('blockquote')}
        title={withShortcutTitle(t.richQuote, 'blockquote')}
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
      >
        <Quote className="w-3.5 h-3.5" />
      </ToolbarBtn>

      <span className="w-[1px] h-3.5 mx-1" style={{ background: 'var(--hairline)' }} />

      <ToolbarBtn
        compact
        active={editor.isActive('link') || toolbarEditingLink}
        title={withShortcutTitle(t.richLink, 'link')}
        onClick={() => {
          const prev = (editor.getAttributes('link').href as string | undefined) || '';
          setLinkDraft(prev);
          setToolbarEditingLink((v) => !v);
        }}
      >
        <Link2 className="w-3.5 h-3.5" />
      </ToolbarBtn>

      {activeLinkHref && !toolbarEditingLink && (
        <>
          <ToolbarBtn
            compact
            active={false}
            title={t.attOpen}
            onClick={() => void storageApi.openExternalUrl(activeLinkHref)}
          >
            <ExternalLink className="w-3.5 h-3.5" />
          </ToolbarBtn>
          <ToolbarBtn
            compact
            active={false}
            title={t.delete}
            onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}
          >
            <Unlink className="w-3.5 h-3.5" />
          </ToolbarBtn>
        </>
      )}

      {toolbarEditingLink && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const trimmed = linkDraft.trim();
            if (!trimmed) {
              editor.chain().focus().extendMarkRange('link').unsetLink().run();
            } else {
              const normalized = /^https?:\/\//i.test(trimmed)
                ? trimmed
                : `https://${trimmed}`;
              const safe = sanitizeHref(normalized);
              if (!safe) {
                pushToast(t.attBadUrl, 'err');
                return;
              }
              if (editor.state.selection.empty) {
                // 使用结构化 JSON 节点插入链接，防止含 &copy; 等查询参数的 URL 被 HTML 解析误转义
                editor
                  .chain()
                  .focus()
                  .insertContent([
                    {
                      type: 'text',
                      text: safe,
                      marks: [{ type: 'link', attrs: { href: safe } }],
                    },
                    { type: 'text', text: ' ' },
                  ])
                  .run();
              } else {
                editor.chain().focus().extendMarkRange('link').setLink({ href: safe }).run();
              }
            }
            setToolbarEditingLink(false);
            setLinkDraft('');
          }}
          className="flex items-center gap-1 ml-1 px-1.5 py-0.5 rounded-[6px] border"
          style={{ background: 'var(--bg-subtle)', borderColor: 'var(--hairline)' }}
        >
          <input
            type="text"
            autoFocus
            value={linkDraft}
            onChange={(e) => setLinkDraft(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setToolbarEditingLink(false);
                editor.commands.focus();
              }
            }}
            placeholder={t.richLinkPh}
            className="bg-transparent border-0 outline-none text-[11.5px] w-[150px]"
            style={{ color: 'var(--text-1)' }}
          />
          <button
            type="submit"
            className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center"
            style={{ background: 'var(--accent)', color: 'var(--accent-ink)' }}
            title={t.confirm}
          >
            <Check className="w-3 h-3" />
          </button>
        </form>
      )}
    </div>
  );
}

/**
 * 选中文本气泡的按钮激活态内容区：仅在气泡实际可见时挂载并订阅编辑器事务，避免无选区打字空转重渲染。
 */
function SelectionBubbleContent({
  editor,
  bubblePos,
  editingLink,
  setEditingLink,
  linkDraft,
  setLinkDraft,
  onHide,
  t,
  pushToast,
}: {
  editor: Editor;
  bubblePos: BubblePos;
  editingLink: boolean;
  setEditingLink: (v: boolean) => void;
  linkDraft: string;
  setLinkDraft: (v: string) => void;
  onHide: () => void;
  t: ReturnType<typeof getDict>;
  pushToast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}) {
  useEditorToolbarTick(editor);
  const activeLinkHref = editor.getAttributes('link').href as string | undefined;
  const bubbleTooltip = useToolbarTooltip('top');

  /** 生成轻量富文本划词气泡按钮统一样式 */
  const bubbleBtnCls = (active: boolean) =>
    `w-[30px] h-[30px] rounded-[7px] inline-flex items-center justify-center ap-ease ${
      active
        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
        : 'text-[var(--text-2)] hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--text-1)]'
    }`;

  /** 提交或清除当前选中文本的超链接地址（经安全协议清洗） */
  const applyLink = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const raw = linkDraft.trim();
    if (!raw) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      setEditingLink(false);
      onHide();
      return;
    }
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const safe = sanitizeHref(candidate);
    if (!safe) {
      pushToast(t.attBadUrl, 'err');
      return;
    }
    if (editor.state.selection.empty) {
      editor
        .chain()
        .focus()
        .insertContent([
          {
            type: 'text',
            text: safe,
            marks: [{ type: 'link', attrs: { href: safe } }],
          },
          { type: 'text', text: ' ' },
        ])
        .run();
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href: safe }).run();
    }
    setEditingLink(false);
    setLinkDraft('');
    onHide();
  };

  /** 打开气泡内嵌链接输入框并回填当前选区已有链接 */
  const openLinkPrompt = () => {
    const existing = (editor.getAttributes('link').href as string | undefined) || '';
    setLinkDraft(existing);
    setEditingLink(true);
  };

  return (
    <>
      {createPortal(
        <div
          className="fixed z-50 -translate-x-1/2 flex items-center gap-0.5 px-2 py-1.5 rounded-[12px] ap-lg ap-lg-thick ap-toast-enter"
          style={{
            top: bubblePos.top,
            left: bubblePos.left,
          }}
          onMouseDown={(e) => {
            // Keep TipTap text selection alive unless clicking inside link URL input
            if ((e.target as HTMLElement).tagName !== 'INPUT') {
              e.preventDefault();
            }
          }}
        >
          {editingLink ? (
            <form
              onSubmit={applyLink}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                // 在表单级拦截 Escape（覆盖聚焦输入框或 Tab 切至提交按钮），防止冒泡关闭外层抽屉或浮窗
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditingLink(false);
                  editor.commands.focus();
                }
              }}
              onBlur={(e) => {
                // 监听表单级失焦（覆盖 Tab 切至提交按钮后再点外部空白），避免链接气泡悬空滞留
                const nextFocus = e.relatedTarget as Node | null;
                if (nextFocus && e.currentTarget.contains(nextFocus)) {
                  return;
                }
                setEditingLink(false);
                if (!editor.isFocused) {
                  onHide();
                }
              }}
              className="flex items-center gap-1 px-1"
            >
              <input
                type="text"
                autoFocus
                value={linkDraft}
                onChange={(e) => setLinkDraft(e.target.value)}
                placeholder={t.richLinkPh}
                className="bg-transparent border-0 outline-none text-[12.5px] w-[196px]"
                style={{ color: 'var(--text-1)' }}
              />
              <button
                type="submit"
                className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center"
                style={{ background: 'var(--accent)', color: 'var(--accent-ink)' }}
                aria-label={t.confirm}
              >
                <Check className="w-4 h-4" />
              </button>
            </form>
          ) : (
            <>
              <EditorToolbarBtn
                label={t.richBold}
                shortcutAction="bold"
                tooltip={bubbleTooltip}
                className={bubbleBtnCls(editor.isActive('bold'))}
                onClick={() => editor.chain().focus().toggleBold().run()}
              >
                <Bold className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richItalic}
                shortcutAction="italic"
                tooltip={bubbleTooltip}
                className={bubbleBtnCls(editor.isActive('italic'))}
                onClick={() => editor.chain().focus().toggleItalic().run()}
              >
                <Italic className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richHighlight}
                tooltip={bubbleTooltip}
                className={bubbleBtnCls(editor.isActive('highlight'))}
                onClick={() => editor.chain().focus().toggleHighlight().run()}
              >
                <Highlighter className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richCode}
                shortcutAction="code"
                tooltip={bubbleTooltip}
                className={bubbleBtnCls(editor.isActive('code'))}
                onClick={() => editor.chain().focus().toggleCode().run()}
              >
                <Code className="w-4 h-4" />
              </EditorToolbarBtn>
              <span className="w-[1px] h-4 mx-1" style={{ background: 'var(--hairline)' }} />
              <EditorToolbarBtn
                label={t.richLink}
                shortcutAction="link"
                tooltip={bubbleTooltip}
                className={bubbleBtnCls(editor.isActive('link'))}
                onClick={openLinkPrompt}
              >
                <Link2 className="w-4 h-4" />
              </EditorToolbarBtn>
              {activeLinkHref && (
                <>
                  <EditorToolbarBtn
                    label={t.attOpen}
                    tooltip={bubbleTooltip}
                    className={bubbleBtnCls(false)}
                    onClick={() => void storageApi.openExternalUrl(activeLinkHref)}
                  >
                    <ExternalLink className="w-4 h-4" />
                  </EditorToolbarBtn>
                  <EditorToolbarBtn
                    label={t.delete}
                    tooltip={bubbleTooltip}
                    className={bubbleBtnCls(false)}
                    onClick={() => editor.chain().focus().extendMarkRange('link').unsetLink().run()}
                  >
                    <Unlink className="w-4 h-4" />
                  </EditorToolbarBtn>
                </>
              )}
              <span className="w-[1px] h-4 mx-1" style={{ background: 'var(--hairline)' }} />
              <EditorToolbarBtn
                label={t.richChecklist}
                shortcutAction="taskList"
                tooltip={bubbleTooltip}
                className={bubbleBtnCls(editor.isActive('taskList'))}
                onClick={() => editor.chain().focus().toggleTaskList().run()}
              >
                <CheckSquare className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richBullet}
                shortcutAction="bulletList"
                tooltip={bubbleTooltip}
                className={bubbleBtnCls(editor.isActive('bulletList'))}
                onClick={() => editor.chain().focus().toggleBulletList().run()}
              >
                <List className="w-4 h-4" />
              </EditorToolbarBtn>
            </>
          )}
        </div>,
        document.body,
      )}
      <ToolbarTooltipPortal tip={bubbleTooltip.tip} />
    </>
  );
}

/**
 * 选中文本时浮现的气泡工具栏容器：无选区时不挂载按钮激活订阅，彻底避免普通打字期间空转重渲染。
 */
function SelectionBubbleToolbar({
  editor,
  openLinkSignal,
  t,
  pushToast,
}: {
  editor: Editor;
  openLinkSignal: number;
  t: ReturnType<typeof getDict>;
  pushToast: (msg: string, tone?: 'ok' | 'err' | 'info') => void;
}) {
  const [bubblePos, setBubblePos] = useState<BubblePos | null>(null);
  const [editingLink, setEditingLink] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');

  useEffect(() => {
    if (openLinkSignal === 0) return;
    try {
      const { from, to } = editor.state.selection;
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to);
      const centerX = (start.left + end.right) / 2;
      const clampedX = Math.max(150, Math.min(window.innerWidth - 150, centerX));
      const top = Math.max(12, Math.min(start.top, end.top) - 46);
      const existing = (editor.getAttributes('link').href as string | undefined) || '';
      setLinkDraft(existing);
      setBubblePos({ top, left: clampedX });
      setEditingLink(true);
    } catch {
      // 忽略异常坐标
    }
  }, [editor, openLinkSignal]);

  useEffect(() => {
    let blurTimer: ReturnType<typeof setTimeout> | null = null;

    const updateBubble = () => {
      if (blurTimer) {
        clearTimeout(blurTimer);
        blurTimer = null;
      }
      const { from, to, empty } = editor.state.selection;
      if (empty || from === to || !editor.isFocused) {
        if (!editingLink) setBubblePos(null);
        return;
      }
      try {
        const start = editor.view.coordsAtPos(from);
        const end = editor.view.coordsAtPos(to);
        const centerX = (start.left + end.right) / 2;
        const clampedX = Math.max(150, Math.min(window.innerWidth - 150, centerX));
        const top = Math.max(12, Math.min(start.top, end.top) - 46);
        setBubblePos({ top, left: clampedX });
      } catch {
        setBubblePos(null);
      }
    };

    const handleBlur = () => {
      if (blurTimer) clearTimeout(blurTimer);
      // 保留短暂延迟，允许点击气泡内链接输入框时不被提前隐藏
      blurTimer = setTimeout(() => {
        blurTimer = null;
        if (!editor.isFocused && !editingLink) {
          setBubblePos(null);
        }
      }, 120);
    };

    editor.on('selectionUpdate', updateBubble);
    editor.on('focus', updateBubble);
    editor.on('blur', handleBlur);
    return () => {
      if (blurTimer) clearTimeout(blurTimer);
      editor.off('selectionUpdate', updateBubble);
      editor.off('focus', updateBubble);
      editor.off('blur', handleBlur);
    };
  }, [editor, editingLink]);

  if (!bubblePos) return null;

  return (
    <SelectionBubbleContent
      editor={editor}
      bubblePos={bubblePos}
      editingLink={editingLink}
      setEditingLink={setEditingLink}
      linkDraft={linkDraft}
      setLinkDraft={setLinkDraft}
      onHide={() => setBubblePos(null)}
      t={t}
      pushToast={pushToast}
    />
  );
}

/**
 * 计算容器外框类名，避免嵌套三元表达式。
 */
function resolveContainerClassName(
  variant: 'plain' | 'input',
  showToolbar: boolean,
  fillHeight: boolean,
  extra: string,
): string {
  const flexCls = fillHeight ? 'flex-1 min-h-0 flex flex-col' : '';
  let variantCls = 'w-full cursor-text ap-prose';
  if (variant === 'input') {
    variantCls = showToolbar
      ? 'rounded-[9px] border overflow-hidden ap-ease'
      : 'ap-input w-full cursor-text ap-prose';
  } else if (showToolbar) {
    variantCls = 'w-full';
  }
  return `relative ${flexCls} ${variantCls} ${extra}`;
}

/**
 * 计算容器内联样式，避免嵌套三元表达式。
 */
function resolveContainerStyle(
  variant: 'plain' | 'input',
  showToolbar: boolean,
  fillHeight: boolean,
  minHeight: number,
  maxHeight: number,
): React.CSSProperties | undefined {
  if (showToolbar) {
    if (variant === 'input') {
      return {
        backgroundColor: 'var(--bg-subtle)',
        borderColor: 'var(--hairline-soft)',
      };
    }
    return undefined;
  }
  if (fillHeight) {
    return { minHeight, overflowY: 'auto' };
  }
  return { minHeight, maxHeight, overflowY: 'auto' };
}

/**
 * 富文本 Markdown 编辑器：关闭事务级整树重渲染、缓存初始 HTML，并支持受控防抖与全路径同步刷盘。
 */
export function RichTextEditor({
  id,
  value,
  onChange,
  placeholder = '',
  minHeight = 68,
  maxHeight = 260,
  fillHeight = false,
  submitOnEnter = false,
  onSubmit,
  onAddAttachment,
  dropPriority = 1,
  autoFocus = false,
  variant = 'plain',
  showToolbar = false,
  toolbarCollapsible = false,
  toolbarOpen,
  onToolbarOpenChange,
  debounceMs = 0,
  plainTextCopy = false,
  className = '',
  editorRef,
}: RichTextEditorProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const pushToast = useWorkbenchStore((s) => s.pushToast);
  const t = getDict(lang);
  const hookId = useId();

  const [internalToolbarOpen, setInternalToolbarOpen] = useState(false);
  const resolvedToolbarOpen =
    toolbarOpen !== undefined ? toolbarOpen : internalToolbarOpen;
  const effectiveShowToolbar = showToolbar && (!toolbarCollapsible || resolvedToolbarOpen);

  /** 切换可折叠富文本工具条展开状态 */
  const toggleCollapsibleToolbar = () => {
    const next = !resolvedToolbarOpen;
    if (onToolbarOpenChange) {
      onToolbarOpenChange(next);
    } else {
      setInternalToolbarOpen(next);
    }
  };

  const containerRef = useRef<HTMLDivElement | null>(null);
  const editorInstanceRef = useRef<ReturnType<typeof useEditor>>(null);
  const initialHtmlRef = useRef<string | null>(null);
  if (initialHtmlRef.current === null) {
    initialHtmlRef.current = markdownToHtml(value);
  }

  const lastEmittedRef = useRef<string>(value);
  const dirtyEmitRef = useRef(false);
  const emitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onChangeRef = useRef(onChange);
  const onSubmitRef = useRef(onSubmit);
  const onAddAttRef = useRef(onAddAttachment);
  const submitOnEnterRef = useRef(submitOnEnter);
  const debounceMsRef = useRef(debounceMs);
  const plainTextCopyRef = useRef(plainTextCopy);
  const dictRef = useRef(t);
  const placeholderRef = useRef(placeholder);

  onChangeRef.current = onChange;
  onSubmitRef.current = onSubmit;
  onAddAttRef.current = onAddAttachment;
  submitOnEnterRef.current = submitOnEnter;
  debounceMsRef.current = debounceMs;
  plainTextCopyRef.current = plainTextCopy;
  dictRef.current = t;
  placeholderRef.current = placeholder;

  const [dragOver, setDragOver] = useState(false);
  const [openLinkSignal, setOpenLinkSignal] = useState(0);

  /** 立即同步将待发射的编辑器内容序列化为 Markdown 并回调父组件，清除防抖计时器 */
  const flushPendingEmit = useCallback((): string => {
    if (emitTimerRef.current) {
      clearTimeout(emitTimerRef.current);
      emitTimerRef.current = null;
    }
    const ed = editorInstanceRef.current;
    if (!ed || !dirtyEmitRef.current) {
      return lastEmittedRef.current;
    }
    dirtyEmitRef.current = false;
    const md = tiptapJsonToMarkdown(ed.getJSON());
    if (md !== lastEmittedRef.current) {
      lastEmittedRef.current = md;
      onChangeRef.current(md);
    }
    return md;
  }, []);

  const composerKeymap = useMemo(
    () =>
      Extension.create({
        name: 'anchorComposerKeymap',
        priority: 1000,
        addKeyboardShortcuts() {
          return {
            'Mod-Enter': ({ editor: ed }) => {
              if (onSubmitRef.current) {
                flushPendingEmit();
                onSubmitRef.current();
                return true;
              }
              return toggleRichTaskItemChecked(ed);
            },
            'Shift-Enter': ({ editor: ed }) => {
              if (!submitOnEnterRef.current) return false;
              if (ed.isActive('taskItem')) {
                return ed.commands.splitListItem('taskItem') || ed.commands.liftListItem('taskItem');
              }
              if (ed.isActive('listItem')) {
                return ed.commands.splitListItem('listItem') || ed.commands.liftListItem('listItem');
              }
              return ed.commands.command(({ state, dispatch }) =>
                chainCommands(newlineInCode, createParagraphNear, liftEmptyBlock, pmSplitBlock)(
                  state,
                  dispatch,
                ),
              );
            },
            Enter: ({ editor: ed }) => {
              if (!submitOnEnterRef.current || !onSubmitRef.current) return false;
              if (ed.view.composing) return false;
              flushPendingEmit();
              onSubmitRef.current();
              return true;
            },
          };
        },
      }),
    [flushPendingEmit],
  );

  const extensions = useMemo(
    () => [
      composerKeymap,
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        hardBreak: submitOnEnter ? false : {},
        trailingNode: false,
        link: {
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
          HTMLAttributes: {
            rel: 'noopener noreferrer',
            target: '_blank',
          },
        },
      }),
      Highlight.extend({ addKeyboardShortcuts: () => ({}) }),
      TaskList.extend({ addKeyboardShortcuts: () => ({}) }),
      TaskItem.extend({
        addInputRules() {
          return [
            wrappingInputRule({
              find: /^\s*(?:[-*]\s+)?\[([ xX]?)\]\s$/,
              type: this.type,
              getAttributes: (match) => ({
                checked: (match[1] || '').toLowerCase() === 'x',
              }),
            }),
          ];
        },
      }).configure({ nested: true }),
      Placeholder.configure({
        placeholder: () => placeholderRef.current,
      }),
    ],
    [composerKeymap, submitOnEnter],
  );

  const editor = useEditor({
    extensions,
    content: initialHtmlRef.current,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        ...(id ? { id } : {}),
        class: 'outline-none',
        spellcheck: 'false',
      },
      clipboardTextSerializer: (slice) => {
        const jsonNodes = slice.content.toJSON() as RichTextNode[] | null;
        return tiptapSliceToPlainText(jsonNodes, slice.openStart);
      },
      handleDOMEvents: {
        blur: () => {
          flushPendingEmit();
          return false;
        },
        copy: (view, event) => {
          if (!plainTextCopyRef.current) return false;
          const sel = view.state.selection;
          if (sel.empty || !event.clipboardData) return false;
          const slice = sel.content();
          const text = tiptapSliceToPlainText(
            slice.content.toJSON() as RichTextNode[] | null,
            slice.openStart,
          );
          event.preventDefault();
          event.clipboardData.clearData();
          event.clipboardData.setData('text/plain', text);
          return true;
        },
        cut: (view, event) => {
          if (!plainTextCopyRef.current) return false;
          const sel = view.state.selection;
          if (sel.empty || !event.clipboardData) return false;
          const slice = sel.content();
          const text = tiptapSliceToPlainText(
            slice.content.toJSON() as RichTextNode[] | null,
            slice.openStart,
          );
          event.preventDefault();
          event.clipboardData.clearData();
          event.clipboardData.setData('text/plain', text);
          view.dispatch(view.state.tr.deleteSelection().scrollIntoView().setMeta('uiEvent', 'cut'));
          return true;
        },
      },
      handlePaste: (_view, event) => {
        const addAtt = onAddAttRef.current;
        if (!addAtt) return false;
        return interceptSmartPaste(
          event,
          addAtt,
          pushToast,
          dictRef.current.attAdded,
          dictRef.current.attLargeWarn,
          (fallbackText) => {
            editorInstanceRef.current?.chain().focus().insertContent(fallbackText).run();
          },
        );
      },
      handleClick: (_view, _pos, event) => {
        const target = event.target as HTMLElement | null;
        const anchor = target?.closest('a') as HTMLAnchorElement | null;
        if (anchor && (event.metaKey || event.ctrlKey)) {
          const safe = sanitizeHref(anchor.getAttribute('href') || '');
          if (safe) {
            event.preventDefault();
            void storageApi.openExternalUrl(safe);
            return true;
          }
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const delay = debounceMsRef.current;
      if (delay <= 0) {
        dirtyEmitRef.current = false;
        const md = tiptapJsonToMarkdown(ed.getJSON());
        lastEmittedRef.current = md;
        onChangeRef.current(md);
        return;
      }
      dirtyEmitRef.current = true;
      if (emitTimerRef.current) {
        clearTimeout(emitTimerRef.current);
      }
      emitTimerRef.current = setTimeout(() => {
        flushPendingEmit();
      }, delay);
    },
  });

  editorInstanceRef.current = editor;

  // 向父组件暴露聚焦与立即同步刷盘控制句柄
  useEffect(() => {
    if (!editorRef) return;
    editorRef.current = {
      focus: () => {
        editor?.commands.focus('end');
      },
      flush: flushPendingEmit,
    };
    return () => {
      editorRef.current = null;
    };
  }, [editor, editorRef, flushPendingEmit]);

  // 切视图、关窗、退出前及组件卸载时强制同步刷出防抖内容，确保零丢字
  useEffect(() => {
    if (debounceMs <= 0) return;
    const unregister = registerBeforeFlushHook(`rich-editor:${hookId}`, () => {
      flushPendingEmit();
    });
    return () => {
      unregister();
      flushPendingEmit();
    };
  }, [debounceMs, hookId, flushPendingEmit]);

  useEffect(() => {
    if (autoFocus && editor) {
      setTimeout(() => editor.commands.focus('end'), 15);
    }
  }, [autoFocus, editor]);

  // 外部动态切换 placeholder（如待办快建收起/展开态）时轻量刷新占位装饰，不进入撤销栈
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta('addToHistory', false));
  }, [editor, placeholder]);

  // Keep controlled Markdown value synced when switched/cleared externally
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedRef.current) return;
    if (emitTimerRef.current) {
      clearTimeout(emitTimerRef.current);
      emitTimerRef.current = null;
    }
    dirtyEmitRef.current = false;
    lastEmittedRef.current = value;
    editor.commands.setContent(markdownToHtml(value), { emitUpdate: false });
  }, [editor, value]);

  // Register Tauri native OS file drag-drop target
  useEffect(() => {
    if (!onAddAttachment) return;
    return registerNativeDropZone({
      getElement: () => containerRef.current,
      priority: dropPriority,
      onHoverChange: (hover) => setDragOver(hover),
      onDropPaths: (paths) => {
        const addAtt = onAddAttRef.current;
        if (!addAtt) return;
        void ingestLocalPathsToAttachments(
          paths,
          addAtt,
          pushToast,
          dictRef.current.attAdded,
          dictRef.current.attLargeWarn,
        );
      },
    });
  }, [onAddAttachment, dropPriority, pushToast]);

  return (
    <div
      ref={containerRef}
      onDragOver={(e) => {
        if (!onAddAttachment) return;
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
        if (!onAddAttachment) return;
        const files = e.dataTransfer?.files;
        setDragOver(false);
        if (files && files.length > 0) {
          e.preventDefault();
          void ingestBrowserFilesToAttachments(
            files,
            onAddAttachment,
            pushToast,
            t.attAdded,
            t.attLargeWarn,
          );
        }
      }}
      className={resolveContainerClassName(variant, showToolbar, fillHeight, className)}
      style={resolveContainerStyle(variant, showToolbar, fillHeight, minHeight, maxHeight)}
      onKeyDownCapture={(e) => {
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
        const ed = editorInstanceRef.current;
        if (!ed || ed.isDestroyed) return;
        const action = resolveDocEditorShortcut(e.nativeEvent);
        if (!action) {
          if (isBlockedNonTyporaEditorShortcut(e.nativeEvent)) {
            e.preventDefault();
            e.stopPropagation();
          }
          return;
        }
        let handled = true;
        if (action === 'bold') ed.chain().focus().toggleBold().run();
        else if (action === 'italic') ed.chain().focus().toggleItalic().run();
        else if (action === 'strike') ed.chain().focus().toggleStrike().run();
        else if (action === 'code') ed.chain().focus().toggleCode().run();
        else if (action === 'link') setOpenLinkSignal((n) => n + 1);
        else if (action === 'toggleTaskCheck' && !onSubmitRef.current) {
          handled = toggleRichTaskItemChecked(ed);
        }
        else if (action === 'clearFormat') ed.chain().focus().unsetAllMarks().clearNodes().run();
        else if (action === 'paragraph') ed.chain().focus().setParagraph().run();
        else if (action === 'heading1') ed.chain().focus().toggleHeading({ level: 1 }).run();
        else if (action === 'heading2') ed.chain().focus().toggleHeading({ level: 2 }).run();
        else if (action === 'heading3') ed.chain().focus().toggleHeading({ level: 3 }).run();
        else if (action === 'heading4') ed.chain().focus().toggleHeading({ level: 4 }).run();
        else if (action === 'heading5') ed.chain().focus().toggleHeading({ level: 5 }).run();
        else if (action === 'heading6') ed.chain().focus().toggleHeading({ level: 6 }).run();
        else if (action === 'headingPromote') handled = stepCurrentHeadingLevel(ed, -1);
        else if (action === 'headingDemote') handled = stepCurrentHeadingLevel(ed, 1);
        else if (action === 'orderedList') ed.chain().focus().toggleOrderedList().run();
        else if (action === 'bulletList') ed.chain().focus().toggleBulletList().run();
        else if (action === 'taskList') ed.chain().focus().toggleTaskList().run();
        else if (action === 'blockquote') ed.chain().focus().toggleBlockquote().run();
        else if (action === 'codeBlock') ed.chain().focus().toggleCodeBlock().run();
        else handled = false;
        if (handled) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onClick={(e) => {
        if (!showToolbar && editor) {
          const target = e.target as HTMLElement | null;
          if (!target?.closest('.ProseMirror')) {
            editor.commands.focus('end');
          }
        }
      }}
    >
      {/* 可折叠格式工具条触发器（默认收起为轻量 Aa 按钮，点击后本会话保持展开） */}
      {showToolbar && toolbarCollapsible && editor && (
        <div className="flex items-center justify-end pb-1">
          <button
            type="button"
            onClick={toggleCollapsibleToolbar}
            title={lang === 'zh' ? '切换格式工具条' : 'Toggle formatting toolbar'}
            className="h-[24px] px-2 rounded-[6px] text-[11.5px] font-semibold ap-ease hover:bg-[var(--hover)]"
            style={{
              background: resolvedToolbarOpen ? 'var(--accent-soft)' : 'transparent',
              color: resolvedToolbarOpen ? 'var(--accent)' : 'var(--text-3)',
            }}
          >
            Aa
          </button>
        </div>
      )}

      {/* Permanent Compact Rich-Text Formatting Toolbar */}
      {effectiveShowToolbar && editor && (
        <PermanentRichToolbar
          editor={editor}
          variant={variant}
          openLinkSignal={openLinkSignal}
          t={t}
          pushToast={pushToast}
        />
      )}

      {showToolbar ? (
        <div
          className={`ap-prose cursor-text ${fillHeight ? 'ap-prose-fill flex-1 min-h-0 flex flex-col' : ''} ${
            variant === 'input' ? 'px-3 py-2' : ''
          }`}
          style={
            fillHeight
              ? {
                  minHeight,
                  overflowY: 'auto',
                }
              : {
                  minHeight,
                  maxHeight,
                  overflowY: 'auto',
                }
          }
          onClick={(e) => {
            if (!editor) return;
            const target = e.target as HTMLElement | null;
            if (!target?.closest('.ProseMirror')) {
              editor.commands.focus('end');
            }
          }}
        >
          <EditorContent editor={editor} className={fillHeight ? 'flex-1 flex flex-col' : undefined} />
        </div>
      ) : (
        <EditorContent editor={editor} className={fillHeight ? 'flex-1 flex flex-col' : undefined} />
      )}

      {/* Drag-Drop Apple Highlight Overlay */}
      {dragOver && (
        <div
          className="pointer-events-none absolute inset-0 rounded-[9px] flex items-center justify-center gap-1.5 text-[12.5px] font-medium z-10"
          style={{
            background: 'color-mix(in srgb, var(--accent) 12%, var(--bg-card))',
            border: '1.5px dashed var(--accent)',
            color: 'var(--accent)',
          }}
        >
          <Paperclip className="w-3.5 h-3.5" />
          {t.richDropHint}
        </div>
      )}

      {/* Apple Floating Selection Bubble Toolbar */}
      {editor && (
        <SelectionBubbleToolbar
          editor={editor}
          openLinkSignal={effectiveShowToolbar ? 0 : openLinkSignal}
          t={t}
          pushToast={pushToast}
        />
      )}
    </div>
  );
}

/**
 * 富文本工具栏图标按钮。
 */
function ToolbarBtn({
  active,
  compact = false,
  title,
  onClick,
  children,
}: {
  active: boolean;
  compact?: boolean;
  title: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`${
        compact ? 'w-6 h-6 rounded-[6px]' : 'w-7 h-7 rounded-[7px]'
      } inline-flex items-center justify-center ap-ease hover:bg-[var(--bg-subtle-hover)]`}
      style={{
        background: active ? 'var(--accent-soft)' : 'transparent',
        color: active ? 'var(--accent)' : 'var(--text-2)',
      }}
    >
      {children}
    </button>
  );
}
