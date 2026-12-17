import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  EditorToolbarBtn,
  ToolbarTooltipPortal,
  useToolbarTooltip,
} from '@/components/EditorToolbarTooltip';
import {
  Annotation,
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  RangeSetBuilder,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  type DecorationSet,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from '@codemirror/commands';
import {
  HighlightStyle,
  bracketMatching,
  codeFolding,
  foldAll,
  foldGutter,
  foldKeymap,
  indentOnInput,
  syntaxHighlighting,
  unfoldAll,
} from '@codemirror/language';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { markdown as markdownLang } from '@codemirror/lang-markdown';
import { GFM } from '@lezer/markdown';
import { tags } from '@lezer/highlight';
import {
  Bold,
  CheckSquare,
  ChevronDown,
  Code,
  Code2,
  Eraser,
  Heading,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Pilcrow,
  Quote,
  Sigma,
  Strikethrough,
  Table2,
  Underline as UnderlineIcon,
} from 'lucide-react';
import type { DocEntry } from '@/domain/docs';
import { extractPastedLocalImagePath } from '@/domain/docRoots';
import { hasRichHtmlFormatting, htmlToMarkdown } from '@/domain/htmlToMarkdown';
import { looksLikeMarkdown, markdownToHtml, markdownToPlainText } from '@/domain/markdown';
import { isTauriRuntime, registerNativeDropZone, storageApi } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import {
  clearCmFormatting,
  collapseCmMultipleCursors,
  executeCmShortcutAction,
  handleCmSmartListEnter,
  handleCmSmartListIndent,
  insertCmHorizontalRule,
  insertCmLinkTemplate,
  insertCmMathBlock,
  insertCmTable,
  isCmPosInCodeContext,
  selectNextCmOccurrence,
  toggleCmCodeBlock,
  toggleCmHeading,
  toggleCmInlineWrap,
  toggleCmLinePrefix,
  tryCmSmartUrlPaste,
} from './docEditor/codeMirrorCommands';
import { DocContextMenu } from './docEditor/DocContextMenu';
import { convertTsvClipboardToMarkdownTable } from './docEditor/docEditorPlugins';
import {
  formatShortcutLabel,
  getShortcutHint,
  isBlockedNonTyporaEditorShortcut,
  isModPressed,
  normalizePhysicalCode,
  resolveDocEditorShortcut,
} from './docEditor/docShortcuts';
import { DocTableGridPicker } from './docEditor/DocTableGridPicker';
import {
  buildWikilinkDocCandidates,
  DocWikilinkMenu,
  isExternalHrefQuery,
  useWikilinkRemoteHeadings,
  type DocWikilinkCandidate,
} from './docEditor/DocWikilinkMenu';

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif|heic|heif)$/i;

/** 标记由外部状态同步到源码编辑器的只读事务，避免 updateListener 误判为用户编辑并自动写盘 */
const externalSyncAnnotation = Annotation.define<boolean>();

/** 剔除与知识库全局快捷键或 Typora 原生键位冲突的默认键位，保留光标导航、缩进与行编辑 */
const BLOCKED_CM_DEFAULT_KEYS = new Set([
  'mod-/',
  'mod-[',
  'mod-]',
  'shift-mod-k',
  'shift-mod-\\',
  'mod-alt-arrowup',
  'mod-alt-arrowdown',
  'mod-enter',
]);
const SAFE_DEFAULT_KEYMAP = defaultKeymap.filter((binding) => {
  const keys = [binding.key, binding.mac, binding.win]
    .filter((v): v is string => Boolean(v))
    .map((v) => v.toLowerCase());
  return keys.every((k) => !BLOCKED_CM_DEFAULT_KEYS.has(k));
});

export interface CodeMirrorFindQuery {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  activeIndex?: number;
}

export interface DocCodeMirrorHandle {
  focus: () => void;
  scrollToLine: (lineIndex: number) => void;
  getScrollRatio: () => number;
  setScrollRatio: (ratio: number) => void;
  getSelectionText: () => string;
  /** 通过正常可撤销事务写入格式化后的全文，支持 Cmd/Ctrl+Z 一键撤销 */
  applyFormattedContent: (nextValue: string) => void;
  replaceCurrentMatch: (replacement: string) => boolean;
  replaceAllMatches: (replacement: string) => number;
  /** 一键展开源码编辑器内所有折叠区块 */
  unfoldAllSections: () => void;
  /** 一键折叠源码编辑器内所有可折叠区块 */
  foldAllSections: () => void;
  /** 查询指定 1-based 源码行在视口内的垂直中心 Y 坐标（供分屏黄铜航线连接） */
  getLineViewportY: (lineNum: number) => number | null;
}

interface DocCodeMirrorEditorProps {
  docRelPath: string;
  value: string;
  /** 知识库文档条目列表，用于 `[[` 站内文档与 `#章节` 自动补全 */
  docEntries?: DocEntry[];
  /** 最近打开或标签页内的文档相对路径列表，用于 `[[` 双链候选项优先置顶 */
  recentDocPaths?: string[];
  onChange: (nextValue: string) => void;
  onManualSave?: () => void;
  onPastedPlainText?: (plainText: string) => void;
  onImageStored?: (mdSrc: string, dataUrl: string) => void;
  onScrollSync?: (ratio: number, topLine: number) => void;
  onSelectionTextChange?: (selectedText: string) => void;
  /** 光标行列变更回调（1-based，供知识库底部状态栏与分屏黄铜航线实时联动） */
  onCursorChange?: (pos: { line: number; col: number }) => void;
  onFindMatchCountChange?: (count: number) => void;
  findQuery?: CodeMirrorFindQuery | null;
  showLineNumbers?: boolean;
  typewriterMode?: boolean;
  wideWidth?: boolean;
  compactPadding?: boolean;
  /** 是否展开源码快捷格式工具栏（由顶栏 Aa 按钮会话态联动控制，默认展开） */
  showFormatBar?: boolean;
  /** 隐藏保活标记：为 false 时暂停外部 value 派发，恢复可见时补同步并重新测量布局 */
  isVisible?: boolean;
  /** EditorView 挂载就绪回调（供首次懒加载后消费挂起的滚动比例恢复） */
  onReady?: () => void;
}

/** 根据查找配置构造安全正则表达式（整词模式采用 Unicode 边界，同时兼容中文与英文单词） */
function buildSourceFindRegex(cfg: CodeMirrorFindQuery | null | undefined): RegExp | null {
  if (!cfg || !cfg.query) return null;
  try {
    let pattern = cfg.regex ? cfg.query : cfg.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let flags = cfg.caseSensitive ? 'gu' : 'giu';
    if (cfg.wholeWord) {
      // 中文词组用非字母数字边界或纯汉字兼容边界：含 ASCII 字母数字时用 Unicode 词边界，纯中文时避免 \b 恒不匹配
      const hasAsciiWord = /[A-Za-z0-9_]/.test(cfg.query);
      if (hasAsciiWord) {
        pattern = `(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`;
      } else {
        pattern = `(?<![A-Za-z0-9_])(?:${pattern})(?![A-Za-z0-9_])`;
      }
    }
    const re = new RegExp(pattern, flags);
    if (re.test('')) return null;
    re.lastIndex = 0;
    return re;
  } catch {
    return null;
  }
}

/** 展开正则替换模板中的 `$$` / `$&` / `$1..$99` / `` $` `` / `$'`，完整保留前瞻/后瞻上下文匹配能力 */
function expandStickyRegexReplacement(
  fullText: string,
  from: number,
  matchedSlice: string,
  replacement: string,
  cfg: CodeMirrorFindQuery | null | undefined,
): string {
  if (!cfg || !cfg.regex) return replacement;
  const re = buildSourceFindRegex(cfg);
  if (!re) return replacement;
  const stickyFlags = `${re.flags.replace(/[gy]/g, '')}y`;
  try {
    const stickyRe = new RegExp(re.source, stickyFlags);
    stickyRe.lastIndex = from;
    const match = stickyRe.exec(fullText);
    if (!match) return replacement;
    return replacement.replace(/\$(?:\$|&|`|'|\d{1,2})/g, (token) => {
      if (token === '$$') return '$';
      if (token === '$&') return match[0];
      if (token === '$`') return fullText.slice(0, from);
      if (token === "$'") return fullText.slice(from + matchedSlice.length);
      const groupIdx = Number(token.slice(1));
      if (groupIdx >= 1 && groupIdx < match.length) {
        return match[groupIdx] ?? '';
      }
      return token;
    });
  } catch {
    return replacement;
  }
}

