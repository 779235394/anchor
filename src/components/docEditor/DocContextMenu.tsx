import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowDownAZ,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpZA,
  Bold,
  CheckSquare,
  Clipboard,
  ClipboardType,
  Code,
  Code2,
  Copy,
  Eraser,
  FileCode2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Info,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Plus,
  Quote,
  Scissors,
  Sigma,
  Sparkles,
  Strikethrough,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
} from 'lucide-react';
import { getShortcutHint, withShortcutTitle } from './docShortcuts';

export interface DocContextMenuActions {
  hasSelection: boolean;
  inTable?: boolean;
  onCut: () => void;
  onCopy: () => void;
  onCopyMarkdown: () => void;
  onCopyPlainText: () => void;
  onCopyRichText: () => void;
  onPaste: () => void;
  onPastePlainText: () => void;
  onBold: () => void;
  onItalic: () => void;
  onUnderline: () => void;
  onStrike: () => void;
  onHighlight: () => void;
  onCode: () => void;
  onLink: () => void;
  onClearFormat: () => void;
  onParagraph?: () => void;
  onHeading: (level: 1 | 2 | 3) => void;
  onTaskList: () => void;
  onBulletList: () => void;
  onOrderedList: () => void;
  onBlockquote: () => void;
  onCodeBlock: () => void;
  onInsertTable: () => void;
  onInsertCallout?: () => void;
  onInsertMathBlock: () => void;
  onInsertHr: () => void;
  // 表格语境专属操作
  onTableAddRowBefore?: () => void;
  onTableAddRowAfter?: () => void;
  onTableAddColBefore?: () => void;
  onTableAddColAfter?: () => void;
  onTableMoveRow?: (delta: -1 | 1) => void;
  onTableMoveCol?: (delta: -1 | 1) => void;
  onTableAlign?: (align: 'left' | 'center' | 'right') => void;
  onTableSort?: (dir: 'asc' | 'desc') => void;
  onTableCopyMd?: () => void;
  onTableDeleteRow?: () => void;
  onTableDeleteCol?: () => void;
  onTableDelete?: () => void;
}

interface DocContextMenuProps {
  pos: { x: number; y: number } | null;
  lang: 'zh' | 'en';
  actions: DocContextMenuActions;
  onClose: () => void;
}

