import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { createPortal } from 'react-dom';
import {
  EditorToolbarBtn,
  ToolbarTooltipPortal,
  useToolbarTooltip,
} from '@/components/EditorToolbarTooltip';
import { Extension } from '@tiptap/core';
import { AllSelection, TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import Underline from '@tiptap/extension-underline';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Placeholder from '@tiptap/extension-placeholder';
import { Table, TableRow } from '@tiptap/extension-table';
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
  Check,
  CheckSquare,
  ChevronDown,
  Code,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  Hash,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  ImagePlus,
  Info,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  MoreHorizontal,
  Pencil,
  Pilcrow,
  Plus,
  Quote,
  Sigma,
  Strikethrough,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Unlink,
  X,
} from 'lucide-react';
import {
  getBaseName,
  listCustomTemplateEntries,
  renderDocTemplateVariables,
  stripMdExtension,
  type DocEntry,
} from '@/domain/docs';
import { extractPastedLocalImagePath } from '@/domain/docRoots';
import {
  hasRichHtmlFormatting,
  htmlToMarkdown,
  isPlainSingleHttpUrl,
} from '@/domain/htmlToMarkdown';
import {
  EMOJI_SEARCH_ALIASES,
  EMOJI_SHORTCODES,
  looksLikeMarkdown,
  markdownToHtml,
  markdownToPlainText,
  sanitizeMarkdownHref,
  tiptapJsonToMarkdown,
} from '@/domain/markdown';
import { getDict } from '@/i18n';
import { isTauriRuntime, registerNativeDropZone, storageApi } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { isImeComposing, useDialogA11y } from '@/hooks/useDialogA11y';
import {
  createDocImageExtension,
  DocBlockquoteEscape,
  DocCallout,
  DocCodeBlock,
  DocDetailsBlock,
  DocFootnoteRef,
  DocFootnotes,
  DocFrontmatter,
  DocInlineToc,
  DocKbdMark,
  DocMathBlock,
  DocMathInline,
  DocSmartInputRules,
  DocTableCell,
  DocTableHeader,
  type DocEditorMediaActions,
} from './docEditor/docExtensions';
import {
  buildSlashMenuItems,
  DocSlashMenu,
  filterSlashMenuItems,
  SLASH_MENU_CATEGORIES,
  type SlashMenuCategory,
  type SlashMenuItem,
} from './docEditor/DocSlashMenu';
import {
  DocBlockHandle,
  DocSelectionBubble,
  type DocSelectionBubbleAnchor,
  type HoveredTopBlockInfo,
} from './docEditor/DocFloatingControls';
import {
  clearCurrentFormatting,
  convertTsvClipboardToMarkdownTable,
  deleteCurrentTopBlock,
  DocFindHighlightExtension,
  DocHeadingFoldExtension,
  docHeadingFoldPluginKey,
  duplicateCurrentTopBlock,
  escapeInlineMarkAtCaret,
  foldEditorHeadingsToLevel,
  getCurrentTableColumnAlign,
  jumpToAdjacentHeading,
  moveCurrentTableColumn,
  moveCurrentTableRow,
  moveCurrentTopBlockByDelta,
  replaceEditorAllMatches,
  replaceEditorCurrentMatch,
  restoreDocSessionFoldedHeadings,
  saveDocSessionFoldedHeadings,
  serializeCurrentTableMarkdown,
  setCurrentTableColumnAlign,
  sortCurrentTableByColumn,
  stepCurrentHeadingLevel,
  syncEditorFindHighlight,
  toggleCurrentTaskItemChecked,
  unfoldAllEditorHeadings,
  unfoldEditorHeadingsCoveringPos,
  type PmFindQuery,
} from './docEditor/docEditorPlugins';
import { DocContextMenu } from './docEditor/DocContextMenu';
import {
  getShortcutHint,
  isBlockedNonTyporaEditorShortcut,
  isModPressed,
  normalizePhysicalCode,
  resolveDocEditorShortcut,
  withShortcutTitle,
  type DocEditorShortcutAction,
} from './docEditor/docShortcuts';
import { DocTableGridPicker } from './docEditor/DocTableGridPicker';
import {
  buildWikilinkDocCandidates,
  DocWikilinkMenu,
  isExternalHrefQuery,
  useWikilinkRemoteHeadings,
  type DocWikilinkCandidate,
} from './docEditor/DocWikilinkMenu';

const EMOJI_SHORTCODE_ENTRIES: Array<[string, string]> = Object.entries(EMOJI_SHORTCODES);

/** 采集正文非空章节标题节点（剔除引用块、提示块、折叠块与行内目录，与 `extractToc` 顺序严格一致） */
function collectDocHeadingElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6')).filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement &&
      !el.closest('blockquote, .ap-callout, .ap-details-block, .ap-inline-toc') &&
      (el.textContent || '').trim().length > 0,
  );
}

export interface DocMarkdownEditorHandle {
  /** 仅当用户自加载或上次落盘后实际编辑过文档时返回 true */
  isDirty: () => boolean;
  /** 同步序列化并刷新挂起改动；若未改动则返回 undefined（除非 force=true） */
  flush: (force?: boolean) => string | undefined;
  /** 丢弃当前未序列化草稿并取消防抖，用于删除当前文档前防止卸载时将文件重新写回 */
  discardPending: () => void;
  /** 主动将键盘焦点归还所见即所得编辑区（`end-body` 在文末为标题时自动追插空正文行并落焦） */
  focus: (position?: 'start' | 'end' | 'end-body') => void;
  /** 按目录标题序号（0-based，跳过空标题）滚动到编辑器内对应标题节点 */
  scrollToHeadingIndex: (headingIndex: number, behavior?: ScrollBehavior) => void;
  /** 滚动编辑画布回到文档顶部 */
  scrollToTop: (behavior?: ScrollBehavior) => void;
  /** 获取当前编辑画布的垂直滚动比例（0 ~ 1），供预览双栏同步滚动 */
  getScrollRatio: () => number;
  /** 按比例设置当前编辑画布的垂直滚动位置（0 ~ 1），供预览右栏反向同步滚动 */
  setScrollRatio: (ratio: number) => void;
  /** 替换当前查找到的单个匹配项 */
  replaceCurrentFindMatch: (replacement: string) => boolean;
  /** 一次性替换当前文档内的全部查找匹配项 */
  replaceAllFindMatches: (replacement: string) => number;
  /** 通过正常可撤销事务应用一键排版后的 Markdown，支持 Cmd/Ctrl+Z 回退 */
  applyFormattedMarkdown: (markdown: string) => void;
  /** 一键展开全部折叠章节 */
  unfoldAllHeadings: () => void;
  /** 将指定级别及以下的所有章节一键折叠（如传入 2 折叠所有 H2 及以下章节） */
  foldHeadingsToLevel: (minLevel: number) => void;
}

interface DocMarkdownEditorProps {
  docRelPath: string;
  value: string;
  /** 知识库文档条目列表，供 `[[` 站内文档与 `#章节` 模糊联想使用 */
  docEntries?: DocEntry[];
  /** 最近打开或标签页内的文档相对路径列表，用于 `[[` 双链候选项优先置顶 */
  recentDocPaths?: string[];
  imageDataMap: Record<string, string>;
  onChange: (markdown: string, sourceDocRelPath?: string) => void;
  onDirty?: () => void;
  onManualSave?: (latestMarkdown?: string) => void;
  onImageStored?: (mdSrc: string, dataUrl: string) => void;
  onPastedPlainText?: (plainText: string) => void;
  /** 点击站内相对 `.md` 文档链接或 `#章节锚点` 时的应用内跳转回调 */
  onNavigateDocLink?: (href: string) => void;
  /** 划选文本变更时汇报当前选区内容，用于精细字数统计 */
  onSelectionTextChange?: (selectedText: string) => void;
  /** 滚动时实时汇报当前可视区顶部对应的非空标题索引，驱动目录大纲高亮 */
  onActiveHeadingChange?: (headingIndex: number) => void;
  /** 滚动时实时汇报当前正文阅读进度比例（0 ~ 1） */
  onScrollProgressChange?: (ratio: number) => void;
  /** 查找替换查询参数 */
  findQuery?: PmFindQuery | null;
  onFindMatchCountChange?: (count: number) => void;
  /** 打字机居中滚动模式 */
  typewriterMode?: boolean;
  /** 当前段落聚焦模式 */
  focusParagraphMode?: boolean;
  /** 宽屏铺满版心模式 */
  wideWidth?: boolean;
  /** 紧凑左右内边距（用于双栏/三栏并排对照时释放更多正文有效宽度） */
  compactPadding?: boolean;
  /** 是否展示常驻格式工具条（按 D4 修订默认展开，由知识库顶栏 Aa 会话态控制收起/展开） */
  showFormatBar?: boolean;
  /** 编辑器工具条右侧轻量 `</>` 源码切换按钮回调 */
  onToggleSourceMode?: () => void;
  /** 隐藏保活标记（同篇切换源码子态时设为 false，避免隐藏期间刷写节点并保留完整撤销栈） */
  isVisible?: boolean;
  /** 图片网络转存本地附件与离线提字回调 */
  onLocalizeExternalImage?: DocEditorMediaActions['onLocalizeExternalImage'];
  onOcrImage?: DocEditorMediaActions['onOcrImage'];
  controlRef?: MutableRefObject<DocMarkdownEditorHandle | null>;
}

