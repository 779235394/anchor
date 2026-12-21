import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/react';
import {
  ArrowDown,
  ArrowUp,
  Bold,
  CheckSquare,
  Code,
  Code2,
  Copy,
  CopyPlus,
  Eraser,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Info,
  Italic,
  Keyboard,
  Link2,
  List,
  ListOrdered,
  Pilcrow,
  Quote,
  Strikethrough,
  Subscript as SubIcon,
  Superscript as SupIcon,
  Trash2,
  Underline as UnderlineIcon,
} from 'lucide-react';
import { tiptapJsonToMarkdown } from '@/domain/markdown';
import { useWorkbenchStore } from '@/store/workbenchStore';
import {
  EditorToolbarBtn,
  ToolbarTooltipPortal,
  useToolbarTooltip,
} from '@/components/EditorToolbarTooltip';
import { getShortcutHint } from './docShortcuts';

export interface DocSelectionBubbleAnchor {
  top: number;
  bottom: number;
  centerX: number;
  /** 位于表格内划词时优先翻转至选区下方，避免与表格悬浮工具条重叠 */
  preferBelow?: boolean;
}

interface DocSelectionBubbleProps {
  editor: Editor;
  pos: DocSelectionBubbleAnchor;
  lang: 'zh' | 'en';
  onOpenLinkEditor: () => void;
}

/** 知识库所见即所得划词悬浮格式气泡栏（L3 玻璃材质，经 Portal 按实测宽高视口钳位彻底防窄栏裁切） */
export function DocSelectionBubble({
  editor,
  pos,
  lang,
  onOpenLinkEditor,
}: DocSelectionBubbleProps) {
  const zh = lang !== 'en';
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const toolbarTooltip = useToolbarTooltip('top');

  useLayoutEffect(() => {
    const el = bubbleRef.current;
    const bubbleW = el?.offsetWidth || 384;
    const bubbleH = el?.offsetHeight || 42;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;

    const rawLeft = pos.centerX - bubbleW / 2;
    const clampedLeft = Math.max(margin, Math.min(vw - bubbleW - margin, rawLeft));

    const gap = 12;
    let nextTop = pos.top - bubbleH - gap;
    if (pos.preferBelow) {
      const belowTop = pos.bottom + gap;
      if (belowTop + bubbleH <= vh - margin) {
        nextTop = belowTop;
      } else {
        nextTop = Math.max(margin, pos.top - bubbleH - gap);
      }
    } else if (nextTop < margin) {
      nextTop = Math.min(vh - bubbleH - margin, pos.bottom + gap);
    }

    setCoords({ top: Math.max(margin, nextTop), left: clampedLeft });
  }, [pos.bottom, pos.centerX, pos.preferBelow, pos.top]);

  /** 生成划词气泡图标按钮统一样式（与顶部工具栏热区对齐） */
  const btnCls = (active: boolean) =>
    `w-[30px] h-[30px] rounded-[7px] inline-flex items-center justify-center ap-ease ${
      active
        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
        : 'text-[var(--text-2)] hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--text-1)]'
    }`;

  return (
    <>
      {createPortal(
        <div
          ref={bubbleRef}
          style={{
            position: 'fixed',
            top: coords ? coords.top : -9999,
            left: coords ? coords.left : -9999,
            visibility: coords ? 'visible' : 'hidden',
            zIndex: 44,
          }}
          onMouseDown={(e) => e.preventDefault()}
          className="inline-flex items-center gap-0.5 px-2 py-1.5 rounded-[12px] ap-glass-float ap-selection-bubble select-none"
        >
          <EditorToolbarBtn
            label={zh ? '加粗' : 'Bold'}
            shortcutAction="bold"
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleBold().run()}
            className={btnCls(editor.isActive('bold'))}
          >
            <Bold className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '斜体' : 'Italic'}
            shortcutAction="italic"
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleItalic().run()}
            className={btnCls(editor.isActive('italic'))}
          >
            <Italic className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '下划线' : 'Underline'}
            shortcutAction="underline"
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleUnderline().run()}
            className={btnCls(editor.isActive('underline'))}
          >
            <UnderlineIcon className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '删除线' : 'Strikethrough'}
            shortcutAction="strike"
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleStrike().run()}
            className={btnCls(editor.isActive('strike'))}
          >
            <Strikethrough className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '高亮' : 'Highlight'}
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleHighlight().run()}
            className={btnCls(editor.isActive('highlight'))}
          >
            <Highlighter className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '行内代码' : 'Inline Code'}
            shortcutAction="code"
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleCode().run()}
            className={btnCls(editor.isActive('code'))}
          >
            <Code className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '快捷键标记 (<kbd>)' : 'Keyboard key (<kbd>)'}
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleMark('kbd').run()}
            className={btnCls(editor.isActive('kbd'))}
          >
            <Keyboard className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <span className="w-px h-4 mx-1" style={{ background: 'var(--hairline)' }} />
          <EditorToolbarBtn
            label={zh ? '上标' : 'Superscript'}
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleSuperscript().run()}
            className={btnCls(editor.isActive('superscript'))}
          >
            <SupIcon className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '下标' : 'Subscript'}
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().toggleSubscript().run()}
            className={btnCls(editor.isActive('subscript'))}
          >
            <SubIcon className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '插入链接' : 'Link'}
            shortcutAction="link"
            tooltip={toolbarTooltip}
            onClick={onOpenLinkEditor}
            className={btnCls(editor.isActive('link'))}
          >
            <Link2 className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={zh ? '清除格式' : 'Clear Formatting'}
            shortcutAction="clearFormat"
            tooltip={toolbarTooltip}
            onClick={() => editor.chain().focus().unsetAllMarks().run()}
            className={btnCls(false)}
          >
            <Eraser className="w-[17px] h-[17px]" />
          </EditorToolbarBtn>
        </div>,
        document.body,
      )}
      <ToolbarTooltipPortal tip={toolbarTooltip.tip} />
    </>
  );
}