interface MatchRange {
  from: number;
  to: number;
}

/** 扫描文档全部查找命中区间 */
function collectMatches(text: string, re: RegExp | null): MatchRange[] {
  if (!re || !text) return [];
  re.lastIndex = 0;
  const out: MatchRange[] = [];
  let m = re.exec(text);
  while (m && out.length < 5000) {
    out.push({ from: m.index, to: m.index + m[0].length });
    m = re.exec(text);
  }
  return out;
}

const setFindDecorationsEffect = StateEffect.define<{
  matches: MatchRange[];
  activeIdx: number;
}>();

const findMarkDeco = Decoration.mark({ class: 'ap-find-mark' });
const findActiveMarkDeco = Decoration.mark({ class: 'ap-find-mark ap-find-mark-active' });

const findHighlightField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(deco, tr) {
    let next = deco.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(setFindDecorationsEffect)) {
        const builder = new RangeSetBuilder<Decoration>();
        const { matches, activeIdx } = eff.value;
        matches.forEach((m, idx) => {
          builder.add(m.from, m.to, idx === activeIdx ? findActiveMarkDeco : findMarkDeco);
        });
        next = builder.finish();
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** 知识库 Markdown 源码双主题语法配色（跟随浅色海图白 / 深色深海石墨语义变量，淡化标记符突出正文） */
const anchorMarkdownHighlight = HighlightStyle.define([
  { tag: tags.heading1, color: 'var(--src-heading)', fontWeight: '700', fontSize: '1.2em' },
  { tag: tags.heading2, color: 'var(--src-heading)', fontWeight: '700', fontSize: '1.12em' },
  { tag: tags.heading3, color: 'var(--src-heading)', fontWeight: '650', fontSize: '1.05em' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], color: 'var(--src-fg)', fontWeight: '600' },
  { tag: tags.strong, fontWeight: '700', color: 'var(--src-heading)' },
  { tag: tags.emphasis, fontStyle: 'italic', color: 'var(--src-fg)' },
  { tag: tags.strikethrough, textDecoration: 'line-through', color: 'var(--src-muted)' },
  { tag: tags.quote, color: 'var(--src-muted)', fontStyle: 'italic' },
  { tag: tags.monospace, color: 'var(--src-code)' },
  { tag: tags.link, color: 'var(--accent)', textDecoration: 'underline' },
  { tag: tags.url, color: 'var(--src-url)' },
  { tag: [tags.processingInstruction, tags.punctuation, tags.contentSeparator], color: 'var(--src-punct)' },
  { tag: tags.meta, color: 'var(--src-punct)' },
  { tag: tags.keyword, color: 'var(--src-keyword)' },
  { tag: tags.string, color: 'var(--src-string)' },
  { tag: tags.number, color: 'var(--src-number)' },
  { tag: tags.comment, color: 'var(--src-comment)', fontStyle: 'italic' },
  { tag: tags.list, color: 'var(--accent)' },
]);

const SMART_WRAP_CHARS = new Set(['*', '_', '~', '$', '=']);