/** 知识库所见即所得全功能专业编辑器（TipTap v3 深度定制） */
export function DocMarkdownEditor({
  docRelPath,
  value,
  docEntries = [],
  recentDocPaths = [],
  imageDataMap,
  onChange,
  onDirty,
  onManualSave,
  onImageStored,
  onPastedPlainText,
  onNavigateDocLink,
  onSelectionTextChange,
  onActiveHeadingChange,
  onScrollProgressChange,
  findQuery,
  onFindMatchCountChange,
  typewriterMode = false,
  focusParagraphMode = false,
  wideWidth = false,
  compactPadding = false,
  showFormatBar = true,
  onToggleSourceMode,
  isVisible = true,
  onLocalizeExternalImage,
  onOcrImage,
  controlRef,
}: DocMarkdownEditorProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const pushToast = useWorkbenchStore((s) => s.pushToast);
  const t = getDict(lang);
  const zh = lang !== 'en';

  const lastEmittedRef = useRef<string>(value);
  const hasPendingUserEditRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const onDirtyRef = useRef(onDirty);
  const onManualSaveRef = useRef(onManualSave);
  const onImageStoredRef = useRef(onImageStored);
  const onPastedPlainTextRef = useRef(onPastedPlainText);
  const onNavigateDocLinkRef = useRef(onNavigateDocLink);
  const onSelectionTextChangeRef = useRef(onSelectionTextChange);
  const onActiveHeadingChangeRef = useRef(onActiveHeadingChange);
  const onScrollProgressChangeRef = useRef(onScrollProgressChange);
  const onFindMatchCountChangeRef = useRef(onFindMatchCountChange);
  const isVisibleRef = useRef(isVisible);
  const typewriterRef = useRef(typewriterMode);
  const focusParagraphRef = useRef(focusParagraphMode);
  const docRelPathRef = useRef(docRelPath);
  const imageDataMapRef = useRef(imageDataMap);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canvasScrollRef = useRef<HTMLDivElement | null>(null);
  const serializeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pasteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toolbarRafRef = useRef<number | null>(null);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  useDialogA11y(!!lightboxSrc, () => setLightboxSrc(null));

  const mediaActionsRef = useRef<DocEditorMediaActions>({});
  mediaActionsRef.current = {
    onLightbox: (src) => setLightboxSrc(src),
    onLocalizeExternalImage,
    onOcrImage,
  };

  onChangeRef.current = onChange;
  onDirtyRef.current = onDirty;
  onManualSaveRef.current = onManualSave;
  onImageStoredRef.current = onImageStored;
  onPastedPlainTextRef.current = onPastedPlainText;
  onNavigateDocLinkRef.current = onNavigateDocLink;
  onSelectionTextChangeRef.current = onSelectionTextChange;
  onActiveHeadingChangeRef.current = onActiveHeadingChange;
  onScrollProgressChangeRef.current = onScrollProgressChange;
  onFindMatchCountChangeRef.current = onFindMatchCountChange;
  isVisibleRef.current = isVisible;
  typewriterRef.current = typewriterMode;
  focusParagraphRef.current = focusParagraphMode;
  docRelPathRef.current = docRelPath;
  imageDataMapRef.current = imageDataMap;

  // 就地锚定链接编辑浮卡与已有链接轻胶囊条状态（经 Portal 渲染，零顶栏撑行抖动）
  const [linkPopover, setLinkPopover] = useState<{
    top: number;
    left: number;
    from: number;
    to: number;
    isExistingLink: boolean;
    showTextField: boolean;
    originalText: string;
    text: string;
    href: string;
  } | null>(null);
  const [linkPreview, setLinkPreview] = useState<{
    top: number;
    left: number;
    from: number;
    to: number;
    href: string;
    text: string;
  } | null>(null);
  const linkPopoverRef = useRef(linkPopover);
  linkPopoverRef.current = linkPopover;
  const linkPopoverElRef = useRef<HTMLDivElement | null>(null);
  const linkTextInputRef = useRef<HTMLInputElement | null>(null);
  const linkHrefInputRef = useRef<HTMLInputElement | null>(null);
  const linkHoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 链接编辑浮卡地址栏模糊检索候选的高亮索引（-1 表示未主动选定候选，按回车提交输入框原值） */
  const [linkSuggestIdx, setLinkSuggestIdx] = useState(-1);
  const [tableOverlay, setTableOverlay] = useState<{
    top: number;
    left: number;
    colAlign: 'left' | 'center' | 'right' | null;
    rowPlus: { top: number; left: number } | null;
    colPlus: { top: number; left: number } | null;
  } | null>(null);
  const [bubblePos, setBubblePos] = useState<DocSelectionBubbleAnchor | null>(null);
  const [hoveredBlock, setHoveredBlock] = useState<HoveredTopBlockInfo | null>(null);
  const [virtualAllSelected, setVirtualAllSelected] = useState(false);
  const [nativeImgDropHover, setNativeImgDropHover] = useState(false);
  const [, setToolbarTick] = useState(0);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [toolbarWidth, setToolbarWidth] = useState(960);
  const [headingMenuPos, setHeadingMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [moreFormatPos, setMoreFormatPos] = useState<{ top: number; left: number } | null>(null);
  const [tableGridAnchor, setTableGridAnchor] = useState<{ top: number; left: number } | null>(null);
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);
  const headingMenuElRef = useRef<HTMLDivElement | null>(null);
  const moreFormatElRef = useRef<HTMLDivElement | null>(null);
  const blockMenuOpenRef = useRef(false);
  const hoverRafRef = useRef<number | null>(null);
  const lastFindSigRef = useRef('');

  // `[[` 站内文档与 `#章节` 自动补全浮层状态
  const [wikilinkState, setWikilinkState] = useState<{
    from: number;
    to: number;
    query: string;
    pos: { top: number; left: number };
  } | null>(null);
  const [wikilinkIndex, setWikilinkIndex] = useState(0);
  const [wikilinkKeyboardNavLocked, setWikilinkKeyboardNavLocked] = useState(false);
  const wikilinkStateRef = useRef(wikilinkState);
  const wikilinkIndexRef = useRef(wikilinkIndex);
  wikilinkStateRef.current = wikilinkState;
  wikilinkIndexRef.current = wikilinkIndex;
  const docEntriesRef = useRef(docEntries);
  docEntriesRef.current = docEntries;

  // `/` 斜杠快捷指令菜单状态
  const [slashState, setSlashState] = useState<{
    from: number;
    to: number;
    query: string;
    pos: { top: number; left: number };
  } | null>(null);
  const [slashCategory, setSlashCategory] = useState<SlashMenuCategory>('common');
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashVariantIndex, setSlashVariantIndex] = useState(0);
  const [slashKeyboardNavLocked, setSlashKeyboardNavLocked] = useState(false);
  const slashStateRef = useRef(slashState);
  const slashCategoryRef = useRef(slashCategory);
  const slashIndexRef = useRef(slashIndex);
  const slashVariantIndexRef = useRef(slashVariantIndex);
  const slashLastGridColRef = useRef(0);
  slashStateRef.current = slashState;
  slashCategoryRef.current = slashCategory;
  slashIndexRef.current = slashIndex;
  slashVariantIndexRef.current = slashVariantIndex;

  // `:emoji` 表情短码交互候选弹窗状态
  const [emojiState, setEmojiState] = useState<{
    from: number;
    to: number;
    query: string;
    pos: { top: number; left: number };
  } | null>(null);
  const [emojiIndex, setEmojiIndex] = useState(0);
  const [emojiKeyboardNavLocked, setEmojiKeyboardNavLocked] = useState(false);
  const emojiPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const emojiStateRef = useRef(emojiState);
  const emojiIndexRef = useRef(emojiIndex);
  emojiStateRef.current = emojiState;
  emojiIndexRef.current = emojiIndex;

  /** 将 `/模板` 渲染后的标准 Markdown 片段无损转入所见即所得光标位置 */
  const insertRenderedTemplateMarkdown = (renderedMd: string) => {
    const ed = editorRef.current;
    if (!ed || ed.isDestroyed || !renderedMd.trim()) return;
    const html = markdownToHtml(renderedMd, {
      resolveImageSrc: (src) => imageDataMapRef.current[src] || src,
      allowInternalLinks: true,
    });
    ed.chain().focus().insertContent(html).run();
  };

  /** 读取 `_templates/` 自定义模板文件、渲染动态变量并插入光标位置 */
  const insertCustomTemplateIntoEditor = (tplEntry: DocEntry) => {
    const curTitle = stripMdExtension(getBaseName(docRelPathRef.current));
    void storageApi
      .readDocFile(tplEntry.relPath)
      .then((file) => {
        const rendered = renderDocTemplateVariables(file.content, {
          title: curTitle,
          date: new Date(),
          lang,
        });
        insertRenderedTemplateMarkdown(rendered);
      })
      .catch((err) => {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      });
  };

  const customTemplateEntries = useMemo(() => listCustomTemplateEntries(docEntries), [docEntries]);
  const currentDocTitle = useMemo(() => stripMdExtension(getBaseName(docRelPath)), [docRelPath]);

  const allSlashItems = useMemo(
    () =>
      buildSlashMenuItems({
        lang,
        docTitle: currentDocTitle,
        customTemplates: customTemplateEntries,
        onInsertTemplateMd: insertRenderedTemplateMarkdown,
        onInsertCustomTemplate: insertCustomTemplateIntoEditor,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [lang, currentDocTitle, customTemplateEntries],
  );
  const calloutSlashVariants = useMemo(
    () => allSlashItems.filter((item) => item.aggregateFamily === 'callout'),
    [allSlashItems],
  );
  const mermaidSlashVariants = useMemo(
    () => allSlashItems.filter((item) => item.aggregateFamily === 'mermaid'),
    [allSlashItems],
  );
  const filteredSlashItems = useMemo(
    () => (slashState ? filterSlashMenuItems(allSlashItems, slashState.query, slashCategory) : []),
    [allSlashItems, slashCategory, slashState],
  );
  const filteredSlashItemsRef = useRef(filteredSlashItems);
  filteredSlashItemsRef.current = filteredSlashItems;

  const filteredEmojiItems = useMemo(() => {
    if (!emojiState) return [];
    const q = emojiState.query.toLowerCase();
    const prefixHits: Array<[string, string]> = [];
    const subHits: Array<[string, string]> = [];
    for (const pair of EMOJI_SHORTCODE_ENTRIES) {
      const code = pair[0];
      const aliases = EMOJI_SEARCH_ALIASES[code] ?? [];
      if (code.startsWith(q) || aliases.some((a) => a.toLowerCase().startsWith(q))) {
        prefixHits.push(pair);
      } else if (code.includes(q) || aliases.some((a) => a.toLowerCase().includes(q))) {
        subHits.push(pair);
      }
    }
    return [...prefixHits, ...subHits].slice(0, 8);
  }, [emojiState]);
  const filteredEmojiItemsRef = useRef(filteredEmojiItems);
  filteredEmojiItemsRef.current = filteredEmojiItems;

  const remoteWikilinkHeadings = useWikilinkRemoteHeadings(
    wikilinkState ? wikilinkState.query : null,
    docRelPath,
    docEntries,
  );
  const wikilinkCandidates = useMemo(
    () =>
      wikilinkState
        ? buildWikilinkDocCandidates(
            wikilinkState.query,
            docRelPath,
            docEntries,
            value,
            remoteWikilinkHeadings,
            recentDocPaths,
          )
        : [],
    [docEntries, docRelPath, recentDocPaths, remoteWikilinkHeadings, value, wikilinkState],
  );
  const wikilinkCandidatesRef = useRef(wikilinkCandidates);
  wikilinkCandidatesRef.current = wikilinkCandidates;

  // 就地链接浮卡地址栏：输入非外部协议文本时实时模糊检索站内文档名与 `#章节`
  const linkPopoverLookupQuery = useMemo(() => {
    if (!linkPopover || docEntries.length === 0) return null;
    if (isExternalHrefQuery(linkPopover.href)) return null;
    return linkPopover.href;
  }, [docEntries.length, linkPopover]);
  const linkPopoverRemoteHeadings = useWikilinkRemoteHeadings(
    linkPopoverLookupQuery,
    docRelPath,
    docEntries,
  );
  const linkPopoverCandidates = useMemo(
    () =>
      linkPopoverLookupQuery !== null
        ? buildWikilinkDocCandidates(
            linkPopoverLookupQuery,
            docRelPath,
            docEntries,
            value,
            linkPopoverRemoteHeadings,
            recentDocPaths,
          )
        : [],
    [
      docEntries,
      docRelPath,
      linkPopoverLookupQuery,
      linkPopoverRemoteHeadings,
      recentDocPaths,
      value,
    ],
  );

  /** 收起 `[[` 站内双链联想浮层 */
  const closeWikilinkMenu = () => {
    setWikilinkState(null);
    setWikilinkIndex(0);
    setWikilinkKeyboardNavLocked(false);
  };

  /** 检测所见即所得光标前是否处于 `[[query` 站内双链触发态 */
  const detectWikilinkTrigger = (ed: NonNullable<ReturnType<typeof useEditor>>) => {
    const { selection } = ed.state;
    if (
      !selection.empty ||
      ed.isActive('codeBlock') ||
      ed.isActive('code') ||
      virtualAllSelectedRef.current ||
      docEntriesRef.current.length === 0
    ) {
      if (wikilinkStateRef.current) closeWikilinkMenu();
      return;
    }
    const { $from } = selection;
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
    const match = textBefore.match(/\[\[([^\]\n]{0,60})$/);
    if (!match) {
      if (wikilinkStateRef.current) closeWikilinkMenu();
      return;
    }
    const query = match[1] ?? '';
    const from = selection.from - query.length - 2;
    try {
      const coords = ed.view.coordsAtPos(selection.from);
      if (!wikilinkStateRef.current) {
        setWikilinkKeyboardNavLocked(false);
      }
      setWikilinkState({
        from,
        to: selection.from,
        query,
        pos: { top: coords.bottom, left: coords.left },
      });
      setWikilinkIndex(0);
    } catch {
      closeWikilinkMenu();
    }
  };

  /** 将选中的站内文档/章节插入为标准通用相对路径链接节点（零私有语法锁定） */
  const executeWikilinkCandidate = (item: DocWikilinkCandidate) => {
    const ed = editorRef.current;
    const cur = wikilinkStateRef.current;
    if (!ed || !cur) return;
    let replaceTo = cur.to;
    const afterTwo = ed.state.doc.textBetween(
      replaceTo,
      Math.min(ed.state.doc.content.size, replaceTo + 2),
      '',
    );
    if (afterTwo === ']]') {
      replaceTo += 2;
    }
    ed.chain()
      .focus()
      .insertContentAt(
        { from: cur.from, to: replaceTo },
        {
          type: 'text',
          text: item.label,
          marks: [{ type: 'link', attrs: { href: item.href } }],
        },
      )
      .unsetMark('link')
      .run();
    closeWikilinkMenu();
  };

  /** 代码块分级全选：光标位于代码块且尚未全选该代码块时，首次 Cmd/Ctrl+A 仅全选当前代码块防误删全文 */
  const trySelectCurrentCodeBlockFirst = (
    ed: NonNullable<ReturnType<typeof useEditor>>,
  ): boolean => {
    if (virtualAllSelectedRef.current) return false;
    const { state } = ed;
    const { $from, $to } = state.selection;
    if ($from.parent.type.name !== 'codeBlock' || $to.parent.type.name !== 'codeBlock') {
      return false;
    }
    if ($from.start() !== $to.start()) return false;
    const codeStart = $from.start();
    const codeEnd = $from.end();
    if (codeEnd <= codeStart) return false;
    if (state.selection.from === codeStart && state.selection.to === codeEnd) {
      return false;
    }
    ed.view.dispatch(
      state.tr
        .setSelection(TextSelection.create(state.doc, codeStart, codeEnd))
        .setMeta('addToHistory', false),
    );
    return true;
  };

  const virtualAllSelectedRef = useRef(false);
  const enteringVirtualAllRef = useRef(false);
  const mouseDownRef = useRef(false);
  const lastMouseUpAtRef = useRef(0);
  const lastCaretPosRef = useRef(1);

  /** 收起 `/` 斜杠菜单并同步复位键盘源锁、聚合变体与宫格列位记忆 */
  const closeSlashMenu = () => {
    setSlashState(null);
    setSlashKeyboardNavLocked(false);
    setSlashVariantIndex(0);
    slashLastGridColRef.current = 0;
  };

  /** 收起 `:emoji` 候选菜单并同步复位键盘源锁与指针坐标基线 */
  const closeEmojiMenu = () => {
    setEmojiState(null);
    setEmojiKeyboardNavLocked(false);
    emojiPointerPosRef.current = null;
  };

  const exitVirtualAllSelect = () => {
    if (!virtualAllSelectedRef.current) return;
    virtualAllSelectedRef.current = false;
    setVirtualAllSelected(false);
  };

  const enterVirtualAllSelect = (ed: NonNullable<ReturnType<typeof useEditor>>) => {
    const { state } = ed.view;
    if (state.doc.content.size <= 2) return;

    const container = canvasScrollRef.current;
    const prevScrollTop = container?.scrollTop ?? 0;

    enteringVirtualAllRef.current = true;
    virtualAllSelectedRef.current = true;
    setVirtualAllSelected(true);
    setBubblePos(null);
    closeSlashMenu();
    closeEmojiMenu();
    setLinkPopover(null);
    setLinkPreview(null);

    const domSel = window.getSelection();
    if (domSel && !domSel.isCollapsed) {
      domSel.removeAllRanges();
    }
    const maxPos = Math.max(1, state.doc.content.size - 1);
    const safePos = Math.min(Math.max(1, lastCaretPosRef.current), maxPos);
    try {
      const collapsedSel = TextSelection.near(state.doc.resolve(safePos));
      ed.view.dispatch(state.tr.setSelection(collapsedSel).setMeta('addToHistory', false));
    } catch {
      ed.view.dispatch(
        state.tr.setSelection(TextSelection.atStart(state.doc)).setMeta('addToHistory', false),
      );
    }

    if (container) {
      container.scrollTop = prevScrollTop;
      requestAnimationFrame(() => {
        if (canvasScrollRef.current && virtualAllSelectedRef.current) {
          canvasScrollRef.current.scrollTop = prevScrollTop;
        }
      });
    }

    queueMicrotask(() => {
      enteringVirtualAllRef.current = false;
    });
  };

  const copyAllToClipboard = (
    ed: NonNullable<ReturnType<typeof useEditor>>,
    showToast = true,
  ) => {
    const md = readCurrentMarkdown(ed);
    const copiedMsg = getDict(useWorkbenchStore.getState().config.lang).kbCopiedMd;
    const fallbackCopy = () => {
      const ta = document.createElement('textarea');
      ta.value = md;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      ed.view.dom.focus({ preventScroll: true });
      if (showToast) pushToast(copiedMsg, 'ok');
    };
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(md).then(
        () => {
          if (showToast) pushToast(copiedMsg, 'ok');
        },
        fallbackCopy,
      );
    } else {
      fallbackCopy();
    }
  };

  const clearDocFast = (ed: NonNullable<ReturnType<typeof useEditor>>): boolean => {
    virtualAllSelectedRef.current = false;
    setVirtualAllSelected(false);

    const domSel = window.getSelection();
    if (domSel && !domSel.isCollapsed) {
      domSel.removeAllRanges();
    }

    const { state } = ed.view;
    const emptyPara = state.schema.nodes.paragraph?.create();
    if (!emptyPara) return false;

    const tr = state.tr
      .replaceWith(0, state.doc.content.size, emptyPara)
      .setMeta('preventAutolink', true);
    tr.setSelection(TextSelection.create(tr.doc, 1));
    ed.view.dispatch(tr.scrollIntoView());
    return true;
  };

  /** 计算浮动表格工具条（含顶部自动翻转与行列 `+` 微胶囊）及划词格式气泡的精准坐标 */
  const computeFloatingOverlays = (ed: ReturnType<typeof useEditor> | null) => {
    const container = canvasScrollRef.current;
    if (!ed || !container || virtualAllSelectedRef.current) {
      setTableOverlay(null);
      setBubblePos(null);
      return;
    }

    // 1. 表格悬浮工具条与行列边缘 `+` 微胶囊定位（拉足垂直间距防撞车，表内自动隐藏该表块手柄）
    const isInTable = ed.isActive('table');
    let tableBarAbove = false;
    if (isInTable) {
      if (!blockMenuOpenRef.current) {
        setHoveredBlock(null);
      }
      try {
        const domAtPos = ed.view.domAtPos(ed.state.selection.from);
        const node = domAtPos.node as HTMLElement;
        const el = node.nodeType === 3 ? node.parentElement : node;
        const tableEl = el?.closest('table') as HTMLElement | null;
        if (tableEl) {
          const wrapperEl = (tableEl.closest('.tableWrapper') as HTMLElement | null) ?? tableEl;
          const cRect = container.getBoundingClientRect();
          const tRect = tableEl.getBoundingClientRect();
          const wRect = wrapperEl.getBoundingClientRect();
          const aboveSpace = tRect.top - cRect.top;
          tableBarAbove = aboveSpace >= 66;
          // 上方留白足够时将单行工具条置于表格上沿 -58px 处，与 -16px 的加列微胶囊拉开 >= 10px 呼吸间距
          const top = tableBarAbove
            ? tRect.top - cRect.top + container.scrollTop - 58
            : tRect.bottom - cRect.top + container.scrollTop + 10;
          const rawLeft = wRect.left - cRect.left + container.scrollLeft;
          const maxLeft = Math.max(12, container.clientWidth - 420);
          const left = Math.max(12, Math.min(maxLeft, rawLeft));

          const rowEl = el?.closest('tr') as HTMLElement | null;
          const cellEl = el?.closest('td, th') as HTMLElement | null;
          let rowPlus: { top: number; left: number } | null = null;
          if (rowEl) {
            const rRect = rowEl.getBoundingClientRect();
            rowPlus = {
              top: rRect.bottom - cRect.top + container.scrollTop - 10,
              left: Math.max(6, wRect.left - cRect.left + container.scrollLeft - 24),
            };
          }
          let colPlus: { top: number; left: number } | null = null;
          if (cellEl) {
            const cellRect = cellEl.getBoundingClientRect();
            const cellRightVisible = cellRect.right >= wRect.left + 8 && cellRect.right <= wRect.right + 14;
            if (cellRightVisible) {
              colPlus = {
                top: Math.max(4, tRect.top - cRect.top + container.scrollTop - 16),
                left: cellRect.right - cRect.left + container.scrollLeft - 10,
              };
            }
          }

          setTableOverlay({
            top,
            left,
            colAlign: getCurrentTableColumnAlign(ed),
            rowPlus,
            colPlus,
          });
        } else {
          setTableOverlay(null);
        }
      } catch {
        setTableOverlay(null);
      }
    } else {
      setTableOverlay(null);
    }

    // 2. 划词悬浮格式气泡锚点（改用视口坐标交由 Portal 实测钳位，表内划词自动向下避让表格工具条）
    const { selection } = ed.state;
    if (
      !selection.empty &&
      !ed.isActive('codeBlock') &&
      selection.to - selection.from > 0 &&
      selection.to - selection.from < 2000
    ) {
      try {
        const startCoords = ed.view.coordsAtPos(selection.from);
        const endCoords = ed.view.coordsAtPos(selection.to);
        setBubblePos({
          top: Math.min(startCoords.top, endCoords.top),
          bottom: Math.max(startCoords.bottom, endCoords.bottom),
          centerX: (startCoords.left + endCoords.right) / 2,
          preferBelow: isInTable && tableBarAbove,
        });
      } catch {
        setBubblePos(null);
      }
    } else {
      setBubblePos(null);
    }
  };

  /** 刷新段落聚焦模式下的当前激活顶层块类名，并在打字机模式下平滑居中光标行 */
  const syncFocusAndTypewriter = (ed: NonNullable<ReturnType<typeof useEditor>>) => {
    const container = canvasScrollRef.current;
    if (!container) return;

    if (focusParagraphRef.current) {
      const topChildren = Array.from(ed.view.dom.children) as HTMLElement[];
      const activeIdx = ed.state.selection.$from.index(0);
      topChildren.forEach((child, idx) => {
        if (idx === activeIdx) child.classList.add('ap-active-block');
        else child.classList.remove('ap-active-block');
      });
    }

    if (typewriterRef.current && ed.isFocused) {
      try {
        const coords = ed.view.coordsAtPos(ed.state.selection.head);
        const cRect = container.getBoundingClientRect();
        const offsetFromMid = coords.top - (cRect.top + cRect.height * 0.44);
        if (Math.abs(offsetFromMid) > 28) {
          container.scrollTo({
            top: Math.max(0, container.scrollTop + offsetFromMid),
            behavior: 'smooth',
          });
        }
      } catch {
        // 忽略未挂载节点坐标异常
      }
    }
  };

  /** 检测当前光标处是否处于 `/` 斜杠快捷指令触发态 */
  const detectSlashTrigger = (ed: NonNullable<ReturnType<typeof useEditor>>) => {
    const { selection } = ed.state;
    if (!selection.empty || ed.isActive('codeBlock') || virtualAllSelectedRef.current) {
      closeSlashMenu();
      return;
    }
    const { $from } = selection;
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
    const match = textBefore.match(/(?:^|\s)\/([a-zA-Z0-9\u4e00-\u9fff-]{0,20})$/);
    if (!match) {
      closeSlashMenu();
      return;
    }
    const query = match[1] ?? '';
    const from = selection.from - query.length - 1;
    try {
      const coords = ed.view.coordsAtPos(selection.from);
      if (!slashStateRef.current) {
        setSlashCategory('common');
        setSlashKeyboardNavLocked(false);
        setSlashVariantIndex(0);
        slashLastGridColRef.current = 0;
      }
      setSlashState({
        from,
        to: selection.from,
        query,
        pos: { top: coords.bottom, left: coords.left },
      });
      setSlashIndex(0);
    } catch {
      closeSlashMenu();
    }
  };

  /** 检测当前光标处是否处于 `:emoji` 表情短码交互补全态 */
  const detectEmojiTrigger = (ed: NonNullable<ReturnType<typeof useEditor>>) => {
    const { selection } = ed.state;
    if (
      !selection.empty ||
      ed.isActive('codeBlock') ||
      ed.isActive('code') ||
      virtualAllSelectedRef.current
    ) {
      closeEmojiMenu();
      return;
    }
    const { $from } = selection;
    const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
    const match = textBefore.match(/(?:^|[\s(>\[（【，。！？；：]):([a-z0-9_+\u4e00-\u9fff-]{1,20})$/i);
    if (!match) {
      closeEmojiMenu();
      return;
    }
    const query = (match[1] ?? '').toLowerCase();
    const hasCandidate = EMOJI_SHORTCODE_ENTRIES.some(([code]) => {
      if (code.includes(query)) return true;
      const aliases = EMOJI_SEARCH_ALIASES[code];
      return Boolean(aliases && aliases.some((a) => a.toLowerCase().includes(query)));
    });
    if (!hasCandidate) {
      closeEmojiMenu();
      return;
    }
    const from = selection.from - query.length - 1;
    try {
      const coords = ed.view.coordsAtPos(selection.from);
      if (!emojiStateRef.current) {
        setEmojiKeyboardNavLocked(false);
        emojiPointerPosRef.current = null;
      }
      setEmojiState({
        from,
        to: selection.from,
        query,
        pos: { top: coords.bottom, left: coords.left },
      });
      setEmojiIndex(0);
    } catch {
      closeEmojiMenu();
    }
  };

  /** 将选中的表情候选替换回光标前的 `:query` 片段 */
  const executeEmojiItem = (emoji: string) => {
    const ed = editorRef.current;
    const curEmoji = emojiStateRef.current;
    if (!ed || !curEmoji) return;
    ed.chain()
      .focus()
      .insertContentAt({ from: curEmoji.from, to: curEmoji.to }, emoji)
      .run();
    closeEmojiMenu();
  };

  const scheduleToolbarRefresh = () => {
    if (toolbarRafRef.current !== null) return;
    toolbarRafRef.current = requestAnimationFrame(() => {
      toolbarRafRef.current = null;
      const ed = editorRef.current;
      computeFloatingOverlays(ed);
      if (ed && !ed.isDestroyed) {
        syncFocusAndTypewriter(ed);
      }
      setToolbarTick((n) => (n + 1) % 100000);
    });
  };

  /** 在 ProseMirror 文档中解析指定位置所属完整连续 link 标记的范围与文本 */
  const resolveLinkRangeAtPos = (
    ed: NonNullable<ReturnType<typeof useEditor>>,
    pos: number,
  ): { from: number; to: number; href: string; text: string } | null => {
    const { doc, schema } = ed.state;
    const linkType = schema.marks.link;
    if (!linkType) return null;
    const safePos = Math.max(0, Math.min(doc.content.size, pos));
    const $pos = doc.resolve(safePos);
    const parentStart = $pos.start();
    const parent = $pos.parent;

    let offset = 0;
    let foundHref: string | null = null;
    let startPos = -1;
    let endPos = -1;

    for (let i = 0; i < parent.childCount; i += 1) {
      const child = parent.child(i);
      const childFrom = parentStart + offset;
      const childTo = childFrom + child.nodeSize;
      offset += child.nodeSize;

      const mark = child.marks.find((m) => m.type === linkType);
      const childHref = mark ? String(mark.attrs.href || '') : null;

      if (foundHref === null) {
        if (childHref !== null && safePos >= childFrom && safePos <= childTo) {
          foundHref = childHref;
          startPos = childFrom;
          endPos = childTo;
          // 向前合并相邻同地址链接切片
          let backOffset = childFrom - parentStart;
          for (let j = i - 1; j >= 0; j -= 1) {
            const prevChild = parent.child(j);
            const prevMark = prevChild.marks.find((m) => m.type === linkType);
            if (!prevMark || String(prevMark.attrs.href || '') !== foundHref) break;
            backOffset -= prevChild.nodeSize;
            startPos = parentStart + backOffset;
          }
        }
      } else {
        if (childHref !== null && childHref === foundHref) {
          endPos = childTo;
        } else {
          break;
        }
      }
    }

    if (foundHref === null || startPos < 0 || endPos <= startPos) {
      return null;
    }
    return {
      from: startPos,
      to: endPos,
      href: foundHref,
      text: doc.textBetween(startPos, endPos, ' '),
    };
  };

  /** 计算选区或链接正下方的 Portal 浮层锚点 */
  const computeFixedAnchorBelowRange = (
    ed: NonNullable<ReturnType<typeof useEditor>>,
    from: number,
    to: number,
  ): { top: number; left: number } => {
    try {
      const startCoords = ed.view.coordsAtPos(from);
      const endCoords = ed.view.coordsAtPos(to);
      return {
        top: Math.max(startCoords.bottom, endCoords.bottom) + 8,
        left: Math.min(startCoords.left, endCoords.left),
      };
    } catch {
      const rect = canvasScrollRef.current?.getBoundingClientRect();
      return {
        top: (rect?.top ?? 120) + 48,
        left: (rect?.left ?? 120) + 48,
      };
    }
  };

  /** 打开锚定于选区或已有链接下方的就地链接编辑浮卡 */
  const openLinkPopover = (
    ed: NonNullable<ReturnType<typeof useEditor>>,
    explicitRange?: { from: number; to: number; href: string; text: string },
  ) => {
    if (virtualAllSelectedRef.current) {
      exitVirtualAllSelect();
    }
    closeSlashMenu();
    closeEmojiMenu();
    setLinkPreview(null);

    const { selection, doc } = ed.state;
    const detected =
      explicitRange ??
      (ed.isActive('link') ? resolveLinkRangeAtPos(ed, selection.from) : null);

    let from = selection.from;
    let to = selection.to;
    let isExistingLink = false;
    let showTextField = false;
    let text = '';
    let href = '';

    if (detected) {
      from = detected.from;
      to = detected.to;
      isExistingLink = true;
      showTextField = true;
      text = detected.text;
      href = detected.href;
    } else if (!selection.empty) {
      from = selection.from;
      to = selection.to;
      isExistingLink = false;
      showTextField = false;
      text = doc.textBetween(from, to, ' ');
      href = '';
    } else {
      from = selection.from;
      to = selection.to;
      isExistingLink = false;
      showTextField = true;
      text = '';
      href = '';
    }

    const pos = computeFixedAnchorBelowRange(ed, from, to);
    setLinkSuggestIdx(-1);
    setLinkPopover({
      top: pos.top,
      left: pos.left,
      from,
      to,
      isExistingLink,
      showTextField,
      originalText: text,
      text,
      href,
    });
    requestAnimationFrame(() => {
      if (isExistingLink || !showTextField) {
        linkHrefInputRef.current?.focus();
        linkHrefInputRef.current?.select();
      } else {
        linkTextInputRef.current?.focus();
      }
    });
  };

  /** 刷新光标位于已有链接内时的就地轻胶囊条位置 */
  const syncCaretLinkPreview = (ed: NonNullable<ReturnType<typeof useEditor>>) => {
    if (
      linkPopoverRef.current ||
      slashStateRef.current ||
      emojiStateRef.current ||
      virtualAllSelectedRef.current
    ) {
      setLinkPreview(null);
      return;
    }
    const { selection } = ed.state;
    if (!selection.empty || !ed.isActive('link')) {
      setLinkPreview(null);
      return;
    }
    const range = resolveLinkRangeAtPos(ed, selection.from);
    if (!range) {
      setLinkPreview(null);
      return;
    }
    const anchor = computeFixedAnchorBelowRange(ed, range.from, range.to);
    setLinkPreview({
      top: anchor.top,
      left: anchor.left,
      from: range.from,
      to: range.to,
      href: range.href,
      text: range.text,
    });
  };

  /** 纯只读获取当前文档的 Markdown 文本，绝不触发 onChange 或标脏，供复制等只读场景使用 */
  const readCurrentMarkdown = (ed: NonNullable<ReturnType<typeof useEditor>>): string => {
    if (!hasPendingUserEditRef.current && serializeTimerRef.current === null) {
      return lastEmittedRef.current;
    }
    if (ed.isEmpty) {
      return '';
    }
    return tiptapJsonToMarkdown(ed.getJSON() as Parameters<typeof tiptapJsonToMarkdown>[0], {
      alignTables: true,
      trailingNewline: true,
    });
  };

  /** 立刻将已发生的用户编辑序列化并同步给父级，仅应在存在真实编辑改动时调用 */
  const serializeNow = (ed: NonNullable<ReturnType<typeof useEditor>>): string => {
    if (serializeTimerRef.current) {
      clearTimeout(serializeTimerRef.current);
      serializeTimerRef.current = null;
    }
    hasPendingUserEditRef.current = false;
    const md = ed.isEmpty
      ? ''
      : tiptapJsonToMarkdown(ed.getJSON() as Parameters<typeof tiptapJsonToMarkdown>[0], {
          alignTables: true,
          trailingNewline: true,
        });
    if (md !== lastEmittedRef.current) {
      lastEmittedRef.current = md;
      onChangeRef.current(md, docRelPathRef.current);
    }
    return md;
  };

  const executeSlashItem = (item: SlashMenuItem) => {
    const ed = editorRef.current;
    const curSlash = slashStateRef.current;
    if (!ed || !curSlash) return;
    ed.chain().focus().deleteRange({ from: curSlash.from, to: curSlash.to }).run();
    closeSlashMenu();
    item.run(ed, () => void handlePickImage());
  };

  const extensions = useMemo(() => {
    const saveKeymap = Extension.create({
      name: 'anchorDocSaveKeymap',
      priority: 1000,
      addKeyboardShortcuts() {
        return {
          'Mod-s': () => {
            const ed = editorRef.current;
            // 仅在存在尚未序列化的真实用户编辑时才立即重序列化；未修改文档按 Cmd/Ctrl+S 绝不触盘
            if (ed && (hasPendingUserEditRef.current || serializeTimerRef.current !== null)) {
              const latest = serializeNow(ed);
              onManualSaveRef.current?.(latest);
            } else {
              onManualSaveRef.current?.();
            }
            return true;
          },
        };
      },
    });

    const DocImage = createDocImageExtension(mediaActionsRef);

    return [
      saveKeymap,
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        codeBlock: false,
        underline: false,
        link: {
          openOnClick: false,
          autolink: false,
          HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' },
        },
      }),
      DocBlockquoteEscape,
      DocCallout,
      DocFrontmatter,
      DocDetailsBlock,
      DocMathBlock,
      DocMathInline,
      DocInlineToc,
      DocFootnoteRef,
      DocFootnotes,
      DocKbdMark,
      Underline,
      Subscript.extend({ addKeyboardShortcuts: () => ({}) }),
      Superscript.extend({ addKeyboardShortcuts: () => ({}) }),
      Highlight.extend({ addKeyboardShortcuts: () => ({}) }).configure({ multicolor: false }),
      TaskList.extend({ addKeyboardShortcuts: () => ({}) }),
      TaskItem.configure({ nested: true }),
      // 置于 TaskItem 之后，确保任务清单内嵌代码块按 Tab 优先执行代码缩进
      DocCodeBlock,
      Table.configure({ resizable: false, renderWrapper: true }),
      TableRow,
      DocTableHeader,
      DocTableCell,
      DocImage.configure({ inline: false }),
      Placeholder.configure({
        placeholder: zh ? '输入正文，或键入 / 唤起指令菜单…' : 'Type text or press / for commands…',
      }),
      DocSmartInputRules,
      DocFindHighlightExtension,
      DocHeadingFoldExtension,
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 仅在首次挂载时解析初始 HTML，杜绝每次重渲染重复解析
  const initialHtml = useMemo(
    () =>
      markdownToHtml(value, {
        resolveImageSrc: (src) => imageDataMap[src] || src,
        allowInternalLinks: true,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const ingestImageFile = async (file: File) => {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const dataUrl = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.readAsDataURL(file);
    });
    if (!dataUrl) return;

    if (isTauriRuntime()) {
      try {
        const saved = await storageApi.saveDocImageBytes(
          docRelPathRef.current,
          file.name || '',
          file.type || 'image/png',
          bytes,
          dataUrl,
        );
        onImageStoredRef.current?.(saved.relMdPath, saved.dataUrl);
        editorRef.current
          ?.chain()
          .focus()
          .insertContent({
            type: 'image',
            attrs: { src: saved.dataUrl, mdSrc: saved.relMdPath, alt: saved.alt },
          })
          .run();
        let savedToastMsg: string = t.attAdded;
        if (saved.isExternal) {
          savedToastMsg = zh
            ? '图片已保存至文档同名 .assets 文件夹'
            : 'Image saved to document .assets folder';
        }
        pushToast(savedToastMsg, 'ok');
      } catch (err) {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      }
      return;
    }

    editorRef.current
      ?.chain()
      .focus()
      .insertContent({
        type: 'image',
        attrs: { src: dataUrl, mdSrc: dataUrl, alt: file.name || 'image' },
      })
      .run();
  };

  const editor = useEditor({
    shouldRerenderOnTransaction: false,
    extensions,
    content: initialHtml,
    onTransaction: ({ editor: ed, transaction }) => {
      // 仅在光标存储标记（storedMarks）切换时合帧刷新工具栏，解决空选区按 Cmd/Ctrl+B/I/U 无高亮反馈
      if (transaction.storedMarksSet) {
        scheduleToolbarRefresh();
      }
      // 章节折叠态变更时按文档路径同步记忆至会话内存（切文档再切回自动恢复，零写盘）
      if (transaction.getMeta(docHeadingFoldPluginKey)) {
        saveDocSessionFoldedHeadings(docRelPathRef.current, ed);
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { selection } = ed.state;
      if (selection.empty) {
        onSelectionTextChangeRef.current?.('');
      } else {
        const text = ed.state.doc.textBetween(selection.from, selection.to, '\n');
        onSelectionTextChangeRef.current?.(text);
      }
      if (
        selection.empty &&
        !enteringVirtualAllRef.current &&
        !virtualAllSelectedRef.current
      ) {
        lastCaretPosRef.current = selection.from;
      }
      if (!enteringVirtualAllRef.current && virtualAllSelectedRef.current) {
        exitVirtualAllSelect();
      }
      detectSlashTrigger(ed);
      detectEmojiTrigger(ed);
      detectWikilinkTrigger(ed);
      syncCaretLinkPreview(ed);
      scheduleToolbarRefresh();
    },
    onUpdate: ({ editor: ed, transaction }) => {
      // 隐藏保活期间、未改文档内容、内部属性回填（语言包重着色、图片 Data URL 回填）以及不入撤销栈的自动修补事务（如 prosemirror-tables 的 fixTables）均不标脏也不写盘
      if (
        !isVisibleRef.current ||
        !transaction.docChanged ||
        Boolean(transaction.getMeta('anchorLangRefresh')) ||
        transaction.getMeta('addToHistory') === false
      ) {
        return;
      }
      hasPendingUserEditRef.current = true;
      if (!enteringVirtualAllRef.current && virtualAllSelectedRef.current) {
        exitVirtualAllSelect();
      }
      if (!blockMenuOpenRef.current) {
        setHoveredBlock(null);
      }
      detectSlashTrigger(ed);
      detectEmojiTrigger(ed);
      detectWikilinkTrigger(ed);
      syncCaretLinkPreview(ed);
      scheduleToolbarRefresh();
      onDirtyRef.current?.();
      if (serializeTimerRef.current) {
        clearTimeout(serializeTimerRef.current);
      }
      if (ed.isEmpty) {
        serializeTimerRef.current = null;
        hasPendingUserEditRef.current = false;
        if (lastEmittedRef.current !== '') {
          lastEmittedRef.current = '';
          onChangeRef.current('', docRelPathRef.current);
        }
        return;
      }
      serializeTimerRef.current = setTimeout(() => {
        serializeTimerRef.current = null;
        hasPendingUserEditRef.current = false;
        const md = tiptapJsonToMarkdown(
          ed.getJSON() as Parameters<typeof tiptapJsonToMarkdown>[0],
          { alignTables: true, trailingNewline: true },
        );
        if (md !== lastEmittedRef.current) {
          lastEmittedRef.current = md;
          onChangeRef.current(md, docRelPathRef.current);
        }
      }, 180);
    },
    onBlur: ({ editor: ed }) => {
      exitVirtualAllSelect();
      setBubblePos(null);
      closeSlashMenu();
      closeEmojiMenu();
      closeWikilinkMenu();
      setLinkPreview(null);
      if (serializeTimerRef.current) {
        serializeNow(ed);
      }
    },
    editorProps: {
      attributes: {
        spellcheck: 'false',
        autocorrect: 'off',
        autocapitalize: 'off',
        autocomplete: 'off',
        writingsuggestions: 'false',
      },
      // 选区常规复制时，在剪贴板纯文本通道直出标准 Markdown 源码，跨模式/跨应用粘贴不丢格式
      clipboardTextSerializer: (slice) => {
        const jsonNodes = slice.content.toJSON() as Array<Record<string, unknown>> | null;
        if (!jsonNodes || jsonNodes.length === 0) return '';
        return tiptapJsonToMarkdown(
          { type: 'doc', content: jsonNodes },
          { alignTables: true, trailingNewline: false },
        );
      },
      handleKeyDown: (view, event) => {
        // 0. 斜杠菜单激活时优先响应方向键选择（含宫格列位记忆、聚合行 ←/→ 切子变体、鼠键源锁与 IME 跳过）
        if (slashStateRef.current) {
          if (isImeComposing(event)) return false;
          const items = filteredSlashItemsRef.current;
          const isSearchingSlash = slashStateRef.current.query.trim().length > 0;
          const inQuickGridMode = !isSearchingSlash && slashCategoryRef.current === 'common';
          const gridLen = inQuickGridMode ? Math.min(6, items.length) : 0;
          const curItem = items[slashIndexRef.current];
          const isAggCallout = inQuickGridMode && curItem?.id === 'callout-note';
          const isAggMermaid = inQuickGridMode && curItem?.id === 'mermaid-flow';

          if (event.key === 'ArrowDown' && items.length > 0) {
            event.preventDefault();
            setSlashKeyboardNavLocked(true);
            setSlashVariantIndex(0);
            setSlashIndex((prev) => {
              if (inQuickGridMode && prev < gridLen) {
                slashLastGridColRef.current = prev;
                return items.length > gridLen ? gridLen : (prev + 1) % gridLen;
              }
              if (inQuickGridMode && prev === items.length - 1 && gridLen > 0) {
                return Math.min(slashLastGridColRef.current, gridLen - 1);
              }
              return (prev + 1) % items.length;
            });
            return true;
          }
          if (event.key === 'ArrowUp' && items.length > 0) {
            event.preventDefault();
            setSlashKeyboardNavLocked(true);
            setSlashVariantIndex(0);
            setSlashIndex((prev) => {
              if (inQuickGridMode && prev === gridLen && gridLen > 0) {
                return Math.min(slashLastGridColRef.current, gridLen - 1);
              }
              if (inQuickGridMode && prev < gridLen) {
                slashLastGridColRef.current = prev;
                return items.length - 1;
              }
              return (prev - 1 + items.length) % items.length;
            });
            return true;
          }
          if (event.key === 'ArrowRight' && items.length > 0) {
            if (inQuickGridMode && slashIndexRef.current < gridLen) {
              event.preventDefault();
              setSlashKeyboardNavLocked(true);
              setSlashIndex((prev) => {
                const next = (prev + 1) % gridLen;
                slashLastGridColRef.current = next;
                return next;
              });
              return true;
            }
            if (isAggCallout && calloutSlashVariants.length > 0) {
              event.preventDefault();
              setSlashVariantIndex((prev) => (prev + 1) % calloutSlashVariants.length);
              return true;
            }
            if (isAggMermaid && mermaidSlashVariants.length > 0) {
              event.preventDefault();
              setSlashVariantIndex((prev) => (prev + 1) % mermaidSlashVariants.length);
              return true;
            }
          }
          if (event.key === 'ArrowLeft' && items.length > 0) {
            if (inQuickGridMode && slashIndexRef.current < gridLen) {
              event.preventDefault();
              setSlashKeyboardNavLocked(true);
              setSlashIndex((prev) => {
                const next = (prev - 1 + gridLen) % gridLen;
                slashLastGridColRef.current = next;
                return next;
              });
              return true;
            }
            if (isAggCallout && calloutSlashVariants.length > 0) {
              event.preventDefault();
              setSlashVariantIndex(
                (prev) => (prev - 1 + calloutSlashVariants.length) % calloutSlashVariants.length,
              );
              return true;
            }
            if (isAggMermaid && mermaidSlashVariants.length > 0) {
              event.preventDefault();
              setSlashVariantIndex(
                (prev) => (prev - 1 + mermaidSlashVariants.length) % mermaidSlashVariants.length,
              );
              return true;
            }
          }
          if (event.key === 'Tab') {
            event.preventDefault();
            setSlashKeyboardNavLocked(true);
            setSlashVariantIndex(0);
            if (!isSearchingSlash) {
              const curCatIdx = SLASH_MENU_CATEGORIES.findIndex(
                (c) => c.id === slashCategoryRef.current,
              );
              const delta = event.shiftKey ? -1 : 1;
              const nextCatIdx =
                (Math.max(0, curCatIdx) + delta + SLASH_MENU_CATEGORIES.length) %
                SLASH_MENU_CATEGORIES.length;
              setSlashCategory(SLASH_MENU_CATEGORIES[nextCatIdx].id);
              setSlashIndex(0);
            } else if (items.length > 0) {
              const delta = event.shiftKey ? -1 : 1;
              setSlashIndex((prev) => (prev + delta + items.length) % items.length);
            }
            return true;
          }
          if (event.key === 'Enter' && items.length > 0) {
            event.preventDefault();
            let chosen = items[slashIndexRef.current] ?? items[0];
            if (isAggCallout && calloutSlashVariants.length > 0) {
              chosen =
                calloutSlashVariants[slashVariantIndexRef.current % calloutSlashVariants.length] ??
                chosen;
            } else if (isAggMermaid && mermaidSlashVariants.length > 0) {
              chosen =
                mermaidSlashVariants[slashVariantIndexRef.current % mermaidSlashVariants.length] ??
                chosen;
            }
            if (chosen) executeSlashItem(chosen);
            return true;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            closeSlashMenu();
            return true;
          }
        }

        // 0.5 `:emoji` 表情候选弹窗激活时优先响应上下选择、回车/Tab 确认与 Esc 关闭（输入法组合态跳过，含鼠键源锁）
        if (emojiStateRef.current) {
          if (isImeComposing(event)) return false;
          const emojiItems = filteredEmojiItemsRef.current;
          if (event.key === 'ArrowDown' && emojiItems.length > 0) {
            event.preventDefault();
            setEmojiKeyboardNavLocked(true);
            setEmojiIndex((prev) => (prev + 1) % emojiItems.length);
            return true;
          }
          if (event.key === 'ArrowUp' && emojiItems.length > 0) {
            event.preventDefault();
            setEmojiKeyboardNavLocked(true);
            setEmojiIndex((prev) => (prev - 1 + emojiItems.length) % emojiItems.length);
            return true;
          }
          if (
            (event.key === 'Enter' || event.key === 'Tab') &&
            emojiItems.length > 0
          ) {
            event.preventDefault();
            const chosen = emojiItems[emojiIndexRef.current] ?? emojiItems[0];
            if (chosen) executeEmojiItem(chosen[1]);
            return true;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            closeEmojiMenu();
            return true;
          }
        }

        // 0.6 `[[` 站内双链联想浮层激活时优先接管上下选择、回车/Tab 确认与 Esc 关闭
        if (wikilinkStateRef.current) {
          if (isImeComposing(event)) return false;
          const wlItems = wikilinkCandidatesRef.current;
          if (event.key === 'ArrowDown' && wlItems.length > 0) {
            event.preventDefault();
            setWikilinkKeyboardNavLocked(true);
            setWikilinkIndex((prev) => (prev + 1) % wlItems.length);
            return true;
          }
          if (event.key === 'ArrowUp' && wlItems.length > 0) {
            event.preventDefault();
            setWikilinkKeyboardNavLocked(true);
            setWikilinkIndex((prev) => (prev - 1 + wlItems.length) % wlItems.length);
            return true;
          }
          if ((event.key === 'Enter' || event.key === 'Tab') && wlItems.length > 0) {
            event.preventDefault();
            const chosen = wlItems[wikilinkIndexRef.current] ?? wlItems[0];
            if (chosen) executeWikilinkCandidate(chosen);
            return true;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            closeWikilinkMenu();
            return true;
          }
        }

        // 0.7 回车触发块级公式（$$）与五色提示块（> [!NOTE]）快捷转换
        if (
          event.key === 'Enter' &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !isImeComposing(event)
        ) {
          const { state } = view;
          const { selection } = state;
          if (selection.empty) {
            const { $from } = selection;
            const parentText = $from.parent.textContent.trim();
            if ($from.parent.type.name === 'paragraph' && $from.depth === 1 && parentText === '$$') {
              const mathBlockType = state.schema.nodes.mathBlock;
              if (mathBlockType) {
                event.preventDefault();
                view.dispatch(
                  state.tr.replaceWith(
                    $from.before(1),
                    $from.after(1),
                    mathBlockType.create({ latex: '', autoEdit: true }),
                  ),
                );
                return true;
              }
            }
            const calloutMatch = parentText.match(
              /^(?:>\s*)?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i,
            );
            if (calloutMatch && $from.parent.type.name === 'paragraph') {
              const calloutType = state.schema.nodes.callout;
              const paraType = state.schema.nodes.paragraph;
              if (calloutType && paraType) {
                const kind = calloutMatch[1].toLowerCase();
                let replaceStart = $from.before(1);
                let replaceEnd = $from.after(1);
                const calloutChildren = [paraType.create()];
                for (let d = $from.depth; d >= 1; d -= 1) {
                  if ($from.node(d).type.name === 'blockquote') {
                    const bqNode = $from.node(d);
                    replaceStart = $from.before(d);
                    replaceEnd = $from.after(d);
                    // 保留多段落引用块内原有的后续段落，避免转提示块时误清空下文
                    for (let c = 1; c < bqNode.childCount; c += 1) {
                      calloutChildren.push(bqNode.child(c));
                    }
                    break;
                  }
                }
                event.preventDefault();
                let tr = state.tr.replaceWith(
                  replaceStart,
                  replaceEnd,
                  calloutType.create({ calloutType: kind, title: '' }, calloutChildren),
                );
                tr = tr
                  .setSelection(
                    TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, replaceStart + 2)), 1),
                  )
                  .scrollIntoView();
                view.dispatch(tr);
                return true;
              }
            }
          }
        }

        // 0.8 行内格式右边界按右方向键优雅逃逸回普通文本输入
        if (
          event.key === 'ArrowRight' &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !isImeComposing(event) &&
          editorRef.current
        ) {
          if (escapeInlineMarkAtCaret(editorRef.current)) {
            event.preventDefault();
            scheduleToolbarRefresh();
            return true;
          }
        }

        // 0.9 所见即所得选区符号智能包裹（选中文本键入 */`/~ /= 格式化，键入括号/引号成对包裹）
        if (
          !event.metaKey &&
          !event.ctrlKey &&
          !event.altKey &&
          !isImeComposing(event) &&
          editorRef.current &&
          !virtualAllSelectedRef.current
        ) {
          const ed = editorRef.current;
          const { selection } = view.state;
          if (ed.isActive('codeBlock')) {
            // 代码块内输入常用括号与引号时自动成对闭合（有选区时双向包裹选中代码）
            const codePairs: Record<string, string> = {
              '(': ')',
              '[': ']',
              '{': '}',
              '"': '"',
              "'": "'",
            };
            const closeCodeChar = codePairs[event.key];
            if (closeCodeChar) {
              event.preventDefault();
              const { from, to } = selection;
              if (selection.empty) {
                let tr = view.state.tr.insertText(`${event.key}${closeCodeChar}`, from, to);
                tr = tr.setSelection(TextSelection.create(tr.doc, from + 1));
                view.dispatch(tr);
              } else {
                let tr = view.state.tr.insertText(closeCodeChar, to, to);
                tr = tr.insertText(event.key, from, from);
                tr = tr.setSelection(TextSelection.create(tr.doc, from + 1, to + 1));
                view.dispatch(tr);
              }
              return true;
            }
          } else if (selection instanceof TextSelection && !selection.empty) {
            const k = event.key;
            if (k === '*') {
              event.preventDefault();
              ed.chain().focus().toggleItalic().run();
              return true;
            }
            if (k === '`') {
              event.preventDefault();
              ed.chain().focus().toggleCode().run();
              return true;
            }
            if (k === '~') {
              event.preventDefault();
              ed.chain().focus().toggleStrike().run();
              return true;
            }
            if (k === '=') {
              event.preventDefault();
              ed.chain().focus().toggleHighlight().run();
              return true;
            }
            const pairCloseMap: Record<string, string> = {
              '(': ')',
              '[': ']',
              '"': '"',
              '「': '」',
              '（': '）',
              '【': '】',
            };
            const closeChar = pairCloseMap[k];
            if (closeChar) {
              event.preventDefault();
              const { from, to } = selection;
              let tr = view.state.tr.insertText(closeChar, to, to);
              tr = tr.insertText(k, from, from);
              tr = tr.setSelection(TextSelection.create(tr.doc, from + k.length, to + k.length));
              view.dispatch(tr);
              return true;
            }
          }
        }

        // 1. 拦截 Cmd/Ctrl+A（代码块内优先分级全选代码，再按一次升级为全文虚拟全选）
        if (
          (event.metaKey || event.ctrlKey) &&
          !event.shiftKey &&
          !event.altKey &&
          event.key.toLowerCase() === 'a'
        ) {
          if (editorRef.current && view.state.doc.content.size > 2) {
            event.preventDefault();
            if (trySelectCurrentCodeBlockFirst(editorRef.current)) {
              return true;
            }
            enterVirtualAllSelect(editorRef.current);
            return true;
          }
        }

        // 2. 拦截大选区或全文 Backspace/Delete 防止 WebKit 原生 DOM 撕裂卡顿
        if (event.key === 'Backspace' || event.key === 'Delete') {
          if (virtualAllSelectedRef.current && editorRef.current) {
            event.preventDefault();
            return clearDocFast(editorRef.current);
          }

          const { state } = view;
          const { selection, doc } = state;
          const domSel = window.getSelection();
          const hasDomSelection = !!domSel && !domSel.isCollapsed;
          if (selection.empty && !hasDomSelection) return false;

          const startPos = TextSelection.atStart(doc).from;
          const endPos = TextSelection.atEnd(doc).to;
          const domCoversAll =
            hasDomSelection &&
            !!view.dom.firstChild &&
            !!view.dom.lastChild &&
            domSel.containsNode(view.dom.firstChild, true) &&
            domSel.containsNode(view.dom.lastChild, true);
          const isAllSelected =
            selection instanceof AllSelection ||
            (!selection.empty && selection.from <= startPos && selection.to >= endPos) ||
            domCoversAll;

          if (isAllSelected && doc.content.size > 2 && editorRef.current) {
            event.preventDefault();
            return clearDocFast(editorRef.current);
          }

          if (!selection.empty && selection.to - selection.from > 60) {
            event.preventDefault();
            if (hasDomSelection) {
              domSel.removeAllRanges();
            }
            const tr = state.tr.deleteSelection().setMeta('preventAutolink', true);
            view.dispatch(tr.scrollIntoView());
            return true;
          }
        }
        return false;
      },
      handleDOMEvents: {
        compositionstart: () => {
          if (virtualAllSelectedRef.current && editorRef.current) {
            clearDocFast(editorRef.current);
          }
          return false;
        },
        paste: (_view, event) => {
          const dt = (event as ClipboardEvent).clipboardData;
          if (!dt) return false;
          const ed = editorRef.current;
          const replacingAll = virtualAllSelectedRef.current;
          const imgItem = Array.from(dt.items || []).find((it) => it.type.startsWith('image/'));
          if (imgItem) {
            const file = imgItem.getAsFile();
            if (file) {
              event.preventDefault();
              if (replacingAll && ed) clearDocFast(ed);
              void ingestImageFile(file);
              return true;
            }
          }
          const plain = dt.getData('text/plain');
          const htmlClip = dt.getData('text/html');

          // 优先级 2：选中文字粘贴合法 URL 时自动转为标准链接（不覆盖原选中文字）
          if (
            !replacingAll &&
            ed &&
            !ed.isActive('codeBlock') &&
            !ed.state.selection.empty &&
            plain
          ) {
            const safeUrl = isPlainSingleHttpUrl(plain);
            if (safeUrl) {
              const { from, to } = ed.state.selection;
              const selectedText = ed.state.doc.textBetween(from, to, ' ').trim();
              if (selectedText && !isPlainSingleHttpUrl(selectedText)) {
                event.preventDefault();
                ed.chain()
                  .focus()
                  .setLink({ href: safeUrl })
                  .setTextSelection(to)
                  .unsetMark('link')
                  .run();
                return true;
              }
            }
          }

          if (plain) {
            // 桌面端非代码块内粘贴单行本机图片绝对路径或 file:// 路径时，自动复制归档并插入图片
            if (isTauriRuntime() && ed && !ed.isActive('codeBlock')) {
              const pastedImgPath = extractPastedLocalImagePath(plain);
              if (pastedImgPath) {
                event.preventDefault();
                if (replacingAll) clearDocFast(ed);
                void (async () => {
                  try {
                    const saved = await storageApi.importDocImagePath(
                      docRelPathRef.current,
                      pastedImgPath,
                    );
                    if (saved.dataUrl) {
                      onImageStoredRef.current?.(saved.relMdPath, saved.dataUrl);
                    }
                    const latestEd = editorRef.current;
                    if (!latestEd || latestEd.isDestroyed) return;
                    latestEd
                      .chain()
                      .focus()
                      .insertContent({
                        type: 'image',
                        attrs: {
                          src: saved.dataUrl || saved.relMdPath,
                          mdSrc: saved.relMdPath,
                          alt: saved.alt,
                        },
                      })
                      .run();
                    let okMsg = zh ? '图片已归档至工作区附件' : 'Image archived into attachments';
                    if (saved.isExternal) {
                      okMsg = zh
                        ? '图片已复制至文档同名 .assets 文件夹'
                        : 'Image copied to document .assets folder';
                    }
                    pushToast(okMsg, 'ok');
                  } catch (err) {
                    pushToast(err instanceof Error ? err.message : String(err), 'err');
                  }
                })();
                return true;
              }
            }
            if (plain.includes('](')) {
              if (pasteTimerRef.current) clearTimeout(pasteTimerRef.current);
              pasteTimerRef.current = setTimeout(() => {
                pasteTimerRef.current = null;
                onPastedPlainTextRef.current?.(plain);
              }, 60);
            }
            // 优先检测电子表格 TSV 剪贴板粘贴，一键转换为标准 Markdown 表格
            const isAlreadyHtmlTable = htmlClip && /<table\b/i.test(htmlClip);
            if (!isAlreadyHtmlTable && ed && !ed.isActive('codeBlock')) {
              const tsvTableMd = convertTsvClipboardToMarkdownTable(plain);
              if (tsvTableMd) {
                event.preventDefault();
                const html = markdownToHtml(tsvTableMd, {
                  resolveImageSrc: (src) => imageDataMapRef.current[src] || src,
                });
                if (replacingAll) {
                  exitVirtualAllSelect();
                  ed.chain()
                    .focus()
                    .insertContentAt({ from: 0, to: ed.state.doc.content.size }, html)
                    .run();
                } else {
                  ed.chain().focus().insertContent(html).run();
                }
                return true;
              }
            }
            // 将粘贴的 Markdown 文本无损转为 TipTap 节点
            if (looksLikeMarkdown(plain) && ed && !ed.isActive('codeBlock')) {
              event.preventDefault();
              const html = markdownToHtml(plain, {
                resolveImageSrc: (src) => imageDataMapRef.current[src] || src,
                allowInternalLinks: true,
              });
              if (replacingAll) {
                exitVirtualAllSelect();
                ed.chain()
                  .focus()
                  .insertContentAt({ from: 0, to: ed.state.doc.content.size }, html)
                  .run();
              } else {
                ed.chain().focus().insertContent(html).run();
              }
              return true;
            }
          }

          // 优先级 5：外部网页/文档富文本 HTML 经清洗管线转为干净 Markdown 后再落入节点，去除内联样式噪音
          if (
            htmlClip &&
            !htmlClip.includes('data-pm-slice') &&
            hasRichHtmlFormatting(htmlClip) &&
            ed &&
            !ed.isActive('codeBlock')
          ) {
            const cleanedMd = htmlToMarkdown(htmlClip);
            if (cleanedMd) {
              event.preventDefault();
              const cleanHtml = markdownToHtml(cleanedMd, {
                resolveImageSrc: (src) => imageDataMapRef.current[src] || src,
                allowInternalLinks: true,
              });
              if (replacingAll) {
                exitVirtualAllSelect();
                ed.chain()
                  .focus()
                  .insertContentAt({ from: 0, to: ed.state.doc.content.size }, cleanHtml)
                  .run();
              } else {
                ed.chain().focus().insertContent(cleanHtml).run();
              }
              return true;
            }
          }

          if (plain && replacingAll && ed) {
            event.preventDefault();
            exitVirtualAllSelect();
            const paras = plain
              .replace(/\r\n?/g, '\n')
              .split('\n')
              .map((line) => ({
                type: 'paragraph',
                ...(line ? { content: [{ type: 'text', text: line }] } : {}),
              }));
            ed.chain()
              .focus()
              .insertContentAt({ from: 0, to: ed.state.doc.content.size }, paras)
              .run();
            return true;
          }
          return false;
        },
        click: (_view, event) => {
          const target = event.target as HTMLElement | null;
          const anchor = target?.closest('a') as HTMLAnchorElement | null;
          if (anchor && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            const rawHref = anchor.getAttribute('data-doc-link') || anchor.getAttribute('href') || '';
            const sanitized = sanitizeMarkdownHref(rawHref);
            if (!sanitized) return true;
            if (sanitized.kind === 'external') {
              void storageApi.openExternalUrl(sanitized.href);
            } else {
              onNavigateDocLinkRef.current?.(sanitized.href);
            }
            return true;
          }
          return false;
        },
      },
    },
  });

  editorRef.current = editor;

  // 挂载时按会话记忆恢复本篇文档先前的章节折叠状态，卸载时同步留存最新折叠状态
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    restoreDocSessionFoldedHeadings(docRelPath, editor);
    return () => {
      saveDocSessionFoldedHeadings(docRelPath, editor);
    };
  }, [docRelPath, editor]);

  // 同步查找替换高亮至 ProseMirror 插件（仅当查找条件或跳转索引变化时才滚动视口，正文输入不抢滚）
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const sig = findQuery
      ? `${findQuery.query}\u0000${Boolean(findQuery.caseSensitive)}\u0000${Boolean(findQuery.wholeWord)}\u0000${Boolean(findQuery.regex)}\u0000${findQuery.activeIndex ?? 0}`
      : '';
    const shouldScroll = sig !== '' && sig !== lastFindSigRef.current;
    lastFindSigRef.current = sig;
    const count = syncEditorFindHighlight(editor, findQuery ?? null, shouldScroll);
    onFindMatchCountChangeRef.current?.(count);
  }, [
    editor,
    value,
    findQuery?.query,
    findQuery?.caseSensitive,
    findQuery?.wholeWord,
    findQuery?.regex,
    findQuery?.activeIndex,
  ]);

  // 切换段落聚焦模式时立即同步激活块样式
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (focusParagraphMode) {
      syncFocusAndTypewriter(editor);
    } else {
      const topChildren = Array.from(editor.view.dom.children) as HTMLElement[];
      topChildren.forEach((child) => child.classList.remove('ap-active-block'));
    }
  }, [editor, focusParagraphMode]);

  // Wrap ProseMirror dispatchTransaction 防止 WebKit 大范围变更撕裂卡顿
  useEffect(() => {
    if (!editor) return;
    const origDispatch = editor.view.props.dispatchTransaction;
    if (!origDispatch) return;
    editor.view.setProps({
      dispatchTransaction(tr) {
        const prevSel = editor.view.state.selection;
        if (tr.docChanged && !prevSel.empty && prevSel.to - prevSel.from > 60) {
          const domSel = window.getSelection();
          if (domSel && !domSel.isCollapsed) {
            domSel.removeAllRanges();
          }
        }
        origDispatch.call(this, tr);
      },
    });
    return () => {
      if (!editor.isDestroyed) {
        editor.view.setProps({ dispatchTransaction: origDispatch });
      }
    };
  }, [editor]);

  // macOS 原生全选与虚拟全选剪贴板监听
  useEffect(() => {
    if (!editor) return;

    const handleSelectionChange = () => {
      if (enteringVirtualAllRef.current) return;
      if (mouseDownRef.current || performance.now() - lastMouseUpAtRef.current < 150) return;
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed || !ed.view) return;
      const dom = ed.view.dom;
      if (document.activeElement !== dom && !dom.contains(document.activeElement)) return;
      const domSel = window.getSelection();
      if (!domSel || domSel.isCollapsed || domSel.rangeCount === 0) return;
      if (ed.state.doc.content.size <= 2) return;

      const first = dom.firstChild;
      const last = dom.lastChild;
      const startPos = TextSelection.atStart(ed.state.doc).from;
      const endPos = TextSelection.atEnd(ed.state.doc).to;
      const pmCoversAll =
        ed.state.doc.content.size > 40 &&
        (ed.state.selection instanceof AllSelection ||
          (!ed.state.selection.empty &&
            ed.state.selection.from <= startPos &&
            ed.state.selection.to >= endPos));
      const coversMultiBlockAll =
        !!first &&
        !!last &&
        first !== last &&
        domSel.containsNode(first, true) &&
        domSel.containsNode(last, true);
      const coversSingleBlockAll =
        !!first &&
        first === last &&
        ed.state.doc.textContent.length >= 120 &&
        domSel.toString().length >= ed.state.doc.textContent.length - 2;

      if (pmCoversAll || coversMultiBlockAll || coversSingleBlockAll) {
        enterVirtualAllSelect(ed);
      }
    };

    const handleCopy = (e: ClipboardEvent) => {
      if (!virtualAllSelectedRef.current) return;
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed || !ed.view) return;
      const dom = ed.view.dom;
      if (document.activeElement !== dom && !dom.contains(document.activeElement)) return;
      e.preventDefault();
      const md = readCurrentMarkdown(ed);
      e.clipboardData?.setData('text/plain', md);
      e.clipboardData?.setData('text/html', ed.getHTML());
      pushToast(getDict(useWorkbenchStore.getState().config.lang).kbCopiedMd, 'ok');
    };

    const handleCut = (e: ClipboardEvent) => {
      if (!virtualAllSelectedRef.current) return;
      const ed = editorRef.current;
      if (!ed || ed.isDestroyed || !ed.view) return;
      const dom = ed.view.dom;
      if (document.activeElement !== dom && !dom.contains(document.activeElement)) return;
      e.preventDefault();
      const md = readCurrentMarkdown(ed);
      e.clipboardData?.setData('text/plain', md);
      e.clipboardData?.setData('text/html', ed.getHTML());
      clearDocFast(ed);
    };

    const handleMouseUp = () => {
      if (mouseDownRef.current) {
        const sel = window.getSelection();
        const hadDragSel = !!sel && !sel.isCollapsed;
        mouseDownRef.current = false;
        if (hadDragSel) {
          lastMouseUpAtRef.current = performance.now();
        }
      }
    };

    document.addEventListener('selectionchange', handleSelectionChange);
    document.addEventListener('copy', handleCopy);
    document.addEventListener('cut', handleCut);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleMouseUp);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('cut', handleCut);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleMouseUp);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  // 暴露同步刷盘、目录跳转与查找替换句柄
  useEffect(() => {
    if (controlRef) {
      controlRef.current = {
        isDirty: () => hasPendingUserEditRef.current || serializeTimerRef.current !== null,
        flush: (force = false) => {
          if (!force && !hasPendingUserEditRef.current && serializeTimerRef.current === null) {
            return undefined;
          }
          return editorRef.current ? serializeNow(editorRef.current) : lastEmittedRef.current;
        },
        discardPending: () => {
          if (serializeTimerRef.current) {
            clearTimeout(serializeTimerRef.current);
            serializeTimerRef.current = null;
          }
          hasPendingUserEditRef.current = false;
        },
        focus: (position?: 'start' | 'end' | 'end-body') => {
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return;
          if (position === 'end-body') {
            const lastChild = ed.state.doc.lastChild;
            const paraType = ed.state.schema.nodes.paragraph;
            if (lastChild && lastChild.type.name === 'heading' && paraType) {
              const endPos = ed.state.doc.content.size;
              let tr = ed.state.tr
                .insert(endPos, paraType.create())
                .setMeta('addToHistory', false)
                .setMeta('anchorLangRefresh', true);
              tr = tr
                .setSelection(TextSelection.near(tr.doc.resolve(endPos + 1), 1))
                .scrollIntoView();
              ed.view.dispatch(tr);
              ed.view.focus();
              return;
            }
            ed.commands.focus('end');
            return;
          }
          if (position) {
            ed.commands.focus(position);
          } else {
            ed.commands.focus();
          }
        },
        scrollToHeadingIndex: (headingIndex: number, behavior: ScrollBehavior = 'smooth') => {
          const root = canvasScrollRef.current;
          if (!root || headingIndex < 0) return;
          const ed = editorRef.current;
          let unfolded = false;
          if (ed && !ed.isDestroyed) {
            let idx = 0;
            let targetPos = -1;
            ed.state.doc.forEach((node, offset) => {
              if (targetPos >= 0) return;
              if (node.type.name === 'heading' && node.textContent.trim().length > 0) {
                if (idx === headingIndex) {
                  targetPos = offset;
                }
                idx += 1;
              }
            });
            if (targetPos >= 0) {
              unfolded = unfoldEditorHeadingsCoveringPos(ed, targetPos);
            }
          }
          const performScroll = () => {
            const headings = collectDocHeadingElements(root);
            const target = headings[headingIndex];
            if (target) {
              target.scrollIntoView({ behavior, block: 'start' });
            }
          };
          if (unfolded) {
            requestAnimationFrame(performScroll);
          } else {
            performScroll();
          }
        },
        scrollToTop: (behavior: ScrollBehavior = 'smooth') => {
          canvasScrollRef.current?.scrollTo({ top: 0, behavior });
        },
        getScrollRatio: () => {
          const scroller = canvasScrollRef.current;
          if (!scroller) return 0;
          const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
          return Math.min(1, Math.max(0, scroller.scrollTop / max));
        },
        setScrollRatio: (ratio: number) => {
          const scroller = canvasScrollRef.current;
          if (!scroller) return;
          const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          scroller.scrollTop = Math.round(max * Math.max(0, Math.min(1, ratio)));
        },
        replaceCurrentFindMatch: (replacement: string) => {
          if (!editorRef.current || editorRef.current.isDestroyed) return false;
          const res = replaceEditorCurrentMatch(editorRef.current, replacement);
          if (res.replaced) {
            onFindMatchCountChangeRef.current?.(res.remaining);
          }
          return res.replaced;
        },
        replaceAllFindMatches: (replacement: string) => {
          if (!editorRef.current || editorRef.current.isDestroyed) return 0;
          const res = replaceEditorAllMatches(editorRef.current, replacement);
          if (res.replaced > 0) {
            onFindMatchCountChangeRef.current?.(res.remaining);
          }
          return res.replaced;
        },
        applyFormattedMarkdown: (markdown: string) => {
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return;
          exitVirtualAllSelect();
          closeSlashMenu();
          closeEmojiMenu();
          if (serializeTimerRef.current) {
            clearTimeout(serializeTimerRef.current);
            serializeTimerRef.current = null;
          }
          const html = markdownToHtml(markdown, {
            resolveImageSrc: (src) => imageDataMapRef.current[src] || src,
            allowInternalLinks: true,
          });
          ed.chain().focus().setContent(html, { emitUpdate: true }).run();
          scheduleToolbarRefresh();
        },
        unfoldAllHeadings: () => {
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return;
          unfoldAllEditorHeadings(ed);
        },
        foldHeadingsToLevel: (minLevel: number) => {
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return;
          foldEditorHeadingsToLevel(ed, minLevel);
        },
      };
    }
    return () => {
      if ((serializeTimerRef.current || hasPendingUserEditRef.current) && editorRef.current) {
        serializeNow(editorRef.current);
      }
      if (toolbarRafRef.current !== null) {
        cancelAnimationFrame(toolbarRafRef.current);
        toolbarRafRef.current = null;
      }
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
        hoverRafRef.current = null;
      }
      if (linkHoverCloseTimerRef.current) {
        clearTimeout(linkHoverCloseTimerRef.current);
        linkHoverCloseTimerRef.current = null;
      }
      if (pasteTimerRef.current) {
        clearTimeout(pasteTimerRef.current);
        pasteTimerRef.current = null;
      }
      if (controlRef) {
        controlRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controlRef]);

  // 桌面端原生系统拖入图片归档（仅在悬停编辑画布且含图片文件时接管，不干扰侧栏拖入 .md）
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const imgExtRe = /\.(png|jpe?g|gif|webp|bmp|svg|avif)$/i;
    return registerNativeDropZone({
      getElement: () => canvasScrollRef.current,
      priority: 4,
      allowFallback: false,
      acceptPaths: (paths) => paths.some((p) => imgExtRe.test(p)),
      onHoverChange: (hovering) => setNativeImgDropHover(hovering),
      onDropPaths: (paths) => {
        setNativeImgDropHover(false);
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed) return;
        const imagePaths = paths.filter((p) => imgExtRe.test(p));
        if (imagePaths.length === 0) return;
        void (async () => {
          let inserted = 0;
          let lastExternal = false;
          for (const localPath of imagePaths) {
            try {
              const saved = await storageApi.importDocImagePath(docRelPathRef.current, localPath);
              lastExternal = saved.isExternal;
              if (saved.dataUrl) {
                onImageStoredRef.current?.(saved.relMdPath, saved.dataUrl);
              }
              ed.chain()
                .focus()
                .insertContent({
                  type: 'image',
                  attrs: {
                    src: saved.dataUrl || saved.relMdPath,
                    mdSrc: saved.relMdPath,
                    alt: saved.alt,
                  },
                })
                .run();
              inserted += 1;
            } catch (err) {
              pushToast(err instanceof Error ? err.message : String(err), 'err');
            }
          }
          if (inserted > 0) {
            let toastMsg = zh ? '图片已拖入并归档至工作区附件' : 'Image(s) archived into attachments';
            if (lastExternal) {
              toastMsg = zh
                ? '图片已复制至文档同名 .assets 文件夹'
                : 'Image(s) copied to document .assets folder';
            }
            pushToast(toastMsg, 'ok');
          }
        })();
      },
    });
  }, [pushToast, zh]);

  const prevDocRelPathRef = useRef<string>(docRelPath);

  // 监听工具栏真实可用宽度，窄栏下自动切为严格单行紧凑形态（标题下拉 + 更多溢出菜单）
  useEffect(() => {
    const el = toolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const syncWidth = () => {
      const nextW = Math.round(el.getBoundingClientRect().width);
      if (nextW > 0) setToolbarWidth(nextW);
    };
    syncWidth();
    const ro = new ResizeObserver(syncWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [editor]);

  // 窄栏工具栏下拉菜单（标题 / 更多格式）点击外部或按 Esc 自动收起（点击自身触发器交由按钮 onClick 切换）
  useEffect(() => {
    if (!headingMenuPos && !moreFormatPos) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && headingMenuElRef.current?.contains(target)) return;
      if (target && moreFormatElRef.current?.contains(target)) return;
      if (headingMenuPos && target?.closest('[data-toolbar-trigger="heading"]')) return;
      if (moreFormatPos && target?.closest('[data-toolbar-trigger="more"]')) return;
      setHeadingMenuPos(null);
      setMoreFormatPos(null);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setHeadingMenuPos(null);
        setMoreFormatPos(null);
      }
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [headingMenuPos, moreFormatPos]);

  // 捕获宽表格内部 .tableWrapper 横向滚动事件，实时重算列 `+` 微胶囊与划词气泡位置
  useEffect(() => {
    const container = canvasScrollRef.current;
    if (!container) return;
    let rafId: number | null = null;
    const onNestedScroll = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      if (!target || target === container || !target.classList.contains('tableWrapper')) {
        return;
      }
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        computeFloatingOverlays(editorRef.current);
      });
    };
    container.addEventListener('scroll', onNestedScroll, true);
    return () => {
      container.removeEventListener('scroll', onNestedScroll, true);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 就地链接浮卡开启时：点击外部收起、按 Esc 关闭还焦、按 Cmd/Ctrl+K 收起且阻断穿透全局搜索
  const isLinkPopoverOpen = Boolean(linkPopover);
  useEffect(() => {
    if (!isLinkPopoverOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target && linkPopoverElRef.current?.contains(target)) return;
      if (target?.closest('[data-toolbar-trigger="link"]')) return;
      setLinkPopover(null);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (isImeComposing(ev)) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        setLinkPopover(null);
        editorRef.current?.commands.focus();
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        setLinkPopover(null);
        editorRef.current?.commands.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isLinkPopoverOpen]);

  // 同步外部文档切换、源码回流或热重载（隐藏保活期间先清理所有 Portal 浮层并暂停刷写；同篇由源码改动切回时保留可撤销历史）
  useEffect(() => {
    if (!editor) return;
    const pathChanged = prevDocRelPathRef.current !== docRelPath;
    if (!pathChanged && !isVisible) {
      closeSlashMenu();
      closeEmojiMenu();
      closeWikilinkMenu();
      setLinkPopover(null);
      setLinkPreview(null);
      setBubblePos(null);
      setHeadingMenuPos(null);
      setMoreFormatPos(null);
      setTableGridAnchor(null);
      setContextMenuPos(null);
      setHoveredBlock(null);
      blockMenuOpenRef.current = false;
      return;
    }
    prevDocRelPathRef.current = docRelPath;
    if (!pathChanged && value === lastEmittedRef.current) {
      return;
    }
    exitVirtualAllSelect();
    closeSlashMenu();
    closeEmojiMenu();
    closeWikilinkMenu();
    setLinkPopover(null);
    setLinkPreview(null);
    if (serializeTimerRef.current) {
      clearTimeout(serializeTimerRef.current);
      serializeTimerRef.current = null;
    }
    hasPendingUserEditRef.current = false;
    if (pathChanged || value !== lastEmittedRef.current) {
      lastEmittedRef.current = value;
      const html = markdownToHtml(value, {
        resolveImageSrc: (src) => imageDataMapRef.current[src] || src,
        allowInternalLinks: true,
      });
      if (pathChanged) {
        editor.chain().setMeta('addToHistory', false).setContent(html, { emitUpdate: false }).run();
      } else {
        // 同篇内容自源码子态或外部回流，写入常规可撤销事务以支持 Cmd/Ctrl+Z 回退
        editor.chain().setContent(html, { emitUpdate: false }).run();
      }
      scheduleToolbarRefresh();
    }
  }, [editor, value, docRelPath, isVisible]);

  // 异步图片 Data URL 就绪后自动刷入图片节点
  useEffect(() => {
    if (!editor || Object.keys(imageDataMap).length === 0) return;
    const { state } = editor;
    let tr = state.tr;
    let changed = false;
    state.doc.descendants((node, pos) => {
      if (node.type.name === 'image') {
        const mdSrc = typeof node.attrs.mdSrc === 'string' ? node.attrs.mdSrc : '';
        const resolved = mdSrc ? imageDataMap[mdSrc] : '';
        if (resolved && node.attrs.src !== resolved) {
          tr = tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: resolved });
          changed = true;
        }
      }
    });
    if (changed) {
      tr.setMeta('addToHistory', false).setMeta('anchorLangRefresh', true);
      editor.view.dispatch(tr);
    }
  }, [editor, imageDataMap]);

  /** 监听滚动实时向父级汇报阅读进度比例与当前可视区顶部对应的章节序号，同时收起悬空浮层并支持触底锁末章 */
  const handleCanvasScroll = () => {
    if (slashStateRef.current) closeSlashMenu();
    if (emojiStateRef.current) closeEmojiMenu();
    if (linkPopoverRef.current) setLinkPopover(null);
    setHeadingMenuPos(null);
    setMoreFormatPos(null);
    setLinkPreview(null);
    setBubblePos(null);
    const container = canvasScrollRef.current;
    if (!container) return;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    if (onScrollProgressChangeRef.current) {
      const ratio = maxScroll > 0 ? Math.min(1, Math.max(0, container.scrollTop / maxScroll)) : 0;
      onScrollProgressChangeRef.current(ratio);
    }
    if (!onActiveHeadingChangeRef.current) return;
    const headings = collectDocHeadingElements(container);
    if (headings.length === 0) return;
    // 滚动触底时锁定文末章节高亮，防止文末短章节无法到达顶线引发高亮停滞或回弹
    if (maxScroll > 0 && maxScroll - container.scrollTop <= 12) {
      onActiveHeadingChangeRef.current(headings.length - 1);
      return;
    }
    const cTop = container.getBoundingClientRect().top + 48;
    let activeIdx = 0;
    for (let i = 0; i < headings.length; i += 1) {
      if (headings[i].getBoundingClientRect().top <= cTop) {
        activeIdx = i;
      } else {
        break;
      }
    }
    onActiveHeadingChangeRef.current(activeIdx);
  };

  /** 鼠标移动时按 DOM 或左留白 clientY 桥接热区定位当前悬停的顶层块（表内聚焦时自动隐藏该表块手柄防撞车） */
  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (blockMenuOpenRef.current) return;
    const rawTarget = e.target as HTMLElement | null;
    if (rawTarget?.closest('[data-doc-block-handle="1"]')) return;
    const pointerX = e.clientX;
    const pointerY = e.clientY;
    if (hoverRafRef.current !== null) return;

    hoverRafRef.current = requestAnimationFrame(() => {
      hoverRafRef.current = null;
      if (blockMenuOpenRef.current) return;
      const ed = editorRef.current;
      const container = canvasScrollRef.current;
      if (!ed || !container || ed.isDestroyed || virtualAllSelectedRef.current) return;
      const pmDom = ed.view.dom;
      const pmRect = pmDom.getBoundingClientRect();

      let targetEl: HTMLElement | null = null;
      if (rawTarget && pmDom.contains(rawTarget)) {
        // 沿父链 O(1) 找到 ProseMirror 根节点的直接子元素
        targetEl = rawTarget;
        while (targetEl && targetEl.parentElement !== pmDom) {
          targetEl = targetEl.parentElement;
        }
      } else if (pointerX >= pmRect.left - 44 && pointerX <= pmRect.right) {
        // 鼠标滑入左侧 44px 手柄留白桥接槽时，按 clientY 匹配对应顶层块，保证移向手柄不断连
        const children = pmDom.children;
        for (let i = 0; i < children.length; i += 1) {
          const childEl = children[i] as HTMLElement;
          const r = childEl.getBoundingClientRect();
          if (pointerY >= r.top - 4 && pointerY <= r.bottom + 4) {
            targetEl = childEl;
            break;
          }
        }
      }
      if (!targetEl) return;

      const hitIndex = Array.prototype.indexOf.call(pmDom.children, targetEl);
      if (hitIndex < 0 || hitIndex >= ed.state.doc.childCount) return;

      // 光标位于当前表格内时隐藏该表左侧六点块手柄，彻底避免与加行微胶囊撞车
      if (ed.isActive('table') && ed.state.doc.child(hitIndex).type.name === 'table') {
        const activeTopIdx = ed.state.selection.$from.index(0);
        if (activeTopIdx === hitIndex) {
          setHoveredBlock(null);
          return;
        }
      }

      const cRect = container.getBoundingClientRect();
      const tRect = targetEl.getBoundingClientRect();
      const cs = window.getComputedStyle(targetEl);
      const padTop = parseFloat(cs.paddingTop) || 0;
      const lineH = parseFloat(cs.lineHeight);
      const fontSize = parseFloat(cs.fontSize) || 15;
      const firstLineHeight = Number.isFinite(lineH) && lineH > 0 ? lineH : fontSize * 1.45;

      // 让 24px 手柄严格垂直居中对齐到当前块第一行文字（卡片类块对齐顶栏中线）
      let verticalOffset = padTop + Math.max(0, (firstLineHeight - 24) / 2);
      const isCardBlock =
        targetEl.classList.contains('ap-code-card') ||
        targetEl.classList.contains('ap-callout') ||
        targetEl.classList.contains('ap-frontmatter-card') ||
        targetEl.classList.contains('ap-details-block') ||
        targetEl.classList.contains('ap-math-block') ||
        targetEl.classList.contains('ap-mermaid-card');
      if (isCardBlock) {
        verticalOffset = 6;
      }

      let offset = 0;
      for (let i = 0; i < hitIndex; i += 1) {
        offset += ed.state.doc.child(i).nodeSize;
      }
      const nodeSize = ed.state.doc.child(hitIndex).nodeSize;
      const top = Math.max(4, tRect.top - cRect.top + container.scrollTop + verticalOffset);
      // 直接以块元素真实左边缘定位（画布左内边距已为 24px 手柄预留 >= 40px 独立槽位），避免低边距钳位后压盖正文与列表编号
      const left = tRect.left - cRect.left + container.scrollLeft;

      setHoveredBlock((prev) => {
        if (
          prev &&
          prev.index === hitIndex &&
          Math.abs(prev.top - top) < 2 &&
          Math.abs(prev.left - left) < 2
        ) {
          return prev;
        }
        return { index: hitIndex, pos: offset, nodeSize, top, left };
      });
    });
  };

  /** 在虚拟全选状态下执行格式化命令：先建立逻辑选区应用格式并保持滚动位置 */
  const runFormattingCommand = (
    apply: (
      chain: ReturnType<NonNullable<typeof editor>['chain']>,
    ) => ReturnType<NonNullable<typeof editor>['chain']>,
  ) => {
    if (!editor) return;
    if (virtualAllSelectedRef.current) {
      const container = canvasScrollRef.current;
      const prevScrollTop = container?.scrollTop ?? 0;
      exitVirtualAllSelect();
      editor.view.dispatch(
        editor.state.tr
          .setSelection(new AllSelection(editor.state.doc))
          .setMeta('addToHistory', false),
      );
      apply(editor.chain().focus()).run();
      if (container) {
        requestAnimationFrame(() => {
          if (canvasScrollRef.current) {
            canvasScrollRef.current.scrollTop = prevScrollTop;
          }
        });
      }
      return;
    }
    apply(editor.chain().focus()).run();
  };

  /** 无格式纯文本粘贴（Cmd/Ctrl+Shift+V 或右键触发）：跳过富文本与 Markdown 解析直接落入纯文本 */
  const pastePlainTextIntoEditor = async (ed: NonNullable<ReturnType<typeof useEditor>>) => {
    if (!navigator.clipboard?.readText) return;
    try {
      const raw = await navigator.clipboard.readText();
      if (!raw) return;
      const normalized = raw.replace(/\r\n?/g, '\n');
      const replacingAll = virtualAllSelectedRef.current;
      if (ed.isActive('codeBlock')) {
        if (replacingAll) exitVirtualAllSelect();
        ed.view.dispatch(ed.state.tr.insertText(normalized).scrollIntoView());
        ed.view.focus();
        return;
      }
      const lines = normalized.split('\n');
      if (lines.length === 1 && !replacingAll) {
        ed.view.dispatch(ed.state.tr.insertText(normalized).scrollIntoView());
        ed.view.focus();
        return;
      }
      const paras = lines.map((line) => ({
        type: 'paragraph',
        ...(line ? { content: [{ type: 'text', text: line }] } : {}),
      }));
      if (replacingAll) {
        exitVirtualAllSelect();
        ed.chain()
          .focus()
          .insertContentAt({ from: 0, to: ed.state.doc.content.size }, paras)
          .run();
      } else {
        ed.chain().focus().insertContent(paras).run();
      }
    } catch {
      // 剪贴板读取受系统权限拒绝时静默返回
    }
  };

  /** 统一执行来自物理键码解析器的所见即所得快捷键（常规选区与虚拟全选态均适用） */
  const executeVisualShortcutAction = (
    ed: NonNullable<ReturnType<typeof useEditor>>,
    action: DocEditorShortcutAction,
  ): boolean => {
    if (action === 'bold') {
      runFormattingCommand((c) => c.toggleBold());
      return true;
    }
    if (action === 'italic') {
      runFormattingCommand((c) => c.toggleItalic());
      return true;
    }
    if (action === 'underline') {
      runFormattingCommand((c) => c.toggleUnderline());
      return true;
    }
    if (action === 'strike') {
      runFormattingCommand((c) => c.toggleStrike());
      return true;
    }
    if (action === 'code') {
      runFormattingCommand((c) => c.toggleCode());
      return true;
    }
    if (action === 'link') {
      openLinkPopover(ed);
      return true;
    }
    if (action === 'image') {
      if (virtualAllSelectedRef.current) exitVirtualAllSelect();
      void handlePickImage();
      return true;
    }
    if (action === 'clearFormat') {
      if (virtualAllSelectedRef.current) {
        runFormattingCommand((c) => c.unsetAllMarks().clearNodes());
        return true;
      }
      return clearCurrentFormatting(ed);
    }
    if (action === 'paragraph') {
      runFormattingCommand((c) => c.setParagraph());
      return true;
    }
    if (action === 'heading1') {
      runFormattingCommand((c) => c.toggleHeading({ level: 1 }));
      return true;
    }
    if (action === 'heading2') {
      runFormattingCommand((c) => c.toggleHeading({ level: 2 }));
      return true;
    }
    if (action === 'heading3') {
      runFormattingCommand((c) => c.toggleHeading({ level: 3 }));
      return true;
    }
    if (action === 'heading4') {
      runFormattingCommand((c) => c.toggleHeading({ level: 4 }));
      return true;
    }
    if (action === 'heading5') {
      runFormattingCommand((c) => c.toggleHeading({ level: 5 }));
      return true;
    }
    if (action === 'heading6') {
      runFormattingCommand((c) => c.toggleHeading({ level: 6 }));
      return true;
    }
    if (action === 'headingPromote') {
      return stepCurrentHeadingLevel(ed, -1);
    }
    if (action === 'headingDemote') {
      return stepCurrentHeadingLevel(ed, 1);
    }
    if (action === 'orderedList') {
      runFormattingCommand((c) => c.toggleOrderedList());
      return true;
    }
    if (action === 'bulletList') {
      runFormattingCommand((c) => c.toggleBulletList());
      return true;
    }
    if (action === 'taskList') {
      runFormattingCommand((c) => c.toggleTaskList());
      return true;
    }
    if (action === 'toggleTaskCheck') {
      return toggleCurrentTaskItemChecked(ed);
    }
    if (action === 'blockquote') {
      runFormattingCommand((c) => c.toggleBlockquote());
      return true;
    }
    if (action === 'codeBlock') {
      runFormattingCommand((c) => c.toggleCodeBlock());
      return true;
    }
    if (action === 'mathBlock') {
      if (virtualAllSelectedRef.current) exitVirtualAllSelect();
      ed.chain()
        .focus()
        .insertContent({ type: 'mathBlock', attrs: { latex: 'E = mc^2', autoEdit: true } })
        .run();
      return true;
    }
    if (action === 'table') {
      if (virtualAllSelectedRef.current) exitVirtualAllSelect();
      ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
      return true;
    }
    if (action === 'moveBlockUp') {
      if (slashStateRef.current || emojiStateRef.current) return false;
      return moveCurrentTopBlockByDelta(ed, -1);
    }
    if (action === 'moveBlockDown') {
      if (slashStateRef.current || emojiStateRef.current) return false;
      return moveCurrentTopBlockByDelta(ed, 1);
    }
    if (action === 'duplicateBlock') {
      return duplicateCurrentTopBlock(ed);
    }
    if (action === 'deleteBlock') {
      return deleteCurrentTopBlock(ed);
    }
    if (action === 'prevHeading') {
      return jumpToAdjacentHeading(ed, -1);
    }
    if (action === 'nextHeading') {
      return jumpToAdjacentHeading(ed, 1);
    }
    return false;
  };

  /** 打开给定链接地址（区分外链与站内文档/锚点跳转） */
  const openTargetLink = (rawHref: string) => {
    const sanitized = sanitizeMarkdownHref(rawHref);
    if (!sanitized) return;
    if (sanitized.kind === 'external') {
      void storageApi.openExternalUrl(sanitized.href);
    } else {
      onNavigateDocLinkRef.current?.(sanitized.href);
    }
  };

  /** 提交就地链接编辑浮卡（支持空选区同时填文字与地址、候选覆盖、更新已有链接及空地址取消链接） */
  const applyLinkPopover = (override?: { href?: string; text?: string }) => {
    if (!editor || !linkPopover) return;
    if (virtualAllSelectedRef.current) {
      exitVirtualAllSelect();
    }
    const { from, to, isExistingLink, showTextField, originalText } = linkPopover;
    const text = override?.text !== undefined ? override.text : linkPopover.text;
    const href = override?.href !== undefined ? override.href : linkPopover.href;
    const trimmedHref = href.trim();
    const docSize = editor.state.doc.content.size;
    const safeFrom = Math.max(0, Math.min(docSize, from));
    const safeTo = Math.max(safeFrom, Math.min(docSize, to));

    if (!trimmedHref) {
      if (isExistingLink) {
        editor
          .chain()
          .focus()
          .setTextSelection({ from: safeFrom, to: safeTo })
          .extendMarkRange('link')
          .unsetLink()
          .run();
      } else {
        editor.commands.focus();
      }
      setLinkPopover(null);
      return;
    }

    // 仅对无协议头的裸域名自动补全 https://，绝不替 javascript:/file:/协议相对路径绕过安全校验
    let candidate = trimmedHref;
    const hasExplicitScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmedHref);
    const isRelativeOrAnchor =
      trimmedHref.startsWith('//') ||
      /^(\#|\.\.?\/)/.test(trimmedHref) ||
      /\.(?:md|markdown|pdf)(#.*)?$/i.test(trimmedHref);
    if (!hasExplicitScheme && !isRelativeOrAnchor) {
      candidate = `https://${trimmedHref}`;
    }
    const sanitized = sanitizeMarkdownHref(candidate);
    if (!sanitized) {
      pushToast(t.attBadUrl, 'err');
      return;
    }
    const safe = sanitized.href;

    const shouldRewriteText =
      showTextField && (!isExistingLink || text.trim() !== originalText.trim());
    if (shouldRewriteText) {
      const displayLabel = text.trim() || safe;
      const insertTarget = safeFrom === safeTo ? safeFrom : { from: safeFrom, to: safeTo };
      editor
        .chain()
        .focus()
        .insertContentAt(insertTarget, {
          type: 'text',
          text: displayLabel,
          marks: [{ type: 'link', attrs: { href: safe } }],
        })
        .unsetMark('link')
        .run();
    } else {
      editor
        .chain()
        .focus()
        .setTextSelection({ from: safeFrom, to: safeTo })
        .setLink({ href: safe })
        .setTextSelection(safeTo)
        .unsetMark('link')
        .run();
    }
    setLinkSuggestIdx(-1);
    setLinkPopover(null);
  };

  /** 将链接编辑浮卡下拉联想选中的站内文档或章节填入输入框或直接提交 */
  const applyLinkPopoverCandidate = (item: DocWikilinkCandidate, commit: boolean) => {
    if (!linkPopover) return;
    const nextText =
      linkPopover.showTextField && !linkPopover.text.trim() ? item.label : linkPopover.text;
    if (commit) {
      applyLinkPopover({ href: item.href, text: nextText });
      return;
    }
    setLinkPopover((prev) => (prev ? { ...prev, href: item.href, text: nextText } : null));
    setLinkSuggestIdx(-1);
    requestAnimationFrame(() => {
      const input = linkHrefInputRef.current;
      if (input) {
        input.focus();
        input.setSelectionRange(item.href.length, item.href.length);
      }
    });
  };

  /** 鼠标悬停正文链接时就地显示轻胶囊（排除节点视图内部不可编辑区域的伪链接） */
  const handleCanvasLinkMouseOver = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!editor || editor.isDestroyed || linkPopoverRef.current) return;
    const target = e.target as HTMLElement | null;
    const anchor = target?.closest('.ProseMirror a') as HTMLAnchorElement | null;
    if (!anchor || anchor.closest('[contenteditable="false"]')) return;
    if (linkHoverCloseTimerRef.current) {
      clearTimeout(linkHoverCloseTimerRef.current);
      linkHoverCloseTimerRef.current = null;
    }
    try {
      const domPos = editor.view.posAtDOM(anchor, 0);
      const range = resolveLinkRangeAtPos(editor, domPos + 1) ?? resolveLinkRangeAtPos(editor, domPos);
      const rect = anchor.getBoundingClientRect();
      const rawHref =
        range?.href || anchor.getAttribute('data-doc-link') || anchor.getAttribute('href') || '';
      if (!rawHref) return;
      setLinkPreview({
        top: rect.bottom + 8,
        left: rect.left,
        from: range ? range.from : domPos,
        to: range ? range.to : domPos,
        href: rawHref,
        text: range ? range.text : anchor.textContent || rawHref,
      });
    } catch {
      // 忽略临时 DOM 节点位点解析异常
    }
  };

  /** 鼠标离开正文链接时延时收起轻胶囊，若光标仍停留在其他链接内则恢复至当前光标链接 */
  const scheduleCloseLinkPreview = () => {
    if (linkHoverCloseTimerRef.current) {
      clearTimeout(linkHoverCloseTimerRef.current);
    }
    linkHoverCloseTimerRef.current = setTimeout(() => {
      linkHoverCloseTimerRef.current = null;
      const ed = editorRef.current;
      if (ed && !ed.isDestroyed && ed.isFocused && ed.state.selection.empty && ed.isActive('link')) {
        syncCaretLinkPreview(ed);
        return;
      }
      setLinkPreview(null);
    }, 150);
  };

  const handlePickImage = async () => {
    if (virtualAllSelectedRef.current) {
      exitVirtualAllSelect();
    }
    if (isTauriRuntime()) {
      const paths = await storageApi.pickAttachmentFiles(true);
      for (const p of paths) {
        try {
          const saved = await storageApi.importDocImagePath(docRelPath, p);
          onImageStored?.(saved.relMdPath, saved.dataUrl);
          editor
            ?.chain()
            .focus()
            .insertContent({
              type: 'image',
              attrs: {
                src: saved.dataUrl || saved.relMdPath,
                mdSrc: saved.relMdPath,
                alt: saved.alt,
              },
            })
            .run();
        } catch (err) {
          pushToast(err instanceof Error ? err.message : String(err), 'err');
        }
      }
      return;
    }
    fileInputRef.current?.click();
  };

  const toolbarTooltip = useToolbarTooltip();

  const btnCls = (active: boolean) =>
    `h-[30px] min-w-[28px] px-1.5 rounded-[7px] inline-flex items-center justify-center ap-ease cursor-pointer ${
      active
        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
        : 'text-[var(--text-2)] hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--text-1)]'
    }`;

  const inTable = !!editor?.isActive('table');
  const maxWidthClass = wideWidth ? 'max-w-none' : 'max-w-[760px] mx-auto';
  // 分屏双栏与单栏编辑默认均展示完整格式工具栏；仅在三栏等极窄宽度 (< 460px) 下自动折叠至更多菜单
  const isCompactToolbar = toolbarWidth > 0 && toolbarWidth < 460;

  let activeHeadingLabel = zh ? '正文' : 'Text';
  if (editor?.isActive('heading', { level: 1 })) {
    activeHeadingLabel = 'H1';
  } else if (editor?.isActive('heading', { level: 2 })) {
    activeHeadingLabel = 'H2';
  } else if (editor?.isActive('heading', { level: 3 })) {
    activeHeadingLabel = 'H3';
  }
  const hasActiveHeading =
    Boolean(editor?.isActive('heading', { level: 1 })) ||
    Boolean(editor?.isActive('heading', { level: 2 })) ||
    Boolean(editor?.isActive('heading', { level: 3 }));

  const hasOverflowFormatActive =
    Boolean(editor?.isActive('underline')) ||
    Boolean(editor?.isActive('strike')) ||
    Boolean(editor?.isActive('highlight')) ||
    Boolean(editor?.isActive('orderedList')) ||
    Boolean(editor?.isActive('blockquote')) ||
    Boolean(editor?.isActive('callout')) ||
    Boolean(editor?.isActive('codeBlock')) ||
    Boolean(editor?.isActive('mathBlock')) ||
    inTable;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* 会话级轻量格式化工具条（默认展开，点击顶栏 Aa 可按需收起） */}
      {editor && showFormatBar && (
        <div
          ref={toolbarRef}
          className="h-[42px] px-3.5 flex items-center gap-1 flex-nowrap shrink-0 select-none overflow-hidden"
          style={{
            background: 'color-mix(in srgb, var(--bg-subtle) 48%, transparent)',
            borderBottom: '0.5px solid var(--hairline-soft)',
          }}
        >
          <div className="flex-1 min-w-0 flex items-center gap-0.5 flex-nowrap overflow-x-auto no-scrollbar [&>*]:shrink-0">
          {isCompactToolbar ? (
            <EditorToolbarBtn
              label={zh ? '切换标题层级' : 'Heading level'}
              tooltip={toolbarTooltip}
              dataTrigger="heading"
              onClick={(e) => {
                if (headingMenuPos) {
                  setHeadingMenuPos(null);
                  return;
                }
                const rect = e.currentTarget.getBoundingClientRect();
                setMoreFormatPos(null);
                setHeadingMenuPos({ top: rect.bottom + 6, left: rect.left });
              }}
              className={`h-[30px] px-2 rounded-[7px] inline-flex items-center gap-1 text-[12px] font-semibold shrink-0 ap-ease cursor-pointer ${
                hasActiveHeading || headingMenuPos
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'text-[var(--text-2)] hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--text-1)]'
              }`}
            >
              <span>{activeHeadingLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-75" />
            </EditorToolbarBtn>
          ) : (
            <>
              <EditorToolbarBtn
                label={zh ? '一级标题' : 'Heading 1'}
                shortcutAction="heading1"
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleHeading({ level: 1 }))}
                className={btnCls(editor.isActive('heading', { level: 1 }))}
              >
                <Heading1 className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richHeading2}
                shortcutAction="heading2"
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleHeading({ level: 2 }))}
                className={btnCls(editor.isActive('heading', { level: 2 }))}
              >
                <Heading2 className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richHeading3}
                shortcutAction="heading3"
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleHeading({ level: 3 }))}
                className={btnCls(editor.isActive('heading', { level: 3 }))}
              >
                <Heading3 className="w-4 h-4" />
              </EditorToolbarBtn>
            </>
          )}

          <span className="w-px h-4 mx-1.5 shrink-0" style={{ background: 'var(--hairline)' }} />

          <EditorToolbarBtn
            label={t.richBold}
            shortcutAction="bold"
            tooltip={toolbarTooltip}
            onClick={() => runFormattingCommand((c) => c.toggleBold())}
            className={btnCls(editor.isActive('bold'))}
          >
            <Bold className="w-4 h-4" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={t.richItalic}
            shortcutAction="italic"
            tooltip={toolbarTooltip}
            onClick={() => runFormattingCommand((c) => c.toggleItalic())}
            className={btnCls(editor.isActive('italic'))}
          >
            <Italic className="w-4 h-4" />
          </EditorToolbarBtn>
          {!isCompactToolbar && (
            <>
              <EditorToolbarBtn
                label={zh ? '下划线' : 'Underline'}
                shortcutAction="underline"
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleUnderline())}
                className={btnCls(editor.isActive('underline'))}
              >
                <UnderlineIcon className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richStrike}
                shortcutAction="strike"
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleStrike())}
                className={btnCls(editor.isActive('strike'))}
              >
                <Strikethrough className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richHighlight}
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleHighlight())}
                className={btnCls(editor.isActive('highlight'))}
              >
                <Highlighter className="w-4 h-4" />
              </EditorToolbarBtn>
            </>
          )}
          <EditorToolbarBtn
            label={t.richCode}
            shortcutAction="code"
            tooltip={toolbarTooltip}
            onClick={() => runFormattingCommand((c) => c.toggleCode())}
            className={btnCls(editor.isActive('code'))}
          >
            <Code className="w-4 h-4" />
          </EditorToolbarBtn>

          <span className="w-px h-4 mx-1.5 shrink-0" style={{ background: 'var(--hairline)' }} />

          <EditorToolbarBtn
            label={t.richChecklist}
            shortcutAction="taskList"
            tooltip={toolbarTooltip}
            onClick={() => runFormattingCommand((c) => c.toggleTaskList())}
            className={btnCls(editor.isActive('taskList'))}
          >
            <CheckSquare className="w-4 h-4" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={t.richBullet}
            shortcutAction="bulletList"
            tooltip={toolbarTooltip}
            onClick={() => runFormattingCommand((c) => c.toggleBulletList())}
            className={btnCls(editor.isActive('bulletList'))}
          >
            <List className="w-4 h-4" />
          </EditorToolbarBtn>
          {!isCompactToolbar && (
            <>
              <EditorToolbarBtn
                label={t.richOrdered}
                shortcutAction="orderedList"
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleOrderedList())}
                className={btnCls(editor.isActive('orderedList'))}
              >
                <ListOrdered className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.richQuote}
                shortcutAction="blockquote"
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleBlockquote())}
                className={btnCls(editor.isActive('blockquote'))}
              >
                <Quote className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '高亮提示块' : 'Insert Callout'}
                tooltip={toolbarTooltip}
                onClick={() => {
                  if (virtualAllSelectedRef.current) exitVirtualAllSelect();
                  editor
                    .chain()
                    .focus()
                    .insertContent({
                      type: 'callout',
                      attrs: { calloutType: 'note', title: '' },
                      content: [{ type: 'paragraph' }],
                    })
                    .run();
                }}
                className={btnCls(editor.isActive('callout'))}
              >
                <Info className="w-4 h-4" />
              </EditorToolbarBtn>

              <span className="w-px h-4 mx-1.5 shrink-0" style={{ background: 'var(--hairline)' }} />

              <EditorToolbarBtn
                label={t.kbInsertCodeBlock}
                shortcutAction="codeBlock"
                tooltip={toolbarTooltip}
                onClick={() => runFormattingCommand((c) => c.toggleCodeBlock())}
                className={btnCls(editor.isActive('codeBlock'))}
              >
                <Code2 className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '插入数学公式块' : 'Insert Math Block'}
                shortcutAction="mathBlock"
                tooltip={toolbarTooltip}
                onClick={() => {
                  if (virtualAllSelectedRef.current) exitVirtualAllSelect();
                  editor
                    .chain()
                    .focus()
                    .insertContent({ type: 'mathBlock', attrs: { latex: 'E = mc^2', autoEdit: true } })
                    .run();
                }}
                className={btnCls(editor.isActive('mathBlock'))}
              >
                <Sigma className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.kbInsertTable}
                shortcutAction="table"
                tooltip={toolbarTooltip}
                dataTrigger="table"
                onClick={(e) => {
                  if (tableGridAnchor) {
                    setTableGridAnchor(null);
                    return;
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  setHeadingMenuPos(null);
                  setMoreFormatPos(null);
                  setTableGridAnchor({ top: rect.bottom + 6, left: rect.left });
                }}
                className={btnCls(inTable || Boolean(tableGridAnchor))}
              >
                <Table2 className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={t.kbInsertHr}
                tooltip={toolbarTooltip}
                onClick={() => {
                  if (virtualAllSelectedRef.current) exitVirtualAllSelect();
                  editor.chain().focus().setHorizontalRule().run();
                }}
                className={btnCls(false)}
              >
                <Minus className="w-4 h-4" />
              </EditorToolbarBtn>
            </>
          )}
          <EditorToolbarBtn
            label={t.richLink}
            shortcutAction="link"
            tooltip={toolbarTooltip}
            dataTrigger="link"
            onClick={() => {
              if (linkPopover) {
                setLinkPopover(null);
                editor.commands.focus();
                return;
              }
              openLinkPopover(editor);
            }}
            className={btnCls(editor.isActive('link') || Boolean(linkPopover))}
          >
            <Link2 className="w-4 h-4" />
          </EditorToolbarBtn>
          <EditorToolbarBtn
            label={t.kbInsertImage}
            shortcutAction="image"
            tooltip={toolbarTooltip}
            onClick={() => void handlePickImage()}
            className={btnCls(false)}
          >
            <ImagePlus className="w-4 h-4" />
          </EditorToolbarBtn>

          {isCompactToolbar && (
            <EditorToolbarBtn
              label={zh ? '更多格式与插入块' : 'More formats & blocks'}
              tooltip={toolbarTooltip}
              dataTrigger="more"
              onClick={(e) => {
                if (moreFormatPos) {
                  setMoreFormatPos(null);
                  return;
                }
                const rect = e.currentTarget.getBoundingClientRect();
                setHeadingMenuPos(null);
                setMoreFormatPos({ top: rect.bottom + 6, left: rect.left });
              }}
              className={btnCls(Boolean(moreFormatPos) || hasOverflowFormatActive)}
            >
              <MoreHorizontal className="w-4 h-4" />
            </EditorToolbarBtn>
          )}
          </div>

          <div className="flex items-center gap-2 shrink-0 pl-1.5">
            {!isCompactToolbar && (
              <span className="text-[11.5px] hidden xl:inline" style={{ color: 'var(--text-4)' }}>
                {zh ? '键入 / 唤起快捷指令' : 'Press / for commands'}
              </span>
            )}
            {onToggleSourceMode && (
              <EditorToolbarBtn
                label={zh ? '切换 Markdown 源码模式' : 'Switch to Markdown source'}
                shortcutAction="toggleSource"
                tooltip={toolbarTooltip}
                onClick={onToggleSourceMode}
                className="h-[28px] px-2.5 rounded-[7px] inline-flex items-center gap-1 text-[11.5px] font-mono font-medium hover:bg-[var(--bg-subtle-hover)] ap-ease shrink-0 cursor-pointer"
                style={{
                  color: 'var(--text-2)',
                  border: '1px solid var(--hairline-soft)',
                  background: 'var(--bg-card)',
                }}
              >
                <span>&lt;/&gt;</span>
                {!isCompactToolbar && <span>{t.kbSwitchToSource}</span>}
              </EditorToolbarBtn>
            )}
          </div>
          <ToolbarTooltipPortal tip={toolbarTooltip.tip} />
        </div>
      )}

      {/* 窄栏标题层级下拉 Portal 菜单 */}
      {editor &&
        headingMenuPos &&
        createPortal(
          <div
            ref={headingMenuElRef}
            style={{
              position: 'fixed',
              top: headingMenuPos.top,
              left: Math.max(12, Math.min((typeof window !== 'undefined' ? window.innerWidth : 1200) - 168, headingMenuPos.left)),
              zIndex: 45,
            }}
            onMouseDown={(e) => e.preventDefault()}
            className="w-[156px] p-1 rounded-[10px] ap-glass-float select-none space-y-0.5"
          >
            <button
              type="button"
              onClick={() => {
                runFormattingCommand((c) => c.setParagraph());
                setHeadingMenuPos(null);
              }}
              className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] flex items-center gap-2 hover:bg-[var(--bg-subtle)]"
              style={{
                color: !hasActiveHeading ? 'var(--accent)' : 'var(--text-1)',
                background: !hasActiveHeading ? 'var(--accent-soft)' : 'transparent',
              }}
            >
              <Pilcrow className="w-3.5 h-3.5 opacity-70" />
              <span className="flex-1">{zh ? '普通段落' : 'Paragraph'}</span>
              <span className="text-[10px] font-mono opacity-55">{getShortcutHint('paragraph')}</span>
            </button>
            {([1, 2, 3] as const).map((lv) => {
              const active = editor.isActive('heading', { level: lv });
              let headingText = zh ? '一级标题' : 'Heading 1';
              if (lv === 2) headingText = zh ? '二级标题' : 'Heading 2';
              else if (lv === 3) headingText = zh ? '三级标题' : 'Heading 3';
              return (
                <button
                  key={lv}
                  type="button"
                  onClick={() => {
                    runFormattingCommand((c) => c.toggleHeading({ level: lv }));
                    setHeadingMenuPos(null);
                  }}
                  className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] flex items-center gap-2 hover:bg-[var(--bg-subtle)]"
                  style={{
                    color: active ? 'var(--accent)' : 'var(--text-1)',
                    background: active ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  {lv === 1 && <Heading1 className="w-3.5 h-3.5 opacity-70" />}
                  {lv === 2 && <Heading2 className="w-3.5 h-3.5 opacity-70" />}
                  {lv === 3 && <Heading3 className="w-3.5 h-3.5 opacity-70" />}
                  <span className="flex-1">{headingText}</span>
                  <span className="text-[10px] font-mono opacity-55">
                    {getShortcutHint(`heading${lv}`)}
                  </span>
                </button>
              );
            })}
          </div>,
          document.body,
        )}

      {/* 窄栏低频格式与插入块溢出 Portal 菜单 */}
      {editor &&
        moreFormatPos &&
        createPortal(
          <div
            ref={moreFormatElRef}
            style={{
              position: 'fixed',
              top: moreFormatPos.top,
              left: Math.max(12, Math.min((typeof window !== 'undefined' ? window.innerWidth : 1200) - 208, moreFormatPos.left)),
              zIndex: 45,
            }}
            onMouseDown={(e) => e.preventDefault()}
            className="w-[196px] p-1.5 rounded-[11px] ap-glass-float select-none space-y-0.5"
          >
            <div className="flex items-center gap-0.5 px-1 pb-1" style={{ borderBottom: '1px solid var(--hairline-soft)' }}>
              <button
                type="button"
                title={withShortcutTitle(zh ? '下划线' : 'Underline', 'underline')}
                onClick={() => {
                  runFormattingCommand((c) => c.toggleUnderline());
                  setMoreFormatPos(null);
                }}
                className={btnCls(editor.isActive('underline'))}
              >
                <UnderlineIcon className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title={withShortcutTitle(t.richStrike, 'strike')}
                onClick={() => {
                  runFormattingCommand((c) => c.toggleStrike());
                  setMoreFormatPos(null);
                }}
                className={btnCls(editor.isActive('strike'))}
              >
                <Strikethrough className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title={t.richHighlight}
                onClick={() => {
                  runFormattingCommand((c) => c.toggleHighlight());
                  setMoreFormatPos(null);
                }}
                className={btnCls(editor.isActive('highlight'))}
              >
                <Highlighter className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title={withShortcutTitle(t.richOrdered, 'orderedList')}
                onClick={() => {
                  runFormattingCommand((c) => c.toggleOrderedList());
                  setMoreFormatPos(null);
                }}
                className={btnCls(editor.isActive('orderedList'))}
              >
                <ListOrdered className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title={withShortcutTitle(t.richQuote, 'blockquote')}
                onClick={() => {
                  runFormattingCommand((c) => c.toggleBlockquote());
                  setMoreFormatPos(null);
                }}
                className={btnCls(editor.isActive('blockquote'))}
              >
                <Quote className="w-3.5 h-3.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                if (virtualAllSelectedRef.current) exitVirtualAllSelect();
                editor
                  .chain()
                  .focus()
                  .insertContent({
                    type: 'callout',
                    attrs: { calloutType: 'note', title: '' },
                    content: [{ type: 'paragraph' }],
                  })
                  .run();
                setMoreFormatPos(null);
              }}
              className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] flex items-center gap-2 hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--text-1)' }}
            >
              <Info className="w-3.5 h-3.5 opacity-70" />
              <span>{zh ? '高亮提示块' : 'Callout Block'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                runFormattingCommand((c) => c.toggleCodeBlock());
                setMoreFormatPos(null);
              }}
              className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] flex items-center gap-2 hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--text-1)' }}
            >
              <Code2 className="w-3.5 h-3.5 opacity-70" />
              <span>{t.kbInsertCodeBlock}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (virtualAllSelectedRef.current) exitVirtualAllSelect();
                editor
                  .chain()
                  .focus()
                  .insertContent({ type: 'mathBlock', attrs: { latex: 'E = mc^2', autoEdit: true } })
                  .run();
                setMoreFormatPos(null);
              }}
              className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] flex items-center gap-2 hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--text-1)' }}
            >
              <Sigma className="w-3.5 h-3.5 opacity-70" />
              <span>{zh ? '数学公式块' : 'Math Block'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (virtualAllSelectedRef.current) exitVirtualAllSelect();
                editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
                setMoreFormatPos(null);
              }}
              className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] flex items-center gap-2 hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--text-1)' }}
            >
              <Table2 className="w-3.5 h-3.5 opacity-70" />
              <span>{t.kbInsertTable}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (virtualAllSelectedRef.current) exitVirtualAllSelect();
                editor.chain().focus().setHorizontalRule().run();
                setMoreFormatPos(null);
              }}
              className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] flex items-center gap-2 hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--text-1)' }}
            >
              <Minus className="w-3.5 h-3.5 opacity-70" />
              <span>{t.kbInsertHr}</span>
            </button>
          </div>,
          document.body,
        )}

      {/* 隐藏浏览器选图兜底输入 */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void ingestImageFile(f);
          e.target.value = '';
        }}
      />

      {/* 主编辑画布 */}
      <div
        ref={canvasScrollRef}
        onScroll={handleCanvasScroll}
        onMouseMove={handleCanvasMouseMove}
        onMouseOver={handleCanvasLinkMouseOver}
        onMouseOut={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('.ProseMirror a')) {
            scheduleCloseLinkPreview();
          }
        }}
        onMouseLeave={() => {
          if (!blockMenuOpenRef.current) {
            setHoveredBlock(null);
          }
          scheduleCloseLinkPreview();
        }}
        onMouseDownCapture={() => {
          mouseDownRef.current = true;
          closeSlashMenu();
          closeEmojiMenu();
          closeWikilinkMenu();
          setContextMenuPos(null);
          if (virtualAllSelectedRef.current) {
            exitVirtualAllSelect();
          }
        }}
        onContextMenu={(e) => {
          const target = e.target as HTMLElement | null;
          if (
            target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.closest('[role="dialog"]'))
          ) {
            return;
          }
          e.preventDefault();
          setContextMenuPos({ x: e.clientX, y: e.clientY });
        }}
        onKeyDownCapture={(e) => {
          const target = e.target as HTMLElement | null;
          if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed || !ed.view) return;
          const mod = e.metaKey || e.ctrlKey;
          const lower = e.key.toLowerCase();

          // Cmd/Ctrl+Shift+V：双态统一无格式纯文本粘贴
          if (
            isModPressed(e.nativeEvent) &&
            e.shiftKey &&
            !e.altKey &&
            normalizePhysicalCode(e.nativeEvent) === 'KeyV'
          ) {
            e.preventDefault();
            e.stopPropagation();
            void pastePlainTextIntoEditor(ed);
            return;
          }

          // 统一物理键码快捷键分发（严格对齐 Typora 原生键位，覆盖常规选区与虚拟全选态）
          const shortcutAction = resolveDocEditorShortcut(e.nativeEvent);
          if (shortcutAction) {
            const handled = executeVisualShortcutAction(ed, shortcutAction);
            if (handled) {
              e.preventDefault();
              e.stopPropagation();
              scheduleToolbarRefresh();
              return;
            }
          } else if (isBlockedNonTyporaEditorShortcut(e.nativeEvent)) {
            // 显式阻断 TipTap StarterKit 残留的非 Typora 内置快捷键（如 Cmd+E、Cmd+Shift+X）
            e.preventDefault();
            e.stopPropagation();
            return;
          }

          if (mod && !e.shiftKey && !e.altKey && lower === 'a') {
            if (ed.state.doc.content.size > 2) {
              e.preventDefault();
              e.stopPropagation();
              if (trySelectCurrentCodeBlockFirst(ed)) {
                return;
              }
              enterVirtualAllSelect(ed);
              return;
            }
          }

          if (virtualAllSelectedRef.current) {
            if (e.key === 'Backspace' || e.key === 'Delete') {
              e.preventDefault();
              e.stopPropagation();
              clearDocFast(ed);
              return;
            }
            if (mod && !e.shiftKey && !e.altKey && lower === 'c') {
              e.preventDefault();
              e.stopPropagation();
              copyAllToClipboard(ed, true);
              return;
            }
            if (mod && !e.shiftKey && !e.altKey && lower === 'x') {
              e.preventDefault();
              e.stopPropagation();
              copyAllToClipboard(ed, false);
              clearDocFast(ed);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              exitVirtualAllSelect();
              return;
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowUp' || e.key === 'Home') {
              e.preventDefault();
              e.stopPropagation();
              exitVirtualAllSelect();
              ed.view.dispatch(
                ed.state.tr
                  .setSelection(TextSelection.atStart(ed.state.doc))
                  .setMeta('addToHistory', false)
                  .scrollIntoView(),
              );
              return;
            }
            if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'End') {
              e.preventDefault();
              e.stopPropagation();
              exitVirtualAllSelect();
              ed.view.dispatch(
                ed.state.tr
                  .setSelection(TextSelection.atEnd(ed.state.doc))
                  .setMeta('addToHistory', false)
                  .scrollIntoView(),
              );
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              clearDocFast(ed);
              return;
            }
            if (
              e.key === 'Meta' ||
              e.key === 'Control' ||
              e.key === 'Shift' ||
              e.key === 'Alt' ||
              e.key === 'CapsLock' ||
              (mod && (lower === 'v' || lower === 's'))
            ) {
              return;
            }
            if (mod || e.altKey) {
              exitVirtualAllSelect();
              return;
            }
            if (e.key.length === 1 || e.key === 'Process' || e.keyCode === 229) {
              clearDocFast(ed);
              return;
            }
          }
        }}
        onClick={(e) => {
          if (!editor || editor.isDestroyed) return;
          const target = e.target as HTMLElement | null;
          if (!target) return;
          if (target.closest('.ProseMirror, button, input, select, textarea, a')) return;
          const domSel = window.getSelection();
          if (domSel && !domSel.isCollapsed) return;
          // 仅在点击位置确实位于正文最后一个块下方空白区域时才追插空段，避免误点左右留白标脏文档
          const pmDom = editor.view.dom;
          const lastBlockEl = pmDom.lastElementChild as HTMLElement | null;
          const bottomBoundary = (lastBlockEl ?? pmDom).getBoundingClientRect().bottom;
          if (e.clientY < bottomBoundary - 4) return;
          // 文末若为代码块、表格、提示块、折叠块等非普通段落容器，点击空白画布自动追加空段并聚焦
          const lastChild = editor.state.doc.lastChild;
          if (lastChild && lastChild.type.name !== 'paragraph') {
            const paraType = editor.state.schema.nodes.paragraph;
            if (paraType) {
              const endPos = editor.state.doc.content.size;
              let tr = editor.state.tr.insert(endPos, paraType.create());
              tr = tr.setSelection(TextSelection.near(tr.doc.resolve(endPos + 1), 1)).scrollIntoView();
              editor.view.dispatch(tr);
              editor.view.focus();
              return;
            }
          }
          editor.commands.focus('end');
        }}
        className={`relative flex-1 min-h-0 overflow-y-auto ${compactPadding ? 'pl-10 pr-4 py-4' : 'pl-11 pr-10 py-6'}${focusParagraphMode ? ' ap-focus-paragraph-mode' : ''}`}
        style={{
          outline: nativeImgDropHover ? '2px dashed var(--accent)' : 'none',
          outlineOffset: '-4px',
        }}
      >
        {/* 划词就近悬浮格式气泡栏 */}
        {editor && bubblePos && !virtualAllSelected && (
          <DocSelectionBubble
            editor={editor}
            pos={bubblePos}
            lang={lang}
            onOpenLinkEditor={() => openLinkPopover(editor)}
          />
        )}

        {/* 段落左侧微尺寸块操作手柄 */}
        {editor && hoveredBlock && !virtualAllSelected && (
          <DocBlockHandle
            editor={editor}
            block={hoveredBlock}
            lang={lang}
            onClose={() => {
              blockMenuOpenRef.current = false;
              setHoveredBlock(null);
            }}
            onMenuOpenChange={(open) => {
              blockMenuOpenRef.current = open;
            }}
          />
        )}

        {/* 表格悬浮控制条（含增删行列、行列调序、对齐高亮态） */}
        {editor && inTable && !virtualAllSelected && tableOverlay && (
          <>
            <div
              style={{
                position: 'absolute',
                top: tableOverlay.top,
                left: tableOverlay.left,
                zIndex: 28,
              }}
              className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-[10px] ap-glass-float select-none flex-nowrap overflow-x-auto no-scrollbar max-w-[calc(100%-24px)] [&>*]:shrink-0"
            >
              <button
                type="button"
                title={t.kbAddRowBefore}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().addRowBefore().run()}
                className="px-1.5 h-6 rounded-[5px] text-[11px] font-medium hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--text-2)' }}
              >
                ↑ {t.kbAddRowBefore}
              </button>
              <button
                type="button"
                title={t.kbAddRow}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().addRowAfter().run()}
                className="px-1.5 h-6 rounded-[5px] text-[11px] font-medium hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--text-2)' }}
              >
                ↓ {t.kbAddRow}
              </button>
              <button
                type="button"
                title={zh ? '当前行上移' : 'Move row up'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  moveCurrentTableRow(editor, -1);
                  scheduleToolbarRefresh();
                }}
                className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--text-2)' }}
              >
                <ArrowUp className="w-3 h-3" />
              </button>
              <button
                type="button"
                title={zh ? '当前行下移' : 'Move row down'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  moveCurrentTableRow(editor, 1);
                  scheduleToolbarRefresh();
                }}
                className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--text-2)' }}
              >
                <ArrowDown className="w-3 h-3" />
              </button>
              <button
                type="button"
                title={t.kbDelRow}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().deleteRow().run()}
                className="px-1.5 h-6 rounded-[5px] text-[11px] font-medium hover:bg-[var(--status-red-soft)]"
                style={{ color: 'var(--status-red)' }}
              >
                {t.kbDelRow}
              </button>
              <span className="w-px h-3.5 mx-0.5" style={{ background: 'var(--hairline)' }} />
              <button
                type="button"
                title={t.kbAddColBefore}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().addColumnBefore().run()}
                className="px-1.5 h-6 rounded-[5px] text-[11px] font-medium hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--text-2)' }}
              >
                ← {t.kbAddColBefore}
              </button>
              <button
                type="button"
                title={t.kbAddCol}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().addColumnAfter().run()}
                className="px-1.5 h-6 rounded-[5px] text-[11px] font-medium hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--text-2)' }}
              >
                → {t.kbAddCol}
              </button>
              <button
                type="button"
                title={zh ? '当前列左移' : 'Move column left'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  moveCurrentTableColumn(editor, -1);
                  scheduleToolbarRefresh();
                }}
                className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--text-2)' }}
              >
                <ArrowLeft className="w-3 h-3" />
              </button>
              <button
                type="button"
                title={zh ? '当前列右移' : 'Move column right'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  moveCurrentTableColumn(editor, 1);
                  scheduleToolbarRefresh();
                }}
                className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)]"
                style={{ color: 'var(--text-2)' }}
              >
                <ArrowRight className="w-3 h-3" />
              </button>
              <button
                type="button"
                title={t.kbDelCol}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().deleteColumn().run()}
                className="px-1.5 h-6 rounded-[5px] text-[11px] font-medium hover:bg-[var(--status-red-soft)]"
                style={{ color: 'var(--status-red)' }}
              >
                {t.kbDelCol}
              </button>
              <span className="w-px h-3.5 mx-0.5" style={{ background: 'var(--hairline)' }} />
              <button
                type="button"
                title={zh ? '列左对齐' : 'Align column left'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setCurrentTableColumnAlign(editor, 'left');
                  scheduleToolbarRefresh();
                }}
                className={btnCls(tableOverlay.colAlign === 'left')}
              >
                <AlignLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title={zh ? '列居中对齐' : 'Align column center'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setCurrentTableColumnAlign(editor, 'center');
                  scheduleToolbarRefresh();
                }}
                className={btnCls(tableOverlay.colAlign === 'center')}
              >
                <AlignCenter className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title={zh ? '列右对齐' : 'Align column right'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setCurrentTableColumnAlign(editor, 'right');
                  scheduleToolbarRefresh();
                }}
                className={btnCls(tableOverlay.colAlign === 'right')}
              >
                <AlignRight className="w-3.5 h-3.5" />
              </button>
              <span className="w-px h-3.5 mx-0.5" style={{ background: 'var(--hairline)' }} />
              <button
                type="button"
                title={zh ? '按当前列升序排序' : 'Sort column ascending'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  sortCurrentTableByColumn(editor, 'asc');
                  scheduleToolbarRefresh();
                }}
                className={btnCls(false)}
              >
                <ArrowDownAZ className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                title={zh ? '按当前列降序排序' : 'Sort column descending'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  sortCurrentTableByColumn(editor, 'desc');
                  scheduleToolbarRefresh();
                }}
                className={btnCls(false)}
              >
                <ArrowUpZA className="w-3.5 h-3.5" />
              </button>
              <span className="w-px h-3.5 mx-0.5" style={{ background: 'var(--hairline)' }} />
              <button
                type="button"
                title={t.kbDelTable}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.chain().focus().deleteTable().run()}
                className="h-6 px-1.5 rounded-[5px] inline-flex items-center hover:bg-[var(--status-red-soft)]"
                style={{ color: 'var(--status-red)' }}
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>

            {/* 行尾边缘快速加行 `+` 微胶囊 */}
            {tableOverlay.rowPlus && (
              <button
                type="button"
                title={zh ? '在当前行下方快速插入一行' : 'Insert row below'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  editor.chain().focus().addRowAfter().run();
                  scheduleToolbarRefresh();
                }}
                style={{
                  position: 'absolute',
                  top: tableOverlay.rowPlus.top,
                  left: tableOverlay.rowPlus.left,
                  zIndex: 27,
                }}
                className="ap-table-micro-plus"
              >
                <Plus className="w-3 h-3" />
              </button>
            )}

            {/* 列头边缘快速加列 `+` 微胶囊 */}
            {tableOverlay.colPlus && (
              <button
                type="button"
                title={zh ? '在当前列右侧快速插入一列' : 'Insert column after'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  editor.chain().focus().addColumnAfter().run();
                  scheduleToolbarRefresh();
                }}
                style={{
                  position: 'absolute',
                  top: tableOverlay.colPlus.top,
                  left: tableOverlay.colPlus.left,
                  zIndex: 27,
                }}
                className="ap-table-micro-plus"
              >
                <Plus className="w-3 h-3" />
              </button>
            )}
          </>
        )}

        <div className={maxWidthClass} style={{ paddingBottom: typewriterMode ? '42vh' : '64px' }}>
          <EditorContent
            editor={editor}
            className={`ap-prose ap-prose-doc min-h-[420px]${virtualAllSelected ? ' ap-doc-all-selected' : ''}`}
          />
        </div>
      </div>

      {/* `/` 紧凑分类聚合型斜杠快捷指令面板 */}
      {slashState && (
        <DocSlashMenu
          query={slashState.query}
          category={slashCategory}
          position={slashState.pos}
          activeIndex={slashIndex}
          activeVariantIndex={slashVariantIndex}
          keyboardNavLocked={slashKeyboardNavLocked}
          onUnlockKeyboardNav={() => setSlashKeyboardNavLocked(false)}
          lang={lang}
          allItems={allSlashItems}
          items={filteredSlashItems}
          onChangeCategory={(cat) => {
            setSlashCategory(cat);
            setSlashIndex(0);
            setSlashVariantIndex(0);
          }}
          onSelect={executeSlashItem}
          onHoverIndex={(nextIdx) => {
            setSlashIndex(nextIdx);
            setSlashVariantIndex(0);
          }}
        />
      )}

      {/* `:emoji` 表情短码候选交互弹窗（经 Portal 渲染，支持中文名/拼音检索与鼠键源锁） */}
      {emojiState &&
        filteredEmojiItems.length > 0 &&
        createPortal(
          (() => {
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
            const popW = 240;
            const estH = Math.min(260, filteredEmojiItems.length * 30 + 16);
            const clampedLeft = Math.max(12, Math.min(vw - popW - 12, emojiState.pos.left));
            let clampedTop = emojiState.pos.top + 6;
            if (clampedTop + estH > vh - 12) {
              clampedTop = Math.max(12, emojiState.pos.top - estH - 26);
            }
            return (
              <div
                style={{
                  position: 'fixed',
                  top: clampedTop,
                  left: clampedLeft,
                  width: popW,
                  zIndex: 45,
                }}
                onMouseDown={(e) => e.preventDefault()}
                onPointerMove={(e) => {
                  const prev = emojiPointerPosRef.current;
                  if (!prev) {
                    emojiPointerPosRef.current = { x: e.clientX, y: e.clientY };
                    return;
                  }
                  if (Math.abs(e.clientX - prev.x) + Math.abs(e.clientY - prev.y) >= 3) {
                    emojiPointerPosRef.current = { x: e.clientX, y: e.clientY };
                    if (emojiKeyboardNavLocked) setEmojiKeyboardNavLocked(false);
                  }
                }}
                className="p-1.5 rounded-[11px] ap-glass-float select-none"
              >
                {filteredEmojiItems.map(([code, glyph], idx) => {
                  const active = idx === emojiIndex;
                  const zhHint = EMOJI_SEARCH_ALIASES[code]?.[0];
                  return (
                    <button
                      key={code}
                      type="button"
                      onMouseEnter={() => {
                        if (!emojiKeyboardNavLocked) setEmojiIndex(idx);
                      }}
                      onClick={() => executeEmojiItem(glyph)}
                      className="w-full h-7 px-2 rounded-[7px] flex items-center gap-2 text-left text-[12.5px] ap-ease"
                      style={{
                        background: active ? 'var(--accent-soft)' : 'transparent',
                        color: active ? 'var(--accent)' : 'var(--text-1)',
                      }}
                    >
                      <span className="text-[15px] leading-none w-5 text-center shrink-0">{glyph}</span>
                      <span className="font-mono text-[11.5px] truncate flex-1">:{code}:</span>
                      {zh && zhHint && (
                        <span className="text-[10.5px] shrink-0 opacity-65">{zhHint}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })(),
          document.body,
        )}

      {/* 已有链接就地轻胶囊条（光标落入或轻悬停时显示：打开 / 复制 / 编辑 / 取消链接） */}
      {editor &&
        linkPreview &&
        !linkPopover &&
        !slashState &&
        !emojiState &&
        createPortal(
          (() => {
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
            const estW = 324;
            const estH = 34;
            const clampedLeft = Math.max(12, Math.min(vw - estW - 12, linkPreview.left));
            let clampedTop = linkPreview.top;
            if (clampedTop + estH > vh - 12) {
              clampedTop = Math.max(12, linkPreview.top - estH - 28);
            }
            return (
              <div
                style={{
                  position: 'fixed',
                  top: clampedTop,
                  left: clampedLeft,
                  zIndex: 44,
                }}
                onMouseEnter={() => {
                  if (linkHoverCloseTimerRef.current) {
                    clearTimeout(linkHoverCloseTimerRef.current);
                    linkHoverCloseTimerRef.current = null;
                  }
                }}
                onMouseLeave={scheduleCloseLinkPreview}
                onMouseDown={(e) => e.preventDefault()}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-[9px] ap-glass-float select-none max-w-[340px]"
              >
                <span
                  className="font-mono text-[11px] truncate max-w-[180px]"
                  style={{ color: 'var(--text-2)' }}
                  title={linkPreview.href}
                >
                  {linkPreview.href}
                </span>
                <span className="w-px h-3.5 mx-0.5 shrink-0" style={{ background: 'var(--hairline)' }} />
                <button
                  type="button"
                  onClick={() => openTargetLink(linkPreview.href)}
                  title={zh ? '打开链接' : 'Open link'}
                  className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--accent)' }}
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(linkPreview.href).then(() => {
                      pushToast(zh ? '链接地址已复制' : 'Link URL copied', 'ok');
                    });
                  }}
                  title={zh ? '复制地址' : 'Copy URL'}
                  className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--text-2)' }}
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    openLinkPopover(editor, {
                      from: linkPreview.from,
                      to: linkPreview.to,
                      href: linkPreview.href,
                      text: linkPreview.text,
                    })
                  }
                  title={zh ? '编辑链接' : 'Edit link'}
                  className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                  style={{ color: 'var(--text-2)' }}
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const docSize = editor.state.doc.content.size;
                    const sFrom = Math.max(0, Math.min(docSize, linkPreview.from));
                    const sTo = Math.max(sFrom, Math.min(docSize, linkPreview.to));
                    editor
                      .chain()
                      .focus()
                      .setTextSelection({ from: sFrom, to: sTo })
                      .extendMarkRange('link')
                      .unsetLink()
                      .run();
                    setLinkPreview(null);
                  }}
                  title={zh ? '取消链接' : 'Remove link'}
                  className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--status-red-soft)]"
                  style={{ color: 'var(--status-red)' }}
                >
                  <Unlink className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })(),
          document.body,
        )}

      {/* 锚定选区/链接下方的 Portal 就地链接编辑浮卡 */}
      {editor &&
        linkPopover &&
        createPortal(
          (() => {
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
            const cardW = 336;
            const showLinkSuggestions = linkPopoverCandidates.length > 0;
            const suggestEstH = showLinkSuggestions
              ? Math.min(204, 28 + linkPopoverCandidates.length * 40)
              : 0;
            const estH = (linkPopover.showTextField ? 116 : 74) + suggestEstH;
            const clampedLeft = Math.max(12, Math.min(vw - cardW - 12, linkPopover.left));
            let clampedTop = linkPopover.top;
            if (clampedTop + estH > vh - 12) {
              clampedTop = Math.max(12, linkPopover.top - estH - 30);
            }
            return (
              <div
                ref={linkPopoverElRef}
                style={{
                  position: 'fixed',
                  top: clampedTop,
                  left: clampedLeft,
                  width: cardW,
                  zIndex: 48,
                }}
                onMouseDown={(e) => e.stopPropagation()}
                className="p-2.5 rounded-[12px] ap-glass-float space-y-2 select-none"
              >
                {linkPopover.showTextField && (
                  <input
                    ref={linkTextInputRef}
                    type="text"
                    value={linkPopover.text}
                    onChange={(e) =>
                      setLinkPopover((prev) => (prev ? { ...prev, text: e.target.value } : null))
                    }
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (!linkPopover.href.trim()) {
                          linkHrefInputRef.current?.focus();
                        } else {
                          applyLinkPopover();
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setLinkSuggestIdx(-1);
                        setLinkPopover(null);
                        editor.commands.focus();
                      }
                    }}
                    placeholder={zh ? '显示文字（留空则直接展示地址）' : 'Display text (optional)'}
                    className="ap-input w-full py-1 px-2 text-[12px]"
                  />
                )}
                <div className="flex items-center gap-1.5">
                  <input
                    ref={linkHrefInputRef}
                    type="text"
                    value={linkPopover.href}
                    onChange={(e) => {
                      setLinkSuggestIdx(-1);
                      setLinkPopover((prev) => (prev ? { ...prev, href: e.target.value } : null));
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if (e.key === 'ArrowDown' && linkPopoverCandidates.length > 0) {
                        e.preventDefault();
                        setLinkSuggestIdx((prev) =>
                          prev < 0 ? 0 : (prev + 1) % linkPopoverCandidates.length,
                        );
                        return;
                      }
                      if (e.key === 'ArrowUp' && linkPopoverCandidates.length > 0) {
                        e.preventDefault();
                        setLinkSuggestIdx((prev) =>
                          prev <= 0 ? linkPopoverCandidates.length - 1 : prev - 1,
                        );
                        return;
                      }
                      if (e.key === 'Tab' && linkPopoverCandidates.length > 0) {
                        e.preventDefault();
                        const pick =
                          linkPopoverCandidates[linkSuggestIdx >= 0 ? linkSuggestIdx : 0];
                        if (pick) applyLinkPopoverCandidate(pick, false);
                        return;
                      }
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (linkSuggestIdx >= 0 && linkPopoverCandidates[linkSuggestIdx]) {
                          applyLinkPopoverCandidate(linkPopoverCandidates[linkSuggestIdx], true);
                        } else {
                          applyLinkPopover();
                        }
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setLinkSuggestIdx(-1);
                        setLinkPopover(null);
                        editor.commands.focus();
                      }
                    }}
                    placeholder={zh ? '输入网址、模糊搜索文档名或 #章节…' : 'URL, fuzzy doc name or #heading…'}
                    className="ap-input flex-1 py-1 px-2 text-[12px] min-w-0"
                  />
                  <button
                    type="button"
                    onClick={() => applyLinkPopover()}
                    title={zh ? '确定 (Enter)' : 'Apply (Enter)'}
                    className="ap-btn ap-btn-primary ap-btn-sm py-1 px-2 shrink-0"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                  {linkPopover.isExistingLink && (
                    <>
                      <button
                        type="button"
                        onClick={() => openTargetLink(linkPopover.href)}
                        title={t.attOpen}
                        className="ap-btn ap-btn-sm py-1 px-1.5 shrink-0"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const docSize = editor.state.doc.content.size;
                          const sFrom = Math.max(0, Math.min(docSize, linkPopover.from));
                          const sTo = Math.max(sFrom, Math.min(docSize, linkPopover.to));
                          editor
                            .chain()
                            .focus()
                            .setTextSelection({ from: sFrom, to: sTo })
                            .extendMarkRange('link')
                            .unsetLink()
                            .run();
                          setLinkSuggestIdx(-1);
                          setLinkPopover(null);
                        }}
                        title={zh ? '取消链接' : 'Remove link'}
                        className="ap-btn ap-btn-sm py-1 px-1.5 shrink-0"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
                {showLinkSuggestions && (
                  <div
                    className="pt-1.5 space-y-1"
                    style={{ borderTop: '1px solid var(--hairline-soft)' }}
                  >
                    <div
                      className="px-1 text-[10px] font-medium flex items-center justify-between"
                      style={{ color: 'var(--text-4)' }}
                    >
                      <span>{zh ? '站内文档 / #章节联想' : 'Workspace docs / #headings'}</span>
                      <span className="font-mono opacity-80">
                        {zh ? '↑↓ 选择 · Tab 填入' : '↑↓ pick · Tab fill'}
                      </span>
                    </div>
                    <div className="max-h-[168px] overflow-y-auto space-y-0.5">
                      {linkPopoverCandidates.map((item, idx) => {
                        const active = idx === linkSuggestIdx;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onMouseEnter={() => setLinkSuggestIdx(idx)}
                            onClick={() => applyLinkPopoverCandidate(item, true)}
                            className="w-full px-2 py-1 rounded-[7px] text-left flex items-center gap-2 ap-ease"
                            style={{
                              background: active ? 'var(--accent-soft)' : 'transparent',
                              color: active ? 'var(--accent)' : 'var(--text-1)',
                            }}
                          >
                            {item.kind === 'heading' ? (
                              <Hash className="w-3.5 h-3.5 shrink-0 opacity-70" />
                            ) : (
                              <FileText className="w-3.5 h-3.5 shrink-0 opacity-70" />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="text-[11.5px] font-medium truncate">{item.title}</div>
                              <div className="text-[10px] truncate opacity-65">{item.subtitle}</div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })(),
          document.body,
        )}

      {/* 可视化 6×6 悬停表格尺寸选择器 */}
      {editor && (
        <DocTableGridPicker
          anchor={tableGridAnchor}
          lang={lang}
          onSelect={(rows, cols) => {
            if (virtualAllSelectedRef.current) exitVirtualAllSelect();
            editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
          }}
          onClose={() => setTableGridAnchor(null)}
        />
      )}

      {/* `[[` 站内文档与 `#章节` 模糊联想浮层 */}
      {wikilinkState && (
        <DocWikilinkMenu
          pos={wikilinkState.pos}
          items={wikilinkCandidates}
          selectedIndex={wikilinkIndex}
          keyboardNavLocked={wikilinkKeyboardNavLocked}
          lang={lang}
          onSelect={executeWikilinkCandidate}
          onHoverIndex={setWikilinkIndex}
          onUnlockKeyboardNav={() => setWikilinkKeyboardNavLocked(false)}
        />
      )}

      {/* 所见即所得语境右键菜单 */}
      {editor && (
        <DocContextMenu
          pos={contextMenuPos}
          lang={lang}
          onClose={() => setContextMenuPos(null)}
          actions={{
            hasSelection: virtualAllSelected || !editor.state.selection.empty,
            inTable,
            onCut: () => {
              if (virtualAllSelectedRef.current) {
                copyAllToClipboard(editor, false);
                clearDocFast(editor);
                return;
              }
              const { selection } = editor.state;
              if (selection.empty) return;
              const slice = selection.content();
              const jsonNodes = slice.content.toJSON() as Array<Record<string, unknown>> | null;
              const md = jsonNodes
                ? tiptapJsonToMarkdown(
                    { type: 'doc', content: jsonNodes },
                    { alignTables: true, trailingNewline: false },
                  )
                : '';
              if (md) void navigator.clipboard?.writeText(md);
              editor.view.dispatch(editor.state.tr.deleteSelection().scrollIntoView());
              editor.view.focus();
            },
            onCopy: () => {
              if (virtualAllSelectedRef.current) {
                copyAllToClipboard(editor, true);
                return;
              }
              const { selection } = editor.state;
              if (selection.empty) return;
              const slice = selection.content();
              const jsonNodes = slice.content.toJSON() as Array<Record<string, unknown>> | null;
              const md = jsonNodes
                ? tiptapJsonToMarkdown(
                    { type: 'doc', content: jsonNodes },
                    { alignTables: true, trailingNewline: false },
                  )
                : '';
              if (md) {
                void navigator.clipboard?.writeText(md).then(() => {
                  pushToast(t.kbCopiedMd, 'ok');
                });
              }
            },
            onCopyMarkdown: () => {
              if (virtualAllSelectedRef.current || editor.state.selection.empty) {
                copyAllToClipboard(editor, true);
                return;
              }
              const slice = editor.state.selection.content();
              const jsonNodes = slice.content.toJSON() as Array<Record<string, unknown>> | null;
              const md = jsonNodes
                ? tiptapJsonToMarkdown(
                    { type: 'doc', content: jsonNodes },
                    { alignTables: true, trailingNewline: false },
                  )
                : '';
              if (md) {
                void navigator.clipboard?.writeText(md).then(() => {
                  pushToast(t.kbCopiedMd, 'ok');
                });
              }
            },
            onCopyPlainText: () => {
              const md =
                virtualAllSelectedRef.current || editor.state.selection.empty
                  ? readCurrentMarkdown(editor)
                  : tiptapJsonToMarkdown(
                      {
                        type: 'doc',
                        content:
                          (editor.state.selection.content().content.toJSON() as Array<
                            Record<string, unknown>
                          > | null) ?? [],
                      },
                      { alignTables: true, trailingNewline: false },
                    );
              const plainText = markdownToPlainText(md);
              void navigator.clipboard?.writeText(plainText).then(() => {
                pushToast(zh ? '已复制为纯文本' : 'Copied as plain text', 'ok');
              });
            },
            onCopyRichText: () => {
              const md =
                virtualAllSelectedRef.current || editor.state.selection.empty
                  ? readCurrentMarkdown(editor)
                  : tiptapJsonToMarkdown(
                      {
                        type: 'doc',
                        content:
                          (editor.state.selection.content().content.toJSON() as Array<
                            Record<string, unknown>
                          > | null) ?? [],
                      },
                      { alignTables: true, trailingNewline: false },
                    );
              const html = markdownToHtml(md, { allowInternalLinks: true });
              const plainText = markdownToPlainText(md);
              if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
                const item = new ClipboardItem({
                  'text/html': new Blob([html], { type: 'text/html' }),
                  'text/plain': new Blob([plainText], { type: 'text/plain' }),
                });
                void navigator.clipboard.write([item]).then(() => {
                  pushToast(zh ? '已复制为富文本' : 'Copied as rich text', 'ok');
                });
              } else {
                void navigator.clipboard?.writeText(plainText);
              }
            },
            onPaste: () => {
              if (!navigator.clipboard?.readText) return;
              void navigator.clipboard
                .readText()
                .then((raw) => {
                  if (!raw) return;
                  const safeUrl = isPlainSingleHttpUrl(raw);
                  if (
                    safeUrl &&
                    !virtualAllSelectedRef.current &&
                    !editor.isActive('codeBlock') &&
                    !editor.state.selection.empty
                  ) {
                    const { from, to } = editor.state.selection;
                    const selectedText = editor.state.doc.textBetween(from, to, ' ').trim();
                    if (selectedText && !isPlainSingleHttpUrl(selectedText)) {
                      editor
                        .chain()
                        .focus()
                        .setLink({ href: safeUrl })
                        .setTextSelection(to)
                        .unsetMark('link')
                        .run();
                      return;
                    }
                  }
                  if (!editor.isActive('codeBlock')) {
                    const tsvTableMd = convertTsvClipboardToMarkdownTable(raw);
                    if (tsvTableMd) {
                      const html = markdownToHtml(tsvTableMd, {
                        resolveImageSrc: (src) => imageDataMapRef.current[src] || src,
                        allowInternalLinks: true,
                      });
                      if (virtualAllSelectedRef.current) {
                        exitVirtualAllSelect();
                        editor
                          .chain()
                          .focus()
                          .insertContentAt({ from: 0, to: editor.state.doc.content.size }, html)
                          .run();
                      } else {
                        editor.chain().focus().insertContent(html).run();
                      }
                      return;
                    }
                  }
                  if (looksLikeMarkdown(raw) && !editor.isActive('codeBlock')) {
                    const html = markdownToHtml(raw, {
                      resolveImageSrc: (src) => imageDataMapRef.current[src] || src,
                      allowInternalLinks: true,
                    });
                    if (virtualAllSelectedRef.current) {
                      exitVirtualAllSelect();
                      editor
                        .chain()
                        .focus()
                        .insertContentAt({ from: 0, to: editor.state.doc.content.size }, html)
                        .run();
                    } else {
                      editor.chain().focus().insertContent(html).run();
                    }
                    return;
                  }
                  void pastePlainTextIntoEditor(editor);
                })
                .catch(() => {});
            },
            onPastePlainText: () => void pastePlainTextIntoEditor(editor),
            onBold: () => runFormattingCommand((c) => c.toggleBold()),
            onItalic: () => runFormattingCommand((c) => c.toggleItalic()),
            onUnderline: () => runFormattingCommand((c) => c.toggleUnderline()),
            onStrike: () => runFormattingCommand((c) => c.toggleStrike()),
            onHighlight: () => runFormattingCommand((c) => c.toggleHighlight()),
            onCode: () => runFormattingCommand((c) => c.toggleCode()),
            onLink: () => openLinkPopover(editor),
            onClearFormat: () => clearCurrentFormatting(editor),
            onParagraph: () => runFormattingCommand((c) => c.setParagraph()),
            onHeading: (lv) => runFormattingCommand((c) => c.toggleHeading({ level: lv })),
            onTaskList: () => runFormattingCommand((c) => c.toggleTaskList()),
            onBulletList: () => runFormattingCommand((c) => c.toggleBulletList()),
            onOrderedList: () => runFormattingCommand((c) => c.toggleOrderedList()),
            onBlockquote: () => runFormattingCommand((c) => c.toggleBlockquote()),
            onCodeBlock: () => runFormattingCommand((c) => c.toggleCodeBlock()),
            onInsertTable: () => {
              if (virtualAllSelectedRef.current) exitVirtualAllSelect();
              editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
            },
            onInsertCallout: () => {
              if (virtualAllSelectedRef.current) exitVirtualAllSelect();
              editor
                .chain()
                .focus()
                .insertContent({
                  type: 'callout',
                  attrs: { calloutType: 'note', title: '' },
                  content: [{ type: 'paragraph' }],
                })
                .run();
            },
            onInsertMathBlock: () => {
              if (virtualAllSelectedRef.current) exitVirtualAllSelect();
              editor
                .chain()
                .focus()
                .insertContent({ type: 'mathBlock', attrs: { latex: 'E = mc^2', autoEdit: true } })
                .run();
            },
            onInsertHr: () => {
              if (virtualAllSelectedRef.current) exitVirtualAllSelect();
              editor.chain().focus().setHorizontalRule().run();
            },
            onTableAddRowBefore: () => editor.chain().focus().addRowBefore().run(),
            onTableAddRowAfter: () => editor.chain().focus().addRowAfter().run(),
            onTableAddColBefore: () => editor.chain().focus().addColumnBefore().run(),
            onTableAddColAfter: () => editor.chain().focus().addColumnAfter().run(),
            onTableMoveRow: (delta) => {
              moveCurrentTableRow(editor, delta);
              scheduleToolbarRefresh();
            },
            onTableMoveCol: (delta) => {
              moveCurrentTableColumn(editor, delta);
              scheduleToolbarRefresh();
            },
            onTableAlign: (align) => {
              setCurrentTableColumnAlign(editor, align);
              scheduleToolbarRefresh();
            },
            onTableSort: (dir) => {
              sortCurrentTableByColumn(editor, dir);
              scheduleToolbarRefresh();
            },
            onTableCopyMd: () => {
              const md = serializeCurrentTableMarkdown(editor);
              if (md) {
                void navigator.clipboard?.writeText(md).then(() => {
                  pushToast(zh ? '已复制整表 Markdown' : 'Table Markdown copied', 'ok');
                });
              }
            },
            onTableDeleteRow: () => editor.chain().focus().deleteRow().run(),
            onTableDeleteCol: () => editor.chain().focus().deleteColumn().run(),
            onTableDelete: () => editor.chain().focus().deleteTable().run(),
          }}
        />
      )}

      {/* 图片灯箱 */}
      {lightboxSrc && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          style={{ background: 'rgba(0,0,0,0.78)' }}
          onClick={() => setLightboxSrc(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxSrc(null)}
            className="fixed top-4 right-4 w-9 h-9 rounded-full inline-flex items-center justify-center"
            style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}
            aria-label={t.close}
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxSrc}
            alt=""
            className="max-w-[92vw] max-h-[88vh] rounded-[12px] object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