export interface HoveredTopBlockInfo {
  index: number;
  pos: number;
  nodeSize: number;
  top: number;
  left: number;
}

interface DocBlockHandleProps {
  editor: Editor;
  block: HoveredTopBlockInfo;
  lang: 'zh' | 'en';
  onClose: () => void;
  onMenuOpenChange?: (open: boolean) => void;
}

const ATOMIC_BLOCK_TYPES = new Set([
  'frontmatter',
  'mathBlock',
  'image',
  'inlineToc',
  'footnotes',
  'horizontalRule',
  'table',
  'callout',
  'detailsBlock',
]);

/** 悬停段落左侧渐显的轻量六点块手柄（支持拖拽调序、上移/下移、类型转换、复制块 Markdown 与删除） */
export function DocBlockHandle({
  editor,
  block,
  lang,
  onClose,
  onMenuOpenChange,
}: DocBlockHandleProps) {
  const zh = lang !== 'en';
  const pushToast = useWorkbenchStore((s) => s.pushToast);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number } | null>(null);
  const [dropLine, setDropLine] = useState<{ top: number; left: number; width: number } | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  /** 短暂屏蔽拖拽松手触发的 click，并于下个事件循环自动归零避免移出松手吞掉下次点击 */
  const armSuppressClick = () => {
    suppressClickRef.current = true;
    if (suppressClickTimerRef.current) clearTimeout(suppressClickTimerRef.current);
    suppressClickTimerRef.current = setTimeout(() => {
      suppressClickTimerRef.current = null;
      suppressClickRef.current = false;
    }, 0);
  };

  /** 组件卸载时确保清理正在进行的拖拽全局事件监听与光标样式 */
  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
      if (suppressClickTimerRef.current) {
        clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
    };
  }, []);

  /** 更新块操作菜单展开态并同步通知父级锁定或释放当前悬停块 */
  const setMenuState = (open: boolean) => {
    setMenuOpen(open);
    onMenuOpenChange?.(open);
    if (!open) {
      setMenuCoords(null);
    }
  };

  /** 点击菜单与手柄外部任意位置或按 Escape 时立即关闭并释放高亮态 */
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (
        (triggerRef.current && triggerRef.current.contains(target)) ||
        (menuRef.current && menuRef.current.contains(target))
      ) {
        return;
      }
      setMenuState(false);
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setMenuState(false);
        onClose();
      }
    };
    const onScroll = (ev: Event) => {
      if (menuRef.current && ev.target instanceof Node && menuRef.current.contains(ev.target)) {
        return;
      }
      setMenuState(false);
    };
    const onResize = () => {
      setMenuState(false);
    };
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen]);

  /** 基于触发按钮的真实视口坐标计算弹出菜单位置（优先偏离当前行下方或右侧，底部自动向上翻转防裁切） */
  useLayoutEffect(() => {
    if (!menuOpen || !triggerRef.current) return;
    const btnRect = triggerRef.current.getBoundingClientRect();
    const menuEl = menuRef.current;
    const menuW = menuEl?.offsetWidth || 184;
    const menuH = menuEl?.offsetHeight || 348;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;

    // 默认锚定在手柄按钮正下方并右移避让边缘，同时不遮挡当前行左侧首字过多
    let left = btnRect.left;
    if (left + menuW > vw - margin) {
      left = Math.max(margin, vw - menuW - margin);
    }
    let top = btnRect.bottom + 8;
    if (top + menuH > vh - margin) {
      const flippedTop = btnRect.top - menuH - 8;
      top = flippedTop >= margin ? flippedTop : Math.max(margin, vh - menuH - margin);
    }
    setMenuCoords({ top, left });
  }, [menuOpen, block.top, block.left]);

  /** 按当前最新 ProseMirror 文档实时定位指定顶层块的边界，防止编辑后索引或偏移越界 */
  const resolveLiveBlock = () => {
    const doc = editor.state.doc;
    if (block.index < 0 || block.index >= doc.childCount) return null;
    let pos = 0;
    for (let i = 0; i < block.index; i += 1) {
      pos += doc.child(i).nodeSize;
    }
    const child = doc.child(block.index);
    return { index: block.index, pos, size: child.nodeSize, child };
  };

  const totalTopBlocks = editor.state.doc.childCount;
  const canMoveUp = block.index > 0 && block.index < totalTopBlocks;
  const canMoveDown = block.index >= 0 && block.index < totalTopBlocks - 1;
  const currentChild =
    block.index >= 0 && block.index < totalTopBlocks ? editor.state.doc.child(block.index) : null;
  const isAtomicBlock = currentChild ? ATOMIC_BLOCK_TYPES.has(currentChild.type.name) : false;

  /** 使用最小区间原子事务将指定顶层块移动到目标插槽（0 ~ childCount），避免重挂载区间外节点并完整支持单步撤销 */
  const moveTopBlockToSlot = (sourceIndex: number, targetSlot: number) => {
    const doc = editor.state.doc;
    if (sourceIndex < 0 || sourceIndex >= doc.childCount) return;
    if (targetSlot < 0 || targetSlot > doc.childCount) return;
    if (targetSlot === sourceIndex || targetSlot === sourceIndex + 1) return;

    const firstIdx = targetSlot < sourceIndex ? targetSlot : sourceIndex;
    const lastIdx = targetSlot < sourceIndex ? sourceIndex : targetSlot - 1;

    let startPos = 0;
    for (let i = 0; i < firstIdx; i += 1) {
      startPos += doc.child(i).nodeSize;
    }
    let endPos = startPos;
    for (let i = firstIdx; i <= lastIdx; i += 1) {
      endPos += doc.child(i).nodeSize;
    }

    const movingNode = doc.child(sourceIndex);
    const reordered = [];
    if (targetSlot < sourceIndex) {
      reordered.push(movingNode);
      for (let i = firstIdx; i < sourceIndex; i += 1) {
        reordered.push(doc.child(i));
      }
    } else {
      for (let i = sourceIndex + 1; i <= lastIdx; i += 1) {
        reordered.push(doc.child(i));
      }
      reordered.push(movingNode);
    }

    const tr = editor.state.tr.replaceWith(startPos, endPos, reordered);
    editor.view.dispatch(tr.scrollIntoView());
  };

  /** 手柄按下启动拖拽调序检测：纵向位移超过 5px 进入拖拽插槽提示态，近边缘 48px 自动滚屏 */
  const handleTriggerPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const sourceIndex = block.index;
    let moved = false;
    let currentTargetSlot: number | null = null;
    let lastClientY = e.clientY;
    let autoScrollRaf: number | null = null;
    const scrollContainer = editor.view.dom.closest('.overflow-y-auto') as HTMLElement | null;

    const recomputeDropSlot = (clientY: number) => {
      if (editor.isDestroyed) return;
      const pmDom = editor.view.dom;
      const domChildren = Array.from(pmDom.children) as HTMLElement[];
      if (domChildren.length === 0) return;
      const pmRect = pmDom.getBoundingClientRect();

      let slot = domChildren.length;
      let lineTop = domChildren[domChildren.length - 1].getBoundingClientRect().bottom + 2;
      for (let i = 0; i < domChildren.length; i += 1) {
        const r = domChildren[i].getBoundingClientRect();
        const midY = (r.top + r.bottom) / 2;
        if (clientY < midY) {
          slot = i;
          if (i > 0) {
            const prevRect = domChildren[i - 1].getBoundingClientRect();
            lineTop = (prevRect.bottom + r.top) / 2;
          } else {
            lineTop = r.top - 2;
          }
          break;
        }
      }

      currentTargetSlot = slot;
      setDropLine({ top: lineTop, left: pmRect.left, width: pmRect.width });
    };

    const runAutoScrollTick = () => {
      autoScrollRaf = null;
      if (!moved || !scrollContainer || editor.isDestroyed) return;
      const rect = scrollContainer.getBoundingClientRect();
      const edgeZone = 48;
      let delta = 0;
      if (lastClientY < rect.top + edgeZone) {
        const ratio = Math.min(1, (rect.top + edgeZone - lastClientY) / edgeZone);
        delta = -Math.ceil(4 + ratio * 12);
      } else if (lastClientY > rect.bottom - edgeZone) {
        const ratio = Math.min(1, (lastClientY - (rect.bottom - edgeZone)) / edgeZone);
        delta = Math.ceil(4 + ratio * 12);
      }
      if (delta !== 0) {
        scrollContainer.scrollTop += delta;
        recomputeDropSlot(lastClientY);
        autoScrollRaf = requestAnimationFrame(runAutoScrollTick);
      }
    };

    const cleanup = () => {
      if (autoScrollRaf !== null) {
        cancelAnimationFrame(autoScrollRaf);
        autoScrollRaf = null;
      }
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      document.body.style.cursor = '';
      setDropLine(null);
      dragCleanupRef.current = null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      lastClientY = ev.clientY;
      if (!moved) {
        if (Math.abs(ev.clientY - startY) < 5) return;
        moved = true;
        setMenuOpen(false);
        setMenuCoords(null);
        onMenuOpenChange?.(true);
        document.body.style.cursor = 'grabbing';
      }

      recomputeDropSlot(ev.clientY);
      if (scrollContainer && autoScrollRaf === null) {
        const rect = scrollContainer.getBoundingClientRect();
        if (ev.clientY < rect.top + 48 || ev.clientY > rect.bottom - 48) {
          autoScrollRaf = requestAnimationFrame(runAutoScrollTick);
        }
      }
    };

    const onPointerUp = () => {
      cleanup();
      if (moved) {
        armSuppressClick();
        onMenuOpenChange?.(false);
        if (
          currentTargetSlot !== null &&
          currentTargetSlot !== sourceIndex &&
          currentTargetSlot !== sourceIndex + 1
        ) {
          moveTopBlockToSlot(sourceIndex, currentTargetSlot);
        }
        onClose();
      }
    };

    const onPointerCancel = () => {
      cleanup();
      if (moved) {
        armSuppressClick();
        onMenuOpenChange?.(false);
      }
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
  };

  /** 使用 ProseMirror 原子事务将指定顶层块与相邻块互换位置，零崩溃且完整支持撤销栈 */
  const moveTopBlock = (delta: -1 | 1) => {
    const live = resolveLiveBlock();
    if (!live) return;
    const targetIdx = live.index + delta;
    if (targetIdx < 0 || targetIdx >= editor.state.doc.childCount) return;

    const children: Array<{ pos: number; size: number }> = [];
    let offset = 0;
    for (let i = 0; i < editor.state.doc.childCount; i += 1) {
      const child = editor.state.doc.child(i);
      children.push({ pos: offset, size: child.nodeSize });
      offset += child.nodeSize;
    }

    const firstIdx = Math.min(live.index, targetIdx);
    const secondIdx = Math.max(live.index, targetIdx);
    const first = children[firstIdx];
    const second = children[secondIdx];
    const firstNode = editor.state.doc.child(firstIdx);
    const secondNode = editor.state.doc.child(secondIdx);

    const tr = editor.state.tr.replaceWith(first.pos, second.pos + second.size, [
      secondNode,
      firstNode,
    ]);
    editor.view.dispatch(tr.scrollIntoView());
    setMenuState(false);
    onClose();
  };

  /** 向下复制当前顶层块 */
  const duplicateBlock = () => {
    const live = resolveLiveBlock();
    if (!live) return;
    const insertPos = live.pos + live.size;
    const tr = editor.state.tr.insert(insertPos, live.child.copy(live.child.content));
    editor.view.dispatch(tr.scrollIntoView());
    setMenuState(false);
    onClose();
  };

  /** 将当前顶层块序列化为 Markdown 写入剪贴板 */
  const copyBlockMarkdown = () => {
    const live = resolveLiveBlock();
    if (!live) return;
    const md = tiptapJsonToMarkdown({
      type: 'doc',
      content: [live.child.toJSON() as Record<string, unknown>],
    });
    void navigator.clipboard?.writeText(md).then(() => {
      pushToast(zh ? '已复制当前块 Markdown' : 'Copied block Markdown', 'ok');
    });
    setMenuState(false);
    onClose();
  };

  /** 删除当前顶层块（若为全文最后一块则安全替换为空段落防止文档结构非法） */
  const deleteBlock = () => {
    const live = resolveLiveBlock();
    if (!live) return;
    const doc = editor.state.doc;
    if (doc.childCount <= 1) {
      const emptyPara = editor.state.schema.nodes.paragraph?.create();
      if (emptyPara) {
        editor.view.dispatch(editor.state.tr.replaceWith(0, doc.content.size, emptyPara));
      }
    } else {
      const tr = editor.state.tr.delete(live.pos, live.pos + live.size);
      editor.view.dispatch(tr);
    }
    setMenuState(false);
    onClose();
  };

  /** 定位到当前块并应用类型转换，随后收起菜单与高亮状态（原子块自动跳过防误操作） */
  const convertBlock = (action: () => void) => {
    const live = resolveLiveBlock();
    if (!live) return;
    if (ATOMIC_BLOCK_TYPES.has(live.child.type.name)) {
      setMenuState(false);
      onClose();
      return;
    }
    editor.commands.setTextSelection(Math.min(live.pos + 1, editor.state.doc.content.size));
    action();
    setMenuState(false);
    onClose();
  };

  /** 在当前顶层块之后安全插入空白提示块，避免劈裂原段落或破坏原子块 */
  const insertCalloutBelow = () => {
    const live = resolveLiveBlock();
    if (!live) return;
    const insertPos = live.pos + live.size;
    editor
      .chain()
      .focus()
      .insertContentAt(insertPos, {
        type: 'callout',
        attrs: { calloutType: 'note', title: '' },
        content: [{ type: 'paragraph' }],
      })
      .run();
    setMenuState(false);
    onClose();
  };

  const rowCls =
    'w-full h-7 px-2.5 rounded-[7px] text-left text-[12.5px] hover:bg-[var(--bg-subtle)] flex items-center gap-2.5 ap-ease disabled:opacity-35 disabled:pointer-events-none';

  return (
    <div
      data-doc-block-handle="1"
      style={{
        position: 'absolute',
        top: block.top,
        left: Math.max(6, block.left - 30),
        zIndex: 25,
      }}
      onMouseDown={(e) => e.preventDefault()}
      className="select-none"
    >
      <button
        ref={triggerRef}
        type="button"
        title={zh ? '拖拽调序 · 点击打开块菜单' : 'Drag to reorder · Click for block menu'}
        onPointerDown={handleTriggerPointerDown}
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          setMenuState(!menuOpen);
        }}
        className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] ap-ease cursor-grab active:cursor-grabbing"
        style={{
          color: menuOpen ? 'var(--accent)' : 'var(--text-4)',
          background: menuOpen ? 'var(--accent-soft)' : 'transparent',
        }}
      >
        <GripVertical className="w-3.5 h-3.5" />
      </button>

      {dropLine &&
        createPortal(
          <div
            className="ap-block-drop-line"
            style={{
              position: 'fixed',
              top: dropLine.top,
              left: dropLine.left,
              width: dropLine.width,
              zIndex: 47,
              pointerEvents: 'none',
            }}
          />,
          document.body,
        )}

      {menuOpen &&
        createPortal(
          <div
            ref={menuRef}
            data-doc-block-handle="1"
            style={{
              position: 'fixed',
              top: menuCoords ? menuCoords.top : -9999,
              left: menuCoords ? menuCoords.left : -9999,
              visibility: menuCoords ? 'visible' : 'hidden',
              zIndex: 46,
            }}
            className="w-[188px] p-1.5 rounded-[11px] ap-glass-float max-h-[calc(100vh-24px)] overflow-y-auto select-none"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <button
              type="button"
              disabled={!canMoveUp}
              onClick={() => moveTopBlock(-1)}
              className={rowCls}
              style={{ color: 'var(--text-1)' }}
            >
              <ArrowUp className="w-3.5 h-3.5 shrink-0 opacity-70" />
              <span className="flex-1">{zh ? '上移一段' : 'Move up'}</span>
              <span className="text-[10px] font-mono opacity-55">{getShortcutHint('moveBlockUp')}</span>
            </button>
            <button
              type="button"
              disabled={!canMoveDown}
              onClick={() => moveTopBlock(1)}
              className={rowCls}
              style={{ color: 'var(--text-1)' }}
            >
              <ArrowDown className="w-3.5 h-3.5 shrink-0 opacity-70" />
              <span className="flex-1">{zh ? '下移一段' : 'Move down'}</span>
              <span className="text-[10px] font-mono opacity-55">{getShortcutHint('moveBlockDown')}</span>
            </button>

            {!isAtomicBlock && (
              <>
                <div className="my-1.5" style={{ borderTop: '1px solid var(--hairline-soft)' }} />
                <div
                  className="px-2.5 pb-1 text-[11px] font-medium"
                  style={{ color: 'var(--text-4)' }}
                >
                  {zh ? '转为' : 'Turn into'}
                </div>

                <button
                  type="button"
                  onClick={() => convertBlock(() => editor.chain().focus().setParagraph().run())}
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <Pilcrow className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '普通段落' : 'Paragraph'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    convertBlock(() => editor.chain().focus().toggleHeading({ level: 1 }).run())
                  }
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <Heading1 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '一级标题 (H1)' : 'Heading 1'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    convertBlock(() => editor.chain().focus().toggleHeading({ level: 2 }).run())
                  }
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <Heading2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '二级标题 (H2)' : 'Heading 2'}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    convertBlock(() => editor.chain().focus().toggleHeading({ level: 3 }).run())
                  }
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <Heading3 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '三级标题 (H3)' : 'Heading 3'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => convertBlock(() => editor.chain().focus().toggleTaskList().run())}
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <CheckSquare className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '任务清单' : 'Task List'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => convertBlock(() => editor.chain().focus().toggleBulletList().run())}
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <List className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '无序列表' : 'Bullet List'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => convertBlock(() => editor.chain().focus().toggleOrderedList().run())}
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <ListOrdered className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '有序列表' : 'Ordered List'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => convertBlock(() => editor.chain().focus().toggleBlockquote().run())}
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <Quote className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '引用块' : 'Blockquote'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => convertBlock(() => editor.chain().focus().toggleCodeBlock().run())}
                  className={rowCls}
                  style={{ color: 'var(--text-1)' }}
                >
                  <Code2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                  <span>{zh ? '代码块' : 'Code Block'}</span>
                </button>
              </>
            )}

            <div className="my-1.5" style={{ borderTop: '1px solid var(--hairline-soft)' }} />

            <button
              type="button"
              onClick={insertCalloutBelow}
              className={rowCls}
              style={{ color: 'var(--text-1)' }}
            >
              <Info className="w-3.5 h-3.5 shrink-0 opacity-70" />
              <span>{zh ? '下方插入提示块' : 'Insert Callout Below'}</span>
            </button>

            <button
              type="button"
              onClick={copyBlockMarkdown}
              className={rowCls}
              style={{ color: 'var(--text-1)' }}
            >
              <Copy className="w-3.5 h-3.5 shrink-0 opacity-70" />
              <span>{zh ? '复制块源码' : 'Copy Markdown'}</span>
            </button>
            <button
              type="button"
              onClick={duplicateBlock}
              className={rowCls}
              style={{ color: 'var(--text-1)' }}
            >
              <CopyPlus className="w-3.5 h-3.5 shrink-0 opacity-70" />
              <span className="flex-1">{zh ? '向下复制块' : 'Duplicate'}</span>
              <span className="text-[10px] font-mono opacity-55">{getShortcutHint('duplicateBlock')}</span>
            </button>
            <button
              type="button"
              onClick={deleteBlock}
              className="w-full h-7 px-2.5 rounded-[7px] text-left text-[12.5px] hover:bg-[var(--status-red-soft)] flex items-center gap-2.5 ap-ease"
              style={{ color: 'var(--status-red)' }}
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span className="flex-1">{zh ? '删除整块' : 'Delete block'}</span>
              <span className="text-[10px] font-mono opacity-65">{getShortcutHint('deleteBlock')}</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