/** 知识库所见即所得与源码态共用的原生风格语境右键菜单（Portal 渲染防裁切） */
export function DocContextMenu({ pos, lang, actions, onClose }: DocContextMenuProps) {
  const zh = lang !== 'en';
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!pos) {
      setCoords(null);
      return;
    }
    const el = menuRef.current;
    const menuW = el?.offsetWidth || 236;
    const menuH = el?.offsetHeight || 360;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;

    let left = pos.x;
    if (left + menuW > vw - margin) {
      left = Math.max(margin, vw - menuW - margin);
    }
    let top = pos.y;
    if (top + menuH > vh - margin) {
      const flipped = pos.y - menuH;
      top = flipped >= margin ? flipped : Math.max(margin, vh - menuH - margin);
    }
    setCoords({ top, left });
  }, [pos]);

  useEffect(() => {
    if (!pos) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    const onScroll = () => onClose();
    const onResize = () => onClose();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
    };
  }, [pos, onClose]);

  if (!pos) return null;

  const runAndClose = (fn?: () => void) => {
    onClose();
    fn?.();
  };

  const rowCls =
    'w-full h-7 px-2.5 rounded-[7px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center gap-2 ap-ease disabled:opacity-35 disabled:pointer-events-none';
  const iconBtnCls =
    'w-6 h-6 rounded-[6px] inline-flex items-center justify-center text-[var(--text-2)] hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--text-1)] ap-ease';

  let copyMdLabel = zh ? '复制全文为 Markdown' : 'Copy Doc as Markdown';
  if (actions.hasSelection) {
    copyMdLabel = zh ? '复制选区为 Markdown' : 'Copy Selection as Markdown';
  }

  return createPortal(
    <div
      ref={menuRef}
      style={{
        position: 'fixed',
        top: coords ? coords.top : -9999,
        left: coords ? coords.left : -9999,
        visibility: coords ? 'visible' : 'hidden',
        zIndex: 48,
      }}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onContextMenu={(e) => e.preventDefault()}
      className="w-[238px] p-1.5 rounded-[12px] ap-glass-float max-h-[calc(100vh-20px)] overflow-y-auto select-none space-y-0.5"
    >
      {/* 顶部单行行内格式快捷胶囊条 */}
      <div
        className="flex items-center justify-between gap-0.5 px-1 pb-1.5 mb-1"
        style={{ borderBottom: '1px solid var(--hairline-soft)' }}
      >
        <button
          type="button"
          title={withShortcutTitle(zh ? '加粗' : 'Bold', 'bold')}
          onClick={() => runAndClose(actions.onBold)}
          className={iconBtnCls}
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '斜体' : 'Italic', 'italic')}
          onClick={() => runAndClose(actions.onItalic)}
          className={iconBtnCls}
        >
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '下划线' : 'Underline', 'underline')}
          onClick={() => runAndClose(actions.onUnderline)}
          className={iconBtnCls}
        >
          <UnderlineIcon className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '删除线' : 'Strikethrough', 'strike')}
          onClick={() => runAndClose(actions.onStrike)}
          className={iconBtnCls}
        >
          <Strikethrough className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={zh ? '高亮' : 'Highlight'}
          onClick={() => runAndClose(actions.onHighlight)}
          className={iconBtnCls}
        >
          <Highlighter className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '行内代码' : 'Inline Code', 'code')}
          onClick={() => runAndClose(actions.onCode)}
          className={iconBtnCls}
        >
          <Code className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '链接' : 'Link', 'link')}
          onClick={() => runAndClose(actions.onLink)}
          className={iconBtnCls}
        >
          <Link2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '清除格式' : 'Clear Formatting', 'clearFormat')}
          onClick={() => runAndClose(actions.onClearFormat)}
          className={iconBtnCls}
        >
          <Eraser className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 表格专属语境区 */}
      {actions.inTable && (
        <>
          <div
            className="px-2 pt-0.5 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.04em]"
            style={{ color: 'var(--text-4)' }}
          >
            {zh ? '表格操作' : 'Table'}
          </div>
          <div className="flex items-center justify-between gap-0.5 px-1 py-0.5">
            <button
              type="button"
              title={zh ? '左对齐' : 'Align left'}
              onClick={() => runAndClose(() => actions.onTableAlign?.('left'))}
              className={iconBtnCls}
            >
              <AlignLeft className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title={zh ? '居中对齐' : 'Align center'}
              onClick={() => runAndClose(() => actions.onTableAlign?.('center'))}
              className={iconBtnCls}
            >
              <AlignCenter className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title={zh ? '右对齐' : 'Align right'}
              onClick={() => runAndClose(() => actions.onTableAlign?.('right'))}
              className={iconBtnCls}
            >
              <AlignRight className="w-3.5 h-3.5" />
            </button>
            <span className="w-px h-3.5" style={{ background: 'var(--hairline)' }} />
            <button
              type="button"
              title={zh ? '按当前列升序排序' : 'Sort column ascending'}
              onClick={() => runAndClose(() => actions.onTableSort?.('asc'))}
              className={iconBtnCls}
            >
              <ArrowDownAZ className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              title={zh ? '按当前列降序排序' : 'Sort column descending'}
              onClick={() => runAndClose(() => actions.onTableSort?.('desc'))}
              className={iconBtnCls}
            >
              <ArrowUpZA className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1 px-1 py-0.5">
            {actions.onTableAddRowBefore && (
              <button
                type="button"
                onClick={() => runAndClose(actions.onTableAddRowBefore)}
                className="h-6 px-1.5 rounded-[6px] text-[11px] hover:bg-[var(--bg-subtle)] flex items-center gap-1"
                style={{ color: 'var(--text-1)' }}
              >
                <Plus className="w-3 h-3 opacity-70 shrink-0" />
                <span className="truncate">{zh ? '上方插行' : 'Row above'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => runAndClose(actions.onTableAddRowAfter)}
              className="h-6 px-1.5 rounded-[6px] text-[11px] hover:bg-[var(--bg-subtle)] flex items-center gap-1"
              style={{ color: 'var(--text-1)' }}
            >
              <Plus className="w-3 h-3 opacity-70 shrink-0" />
              <span className="truncate">{zh ? '下方插行' : 'Row below'}</span>
            </button>
            {actions.onTableAddColBefore && (
              <button
                type="button"
                onClick={() => runAndClose(actions.onTableAddColBefore)}
                className="h-6 px-1.5 rounded-[6px] text-[11px] hover:bg-[var(--bg-subtle)] flex items-center gap-1"
                style={{ color: 'var(--text-1)' }}
              >
                <Plus className="w-3 h-3 opacity-70 shrink-0" />
                <span className="truncate">{zh ? '左侧插列' : 'Col left'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => runAndClose(actions.onTableAddColAfter)}
              className="h-6 px-1.5 rounded-[6px] text-[11px] hover:bg-[var(--bg-subtle)] flex items-center gap-1"
              style={{ color: 'var(--text-1)' }}
            >
              <Plus className="w-3 h-3 opacity-70 shrink-0" />
              <span className="truncate">{zh ? '右侧插列' : 'Col right'}</span>
            </button>
          </div>
          {(actions.onTableMoveRow || actions.onTableMoveCol) && (
            <div className="flex items-center justify-between gap-0.5 px-1 py-0.5">
              {actions.onTableMoveRow && (
                <>
                  <button
                    type="button"
                    title={zh ? '上移当前行' : 'Move row up'}
                    onClick={() => runAndClose(() => actions.onTableMoveRow?.(-1))}
                    className={iconBtnCls}
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title={zh ? '下移当前行' : 'Move row down'}
                    onClick={() => runAndClose(() => actions.onTableMoveRow?.(1))}
                    className={iconBtnCls}
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              {actions.onTableMoveCol && (
                <>
                  <button
                    type="button"
                    title={zh ? '左移当前列' : 'Move column left'}
                    onClick={() => runAndClose(() => actions.onTableMoveCol?.(-1))}
                    className={iconBtnCls}
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title={zh ? '右移当前列' : 'Move column right'}
                    onClick={() => runAndClose(() => actions.onTableMoveCol?.(1))}
                    className={iconBtnCls}
                  >
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                title={zh ? '复制整表 Markdown' : 'Copy table as Markdown'}
                onClick={() => runAndClose(actions.onTableCopyMd)}
                className="flex-1 h-6 px-1.5 rounded-[6px] text-[11px] hover:bg-[var(--bg-subtle)] inline-flex items-center justify-center gap-1"
                style={{ color: 'var(--text-2)' }}
              >
                <FileCode2 className="w-3 h-3 opacity-75 shrink-0" />
                <span className="truncate">{zh ? '复制整表' : 'Copy MD'}</span>
              </button>
            </div>
          )}
          {!actions.onTableMoveRow && !actions.onTableMoveCol && (
            <button
              type="button"
              onClick={() => runAndClose(actions.onTableCopyMd)}
              className={rowCls}
              style={{ color: 'var(--text-1)' }}
            >
              <FileCode2 className="w-3.5 h-3.5 opacity-70" />
              <span>{zh ? '复制整表 Markdown' : 'Copy table as Markdown'}</span>
            </button>
          )}
          <div className="flex items-center gap-1 px-1 pt-0.5">
            <button
              type="button"
              onClick={() => runAndClose(actions.onTableDeleteRow)}
              className="flex-1 h-6 px-1.5 rounded-[6px] text-[11px] hover:bg-[var(--status-red-soft)]"
              style={{ color: 'var(--status-red)' }}
            >
              {zh ? '删行' : 'Del row'}
            </button>
            <button
              type="button"
              onClick={() => runAndClose(actions.onTableDeleteCol)}
              className="flex-1 h-6 px-1.5 rounded-[6px] text-[11px] hover:bg-[var(--status-red-soft)]"
              style={{ color: 'var(--status-red)' }}
            >
              {zh ? '删列' : 'Del col'}
            </button>
            <button
              type="button"
              onClick={() => runAndClose(actions.onTableDelete)}
              className="flex-1 h-6 px-1.5 rounded-[6px] text-[11px] hover:bg-[var(--status-red-soft)] inline-flex items-center justify-center gap-0.5"
              style={{ color: 'var(--status-red)' }}
            >
              <Trash2 className="w-3 h-3" />
              <span>{zh ? '删表' : 'Table'}</span>
            </button>
          </div>
          <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
        </>
      )}

      {/* 剪贴板核心区 */}
      <button
        type="button"
        disabled={!actions.hasSelection}
        onClick={() => runAndClose(actions.onCut)}
        className={rowCls}
        style={{ color: 'var(--text-1)' }}
      >
        <Scissors className="w-3.5 h-3.5 opacity-70" />
        <span className="flex-1">{zh ? '剪切' : 'Cut'}</span>
      </button>
      <button
        type="button"
        disabled={!actions.hasSelection}
        onClick={() => runAndClose(actions.onCopy)}
        className={rowCls}
        style={{ color: 'var(--text-1)' }}
      >
        <Copy className="w-3.5 h-3.5 opacity-70" />
        <span className="flex-1">{zh ? '复制' : 'Copy'}</span>
      </button>
      <button
        type="button"
        onClick={() => runAndClose(actions.onCopyMarkdown)}
        className={rowCls}
        style={{ color: 'var(--text-1)' }}
      >
        <FileCode2 className="w-3.5 h-3.5 opacity-70" />
        <span className="flex-1">{copyMdLabel}</span>
      </button>
      <button
        type="button"
        onClick={() => runAndClose(actions.onCopyPlainText)}
        className={rowCls}
        style={{ color: 'var(--text-1)' }}
      >
        <FileText className="w-3.5 h-3.5 opacity-70" />
        <span className="flex-1">{zh ? '复制为纯文本' : 'Copy as Plain Text'}</span>
      </button>
      <button
        type="button"
        onClick={() => runAndClose(actions.onCopyRichText)}
        className={rowCls}
        style={{ color: 'var(--text-1)' }}
      >
        <Sparkles className="w-3.5 h-3.5 opacity-70" />
        <span className="flex-1">{zh ? '复制为富文本' : 'Copy as Rich Text'}</span>
      </button>
      <button
        type="button"
        onClick={() => runAndClose(actions.onPaste)}
        className={rowCls}
        style={{ color: 'var(--text-1)' }}
      >
        <Clipboard className="w-3.5 h-3.5 opacity-70" />
        <span className="flex-1">{zh ? '粘贴' : 'Paste'}</span>
      </button>
      <button
        type="button"
        onClick={() => runAndClose(actions.onPastePlainText)}
        className={rowCls}
        style={{ color: 'var(--text-1)' }}
      >
        <ClipboardType className="w-3.5 h-3.5 opacity-70" />
        <span className="flex-1">{zh ? '粘贴为纯文本' : 'Paste as Plain Text'}</span>
        <span className="text-[10px] font-mono opacity-55">{getShortcutHint('pastePlain')}</span>
      </button>

      <div className="my-1" style={{ borderTop: '1px solid var(--hairline-soft)' }} />

      {/* 快捷段落与块插入微按钮条 */}
      <div
        className="px-2 pt-0.5 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.04em]"
        style={{ color: 'var(--text-4)' }}
      >
        {zh ? '段落与插入' : 'Paragraph & Insert'}
      </div>
      <div className="grid grid-cols-8 gap-0.5 px-1 pb-0.5">
        {actions.onParagraph && (
          <button
            type="button"
            title={withShortcutTitle(zh ? '转为正文段落' : 'Normal Paragraph', 'paragraph')}
            onClick={() => runAndClose(actions.onParagraph)}
            className={iconBtnCls}
          >
            <Pilcrow className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          title={withShortcutTitle(zh ? '一级标题' : 'Heading 1', 'heading1')}
          onClick={() => runAndClose(() => actions.onHeading(1))}
          className={iconBtnCls}
        >
          <Heading1 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '二级标题' : 'Heading 2', 'heading2')}
          onClick={() => runAndClose(() => actions.onHeading(2))}
          className={iconBtnCls}
        >
          <Heading2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '三级标题' : 'Heading 3', 'heading3')}
          onClick={() => runAndClose(() => actions.onHeading(3))}
          className={iconBtnCls}
        >
          <Heading3 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '任务清单' : 'Task List', 'taskList')}
          onClick={() => runAndClose(actions.onTaskList)}
          className={iconBtnCls}
        >
          <CheckSquare className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '无序列表' : 'Bullet List', 'bulletList')}
          onClick={() => runAndClose(actions.onBulletList)}
          className={iconBtnCls}
        >
          <List className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '有序列表' : 'Numbered List', 'orderedList')}
          onClick={() => runAndClose(actions.onOrderedList)}
          className={iconBtnCls}
        >
          <ListOrdered className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={withShortcutTitle(zh ? '引用块' : 'Blockquote', 'blockquote')}
          onClick={() => runAndClose(actions.onBlockquote)}
          className={iconBtnCls}
        >
          <Quote className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="grid grid-cols-5 gap-0.5 px-1">
        <button
          type="button"
          title={withShortcutTitle(zh ? '代码块' : 'Code Block', 'codeBlock')}
          onClick={() => runAndClose(actions.onCodeBlock)}
          className={iconBtnCls}
        >
          <Code2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={zh ? '插入表格' : 'Insert Table'}
          onClick={() => runAndClose(actions.onInsertTable)}
          className={iconBtnCls}
        >
          <Table2 className="w-3.5 h-3.5" />
        </button>
        {actions.onInsertCallout && (
          <button
            type="button"
            title={zh ? '插入提示块' : 'Insert Callout'}
            onClick={() => runAndClose(actions.onInsertCallout)}
            className={iconBtnCls}
          >
            <Info className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          type="button"
          title={withShortcutTitle(zh ? '插入数学公式' : 'Insert Math Block', 'mathBlock')}
          onClick={() => runAndClose(actions.onInsertMathBlock)}
          className={iconBtnCls}
        >
          <Sigma className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={zh ? '插入分割线' : 'Horizontal Rule'}
          onClick={() => runAndClose(actions.onInsertHr)}
          className={iconBtnCls}
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>,
    document.body,
  );
}