/** 极简轻量模块化 CodeMirror 6 源码与分屏编辑器（按需异步分包加载） */
const DocCodeMirrorEditor = forwardRef<DocCodeMirrorHandle, DocCodeMirrorEditorProps>(
  function DocCodeMirrorEditor(
    {
      docRelPath,
      value,
      docEntries = [],
      recentDocPaths = [],
      onChange,
      onManualSave,
      onPastedPlainText,
      onImageStored,
      onScrollSync,
      onSelectionTextChange,
      onCursorChange,
      onFindMatchCountChange,
      findQuery,
      showLineNumbers = true,
      typewriterMode = false,
      wideWidth = false,
      compactPadding = false,
      showFormatBar = true,
      isVisible = true,
      onReady,
    },
    ref,
  ) {
    const pushToast = useWorkbenchStore((s) => s.pushToast);
    const lang = useWorkbenchStore((s) => s.config.lang);
    const zh = lang !== 'en';

    const hostRef = useRef<HTMLDivElement | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const headingMenuRef = useRef<HTMLDivElement | null>(null);
    const [nativeDropHover, setNativeDropHover] = useState(false);
    const [headingMenuAnchor, setHeadingMenuAnchor] = useState<{ top: number; left: number } | null>(
      null,
    );
    const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);
    const [tableGridAnchor, setTableGridAnchor] = useState<{ top: number; left: number } | null>(
      null,
    );
    const [wikilinkState, setWikilinkState] = useState<{
      mode: 'wikilink' | 'mdlink';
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

    /** 收起源码态 `[[` 站内双链联想浮层 */
    const closeWikilinkMenu = () => {
      setWikilinkState(null);
      setWikilinkIndex(0);
      setWikilinkKeyboardNavLocked(false);
    };

    /** 将选中的站内文档或章节以 100% 标准明文相对路径链接写入源码（兼容 `[[` 与内联 `[文字](` 两种触发模式） */
    const applyWikilinkCandidate = (item: DocWikilinkCandidate) => {
      const view = viewRef.current;
      const cur = wikilinkStateRef.current;
      if (!view || !cur) return;
      if (cur.mode === 'mdlink') {
        const hasClosingParen = view.state.sliceDoc(cur.to, cur.to + 1) === ')';
        const insertText = hasClosingParen ? item.href : `${item.href})`;
        const nextAnchor = cur.from + item.href.length + 1;
        view.dispatch({
          changes: { from: cur.from, to: cur.to, insert: insertText },
          selection: { anchor: nextAnchor },
          scrollIntoView: true,
        });
        closeWikilinkMenu();
        view.focus();
        return;
      }
      let replaceTo = cur.to;
      if (view.state.sliceDoc(replaceTo, replaceTo + 2) === ']]') {
        replaceTo += 2;
      }
      view.dispatch({
        changes: { from: cur.from, to: replaceTo, insert: item.markdown },
        selection: { anchor: cur.from + item.markdown.length },
        scrollIntoView: true,
      });
      closeWikilinkMenu();
      view.focus();
    };

    /** 检测源码态光标前是否处于 `[[query` 或内联链接 `[文字](query` 触发态 */
    const detectCmWikilinkTrigger = (view: EditorView) => {
      if (docEntries.length === 0) {
        if (wikilinkStateRef.current) closeWikilinkMenu();
        return;
      }
      const sel = view.state.selection.main;
      if (!sel.empty || view.state.selection.ranges.length > 1) {
        if (wikilinkStateRef.current) closeWikilinkMenu();
        return;
      }
      // 围栏代码块或行内反引号代码内禁止误触站内链接自动补全
      if (isCmPosInCodeContext(view.state.doc, sel.from, { includeInlineCode: true })) {
        if (wikilinkStateRef.current) closeWikilinkMenu();
        return;
      }
      const line = view.state.doc.lineAt(sel.from);
      const before = line.text.slice(0, sel.from - line.from);

      const wikiMatch = before.match(/\[\[([^\]\n]{0,60})$/);
      if (wikiMatch) {
        const query = wikiMatch[1] ?? '';
        const from = sel.from - query.length - 2;
        const coords = view.coordsAtPos(sel.from);
        if (!coords) {
          closeWikilinkMenu();
          return;
        }
        setWikilinkState({
          mode: 'wikilink',
          from,
          to: sel.from,
          query,
          pos: { top: coords.bottom, left: coords.left },
        });
        setWikilinkIndex(0);
        return;
      }

      const mdLinkMatch = before.match(/(^|[^!])\[[^\]\n]+\]\(([^)\n]{0,80})$/);
      if (mdLinkMatch) {
        const query = mdLinkMatch[2] ?? '';
        if (!isExternalHrefQuery(query)) {
          const from = sel.from - query.length;
          const coords = view.coordsAtPos(sel.from);
          if (!coords) {
            closeWikilinkMenu();
            return;
          }
          setWikilinkState({
            mode: 'mdlink',
            from,
            to: sel.from,
            query,
            pos: { top: coords.bottom, left: coords.left },
          });
          setWikilinkIndex(0);
          return;
        }
      }

      if (wikilinkStateRef.current) closeWikilinkMenu();
    };
    const detectCmWikilinkRef = useRef(detectCmWikilinkTrigger);
    detectCmWikilinkRef.current = detectCmWikilinkTrigger;
    const applyWikilinkRef = useRef(applyWikilinkCandidate);
    applyWikilinkRef.current = applyWikilinkCandidate;
    const viewRef = useRef<EditorView | null>(null);
    const docRelPathRef = useRef(docRelPath);
    const onChangeRef = useRef(onChange);
    const onManualSaveRef = useRef(onManualSave);
    const onPastedPlainTextRef = useRef(onPastedPlainText);
    const onImageStoredRef = useRef(onImageStored);
    const onScrollSyncRef = useRef(onScrollSync);
    const onSelectionTextChangeRef = useRef(onSelectionTextChange);
    const onCursorChangeRef = useRef(onCursorChange);
    const onFindMatchCountChangeRef = useRef(onFindMatchCountChange);
    const onReadyRef = useRef(onReady);
    const typewriterRef = useRef(typewriterMode);
    const pasteTimerRef = useRef<number | null>(null);
    const matchesRef = useRef<MatchRange[]>([]);
    const activeMatchIdxRef = useRef(0);
    const lastFindSigRef = useRef('');
    const findQueryRef = useRef(findQuery);
    findQueryRef.current = findQuery;
    const pickSourceImageRef = useRef<() => Promise<void>>(async () => {});
    const lastEmittedRef = useRef(value);
    const lineNumCompartment = useMemo(() => new Compartment(), []);
    const paddingCompartment = useMemo(() => new Compartment(), []);

    docRelPathRef.current = docRelPath;
    onChangeRef.current = onChange;
    onManualSaveRef.current = onManualSave;
    onPastedPlainTextRef.current = onPastedPlainText;
    onImageStoredRef.current = onImageStored;
    onScrollSyncRef.current = onScrollSync;
    onSelectionTextChangeRef.current = onSelectionTextChange;
    onCursorChangeRef.current = onCursorChange;
    onFindMatchCountChangeRef.current = onFindMatchCountChange;
    onReadyRef.current = onReady;
    typewriterRef.current = typewriterMode;

    /** 根据版心宽度、分屏紧凑度与打字机模式构建 CodeMirror 内边距主题（打字机模式补齐 44vh 底部留白） */
    const buildPaddingTheme = (
      isWide: boolean,
      isCompact: boolean,
      isTypewriter: boolean,
    ): Extension => {
      let horiz = 'max(28px, calc((100% - 780px) / 2))';
      if (isCompact) {
        horiz = '18px';
      } else if (isWide) {
        horiz = '28px';
      }
      let bottomPad = isCompact ? '48px' : '120px';
      if (isTypewriter) {
        bottomPad = '44vh';
      }
      return EditorView.theme({
        '.cm-content': {
          paddingTop: isCompact ? '18px' : '24px',
          paddingBottom: bottomPad,
          paddingLeft: horiz,
          paddingRight: horiz,
        },
      });
    };

    /** 将粘贴或拖拽进来的图片文件保存至工作区附件目录并在指定位置插入 Markdown 语法 */
    const insertPastedImage = async (file: File, dropPos?: number) => {
      const view = viewRef.current;
      if (!view) return;
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.readAsDataURL(file);
      });
      if (!dataUrl) return;

      let targetPath = dataUrl;
      let alt = file.name || 'image';
      if (isTauriRuntime()) {
        try {
          const saved = await storageApi.saveDocImageBytes(
            docRelPathRef.current,
            file.name || '',
            file.type || 'image/png',
            bytes,
            dataUrl,
          );
          targetPath = saved.relMdPath;
          alt = saved.alt;
          onImageStoredRef.current?.(targetPath, saved.dataUrl);
          let okMsg = zh ? '图片已保存至工作区附件' : 'Image saved to attachments';
          if (saved.isExternal) {
            okMsg = zh
              ? '图片已保存至文档同名 .assets 文件夹'
              : 'Image saved to document .assets folder';
          }
          pushToast(okMsg, 'ok');
        } catch (err) {
          pushToast(err instanceof Error ? err.message : String(err), 'err');
          return;
        }
      }
      const formattedPath = /\s/.test(targetPath) ? `<${targetPath}>` : targetPath;
      const snippet = `![${alt}](${formattedPath})`;
      const sel = view.state.selection.main;
      const from = typeof dropPos === 'number' ? dropPos : sel.from;
      const to = typeof dropPos === 'number' ? dropPos : sel.to;
      view.dispatch({
        changes: { from, to, insert: snippet },
        selection: { anchor: from + snippet.length },
      });
      view.focus();
    };

    useEffect(() => {
      const host = hostRef.current;
      if (!host) return;

      const baseTheme = EditorView.theme({
        '&': {
          height: '100%',
          backgroundColor: 'transparent',
          color: 'var(--src-fg)',
          fontSize: '13.5px',
        },
        '.cm-scroller': {
          overflow: 'auto',
          fontFamily:
            'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "PingFang SC", monospace',
          lineHeight: '1.76',
        },
        '.cm-gutters': {
          backgroundColor: 'transparent',
          color: 'var(--src-gutter)',
          borderRight: 'none',
          paddingLeft: '8px',
          paddingRight: '4px',
          fontFamily: 'var(--font-din)',
          fontSize: '11.5px',
          fontVariantNumeric: 'tabular-nums',
          userSelect: 'none',
        },
        '.cm-lineNumbers .cm-gutterElement': {
          minWidth: '28px',
          paddingRight: '6px',
        },
        '.cm-activeLineGutter': {
          backgroundColor: 'transparent',
          color: 'var(--accent)',
          fontWeight: '600',
        },
        '.cm-activeLine': {
          backgroundColor: 'color-mix(in srgb, var(--accent) 10%, transparent)',
        },
        '.cm-cursor': {
          borderLeftColor: 'var(--accent)',
          borderLeftWidth: '2px',
        },
        '&.cm-focused': {
          outline: 'none',
        },
        '.cm-selectionBackground, ::selection': {
          backgroundColor: 'color-mix(in srgb, var(--accent) 22%, transparent) !important',
        },
        '.cm-foldPlaceholder': {
          backgroundColor: 'var(--bg-subtle)',
          border: '1px solid var(--hairline)',
          color: 'var(--text-2)',
          borderRadius: '4px',
          padding: '0 4px',
        },
      });

      const state = EditorState.create({
        doc: value,
        extensions: [
          baseTheme,
          EditorState.allowMultipleSelections.of(true),
          EditorView.clickAddsSelectionRange.of((ev) => ev.altKey),
          paddingCompartment.of(buildPaddingTheme(wideWidth, compactPadding, typewriterMode)),
          lineNumCompartment.of(showLineNumbers ? [lineNumbers(), foldGutter()] : [foldGutter()]),
          history(),
          drawSelection(),
          indentOnInput(),
          bracketMatching(),
          // 高优先级智能语法辅助（须排在 closeBrackets 之前）：非空选区键入 */_/~/$ 双向包裹；行首键入第 3 个反引号补全闭合代码围栏
          Prec.high(
            EditorView.inputHandler.of((view, from, to, text) => {
              if (from < to && text.length === 1 && SMART_WRAP_CHARS.has(text)) {
                const selected = view.state.sliceDoc(from, to);
                view.dispatch({
                  changes: { from, to, insert: `${text}${selected}${text}` },
                  selection: { anchor: from + 1, head: to + 1 },
                });
                return true;
              }
              if (from === to && text === '`') {
                const line = view.state.doc.lineAt(from);
                const before = line.text.slice(0, from - line.from);
                const after = line.text.slice(from - line.from);
                if (/^\s*``$/.test(before) && after.trim() === '') {
                  const indentMatch = before.match(/^(\s*)/);
                  const indent = indentMatch ? indentMatch[1] : '';
                  const restLen = line.to - from;
                  view.dispatch({
                    changes: { from, to: from + restLen, insert: `\`\n${indent}\n${indent}\`\`\`` },
                    selection: { anchor: from + 1 },
                  });
                  return true;
                }
              }
              return false;
            }),
          ),
          // 扩展自动闭合集合以支持反引号（`）配对闭合
          EditorState.languageData.of(() => [
            { closeBrackets: { brackets: ['(', '[', '{', "'", '"', '`'] } },
          ]),
          closeBrackets(),
          codeFolding(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          EditorView.lineWrapping,
          markdownLang({ extensions: [GFM] }),
          syntaxHighlighting(anchorMarkdownHighlight),
          findHighlightField,
          Prec.high(
            keymap.of([
              { key: 'Enter', run: handleCmSmartListEnter },
              { key: 'Tab', run: (view) => handleCmSmartListIndent(view, false) },
              { key: 'Shift-Tab', run: (view) => handleCmSmartListIndent(view, true) },
              { key: 'Mod-d', run: selectNextCmOccurrence },
              { key: 'Escape', run: collapseCmMultipleCursors },
            ]),
          ),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                onManualSaveRef.current?.();
                return true;
              },
            },
            indentWithTab,
            ...closeBracketsKeymap,
            ...foldKeymap,
            ...historyKeymap,
            ...SAFE_DEFAULT_KEYMAP,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const isExternalSync = update.transactions.every((tr) =>
                Boolean(tr.annotation(externalSyncAnnotation)),
              );
              if (!isExternalSync) {
                const nextDoc = update.state.doc.toString();
                lastEmittedRef.current = nextDoc;
                onChangeRef.current(nextDoc);
                detectCmWikilinkRef.current(update.view);
              }
            }
            if (update.selectionSet || update.docChanged) {
              const sel = update.state.selection.main;
              const lineObj = update.state.doc.lineAt(sel.head);
              onCursorChangeRef.current?.({
                line: lineObj.number,
                col: sel.head - lineObj.from + 1,
              });
            }
            if (update.selectionSet) {
              const sel = update.state.selection.main;
              const selected = sel.empty ? '' : update.state.sliceDoc(sel.from, sel.to);
              onSelectionTextChangeRef.current?.(selected);
              if (!update.docChanged) {
                detectCmWikilinkRef.current(update.view);
              }
              if (typewriterRef.current && update.view.hasFocus) {
                const coords = update.view.coordsAtPos(sel.head);
                if (coords) {
                  const scroller = update.view.scrollDOM;
                  const rect = scroller.getBoundingClientRect();
                  const targetTop =
                    scroller.scrollTop + (coords.top - rect.top) - rect.height * 0.45;
                  scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' });
                }
              }
            }
          }),
          EditorView.domEventHandlers({
            keydown: (event, view) => {
              // `[[` 或内联 `[文字](` 自动补全浮层可见时优先接管方向键、回车、Tab 与 Esc
              const activeLinkSuggest = wikilinkStateRef.current;
              const linkSuggestList = wikilinkCandidatesRef.current;
              const isLinkSuggestVisible =
                Boolean(activeLinkSuggest) &&
                (activeLinkSuggest?.mode === 'wikilink' || linkSuggestList.length > 0);
              if (isLinkSuggestVisible) {
                if (event.key === 'ArrowDown' && linkSuggestList.length > 0) {
                  event.preventDefault();
                  setWikilinkKeyboardNavLocked(true);
                  setWikilinkIndex((prev) => (prev + 1) % linkSuggestList.length);
                  return true;
                }
                if (event.key === 'ArrowUp' && linkSuggestList.length > 0) {
                  event.preventDefault();
                  setWikilinkKeyboardNavLocked(true);
                  setWikilinkIndex(
                    (prev) => (prev - 1 + linkSuggestList.length) % linkSuggestList.length,
                  );
                  return true;
                }
                if ((event.key === 'Enter' || event.key === 'Tab') && linkSuggestList.length > 0) {
                  event.preventDefault();
                  const chosen = linkSuggestList[wikilinkIndexRef.current] ?? linkSuggestList[0];
                  if (chosen) applyWikilinkRef.current(chosen);
                  return true;
                }
                if (event.key === 'Escape') {
                  event.preventDefault();
                  closeWikilinkMenu();
                  return true;
                }
              }

              // Cmd/Ctrl+Shift+V：源码态无格式纯文本粘贴
              if (
                isModPressed(event) &&
                event.shiftKey &&
                !event.altKey &&
                normalizePhysicalCode(event) === 'KeyV'
              ) {
                event.preventDefault();
                event.stopPropagation();
                if (navigator.clipboard?.readText) {
                  void navigator.clipboard
                    .readText()
                    .then((raw) => {
                      if (!raw) return;
                      const normalized = raw.replace(/\r\n?/g, '\n');
                      const trSpec = view.state.changeByRange((range) => ({
                        changes: { from: range.from, to: range.to, insert: normalized },
                        range: EditorSelection.cursor(range.from + normalized.length),
                      }));
                      view.dispatch(
                        view.state.update(trSpec, { scrollIntoView: true, userEvent: 'input.paste' }),
                      );
                      view.focus();
                    })
                    .catch(() => {});
                }
                return true;
              }
              // 统一基于物理键码处理严格对齐 Typora 原生键位的全部 Markdown 快捷键（免疫中文输入法）
              const action = resolveDocEditorShortcut(event);
              if (!action) {
                if (isBlockedNonTyporaEditorShortcut(event)) {
                  event.preventDefault();
                  event.stopPropagation();
                  return true;
                }
                return false;
              }
              if (action === 'image') {
                event.preventDefault();
                event.stopPropagation();
                void pickSourceImageRef.current();
                return true;
              }
              const isZh = useWorkbenchStore.getState().config.lang !== 'en';
              if (executeCmShortcutAction(view, action, isZh)) {
                event.preventDefault();
                event.stopPropagation();
                return true;
              }
              return false;
            },
            scroll: (_event, view) => {
              const scroller = view.scrollDOM;
              const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
              const ratio = scroller.scrollTop / maxScroll;
              const topBlock = view.lineBlockAtHeight(scroller.scrollTop);
              const topLine = view.state.doc.lineAt(topBlock.from).number - 1;
              onScrollSyncRef.current?.(ratio, topLine);
              return false;
            },
            paste: (event, view) => {
              const dt = event.clipboardData;
              if (!dt) return false;
              const imgItem = Array.from(dt.items || []).find((it) => it.type.startsWith('image/'));
              if (imgItem) {
                const file = imgItem.getAsFile();
                if (file) {
                  event.preventDefault();
                  void insertPastedImage(file);
                  return true;
                }
              }
              const plain = dt.getData('text/plain');
              const htmlClip = dt.getData('text/html');

              // 优先级 2：选字贴链（选中文本粘贴 URL 自动生成 `[文字](url)`）
              if (plain && tryCmSmartUrlPaste(view, plain)) {
                event.preventDefault();
                return true;
              }

              // 优先级 2.5：桌面端非代码上下文粘贴单行本机图片路径时自动归档并插入图片语法
              if (
                isTauriRuntime() &&
                plain &&
                !isCmPosInCodeContext(view.state.doc, view.state.selection.main.from)
              ) {
                const pastedImgPath = extractPastedLocalImagePath(plain);
                if (pastedImgPath) {
                  event.preventDefault();
                  const sel = view.state.selection.main;
                  void (async () => {
                    try {
                      const saved = await storageApi.importDocImagePath(
                        docRelPathRef.current,
                        pastedImgPath,
                      );
                      if (saved.dataUrl) {
                        onImageStoredRef.current?.(saved.relMdPath, saved.dataUrl);
                      }
                      const formattedPath = /\s/.test(saved.relMdPath)
                        ? `<${saved.relMdPath}>`
                        : saved.relMdPath;
                      const snippet = `![${saved.alt}](${formattedPath})`;
                      const latestView = viewRef.current;
                      if (!latestView) return;
                      const latestSel = latestView.state.selection.main;
                      const docLen = latestView.state.doc.length;
                      const insFrom = Math.min(latestSel.from, docLen);
                      const insTo = Math.min(latestSel.to, docLen);
                      const useCurSel = latestSel.from !== sel.from || latestSel.to !== sel.to;
                      const from = useCurSel ? insFrom : Math.min(sel.from, docLen);
                      const to = useCurSel ? insTo : Math.min(sel.to, docLen);
                      latestView.dispatch({
                        changes: { from, to, insert: snippet },
                        selection: { anchor: from + snippet.length },
                        userEvent: 'input.paste',
                      });
                      latestView.focus();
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

              // 优先级 3：电子表格 TSV 粘贴自动转为列对齐 Markdown 表格
              if (plain) {
                const tsvTable = convertTsvClipboardToMarkdownTable(plain);
                if (tsvTable) {
                  event.preventDefault();
                  const sel = view.state.selection.main;
                  view.dispatch({
                    changes: { from: sel.from, to: sel.to, insert: tsvTable },
                    selection: { anchor: sel.from + tsvTable.length },
                    scrollIntoView: true,
                    userEvent: 'input.paste',
                  });
                  return true;
                }
              }

              // 优先级 4：外部网页/富文本 HTML 粘贴自动清洗转为干净 Markdown（本身已是 Markdown 则直贴源码）
              if (
                htmlClip &&
                hasRichHtmlFormatting(htmlClip) &&
                (!plain || !looksLikeMarkdown(plain))
              ) {
                const md = htmlToMarkdown(htmlClip);
                if (md) {
                  event.preventDefault();
                  const sel = view.state.selection.main;
                  view.dispatch({
                    changes: { from: sel.from, to: sel.to, insert: md },
                    selection: { anchor: sel.from + md.length },
                    scrollIntoView: true,
                    userEvent: 'input.paste',
                  });
                  return true;
                }
              }

              if (plain && plain.includes('](')) {
                if (pasteTimerRef.current !== null) {
                  window.clearTimeout(pasteTimerRef.current);
                }
                pasteTimerRef.current = window.setTimeout(() => {
                  pasteTimerRef.current = null;
                  onPastedPlainTextRef.current?.(plain);
                }, 60);
              }
              return false;
            },
            dragover: (event) => {
              const dt = event.dataTransfer;
              if (!dt) return false;
              const hasImg = Array.from(dt.items || []).some((it) => it.type.startsWith('image/'));
              if (hasImg) {
                event.preventDefault();
                return true;
              }
              return false;
            },
            drop: (event, view) => {
              const dt = event.dataTransfer;
              if (!dt || !dt.files || dt.files.length === 0) return false;
              const imgFiles = Array.from(dt.files).filter((f) => f.type.startsWith('image/'));
              if (imgFiles.length === 0) return false;
              event.preventDefault();
              const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? undefined;
              void (async () => {
                for (let idx = 0; idx < imgFiles.length; idx += 1) {
                  await insertPastedImage(imgFiles[idx], idx === 0 ? pos : undefined);
                }
              })();
              return true;
            },
          }),
        ],
      });

      const view = new EditorView({ state, parent: host });
      viewRef.current = view;
      lastEmittedRef.current = value.replace(/\r\n?/g, '\n');
      const initSel = view.state.selection.main;
      const initLine = view.state.doc.lineAt(initSel.head);
      onCursorChangeRef.current?.({
        line: initLine.number,
        col: initSel.head - initLine.from + 1,
      });
      onReadyRef.current?.();

      return () => {
        if (pasteTimerRef.current !== null) {
          window.clearTimeout(pasteTimerRef.current);
          pasteTimerRef.current = null;
        }
        view.destroy();
        viewRef.current = null;
      };
      // 仅按文档切换重建实例，避免破坏撤销栈
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [docRelPath]);

    // 同步外部热重载或可视化切回源码后的全文变更（隐藏保活期间暂缓派发，恢复可见后补同步并强制重测布局）
    useEffect(() => {
      if (!isVisible) return;
      const view = viewRef.current;
      if (!view) return;
      const cur = view.state.doc.toString();
      const normalizedValue = value.replace(/\r\n?/g, '\n');
      if (normalizedValue !== lastEmittedRef.current || cur !== normalizedValue) {
        lastEmittedRef.current = normalizedValue;
        if (cur !== normalizedValue) {
          view.dispatch({
            changes: { from: 0, to: cur.length, insert: normalizedValue },
            annotations: [
              Transaction.addToHistory.of(false),
              externalSyncAnnotation.of(true),
            ],
          });
        }
      }
      const rafId = window.requestAnimationFrame(() => {
        viewRef.current?.requestMeasure();
      });
      return () => {
        window.cancelAnimationFrame(rafId);
      };
    }, [value, isVisible]);

    // 动态切换行号、版心宽度与打字机底部留白配置
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      view.dispatch({
        effects: [
          lineNumCompartment.reconfigure(
            showLineNumbers ? [lineNumbers(), foldGutter()] : [foldGutter()],
          ),
          paddingCompartment.reconfigure(
            buildPaddingTheme(wideWidth, compactPadding, typewriterMode),
          ),
        ],
      });
    }, [
      showLineNumbers,
      wideWidth,
      compactPadding,
      typewriterMode,
      lineNumCompartment,
      paddingCompartment,
    ]);

    // Tauri 桌面端原生文件拖放接入：仅在悬停源码编辑区且含图片文件时接管，绝不吞掉拖向侧栏的 .md 文档
    useEffect(() => {
      if (!isTauriRuntime()) return;
      return registerNativeDropZone({
        getElement: () => hostRef.current,
        priority: 4,
        allowFallback: false,
        acceptPaths: (paths) => paths.some((p) => IMAGE_FILE_EXT_RE.test(p)),
        onHoverChange: (hovering) => setNativeDropHover(hovering),
        onDropPaths: (paths, point) => {
          setNativeDropHover(false);
          const view = viewRef.current;
          if (!view || !paths.length) return;
          const imagePaths = paths.filter((p) => IMAGE_FILE_EXT_RE.test(p));
          if (imagePaths.length === 0) return;

          void (async () => {
            const snippets: string[] = [];
            let lastExternal = false;
            for (const localPath of imagePaths) {
              try {
                const saved = await storageApi.importDocImagePath(docRelPathRef.current, localPath);
                lastExternal = saved.isExternal;
                if (saved.dataUrl) {
                  onImageStoredRef.current?.(saved.relMdPath, saved.dataUrl);
                }
                const formattedPath = /\s/.test(saved.relMdPath)
                  ? `<${saved.relMdPath}>`
                  : saved.relMdPath;
                snippets.push(`![${saved.alt}](${formattedPath})`);
              } catch (err) {
                pushToast(err instanceof Error ? err.message : String(err), 'err');
              }
            }
            if (snippets.length === 0) return;
            const insertText = snippets.join('\n');
            const dropPos = point ? view.posAtCoords({ x: point.x, y: point.y }) : null;
            const sel = view.state.selection.main;
            const from = typeof dropPos === 'number' ? dropPos : sel.from;
            const to = typeof dropPos === 'number' ? dropPos : sel.to;
            view.dispatch({
              changes: { from, to, insert: insertText },
              selection: { anchor: from + insertText.length },
            });
            view.focus();
            let toastMsg = zh ? '图片已拖入并归档至工作区附件' : 'Image(s) archived into attachments';
            if (lastExternal) {
              toastMsg = zh
                ? '图片已复制至文档同名 .assets 文件夹'
                : 'Image(s) copied to document .assets folder';
            }
            pushToast(toastMsg, 'ok');
          })();
        },
      });
    }, [pushToast, zh]);

    // 响应统一文内查找高亮与滚动定位（仅当查找条件或跳转索引变更时滚动，正文编辑不抢滚视口）
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const sig = findQuery?.query
        ? `${findQuery.query}\u0000${Boolean(findQuery.caseSensitive)}\u0000${Boolean(findQuery.wholeWord)}\u0000${Boolean(findQuery.regex)}\u0000${findQuery.activeIndex ?? 0}`
        : '';
      const shouldScroll = sig !== '' && sig !== lastFindSigRef.current;
      lastFindSigRef.current = sig;

      const text = view.state.doc.toString();
      const re = buildSourceFindRegex(findQuery);
      const matches = collectMatches(text, re);
      matchesRef.current = matches;
      onFindMatchCountChangeRef.current?.(matches.length);

      if (matches.length === 0) {
        activeMatchIdxRef.current = 0;
        view.dispatch({
          effects: setFindDecorationsEffect.of({ matches: [], activeIdx: 0 }),
        });
        return;
      }

      const rawIdx = findQuery?.activeIndex ?? 0;
      const activeIdx = ((rawIdx % matches.length) + matches.length) % matches.length;
      activeMatchIdxRef.current = activeIdx;
      const target = matches[activeIdx];
      const effects: StateEffect<unknown>[] = [
        setFindDecorationsEffect.of({ matches, activeIdx }),
      ];
      if (shouldScroll) {
        effects.push(EditorView.scrollIntoView(target.from, { y: 'center' }));
      }
      view.dispatch({ effects });
    }, [
      value,
      findQuery?.query,
      findQuery?.caseSensitive,
      findQuery?.wholeWord,
      findQuery?.regex,
      findQuery?.activeIndex,
    ]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => viewRef.current?.focus(),
        scrollToLine: (lineIndex: number) => {
          const view = viewRef.current;
          if (!view) return;
          const lineNum = Math.min(view.state.doc.lines, Math.max(1, lineIndex + 1));
          const line = view.state.doc.line(lineNum);
          view.dispatch({
            selection: { anchor: line.from },
            effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 24 }),
          });
          view.focus();
        },
        getScrollRatio: () => {
          const scroller = viewRef.current?.scrollDOM;
          if (!scroller) return 0;
          const max = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
          return scroller.scrollTop / max;
        },
        setScrollRatio: (ratio: number) => {
          const scroller = viewRef.current?.scrollDOM;
          if (!scroller) return;
          const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
          scroller.scrollTop = Math.round(max * Math.max(0, Math.min(1, ratio)));
        },
        getSelectionText: () => {
          const view = viewRef.current;
          if (!view) return '';
          const sel = view.state.selection.main;
          return sel.empty ? '' : view.state.sliceDoc(sel.from, sel.to);
        },
        applyFormattedContent: (nextValue: string) => {
          const view = viewRef.current;
          if (!view) return;
          const cur = view.state.doc.toString();
          if (cur === nextValue) return;
          // 走常规可撤销事务写入，用户按 Cmd/Ctrl+Z 即可一键回滚排版
          view.dispatch({
            changes: { from: 0, to: cur.length, insert: nextValue },
          });
          view.focus();
        },
        replaceCurrentMatch: (replacement: string) => {
          const view = viewRef.current;
          if (!view || matchesRef.current.length === 0) return false;
          const target = matchesRef.current[activeMatchIdxRef.current];
          if (!target) return false;
          const fullText = view.state.doc.toString();
          const matchedSlice = view.state.sliceDoc(target.from, target.to);
          const resolvedReplacement = expandStickyRegexReplacement(
            fullText,
            target.from,
            matchedSlice,
            replacement,
            findQueryRef.current,
          );
          view.dispatch({
            changes: { from: target.from, to: target.to, insert: resolvedReplacement },
            selection: { anchor: target.from + resolvedReplacement.length },
          });
          // 替换后立即按新文档同步重算匹配列表与高亮，杜绝快速连点替换偏移错位
          const nextText = view.state.doc.toString();
          const nextMatches = collectMatches(nextText, buildSourceFindRegex(findQueryRef.current));
          matchesRef.current = nextMatches;
          const nextActive =
            nextMatches.length > 0 ? activeMatchIdxRef.current % nextMatches.length : 0;
          activeMatchIdxRef.current = nextActive;
          view.dispatch({
            effects: setFindDecorationsEffect.of({ matches: nextMatches, activeIdx: nextActive }),
          });
          onFindMatchCountChangeRef.current?.(nextMatches.length);
          return true;
        },
        replaceAllMatches: (replacement: string) => {
          const view = viewRef.current;
          if (!view || matchesRef.current.length === 0) return 0;
          const count = matchesRef.current.length;
          const fullText = view.state.doc.toString();
          const changes = matchesRef.current.map((m) => {
            const matchedSlice = view.state.sliceDoc(m.from, m.to);
            const resolvedReplacement = expandStickyRegexReplacement(
              fullText,
              m.from,
              matchedSlice,
              replacement,
              findQueryRef.current,
            );
            return {
              from: m.from,
              to: m.to,
              insert: resolvedReplacement,
            };
          });
          view.dispatch({ changes });
          const nextText = view.state.doc.toString();
          const nextMatches = collectMatches(nextText, buildSourceFindRegex(findQueryRef.current));
          matchesRef.current = nextMatches;
          activeMatchIdxRef.current = 0;
          view.dispatch({
            effects: setFindDecorationsEffect.of({ matches: nextMatches, activeIdx: 0 }),
          });
          onFindMatchCountChangeRef.current?.(nextMatches.length);
          return count;
        },
        unfoldAllSections: () => {
          const view = viewRef.current;
          if (!view) return;
          unfoldAll(view);
        },
        foldAllSections: () => {
          const view = viewRef.current;
          if (!view) return;
          foldAll(view);
        },
        getLineViewportY: (lineNum: number) => {
          const view = viewRef.current;
          if (!view || view.state.doc.lines === 0) return null;
          const clamped = Math.min(view.state.doc.lines, Math.max(1, lineNum));
          const line = view.state.doc.line(clamped);
          const coords = view.coordsAtPos(line.from);
          if (!coords) return null;
          return (coords.top + coords.bottom) / 2;
        },
      }),
      [],
    );

    /** 通过工具栏选择本地图片文件并归档为相对路径 Markdown 图片语法 */
    const handlePickSourceImage = async () => {
      if (isTauriRuntime()) {
        const paths = await storageApi.pickAttachmentFiles(true);
        const view = viewRef.current;
        if (!view || paths.length === 0) return;
        const snippets: string[] = [];
        for (const p of paths) {
          try {
            const saved = await storageApi.importDocImagePath(docRelPathRef.current, p);
            if (saved.dataUrl) onImageStoredRef.current?.(saved.relMdPath, saved.dataUrl);
            const formattedPath = /\s/.test(saved.relMdPath)
              ? `<${saved.relMdPath}>`
              : saved.relMdPath;
            snippets.push(`![${saved.alt}](${formattedPath})`);
          } catch (err) {
            pushToast(err instanceof Error ? err.message : String(err), 'err');
          }
        }
        if (snippets.length > 0) {
          const insertText = snippets.join('\n');
          const sel = view.state.selection.main;
          view.dispatch({
            changes: { from: sel.from, to: sel.to, insert: insertText },
            selection: { anchor: sel.from + insertText.length },
          });
          view.focus();
        }
        return;
      }
      fileInputRef.current?.click();
    };
    pickSourceImageRef.current = handlePickSourceImage;

    /** 执行源码工具栏按钮命令并保持编辑区焦点不丢失 */
    const runSourceTool = (fn: (view: EditorView) => void) => {
      const view = viewRef.current;
      if (!view) return;
      fn(view);
      view.focus();
    };

    const toolbarTooltip = useToolbarTooltip();

    const srcBtnCls =
      'h-[30px] min-w-[30px] px-1.5 rounded-[7px] inline-flex items-center justify-center text-[var(--text-2)] hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--text-1)] ap-ease shrink-0 cursor-pointer';

    /** 源码态剪贴板辅助：将选中区域或全文按指定格式写入系统剪贴板 */
    const copySourceSelectionAs = (mode: 'md' | 'plain' | 'rich') => {
      const view = viewRef.current;
      if (!view) return;
      const sel = view.state.selection.main;
      const mdText = sel.empty ? view.state.doc.toString() : view.state.sliceDoc(sel.from, sel.to);
      if (mode === 'plain') {
        const plainText = markdownToPlainText(mdText);
        void navigator.clipboard?.writeText(plainText).then(() => {
          pushToast(zh ? '已复制为纯文本' : 'Copied as plain text', 'ok');
        });
        return;
      }
      if (mode === 'rich' && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        const html = markdownToHtml(mdText, { allowInternalLinks: true });
        const plainText = markdownToPlainText(mdText);
        const item = new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plainText], { type: 'text/plain' }),
        });
        void navigator.clipboard.write([item]).then(() => {
          pushToast(zh ? '已复制为富文本' : 'Copied as rich text', 'ok');
        });
        return;
      }
      void navigator.clipboard?.writeText(mdText).then(() => {
        pushToast(zh ? '已复制 Markdown 源码' : 'Copied Markdown', 'ok');
      });
    };

    // 标题下拉打开时监听外部点击与 Esc 关闭
    useEffect(() => {
      if (!headingMenuAnchor) return;
      const onPointerDown = (ev: PointerEvent) => {
        const target = ev.target as HTMLElement | null;
        if (headingMenuRef.current && target && headingMenuRef.current.contains(target)) return;
        if (target?.closest('[data-source-heading-trigger="1"]')) return;
        setHeadingMenuAnchor(null);
      };
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          setHeadingMenuAnchor(null);
        }
      };
      document.addEventListener('pointerdown', onPointerDown, true);
      window.addEventListener('keydown', onKeyDown, true);
      return () => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        window.removeEventListener('keydown', onKeyDown, true);
      };
    }, [headingMenuAnchor]);

    const cmHasSelection = Boolean(viewRef.current && !viewRef.current.state.selection.main.empty);

    return (
      <div
        className="w-full h-full min-h-0 flex flex-col overflow-hidden"
        style={{ background: 'transparent' }}
      >
        {showFormatBar && (
          <div
            className="h-[42px] px-3.5 flex items-center gap-1 shrink-0 select-none overflow-hidden"
            style={{
              background: 'var(--src-bar-bg)',
              borderBottom: '0.5px solid var(--hairline-soft)',
            }}
          >
            <div className="flex-1 min-w-0 flex items-center gap-0.5 flex-nowrap overflow-x-auto no-scrollbar">
              <button
                type="button"
                data-source-heading-trigger="1"
                aria-label={zh ? '标题层级 (H1–H6 / 正文)' : 'Heading Level (H1–H6 / Paragraph)'}
                onMouseDown={(e) => {
                  e.preventDefault();
                  toolbarTooltip.hideNow();
                }}
                onMouseEnter={(e) =>
                  toolbarTooltip.show(
                    e.currentTarget,
                    zh ? '标题层级' : 'Heading Level',
                  )
                }
                onMouseLeave={toolbarTooltip.hide}
                onClick={(e) => {
                  toolbarTooltip.hideNow();
                  if (headingMenuAnchor) {
                    setHeadingMenuAnchor(null);
                    return;
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  setHeadingMenuAnchor({ top: rect.bottom + 6, left: rect.left });
                }}
                className="h-[30px] px-2 rounded-[7px] inline-flex items-center gap-0.5 text-[var(--text-2)] hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--text-1)] ap-ease shrink-0 cursor-pointer"
                style={{
                  background: headingMenuAnchor ? 'var(--accent-soft)' : 'transparent',
                  color: headingMenuAnchor ? 'var(--accent)' : undefined,
                }}
              >
                <Heading className="w-4 h-4" />
                <ChevronDown className="w-3 h-3 opacity-75" />
              </button>

              <span className="w-px h-4 mx-1.5 shrink-0" style={{ background: 'var(--hairline-soft)' }} />

              <EditorToolbarBtn
                label={zh ? '加粗' : 'Bold'}
                shortcutAction="bold"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmInlineWrap(v, '**'))}
                className={srcBtnCls}
              >
                <Bold className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '斜体' : 'Italic'}
                shortcutAction="italic"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmInlineWrap(v, '*'))}
                className={srcBtnCls}
              >
                <Italic className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '下划线' : 'Underline'}
                shortcutAction="underline"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmInlineWrap(v, '<u>', '</u>'))}
                className={srcBtnCls}
              >
                <UnderlineIcon className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '删除线' : 'Strikethrough'}
                shortcutAction="strike"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmInlineWrap(v, '~~'))}
                className={srcBtnCls}
              >
                <Strikethrough className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '高亮' : 'Highlight'}
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmInlineWrap(v, '=='))}
                className={srcBtnCls}
              >
                <Highlighter className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '行内代码' : 'Inline Code'}
                shortcutAction="code"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmInlineWrap(v, '`'))}
                className={srcBtnCls}
              >
                <Code className="w-4 h-4" />
              </EditorToolbarBtn>

              <span className="w-px h-4 mx-1.5 shrink-0" style={{ background: 'var(--hairline-soft)' }} />

              <EditorToolbarBtn
                label={zh ? '任务清单' : 'Task List'}
                shortcutAction="taskList"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmLinePrefix(v, 'task'))}
                className={srcBtnCls}
              >
                <CheckSquare className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '无序列表' : 'Bullet List'}
                shortcutAction="bulletList"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmLinePrefix(v, 'bullet'))}
                className={srcBtnCls}
              >
                <List className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '有序列表' : 'Numbered List'}
                shortcutAction="orderedList"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmLinePrefix(v, 'ordered'))}
                className={srcBtnCls}
              >
                <ListOrdered className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '引用块' : 'Blockquote'}
                shortcutAction="blockquote"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmLinePrefix(v, 'quote'))}
                className={srcBtnCls}
              >
                <Quote className="w-4 h-4" />
              </EditorToolbarBtn>

              <span className="w-px h-4 mx-1.5 shrink-0" style={{ background: 'var(--hairline-soft)' }} />

              <EditorToolbarBtn
                label={zh ? '代码块' : 'Code Block'}
                shortcutAction="codeBlock"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => toggleCmCodeBlock(v))}
                className={srcBtnCls}
              >
                <Code2 className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '数学公式块' : 'Math Block'}
                shortcutAction="mathBlock"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => insertCmMathBlock(v))}
                className={srcBtnCls}
              >
                <Sigma className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '插入表格' : 'Insert Table'}
                shortcutAction="table"
                tooltip={toolbarTooltip}
                dataTrigger="table"
                onClick={(e) => {
                  if (tableGridAnchor) {
                    setTableGridAnchor(null);
                    return;
                  }
                  const rect = e.currentTarget.getBoundingClientRect();
                  setTableGridAnchor({ top: rect.bottom + 6, left: rect.left });
                }}
                className={srcBtnCls}
              >
                <Table2 className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '分割线' : 'Horizontal Rule'}
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => insertCmHorizontalRule(v))}
                className={srcBtnCls}
              >
                <Minus className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '插入链接' : 'Insert Link'}
                shortcutAction="link"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => insertCmLinkTemplate(v, zh))}
                className={srcBtnCls}
              >
                <Link2 className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '插入图片' : 'Insert Image'}
                shortcutAction="image"
                tooltip={toolbarTooltip}
                onClick={() => void handlePickSourceImage()}
                className={srcBtnCls}
              >
                <ImagePlus className="w-4 h-4" />
              </EditorToolbarBtn>
              <EditorToolbarBtn
                label={zh ? '清除格式' : 'Clear Formatting'}
                shortcutAction="clearFormat"
                tooltip={toolbarTooltip}
                onClick={() => runSourceTool((v) => clearCmFormatting(v))}
                className={srcBtnCls}
              >
                <Eraser className="w-4 h-4" />
              </EditorToolbarBtn>
            </div>
            <ToolbarTooltipPortal tip={toolbarTooltip.tip} />
          </div>
        )}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void insertPastedImage(f);
            e.target.value = '';
          }}
        />
        <div
          ref={hostRef}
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
          className="w-full flex-1 min-h-0 overflow-hidden relative"
          style={{
            outline: nativeDropHover ? '2px dashed var(--accent)' : 'none',
            outlineOffset: '-3px',
          }}
        />
        {headingMenuAnchor &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              ref={headingMenuRef}
              style={{
                position: 'fixed',
                top: Math.min(window.innerHeight - 250, headingMenuAnchor.top),
                left: Math.max(10, Math.min(window.innerWidth - 196, headingMenuAnchor.left)),
                zIndex: 47,
              }}
              onMouseDown={(e) => e.preventDefault()}
              className="w-[186px] p-1 rounded-[10px] ap-glass-float select-none space-y-0.5"
            >
              <button
                type="button"
                onClick={() => {
                  setHeadingMenuAnchor(null);
                  runSourceTool((v) => toggleCmHeading(v, 0));
                }}
                className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-2"
                style={{ color: 'var(--text-1)' }}
              >
                <span className="inline-flex items-center gap-1.5">
                  <Pilcrow className="w-3.5 h-3.5 opacity-70" />
                  <span>{zh ? '普通正文' : 'Paragraph'}</span>
                </span>
                <span className="text-[10px] font-mono opacity-55">
                  {getShortcutHint('paragraph')}
                </span>
              </button>
              {([1, 2, 3, 4, 5, 6] as const).map((lv) => (
                <button
                  key={lv}
                  type="button"
                  onClick={() => {
                    setHeadingMenuAnchor(null);
                    runSourceTool((v) => toggleCmHeading(v, lv));
                  }}
                  className="w-full h-7 px-2 rounded-[6px] text-left text-[12px] hover:bg-[var(--bg-subtle)] flex items-center justify-between gap-2"
                  style={{ color: 'var(--text-1)' }}
                >
                  <span className="font-semibold">
                    {zh ? `H${lv} ${['一', '二', '三', '四', '五', '六'][lv - 1]}级标题` : `Heading ${lv}`}
                  </span>
                  <span className="text-[10px] font-mono opacity-55">
                    {formatShortcutLabel(`Mod+${lv}`)}
                  </span>
                </button>
              ))}
            </div>,
            document.body,
          )}
        <DocTableGridPicker
          anchor={tableGridAnchor}
          lang={lang}
          onSelect={(rows, cols) => runSourceTool((v) => insertCmTable(v, rows, cols))}
          onClose={() => setTableGridAnchor(null)}
        />
        {wikilinkState &&
          (wikilinkState.mode === 'wikilink' || wikilinkCandidates.length > 0) && (
          <DocWikilinkMenu
            pos={wikilinkState.pos}
            items={wikilinkCandidates}
            selectedIndex={wikilinkIndex}
            keyboardNavLocked={wikilinkKeyboardNavLocked}
            lang={lang}
            triggerBadge={wikilinkState.mode === 'mdlink' ? '](' : '[['}
            onSelect={applyWikilinkCandidate}
            onHoverIndex={setWikilinkIndex}
            onUnlockKeyboardNav={() => setWikilinkKeyboardNavLocked(false)}
          />
        )}
        <DocContextMenu
          pos={contextMenuPos}
          lang={lang}
          onClose={() => setContextMenuPos(null)}
          actions={{
            hasSelection: cmHasSelection,
            onCut: () => {
              const view = viewRef.current;
              if (!view) return;
              const sel = view.state.selection.main;
              if (sel.empty) return;
              const slice = view.state.sliceDoc(sel.from, sel.to);
              void navigator.clipboard?.writeText(slice);
              view.dispatch({ changes: { from: sel.from, to: sel.to, insert: '' } });
              view.focus();
            },
            onCopy: () => copySourceSelectionAs('md'),
            onCopyMarkdown: () => copySourceSelectionAs('md'),
            onCopyPlainText: () => copySourceSelectionAs('plain'),
            onCopyRichText: () => copySourceSelectionAs('rich'),
            onPaste: () => {
              const view = viewRef.current;
              if (!view || !navigator.clipboard?.readText) return;
              void navigator.clipboard
                .readText()
                .then((raw) => {
                  if (!raw) return;
                  if (tryCmSmartUrlPaste(view, raw)) return;
                  const normalized = raw.replace(/\r\n?/g, '\n');
                  const trSpec = view.state.changeByRange((range) => ({
                    changes: { from: range.from, to: range.to, insert: normalized },
                    range: EditorSelection.cursor(range.from + normalized.length),
                  }));
                  view.dispatch(view.state.update(trSpec, { scrollIntoView: true }));
                  view.focus();
                })
                .catch(() => {});
            },
            onPastePlainText: () => {
              const view = viewRef.current;
              if (!view || !navigator.clipboard?.readText) return;
              void navigator.clipboard
                .readText()
                .then((raw) => {
                  if (!raw) return;
                  const normalized = raw.replace(/\r\n?/g, '\n');
                  const trSpec = view.state.changeByRange((range) => ({
                    changes: { from: range.from, to: range.to, insert: normalized },
                    range: EditorSelection.cursor(range.from + normalized.length),
                  }));
                  view.dispatch(view.state.update(trSpec, { scrollIntoView: true }));
                  view.focus();
                })
                .catch(() => {});
            },
            onBold: () => runSourceTool((v) => toggleCmInlineWrap(v, '**')),
            onItalic: () => runSourceTool((v) => toggleCmInlineWrap(v, '*')),
            onUnderline: () => runSourceTool((v) => toggleCmInlineWrap(v, '<u>', '</u>')),
            onStrike: () => runSourceTool((v) => toggleCmInlineWrap(v, '~~')),
            onHighlight: () => runSourceTool((v) => toggleCmInlineWrap(v, '==')),
            onCode: () => runSourceTool((v) => toggleCmInlineWrap(v, '`')),
            onLink: () => runSourceTool((v) => insertCmLinkTemplate(v, zh)),
            onClearFormat: () => runSourceTool((v) => clearCmFormatting(v)),
            onParagraph: () => runSourceTool((v) => toggleCmHeading(v, 0)),
            onHeading: (lv) => runSourceTool((v) => toggleCmHeading(v, lv)),
            onTaskList: () => runSourceTool((v) => toggleCmLinePrefix(v, 'task')),
            onBulletList: () => runSourceTool((v) => toggleCmLinePrefix(v, 'bullet')),
            onOrderedList: () => runSourceTool((v) => toggleCmLinePrefix(v, 'ordered')),
            onBlockquote: () => runSourceTool((v) => toggleCmLinePrefix(v, 'quote')),
            onCodeBlock: () => runSourceTool((v) => toggleCmCodeBlock(v)),
            onInsertTable: () => runSourceTool((v) => insertCmTable(v, 3, 3)),
            onInsertCallout: () =>
              runSourceTool((v) => {
                const sel = v.state.selection.main;
                const line = v.state.doc.lineAt(sel.from);
                const prefix = line.text.trim().length > 0 ? '\n\n' : '';
                const snippet = `${prefix}> [!NOTE]\n> `;
                v.dispatch({
                  changes: { from: line.to, to: line.to, insert: snippet },
                  selection: { anchor: line.to + snippet.length },
                  scrollIntoView: true,
                });
              }),
            onInsertMathBlock: () => runSourceTool((v) => insertCmMathBlock(v)),
            onInsertHr: () => runSourceTool((v) => insertCmHorizontalRule(v)),
          }}
        />
      </div>
    );
  },
);

export default DocCodeMirrorEditor;
