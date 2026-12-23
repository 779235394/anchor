import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Extension, InputRule, Mark, Node, mergeAttributes, type Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import Image from '@tiptap/extension-image';
import { TableCell, TableHeader } from '@tiptap/extension-table';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlertOctagon,
  AlertTriangle,
  Check,
  ChevronRight,
  Code2,
  Copy,
  CornerUpLeft,
  Download,
  Eye,
  Flame,
  Hash,
  Image as ImageIcon,
  Info,
  Lightbulb,
  ListTree,
  Maximize2,
  Plus,
  ScanText,
  Trash2,
  WrapText,
  X,
} from 'lucide-react';
import {
  EMOJI_SHORTCODES,
  sanitizeMarkdownHref,
  type CalloutType,
  type FootnoteDef,
  type ImageAlign,
} from '@/domain/markdown';
import { normalizePoeticSkinId } from '@/domain/types';
import {
  anchorLowlight,
  ensureCodeLanguageLoaded,
  getCodeLanguageLabel,
  normalizeCodeLanguage,
  SUPPORTED_CODE_LANGUAGES,
} from '@/services/codeHighlight';
import { peekCachedMathHtml, renderMathToHtml } from '@/services/mathRender';
import {
  copyMermaidSvgAsPng,
  peekCachedMermaidSvg,
  renderMermaidToSvg,
  resolveCurrentSkinId,
  resolveCurrentThemeMode,
} from '@/services/mermaidRender';
import { hasOpenDialog, isImeComposing, useDialogA11y } from '@/hooks/useDialogA11y';
import { useWorkbenchStore } from '@/store/workbenchStore';

/** 节点视图退出内部表单编辑态时，将焦点安全归还至目标节点之后或内部正文光标 */
function restoreEditorFocusFromNode(
  editor: Editor,
  getPos: (() => number | undefined) | boolean,
  nodeSize: number,
  mode: 'after' | 'inside' = 'after',
): void {
  if (!editor || editor.isDestroyed) return;
  const pos = typeof getPos === 'function' ? getPos() : undefined;
  if (typeof pos !== 'number') {
    editor.commands.focus();
    return;
  }
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return;
    const doc = editor.state.doc;
    if (mode === 'inside') {
      const insidePos = Math.min(doc.content.size, pos + 1);
      const sel = TextSelection.near(doc.resolve(insidePos), 1);
      editor.view.dispatch(editor.state.tr.setSelection(sel).scrollIntoView());
      editor.view.focus();
      return;
    }
    const afterPos = Math.min(doc.content.size, pos + nodeSize);
    // 若节点位于文末且后面已无普通段落，自动追插空段落再落焦，避免光标倒跳至上一段
    if (
      afterPos >= doc.content.size &&
      doc.lastChild &&
      doc.lastChild.type.name !== 'paragraph' &&
      editor.state.schema.nodes.paragraph
    ) {
      const insertAt = doc.content.size;
      let tr = editor.state.tr.insert(insertAt, editor.state.schema.nodes.paragraph.create());
      const nextPos = Math.min(tr.doc.content.size, insertAt + 1);
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(nextPos), 1)).scrollIntoView();
      editor.view.dispatch(tr);
      editor.view.focus();
      return;
    }
    const resolved = doc.resolve(afterPos);
    const sel = TextSelection.near(resolved, 1);
    editor.view.dispatch(editor.state.tr.setSelection(sel).scrollIntoView());
    editor.view.focus();
  });
}

/** 为容器类块节点（提示块 / 折叠块 / 引用块）构造统一的键盘逃逸与剥壳快捷键 */
export function buildContainerEscapeShortcuts(nodeName: string) {
  /** 在光标祖先链上定位最近的目标容器深度 */
  const findContainerDepth = (editor: Editor): number => {
    const { $from } = editor.state.selection;
    for (let d = $from.depth; d >= 1; d -= 1) {
      if ($from.node(d).type.name === nodeName) {
        return d;
      }
    }
    return -1;
  };

  /** 在目标容器正后方插入新空段落并将光标落入其中 */
  const exitAfterContainer = (editor: Editor, depth: number, trimTrailingEmptyPara: boolean): boolean => {
    const { state } = editor;
    const paraType = state.schema.nodes.paragraph;
    if (!paraType) return false;
    const { $from } = state.selection;
    const containerAfter = $from.after(depth);
    let tr = state.tr;
    let insertPos = containerAfter;

    if (trimTrailingEmptyPara) {
      const paraFrom = $from.before(depth + 1);
      const paraTo = $from.after(depth + 1);
      tr = tr.delete(paraFrom, paraTo);
      insertPos = tr.mapping.map(containerAfter);
    }

    tr = tr.insert(insertPos, paraType.create());
    const targetPos = Math.min(tr.doc.content.size, insertPos + 1);
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(targetPos), 1)).scrollIntoView();
    editor.view.dispatch(tr);
    return true;
  };

  return {
    'Mod-Enter': ({ editor }: { editor: Editor }) => {
      // 自内向外查找最内层容器或代码块：仅当最内层恰好是当前扩展本身时才跳出，杜绝嵌套容器越级跳出外层
      const { $from } = editor.state.selection;
      let innermostName: string | null = null;
      let innermostDepth = -1;
      for (let d = $from.depth; d >= 1; d -= 1) {
        const name = $from.node(d).type.name;
        if (
          name === 'codeBlock' ||
          name === 'callout' ||
          name === 'detailsBlock' ||
          name === 'blockquote'
        ) {
          innermostName = name;
          innermostDepth = d;
          break;
        }
      }
      if (innermostName !== nodeName || innermostDepth < 0) return false;
      return exitAfterContainer(editor, innermostDepth, false);
    },
    Enter: ({ editor }: { editor: Editor }) => {
      const { selection } = editor.state;
      if (!selection.empty) return false;
      const depth = findContainerDepth(editor);
      if (depth < 0) return false;
      const { $from } = selection;
      // 仅处理容器直接子段落（避免干扰嵌套列表/代码块内部回车）
      if ($from.depth !== depth + 1) return false;
      if ($from.parent.type.name !== 'paragraph' || $from.parent.content.size !== 0) {
        return false;
      }
      const containerNode = $from.node(depth);
      const isLastChild = $from.index(depth) === containerNode.childCount - 1;
      if (!isLastChild) return false;
      // 容器内已有前序内容时，末尾空段再按一次回车即删除该空段并跳出容器
      if (containerNode.childCount > 1) {
        return exitAfterContainer(editor, depth, true);
      }
      // 引用块内仅剩单空段时，回车直接剥壳还原为普通段落
      if (nodeName === 'blockquote') {
        const start = $from.before(depth);
        const end = $from.after(depth);
        const paraType = editor.state.schema.nodes.paragraph;
        if (!paraType) return false;
        let tr = editor.state.tr.replaceWith(start, end, paraType.create());
        tr = tr.setSelection(TextSelection.near(tr.doc.resolve(start + 1), 1)).scrollIntoView();
        editor.view.dispatch(tr);
        return true;
      }
      // 提示块 / 折叠块仅剩单空段时，回车在容器下方建空段跳出，避免落入默认 liftEmptyBlock 误毁容器
      return exitAfterContainer(editor, depth, false);
    },
    Backspace: ({ editor }: { editor: Editor }) => {
      const { selection } = editor.state;
      if (!selection.empty) return false;
      const depth = findContainerDepth(editor);
      if (depth < 0) return false;
      const { $from } = selection;
      if ($from.depth !== depth + 1) return false;
      if ($from.index(depth) !== 0 || $from.parentOffset !== 0) return false;
      if ($from.parent.type.name !== 'paragraph' || $from.parent.content.size !== 0) {
        return false;
      }
      const containerNode = $from.node(depth);
      const start = $from.before(depth);
      const end = $from.after(depth);
      const paraType = editor.state.schema.nodes.paragraph;
      if (!paraType) return false;

      // 首段为空且在段首按退格键：剥离外层容器壳并保留内部内容
      const replacement = containerNode.childCount <= 1 ? paraType.create() : containerNode.content;
      let tr = editor.state.tr.replaceWith(start, end, replacement);
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, start + 1)), 1)).scrollIntoView();
      editor.view.dispatch(tr);
      return true;
    },
  };
}

/** 为 StarterKit 内置引用块补齐容器逃逸快捷键的轻量扩展 */
export const DocBlockquoteEscape = Extension.create({
  name: 'anchorBlockquoteEscape',
  addKeyboardShortcuts() {
    return buildContainerEscapeShortcuts('blockquote');
  },
});

/** 编辑器与节点视图之间的媒体交互回调上下文 */
export interface DocEditorMediaActions {
  onLightbox?: (src: string) => void;
  onLocalizeExternalImage?: (
    mdSrc: string,
    updateSrc: (nextMdSrc: string, nextDataUrl: string) => void,
  ) => Promise<void>;
  onOcrImage?: (src: string, mdSrc: string) => Promise<void>;
}

const CALLOUT_TYPES: readonly CalloutType[] = [
  'note',
  'tip',
  'important',
  'warning',
  'caution',
] as const;

/** 返回五类提示块的双语默认标签（与阅读态及导出态保持 100% 一致：说明 / 提示 / 重要 / 注意 / 警示） */
function resolveCalloutMeta(type: CalloutType, lang: 'zh' | 'en'): { label: string } {
  const zh = lang !== 'en';
  if (type === 'tip') return { label: zh ? '提示' : 'Tip' };
  if (type === 'important') return { label: zh ? '重要' : 'Important' };
  if (type === 'warning') return { label: zh ? '注意' : 'Warning' };
  if (type === 'caution') return { label: zh ? '警示' : 'Caution' };
  return { label: zh ? '说明' : 'Note' };
}

/** 渲染五类提示块的语义图标 */
function CalloutIcon({ type }: { type: CalloutType }) {
  if (type === 'tip') return <Lightbulb className="w-3.5 h-3.5 shrink-0" />;
  if (type === 'important') return <Flame className="w-3.5 h-3.5 shrink-0" />;
  if (type === 'warning') return <AlertTriangle className="w-3.5 h-3.5 shrink-0" />;
  if (type === 'caution') return <AlertOctagon className="w-3.5 h-3.5 shrink-0" />;
  return <Info className="w-3.5 h-3.5 shrink-0" />;
}

/** 代码块与 Mermaid 矢量图二合一节点视图组件 */
function CodeBlockNodeView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const themePref = useWorkbenchStore((s) => s.config.theme);
  const uiSkin = useWorkbenchStore((s) => s.config.uiSkin);
  const activeSkin = normalizePoeticSkinId(uiSkin);
  const pushToast = useWorkbenchStore((s) => s.pushToast);
  const zh = lang !== 'en';

  const currentLang = typeof node.attrs.language === 'string' ? node.attrs.language : '';
  const normalizedLang = normalizeCodeLanguage(currentLang);
  const isMermaid = normalizedLang === 'mermaid';
  const rawCode = node.textContent || '';
  const isEditable = editor.isEditable;

  const [copied, setCopied] = useState(false);
  const [showLineNumbers, setShowLineNumbers] = useState(false);
  const [wrapLines, setWrapLines] = useState(true);
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const [langMenuPos, setLangMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [langFilter, setLangFilter] = useState('');
  const langBtnRef = useRef<HTMLButtonElement | null>(null);
  const langPopoverRef = useRef<HTMLDivElement | null>(null);
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevIsMermaidRef = useRef(isMermaid);
  // 空 Mermaid 块默认直接进入源码编辑态，避免键入 ```mermaid 后进入只读占位无法输入
  const [mermaidMode, setMermaidMode] = useState<'preview' | 'code'>(() =>
    isMermaid && !rawCode.trim() ? 'code' : 'preview',
  );
  const [mermaidSvg, setMermaidSvg] = useState<string>(() =>
    isMermaid
      ? peekCachedMermaidSvg(rawCode, resolveCurrentThemeMode(), resolveCurrentSkinId()) || ''
      : '',
  );
  const [mermaidError, setMermaidError] = useState<string | null>(null);
  const [mermaidLightbox, setMermaidLightbox] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [inViewport, setInViewport] = useState(false);
  const [domThemeTick, setDomThemeTick] = useState(0);
  const [systemThemeTick, setSystemThemeTick] = useState(0);

  // 冷门/扩展语种按需动态加载，注册完毕后通过 setNodeMarkup 触发 docChanged 事务强制 LowlightPlugin 重新着色（不入撤销栈、不标脏文档）
  useEffect(() => {
    if (!normalizedLang || normalizedLang === 'mermaid') return;
    let cancelled = false;
    void ensureCodeLanguageLoaded(normalizedLang).then((loaded) => {
      if (!cancelled && loaded && !editor.isDestroyed) {
        const pos = typeof getPos === 'function' ? getPos() : undefined;
        if (typeof pos === 'number') {
          const curNode = editor.state.doc.nodeAt(pos);
          if (curNode) {
            const tr = editor.state.tr
              .setNodeMarkup(pos, undefined, { ...curNode.attrs })
              .setMeta('addToHistory', false)
              .setMeta('anchorLangRefresh', true);
            editor.view.dispatch(tr);
            return;
          }
        }
        editor.view.dispatch(
          editor.state.tr.setMeta('addToHistory', false).setMeta('anchorLangRefresh', true),
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [editor, getPos, normalizedLang]);

  // 监听根节点 data-theme 属性真实变化，确保应用内切换浅色/深色主题后 Mermaid 及时切换配色
  useEffect(() => {
    if (!isMermaid || typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
      return;
    }
    const observer = new MutationObserver(() => {
      setDomThemeTick((n) => n + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-skin'],
    });
    return () => observer.disconnect();
  }, [isMermaid]);

  // 仅在原生「海月潮生」且偏好为 system 时监听操作系统深浅色切换，自动重绘 Mermaid 矢量图
  useEffect(() => {
    if (
      !isMermaid ||
      activeSkin !== 'nautical' ||
      themePref !== 'system' ||
      typeof window === 'undefined' ||
      !window.matchMedia
    ) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemThemeTick((n) => n + 1);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [isMermaid, activeSkin, themePref]);

  // 节点从普通代码块切换为 Mermaid 且尚无内容时，自动进入源码编辑态
  useEffect(() => {
    if (isMermaid && !prevIsMermaidRef.current && !rawCode.trim()) {
      setMermaidMode('code');
    }
    prevIsMermaidRef.current = isMermaid;
  }, [isMermaid, rawCode]);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, []);

  /** 代码块语言选择器点击外部或按 Escape 时自动关闭并归还代码区焦点，在视口边缘智能向上翻转 */
  useEffect(() => {
    if (!langMenuOpen) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target instanceof globalThis.Node ? ev.target : null;
      if (
        (langBtnRef.current && langBtnRef.current.contains(target)) ||
        (langPopoverRef.current && langPopoverRef.current.contains(target))
      ) {
        return;
      }
      setLangMenuOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (isImeComposing(ev)) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setLangMenuOpen(false);
        restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'inside');
      }
    };
    const onScroll = (ev: Event) => {
      if (
        langPopoverRef.current &&
        ev.target instanceof globalThis.Node &&
        langPopoverRef.current.contains(ev.target)
      ) {
        return;
      }
      setLangMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [editor, getPos, langMenuOpen, node.nodeSize]);

  useLayoutEffect(() => {
    if (!langMenuOpen || !langBtnRef.current) {
      setLangMenuPos(null);
      return;
    }
    const rect = langBtnRef.current.getBoundingClientRect();
    const menuW = 196;
    const menuH = 248;
    const margin = 10;
    let left = rect.left;
    if (left + menuW > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - menuW - margin);
    }
    let top = rect.bottom + 6;
    if (top + menuH > window.innerHeight - margin) {
      const flipped = rect.top - menuH - 6;
      top = flipped >= margin ? flipped : Math.max(margin, window.innerHeight - menuH - margin);
    }
    setLangMenuPos({ top, left });
  }, [langMenuOpen]);

  // Mermaid 灯箱接入全局弹窗栈，统一托管 Escape 关闭并屏蔽底层全局快捷键
  useDialogA11y(mermaidLightbox, () => setMermaidLightbox(false));

  // 视口进入后再按需唤醒 Mermaid，避免超长文档在后台并发触发图表引擎初始化
  useEffect(() => {
    if (!isMermaid) return;
    const el = wrapRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setInViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: '160px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [isMermaid]);

  // Mermaid 源码变化时防抖渲染矢量图并缓存（语法出错时保留上次有效图表并呈现精简诊断）
  useEffect(() => {
    if (!isMermaid || !inViewport) return;
    if (!rawCode.trim()) {
      setMermaidSvg('');
      setMermaidError(null);
      return;
    }
    const activeTheme = resolveCurrentThemeMode();
    const activeSkin = resolveCurrentSkinId();
    const cached = peekCachedMermaidSvg(rawCode, activeTheme, activeSkin);
    if (cached !== null) {
      setMermaidSvg(cached);
      setMermaidError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void renderMermaidToSvg(rawCode, activeTheme, activeSkin).then((res) => {
        if (cancelled) return;
        if (res.error) {
          setMermaidError(res.error);
        } else {
          setMermaidSvg(res.svg);
          setMermaidError(null);
        }
      });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isMermaid, inViewport, rawCode, domThemeTick, systemThemeTick]);

  /** 切换至 Mermaid 源码联动编辑态并自动将光标精准聚焦至代码区末尾 */
  const enterMermaidCodeMode = () => {
    if (!isEditable) return;
    setMermaidMode('code');
    requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos === 'number') {
        const endInsideCode = Math.min(editor.state.doc.content.size, pos + 1 + rawCode.length);
        const sel = TextSelection.near(editor.state.doc.resolve(endInsideCode), -1);
        editor.view.dispatch(editor.state.tr.setSelection(sel).scrollIntoView());
      }
      editor.view.focus();
    });
  };

  // Mermaid 源码联动态下支持 Esc 或 Mod+Enter 一键退回纯图表预览并归还正文光标（上层弹窗或非代码焦点时不劫持）
  useEffect(() => {
    if (!isMermaid || mermaidMode !== 'code') return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (isImeComposing(ev) || editor.isDestroyed) return;
      if (langMenuOpen || mermaidLightbox || hasOpenDialog()) return;
      const isExitKey = ev.key === 'Escape' || ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter');
      if (!isExitKey) return;
      const activeEl = document.activeElement;
      if (
        !activeEl ||
        !editor.view.dom.contains(activeEl) ||
        activeEl.tagName === 'INPUT' ||
        activeEl.tagName === 'TEXTAREA' ||
        activeEl.tagName === 'SELECT'
      ) {
        return;
      }
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos !== 'number') return;
      const { from, to } = editor.state.selection;
      if (from < pos || to > pos + node.nodeSize) return;
      ev.preventDefault();
      ev.stopPropagation();
      setMermaidMode('preview');
      restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [editor, getPos, isMermaid, langMenuOpen, mermaidLightbox, mermaidMode, node.nodeSize]);

  /** 选定代码块语言后更新属性并自动归还焦点（切至 Mermaid 时顺势进入可编辑源码态） */
  const applyLanguageChoice = (nextLangId: string) => {
    updateAttributes({ language: nextLangId });
    setLangMenuOpen(false);
    if (normalizeCodeLanguage(nextLangId) === 'mermaid') {
      enterMermaidCodeMode();
    } else {
      restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'inside');
    }
  };

  const filteredLangs = useMemo(() => {
    const q = langFilter.trim().toLowerCase();
    if (!q) return SUPPORTED_CODE_LANGUAGES;
    return SUPPORTED_CODE_LANGUAGES.filter(
      (opt) =>
        opt.id.toLowerCase().includes(q) ||
        opt.label.toLowerCase().includes(q) ||
        opt.aliases.some((a) => a.toLowerCase().includes(q)),
    );
  }, [langFilter]);

  const lineCount = useMemo(() => Math.max(1, rawCode.split('\n').length), [rawCode]);

  const handleCopyCode = () => {
    void navigator.clipboard?.writeText(rawCode).then(() => {
      setCopied(true);
      pushToast(zh ? '代码已复制' : 'Code copied', 'ok');
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current);
      copiedTimerRef.current = setTimeout(() => {
        copiedTimerRef.current = null;
        setCopied(false);
      }, 1400);
    });
  };

  const handleCopyMermaidPng = () => {
    if (!mermaidSvg) return;
    const activeTheme = resolveCurrentThemeMode();
    const activeSkin = resolveCurrentSkinId();
    void copyMermaidSvgAsPng(mermaidSvg, activeTheme, activeSkin)
      .then((format) => {
        if (format === 'png') {
          pushToast(zh ? '已复制图表高清 PNG 图片' : 'Diagram PNG copied', 'ok');
        } else {
          pushToast(zh ? '当前环境已降级复制 SVG 源码' : 'Copied diagram SVG markup', 'ok');
        }
      })
      .catch((err) => {
        pushToast(err instanceof Error ? err.message : String(err), 'err');
      });
  };

  let copyLabel = zh ? '复制' : 'Copy';
  if (copied) {
    copyLabel = zh ? '已复制' : 'Copied';
  }

  let mermaidToggleTitle = zh ? '预览图表' : 'Preview Diagram';
  if (mermaidMode === 'preview') {
    mermaidToggleTitle = zh ? '编辑图表源码' : 'Edit Mermaid';
  }

  let mermaidPlaceholder = zh ? '点击上方「源码」输入 Mermaid 图表语法' : 'Switch to Code to enter Mermaid syntax';
  if (rawCode.trim()) {
    mermaidPlaceholder = zh ? '正在渲染图表…' : 'Rendering diagram…';
  }

  return (
    <NodeViewWrapper ref={wrapRef} className="ap-code-card">
      <div className="ap-code-card-header" contentEditable={false}>
        <div className="relative flex items-center gap-1.5">
          <button
            ref={langBtnRef}
            type="button"
            disabled={!isEditable}
            onClick={() => {
              if (!isEditable) return;
              setLangMenuOpen((v) => !v);
              setLangFilter('');
            }}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] font-mono text-[11.5px] hover:bg-[var(--bg-subtle-hover)] ap-ease"
            style={{
              color: langMenuOpen ? 'var(--code-keyword)' : 'var(--code-fg)',
              background: langMenuOpen
                ? 'color-mix(in srgb, var(--code-fg) 12%, transparent)'
                : 'transparent',
            }}
          >
            <Code2 className="w-3 h-3 opacity-70" />
            <span>{getCodeLanguageLabel(currentLang)}</span>
          </button>

          {langMenuOpen &&
            langMenuPos &&
            createPortal(
              <div
                ref={langPopoverRef}
                data-nodeview-interactive="1"
                style={{
                  position: 'fixed',
                  top: langMenuPos.top,
                  left: langMenuPos.left,
                  zIndex: 45,
                }}
                className="w-[196px] rounded-[10px] p-1.5 ap-glass-float select-none"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <input
                  type="text"
                  value={langFilter}
                  onChange={(e) => setLangFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setLangMenuOpen(false);
                      restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'inside');
                    } else if (e.key === 'Enter' && filteredLangs.length > 0) {
                      e.preventDefault();
                      applyLanguageChoice(filteredLangs[0].id);
                    }
                  }}
                  placeholder={zh ? '搜索语言…' : 'Filter language…'}
                  autoFocus
                  className="ap-input w-full px-2 py-1 text-[11.5px] mb-1"
                />
                <div className="max-h-48 overflow-y-auto space-y-0.5">
                  {filteredLangs.map((opt) => {
                    const active = opt.id === normalizedLang;
                    return (
                      <button
                        key={opt.id || 'plain'}
                        type="button"
                        onClick={() => applyLanguageChoice(opt.id)}
                        className="w-full px-2 py-1 rounded-[6px] text-left text-[11.5px] flex items-center justify-between hover:bg-[var(--bg-subtle)]"
                        style={{
                          color: active ? 'var(--accent)' : 'var(--text-1)',
                          background: active ? 'var(--accent-soft)' : 'transparent',
                        }}
                      >
                        <span>{opt.label}</span>
                        {opt.id && (
                          <span className="font-mono text-[10px] opacity-60">{opt.id}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>,
              document.body,
            )}
        </div>

        <div className="flex items-center gap-1">
          {isMermaid && (
            <>
              <button
                type="button"
                onClick={() => {
                  if (mermaidMode === 'preview') {
                    enterMermaidCodeMode();
                  } else {
                    setMermaidMode('preview');
                    restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
                  }
                }}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle-hover)]"
                style={{ color: 'var(--text-2)' }}
                title={mermaidToggleTitle}
              >
                {mermaidMode === 'preview' ? (
                  <>
                    <Code2 className="w-3 h-3" />
                    <span>{zh ? '源码' : 'Code'}</span>
                  </>
                ) : (
                  <>
                    <Eye className="w-3 h-3" />
                    <span>{zh ? '图表' : 'Diagram'}</span>
                  </>
                )}
              </button>
              {mermaidSvg && (
                <>
                  <button
                    type="button"
                    onClick={() => setMermaidLightbox(true)}
                    className="inline-flex items-center px-1.5 py-0.5 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle-hover)]"
                    style={{ color: 'var(--text-2)' }}
                    title={zh ? '放大图表' : 'Zoom Diagram'}
                  >
                    <Maximize2 className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyMermaidPng}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle-hover)]"
                    style={{ color: 'var(--text-2)' }}
                    title={zh ? '复制图表为高清 PNG 图片' : 'Copy diagram as PNG image'}
                  >
                    <ImageIcon className="w-3 h-3" />
                    <span>{zh ? '复制图片' : 'Copy PNG'}</span>
                  </button>
                </>
              )}
            </>
          )}

          {(!isMermaid || mermaidMode === 'code') && (
            <>
              <button
                type="button"
                onClick={() => {
                  const next = !showLineNumbers;
                  setShowLineNumbers(next);
                  // 开启行号时自动关闭自动折行，确保行号栏与每行代码严格 1:1 像素对齐
                  if (next) {
                    setWrapLines(false);
                  }
                }}
                className="inline-flex items-center px-1.5 py-0.5 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle-hover)]"
                style={{
                  color: showLineNumbers ? 'var(--code-keyword)' : 'var(--code-operator)',
                  background: showLineNumbers
                    ? 'color-mix(in srgb, var(--code-fg) 12%, transparent)'
                    : 'transparent',
                }}
                title={zh ? '切换行号' : 'Toggle line numbers'}
              >
                <Hash className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = !wrapLines;
                  setWrapLines(next);
                  if (next) {
                    setShowLineNumbers(false);
                  }
                }}
                className="inline-flex items-center px-1.5 py-0.5 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle-hover)]"
                style={{
                  color: wrapLines ? 'var(--code-keyword)' : 'var(--code-operator)',
                  background: wrapLines
                    ? 'color-mix(in srgb, var(--code-fg) 12%, transparent)'
                    : 'transparent',
                }}
                title={zh ? '自动折行' : 'Toggle word wrap'}
              >
                <WrapText className="w-3 h-3" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleCopyCode}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle-hover)]"
            style={{ color: copied ? 'var(--code-string)' : 'var(--code-fg)' }}
          >
            {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            <span>{copyLabel}</span>
          </button>
        </div>
      </div>

      {isMermaid && mermaidMode === 'preview' && (() => {
        let stageContent: React.ReactNode;
        if (mermaidError && !mermaidSvg) {
          stageContent = (
            <div
              className="text-[12px] font-mono px-3 py-2 rounded-[8px]"
              style={{ color: 'var(--status-red)', background: 'var(--status-red-soft)' }}
            >
              {mermaidError}
            </div>
          );
        } else if (mermaidSvg) {
          stageContent = (
            <div className="w-full space-y-2">
              {mermaidError && (
                <div
                  className="text-[11.5px] font-mono px-2.5 py-1.5 rounded-[7px] truncate"
                  style={{ color: 'var(--status-red)', background: 'var(--status-red-soft)' }}
                  title={mermaidError}
                >
                  {mermaidError}
                </div>
              )}
              <div dangerouslySetInnerHTML={{ __html: mermaidSvg }} />
            </div>
          );
        } else {
          stageContent = (
            <div className="text-[12px]" style={{ color: 'var(--text-4)' }}>
              {mermaidPlaceholder}
            </div>
          );
        }
        return (
          <div
            contentEditable={false}
            className="ap-mermaid-stage"
            onDoubleClick={enterMermaidCodeMode}
            title={zh ? '双击切换编辑图表源码' : 'Double-click to edit Mermaid code'}
          >
            {stageContent}
          </div>
        );
      })()}

      <div
        className="ap-code-card-body"
        style={{ display: isMermaid && mermaidMode === 'preview' ? 'none' : 'flex' }}
      >
        {showLineNumbers && (
          <div className="ap-code-gutter" contentEditable={false} aria-hidden="true">
            {Array.from({ length: lineCount }, (_, idx) => (
              <div key={idx}>{idx + 1}</div>
            ))}
          </div>
        )}
        <pre className={wrapLines ? '' : 'ap-code-nowrap'}>
          <NodeViewContent
            as={'code' as 'div'}
            className={currentLang ? `language-${currentLang}` : undefined}
          />
        </pre>
      </div>

      {/* Mermaid 源码编辑态联动实时预览区（保留上次有效图 + 精简语法报错条 + Esc/⌘Enter 快捷退回提示） */}
      {isMermaid && mermaidMode === 'code' && (
        <div
          contentEditable={false}
          className="px-3 py-2.5 space-y-2"
          style={{
            borderTop: '1px solid var(--hairline-soft)',
            background: 'color-mix(in srgb, var(--bg-subtle) 35%, var(--bg-card))',
          }}
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-medium" style={{ color: 'var(--text-4)' }}>
              {zh ? '实时图表预览' : 'Live Diagram Preview'}
            </span>
            <span style={{ color: 'var(--text-4)' }}>
              {zh ? '按 Esc 或 ⌘/Ctrl+Enter 返回纯图表' : 'Press Esc or ⌘/Ctrl+Enter to finish'}
            </span>
          </div>
          {mermaidError && (
            <div
              className="text-[11.5px] font-mono px-2.5 py-1.5 rounded-[7px] truncate"
              style={{ color: 'var(--status-red)', background: 'var(--status-red-soft)' }}
              title={mermaidError}
            >
              {mermaidError}
            </div>
          )}
          {mermaidSvg ? (
            <div
              className="ap-mermaid-stage !p-2"
              dangerouslySetInnerHTML={{ __html: mermaidSvg }}
            />
          ) : (
            !mermaidError && (
              <div className="text-[11.5px] py-2 text-center" style={{ color: 'var(--text-4)' }}>
                {mermaidPlaceholder}
              </div>
            )
          )}
        </div>
      )}

      {mermaidLightbox &&
        mermaidSvg &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-[90] flex items-center justify-center p-8"
            style={{ background: 'rgba(0,0,0,0.78)' }}
            onClick={() => setMermaidLightbox(false)}
          >
            <button
              type="button"
              onClick={() => setMermaidLightbox(false)}
              className="fixed top-4 right-4 w-9 h-9 rounded-full inline-flex items-center justify-center"
              style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}
              aria-label={zh ? '关闭' : 'Close'}
            >
              <X className="w-5 h-5" />
            </button>
            <div
              className="max-w-[92vw] max-h-[88vh] overflow-auto p-6 rounded-[14px] shadow-2xl"
              style={{ background: 'var(--bg-card-solid)' }}
              onClick={(e) => e.stopPropagation()}
              dangerouslySetInnerHTML={{ __html: mermaidSvg }}
            />
          </div>,
          document.body,
        )}
    </NodeViewWrapper>
  );
}

/** 拦截节点视图内部表单控件的键盘与指针事件，防止 ProseMirror 吞掉输入法/退格键或误删整个原子节点 */
function shouldStopNodeViewEvent({ event }: { event: Event }): boolean {
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  return Boolean(target.closest('input, textarea, select, button, [data-nodeview-interactive="1"]'));
}

/** 带实时 lowlight 语法高亮与 Mermaid 预览能力的专业代码块扩展（内置回车继承缩进与 Shift+Tab 反缩进） */
export const DocCodeBlock = CodeBlockLowlight.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Enter: ({ editor }) => {
        const { state } = editor;
        const { selection } = state;
        const { $from } = selection;
        if ($from.parent.type.name !== 'codeBlock') return false;
        const blockStart = $from.start();
        const textBefore = $from.parent.textBetween(0, $from.parentOffset, '\n', '\n');
        const lastBreak = textBefore.lastIndexOf('\n');
        const curLine = lastBreak >= 0 ? textBefore.slice(lastBreak + 1) : textBefore;
        const indentMatch = curLine.match(/^([ \t]+)/);
        if (!indentMatch || !indentMatch[1]) {
          return false;
        }
        const indent = indentMatch[1];
        const insertAt = selection.from;
        const tr = state.tr
          .replaceSelectionWith(state.schema.text(`\n${indent}`))
          .scrollIntoView();
        // 避免 blockStart 未使用告警并确保光标紧跟新缩进之后
        if (blockStart >= 0 && insertAt >= blockStart) {
          editor.view.dispatch(tr);
          return true;
        }
        return false;
      },
      'Shift-Tab': ({ editor }) => {
        const { state } = editor;
        const { selection } = state;
        const { $from, $to } = selection;
        if ($from.parent.type.name !== 'codeBlock' || $to.parent.type.name !== 'codeBlock') {
          return false;
        }
        const blockStart = $from.start();
        const fullCode = $from.parent.textContent;
        const relFrom = selection.from - blockStart;
        const relTo = selection.to - blockStart;
        const lineStart = fullCode.lastIndexOf('\n', Math.max(0, relFrom - 1)) + 1;
        let lineEnd = fullCode.indexOf('\n', relTo);
        if (lineEnd < 0) lineEnd = fullCode.length;

        const slice = fullCode.slice(lineStart, lineEnd);
        const lines = slice.split('\n');
        let changed = false;
        const outdented = lines.map((line) => {
          if (line.startsWith('  ')) {
            changed = true;
            return line.slice(2);
          }
          if (line.startsWith('\t') || line.startsWith(' ')) {
            changed = true;
            return line.slice(1);
          }
          return line;
        });
        if (!changed) return true;
        const nextSlice = outdented.join('\n');
        let tr = state.tr.insertText(nextSlice, blockStart + lineStart, blockStart + lineEnd);
        const nextAnchor = blockStart + lineStart + Math.min(nextSlice.length, Math.max(0, relFrom - lineStart));
        tr = tr.setSelection(TextSelection.create(tr.doc, nextAnchor)).scrollIntoView();
        editor.view.dispatch(tr);
        return true;
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
}).configure({
  lowlight: anchorLowlight,
  defaultLanguage: '',
  enableTabIndentation: true,
  tabSize: 2,
});

/** 五类高亮提示块（Callout）节点视图 */
function CalloutNodeView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const cType = (node.attrs.calloutType as CalloutType) || 'note';
  const customTitle = typeof node.attrs.title === 'string' ? node.attrs.title : '';
  const meta = resolveCalloutMeta(cType, lang);
  const [editingTitle, setEditingTitle] = useState(false);
  const prevTitleRef = useRef(customTitle);

  const cycleType = () => {
    const idx = CALLOUT_TYPES.indexOf(cType);
    const next = CALLOUT_TYPES[(idx + 1) % CALLOUT_TYPES.length];
    updateAttributes({ calloutType: next });
  };

  return (
    <NodeViewWrapper className={`ap-callout ap-callout-${cType}`}>
      <div className="ap-callout-header" contentEditable={false}>
        <button
          type="button"
          onClick={cycleType}
          title={lang !== 'en' ? '点击切换提示类型' : 'Click to switch callout type'}
          className="inline-flex items-center gap-1.5 rounded-[5px] px-1 -ml-1 hover:bg-[var(--bg-subtle)]"
        >
          <CalloutIcon type={cType} />
          {!editingTitle && <span>{customTitle || meta.label}</span>}
        </button>
        {editingTitle ? (
          <input
            type="text"
            value={customTitle}
            onChange={(e) => updateAttributes({ title: e.target.value })}
            onBlur={() => setEditingTitle(false)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                setEditingTitle(false);
                restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'inside');
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                updateAttributes({ title: prevTitleRef.current });
                setEditingTitle(false);
                restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'inside');
              }
            }}
            placeholder={meta.label}
            autoFocus
            className="ap-input py-0 px-1.5 text-[12px] h-5 max-w-[200px]"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              prevTitleRef.current = customTitle;
              setEditingTitle(true);
            }}
            className="text-[10.5px] opacity-55 hover:opacity-100 ml-1 font-normal"
          >
            {lang !== 'en' ? '改标题' : 'Rename'}
          </button>
        )}
      </div>
      <NodeViewContent className="ap-callout-body" />
    </NodeViewWrapper>
  );
}

/** 五类高亮提示块 TipTap 节点扩展（无损往返 `> [!NOTE]` 语法） */
export const DocCallout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      calloutType: {
        default: 'note',
        parseHTML: (el) => el.getAttribute('data-callout-type') || 'note',
        renderHTML: (attrs) => ({ 'data-callout-type': attrs.calloutType || 'note' }),
      },
      title: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-callout-title') || '',
        renderHTML: (attrs) => (attrs.title ? { 'data-callout-title': attrs.title } : {}),
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-type="callout"]',
        contentElement: (el) => (el.querySelector('.ap-callout-body') as HTMLElement) || el,
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    const cType = String(HTMLAttributes['data-callout-type'] || 'note');
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'callout',
        class: `ap-callout ap-callout-${cType}`,
      }),
      ['div', { class: 'ap-callout-body' }, 0],
    ];
  },
  addKeyboardShortcuts() {
    return buildContainerEscapeShortcuts('callout');
  },
  addNodeView() {
    return ReactNodeViewRenderer(CalloutNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
});

/** 文档顶部 YAML 前置元数据节点视图（支持胶囊预览与原地源码编辑双态） */
function FrontmatterNodeView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const zh = lang !== 'en';
  const raw = typeof node.attrs.raw === 'string' ? node.attrs.raw : '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(raw);
  const escapeCanceledRef = useRef(false);

  useEffect(() => {
    setDraft(raw);
  }, [raw]);

  const entries = useMemo(() => {
    const list: Array<{ key: string; value: string }> = [];
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      // 兼容 YAML 多行数组项（如 tags:\n  - 架构\n  - 设计）
      if (trimmed.startsWith('- ') && list.length > 0) {
        const prev = list[list.length - 1];
        const itemVal = trimmed.slice(2).trim();
        prev.value = prev.value ? `${prev.value}, ${itemVal}` : itemVal;
        continue;
      }
      const m = line.match(/^([a-zA-Z0-9_\u4e00-\u9fff-]+)\s*:\s*(.*)$/);
      if (m) {
        list.push({ key: m[1].trim(), value: m[2].trim() });
      }
    }
    return list;
  }, [raw]);

  let toggleBtnLabel = zh ? '编辑属性' : 'Edit';
  if (editing) {
    toggleBtnLabel = zh ? '完成' : 'Done';
  }

  return (
    <NodeViewWrapper className="ap-frontmatter-card" contentEditable={false}>
      <div className="flex items-center justify-between mb-1.5">
        <span
          className="text-[11px] font-semibold"
          style={{ color: 'var(--text-4)' }}
        >
          {zh ? '文档属性 (YAML)' : 'Frontmatter (YAML)'}
        </span>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (editing) {
              if (draft !== raw) {
                updateAttributes({ raw: draft });
              }
              setEditing(false);
              restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
            } else {
              escapeCanceledRef.current = false;
              setEditing(true);
            }
          }}
          className="text-[11px] px-1.5 py-0.5 rounded-[5px] hover:bg-[var(--bg-subtle-hover)]"
          style={{ color: 'var(--accent)' }}
        >
          {toggleBtnLabel}
        </button>
      </div>
      {editing ? (
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (escapeCanceledRef.current) {
              escapeCanceledRef.current = false;
              setEditing(false);
              return;
            }
            if (draft !== raw) {
              updateAttributes({ raw: draft });
            }
            setEditing(false);
          }}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              if (draft !== raw) {
                updateAttributes({ raw: draft });
              }
              setEditing(false);
              restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              escapeCanceledRef.current = true;
              setDraft(raw);
              setEditing(false);
              restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
            }
          }}
          rows={Math.max(3, draft.split('\n').length + 1)}
          spellCheck={false}
          className="ap-input w-full p-2 font-mono text-[12px] leading-relaxed"
          autoFocus
        />
      ) : (
        <div className="ap-fm-list">
          {entries.length === 0 ? (
            <span className="text-[12px]" style={{ color: 'var(--text-4)' }}>
              {zh ? '点击「编辑属性」添加键值' : 'Click Edit to add YAML properties'}
            </span>
          ) : (
            entries.map((item, idx) => (
              <span key={`${item.key}-${idx}`} className="ap-fm-pill">
                <span className="ap-fm-key">{item.key}</span>
                <span className="ap-fm-val">{item.value}</span>
              </span>
            ))
          )}
        </div>
      )}
    </NodeViewWrapper>
  );
}

/** 文档前置元数据节点扩展 */
export const DocFrontmatter = Node.create({
  name: 'frontmatter',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      raw: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-raw') || '',
        renderHTML: (attrs) => ({ 'data-raw': attrs.raw || '' }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="frontmatter"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'frontmatter', class: 'ap-frontmatter-card' }),
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(FrontmatterNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
});

/** 可折叠详情块节点视图 */
function DetailsNodeView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const zh = lang !== 'en';
  const summary = typeof node.attrs.summary === 'string' ? node.attrs.summary : '';
  const isOpen = !!node.attrs.open;

  return (
    <NodeViewWrapper className="ap-details-block" data-open={isOpen ? 'true' : 'false'}>
      <div className="flex items-center gap-1.5 select-none" contentEditable={false}>
        <button
          type="button"
          onClick={() => updateAttributes({ open: !isOpen })}
          className="w-5 h-5 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
          style={{ color: 'var(--text-3)' }}
        >
          <ChevronRight
            className="w-3.5 h-3.5 transition-transform duration-150"
            style={{ transform: isOpen ? 'rotate(90deg)' : 'rotate(0deg)' }}
          />
        </button>
        <input
          type="text"
          value={summary}
          onChange={(e) => updateAttributes({ summary: e.target.value })}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (!isOpen) {
                updateAttributes({ open: true });
              }
              restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'inside');
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              restoreEditorFocusFromNode(editor, getPos, node.nodeSize, isOpen ? 'inside' : 'after');
            }
          }}
          placeholder={zh ? '折叠块标题…' : 'Summary title…'}
          className="flex-1 bg-transparent border-0 outline-none text-[13.5px] font-semibold"
          style={{ color: 'var(--text-1)' }}
        />
      </div>
      <div
        style={{
          display: isOpen ? 'block' : 'none',
          marginTop: 8,
          paddingTop: 8,
          borderTop: '1px solid var(--hairline-soft)',
        }}
      >
        <NodeViewContent />
      </div>
    </NodeViewWrapper>
  );
}

/** 可折叠详情块 TipTap 节点扩展（`<details><summary>` 无损往返） */
export const DocDetailsBlock = Node.create({
  name: 'detailsBlock',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    return {
      summary: {
        default: 'Details',
        parseHTML: (el) =>
          el.getAttribute('data-summary') || el.querySelector('summary')?.textContent || 'Details',
        renderHTML: (attrs) => ({ 'data-summary': attrs.summary || 'Details' }),
      },
      open: {
        default: true,
        parseHTML: (el) => el.hasAttribute('open'),
        renderHTML: (attrs) => (attrs.open ? { open: 'open' } : {}),
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'details[data-type="detailsBlock"]',
        contentElement: (el) =>
          (el.querySelector('[data-type="detailsContent"]') as HTMLElement) || el,
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'details',
      mergeAttributes(HTMLAttributes, { 'data-type': 'detailsBlock', class: 'ap-details-block' }),
      ['div', { 'data-type': 'detailsContent' }, 0],
    ];
  },
  addKeyboardShortcuts() {
    return buildContainerEscapeShortcuts('detailsBlock');
  },
  addNodeView() {
    return ReactNodeViewRenderer(DetailsNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
});

/** 块级数学公式节点视图（支持新建自动进入编辑并全选占位、实时渲染与错误时保留上次有效预览） */
function MathBlockNodeView({ node, updateAttributes, selected, editor, getPos }: NodeViewProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const zh = lang !== 'en';
  const latex = typeof node.attrs.latex === 'string' ? node.attrs.latex : '';
  const shouldAutoEdit = Boolean(node.attrs.autoEdit);
  const [editing, setEditing] = useState(shouldAutoEdit);
  const [draft, setDraft] = useState(latex);
  const [html, setHtml] = useState<string>(() => peekCachedMathHtml(latex, true) || '');
  const [mathError, setMathError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectAllNextRef = useRef(shouldAutoEdit);
  const escapeCanceledRef = useRef(false);
  const hasValidHtmlRef = useRef(Boolean(peekCachedMathHtml(latex, true)));

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  // 消费一次性新建自动编辑标记并自动全选占位公式（不入撤销栈、不标脏文档）
  useEffect(() => {
    if (!shouldAutoEdit) return;
    setEditing(true);
    selectAllNextRef.current = true;
    const pos = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof pos === 'number' && !editor.isDestroyed) {
      const curNode = editor.state.doc.nodeAt(pos);
      if (curNode) {
        const tr = editor.state.tr
          .setNodeMarkup(pos, undefined, { ...curNode.attrs, autoEdit: false })
          .setMeta('addToHistory', false)
          .setMeta('anchorLangRefresh', true);
        editor.view.dispatch(tr);
      }
    }
  }, [editor, getPos, shouldAutoEdit]);

  useEffect(() => {
    if (!editing) return;
    const rafId = requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      if (selectAllNextRef.current) {
        ta.select();
        selectAllNextRef.current = false;
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [editing]);

  useEffect(() => {
    let cancelled = false;
    const source = editing ? draft : latex;
    if (!source.trim()) {
      hasValidHtmlRef.current = false;
      setHtml('');
      setMathError(null);
      return;
    }
    void renderMathToHtml(source, true).then((res) => {
      if (cancelled) return;
      if (res.error) {
        setMathError(res.error);
        // 仅在尚未产出有效预览时展示错误片段，已有有效渲染时保留上次有效视图
        if (!hasValidHtmlRef.current) {
          setHtml(res.html);
        }
      } else {
        hasValidHtmlRef.current = true;
        setHtml(res.html);
        setMathError(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [latex, draft, editing]);

  return (
    <NodeViewWrapper
      className="ap-math-block"
      contentEditable={false}
      style={{
        outline: selected ? '2px solid var(--accent)' : 'none',
      }}
      onClick={() => {
        if (!editing) {
          escapeCanceledRef.current = false;
          setEditing(true);
        }
      }}
    >
      {html ? (
        <div dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <div className="text-[12px] font-mono" style={{ color: 'var(--text-4)' }}>
          {zh ? '点击输入 LaTeX 数学公式…' : 'Click to enter LaTeX formula…'}
        </div>
      )}
      {!editing && mathError && (
        <div
          className="mt-1.5 text-[11px] font-mono px-2 py-1 rounded-[6px] truncate text-left"
          style={{ color: 'var(--status-red)', background: 'var(--status-red-soft)' }}
          title={mathError}
        >
          {mathError}
        </div>
      )}
      {editing && (
        <div
          className="mt-2.5 pt-2 text-left space-y-1.5"
          style={{ borderTop: '1px solid var(--hairline-soft)' }}
          onClick={(e) => e.stopPropagation()}
        >
          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              if (escapeCanceledRef.current) {
                escapeCanceledRef.current = false;
                setEditing(false);
                return;
              }
              const nextVal = draft.trim();
              if (nextVal !== latex || Boolean(node.attrs.autoEdit)) {
                updateAttributes({ latex: nextVal, autoEdit: false });
              }
              setEditing(false);
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                const nextVal = draft.trim();
                if (nextVal !== latex || Boolean(node.attrs.autoEdit)) {
                  updateAttributes({ latex: nextVal, autoEdit: false });
                }
                setEditing(false);
                restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                escapeCanceledRef.current = true;
                setDraft(latex);
                setEditing(false);
                restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
              }
            }}
            rows={Math.max(2, draft.split('\n').length)}
            spellCheck={false}
            placeholder="E = mc^2"
            autoFocus
            className="ap-input w-full p-2 font-mono text-[12.5px]"
          />
          {mathError && (
            <div
              className="text-[11px] font-mono px-2 py-1 rounded-[6px] truncate"
              style={{ color: 'var(--status-red)', background: 'var(--status-red-soft)' }}
              title={mathError}
            >
              {mathError}
            </div>
          )}
        </div>
      )}
    </NodeViewWrapper>
  );
}

/** 块级数学公式节点扩展（`$$...$$`） */
export const DocMathBlock = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') || el.textContent || '',
        renderHTML: (attrs) => ({ 'data-latex': attrs.latex || '' }),
      },
      autoEdit: {
        default: false,
        parseHTML: () => false,
        renderHTML: () => ({}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-type="mathBlock"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-type': 'mathBlock', class: 'ap-math-block' }),
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathBlockNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
});

/** 行内数学公式节点视图（`$...$` 点击原地编辑，首行自动向下展开预览芯片防顶栏裁切） */
function MathInlineNodeView({ node, updateAttributes, editor, getPos }: NodeViewProps) {
  const latex = typeof node.attrs.latex === 'string' ? node.attrs.latex : '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(latex);
  const [html, setHtml] = useState<string>(() => peekCachedMathHtml(latex, false) || '');
  const [mathError, setMathError] = useState<string | null>(null);
  const [chipBelow, setChipBelow] = useState(false);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const escapeCanceledRef = useRef(false);
  const hasValidHtmlRef = useRef(Boolean(peekCachedMathHtml(latex, false)));

  useEffect(() => {
    setDraft(latex);
  }, [latex]);

  useLayoutEffect(() => {
    if (!editing || !anchorRef.current) return;
    const rect = anchorRef.current.getBoundingClientRect();
    setChipBelow(rect.top < 110);
  }, [editing, html, mathError]);

  useEffect(() => {
    let cancelled = false;
    const source = editing ? draft : latex;
    if (!source.trim()) {
      hasValidHtmlRef.current = false;
      setHtml('');
      setMathError(null);
      return;
    }
    void renderMathToHtml(source, false).then((res) => {
      if (cancelled) return;
      if (res.error) {
        setMathError(res.error);
        if (!hasValidHtmlRef.current) {
          setHtml(res.html);
        }
      } else {
        hasValidHtmlRef.current = true;
        setHtml(res.html);
        setMathError(null);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [latex, draft, editing]);

  if (editing) {
    const chipPosCls = chipBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5';
    return (
      <NodeViewWrapper as="span" className="ap-math-inline relative inline-block" contentEditable={false}>
        <span ref={anchorRef} className="relative inline-flex items-center">
          {/* 编辑态实时 KaTeX 渲染预览与精准诊断芯片（首行空间不足时自动翻转至下方防裁切） */}
          {(html || mathError) && (
            <span
              className={`absolute left-0 ${chipPosCls} px-2.5 py-1 rounded-[8px] ap-glass-float z-40 pointer-events-none flex flex-col gap-0.5 max-w-[320px]`}
            >
              {html && (
                <span className="whitespace-nowrap" dangerouslySetInnerHTML={{ __html: html }} />
              )}
              {mathError && (
                <span
                  className="text-[10.5px] font-mono truncate"
                  style={{ color: 'var(--status-red)' }}
                >
                  {mathError}
                </span>
              )}
            </span>
          )}
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              if (escapeCanceledRef.current) {
                escapeCanceledRef.current = false;
                setEditing(false);
                return;
              }
              const nextVal = draft.trim();
              if (nextVal && nextVal !== latex) {
                updateAttributes({ latex: nextVal });
              } else if (!nextVal) {
                setDraft(latex);
              }
              setEditing(false);
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                const nextVal = draft.trim();
                if (nextVal && nextVal !== latex) {
                  updateAttributes({ latex: nextVal });
                }
                setEditing(false);
                restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                escapeCanceledRef.current = true;
                setDraft(latex);
                setEditing(false);
                restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
              }
            }}
            autoFocus
            className="ap-input px-1.5 py-0 font-mono text-[12px] min-w-[96px]"
          />
        </span>
      </NodeViewWrapper>
    );
  }

  return (
    <NodeViewWrapper as="span" className="ap-math-inline relative inline-block" contentEditable={false}>
      <span
        onClick={() => {
          escapeCanceledRef.current = false;
          setEditing(true);
        }}
        className="cursor-pointer rounded-[4px] px-0.5 hover:bg-[var(--accent-soft)]"
      >
        {html ? (
          <span dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <code>{`$${latex}$`}</code>
        )}
      </span>
    </NodeViewWrapper>
  );
}

/** 行内数学公式节点扩展（`$...$`） */
export const DocMathInline = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') || el.textContent || '',
        renderHTML: (attrs) => ({ 'data-latex': attrs.latex || '' }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-type="mathInline"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(HTMLAttributes, { 'data-type': 'mathInline', class: 'ap-math-inline' }),
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathInlineNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
});

/** 编辑态实时文内目录 `[TOC]` 单条章节描述 */
interface InlineTocHeadingItem {
  level: number;
  text: string;
  headingIndex: number;
}

/** 扫描当前编辑器顶层非空标题及变更签名（严格排除引用/提示/折叠块内标题，与大纲和阅读态 100% 对齐） */
function collectEditorHeadings(
  editor: NodeViewProps['editor'],
): { items: InlineTocHeadingItem[]; signature: string } {
  const items: InlineTocHeadingItem[] = [];
  let headingIndex = 0;
  editor.state.doc.descendants((node) => {
    if (
      node.type.name === 'blockquote' ||
      node.type.name === 'callout' ||
      node.type.name === 'detailsBlock'
    ) {
      return false;
    }
    if (node.type.name === 'heading') {
      const text = (node.textContent || '').trim();
      if (text) {
        const rawLevel = Number(node.attrs.level) || 1;
        const level = Math.min(6, Math.max(1, rawLevel));
        items.push({ level, text, headingIndex });
        headingIndex += 1;
      }
      return false;
    }
    return true;
  });
  const signature = items.map((h) => `${h.level}:${h.text}`).join('\u0001');
  return { items, signature };
}

/** 所见即所得编辑态实时动态 `[TOC]` 目录卡片节点视图（支持最高层级归一化与点击直达） */
function InlineTocNodeView({ editor }: NodeViewProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const zh = lang !== 'en';
  const initialSnapshot = useMemo(() => collectEditorHeadings(editor), [editor]);
  const [headings, setHeadings] = useState<InlineTocHeadingItem[]>(initialSnapshot.items);
  const lastSigRef = useRef(initialSnapshot.signature);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const syncHeadings = () => {
      rafRef.current = null;
      if (editor.isDestroyed) return;
      const next = collectEditorHeadings(editor);
      if (next.signature !== lastSigRef.current) {
        lastSigRef.current = next.signature;
        setHeadings(next.items);
      }
    };

    const scheduleSync = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(syncHeadings);
    };

    scheduleSync();
    editor.on('update', scheduleSync);
    return () => {
      editor.off('update', scheduleSync);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [editor]);

  /** 在所见即所得正文内平滑滚动到指定序号的顶层标题元素 */
  const jumpToHeading = (headingIndex: number) => {
    if (editor.isDestroyed) return;
    const domHeadings = Array.from(
      editor.view.dom.querySelectorAll('h1, h2, h3, h4, h5, h6'),
    ).filter(
      (el) =>
        (el.textContent || '').trim().length > 0 &&
        !el.closest(
          'blockquote, [data-type="callout"], [data-type="detailsBlock"], .ap-callout, .ap-details-block, .ap-inline-toc',
        ),
    );
    const target = domHeadings[headingIndex];
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  let minLevel = 1;
  if (headings.length > 0) {
    minLevel = Math.min(...headings.map((h) => h.level));
  }

  let tocBodyContent = (
    <div className="ap-inline-toc-empty">
      {zh
        ? '在正文中添加 # / ## / ### 标题后，此处将自动实时生成目录'
        : 'Add # / ## / ### headings to populate the live outline'}
    </div>
  );
  if (headings.length > 0) {
    tocBodyContent = (
      <ul>
        {headings.map((item) => {
          const normDepth = Math.min(4, Math.max(0, item.level - minLevel));
          return (
            <li
              key={`${item.headingIndex}:${item.level}:${item.text}`}
              className="ap-inline-toc-item"
              style={{ paddingLeft: `${normDepth * 14}px` }}
            >
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => jumpToHeading(item.headingIndex)}
                className="ap-inline-toc-link"
                style={{ fontWeight: normDepth === 0 ? 550 : 400 }}
              >
                <span className="ap-inline-toc-dot" />
                <span className="truncate">{item.text}</span>
              </button>
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <NodeViewWrapper
      as="nav"
      data-type="inlineToc"
      className="ap-inline-toc ap-inline-toc-live"
      contentEditable={false}
    >
      <div className="ap-inline-toc-header">
        <span className="ap-inline-toc-title-row">
          <ListTree className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="ap-inline-toc-title">{zh ? '文内目录' : 'Table of Contents'}</span>
        </span>
        <span className="ap-inline-toc-badge">
          {zh ? `${headings.length} 节` : `${headings.length}`}
        </span>
      </div>
      {tocBodyContent}
    </NodeViewWrapper>
  );
}

/** 文内目录 `[TOC]` 实时节点扩展 */
export const DocInlineToc = Node.create({
  name: 'inlineToc',
  group: 'block',
  atom: true,
  parseHTML() {
    return [{ tag: 'nav[data-type="inlineToc"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'nav',
      mergeAttributes(HTMLAttributes, { 'data-type': 'inlineToc', class: 'ap-inline-toc' }),
      ['div', { class: 'ap-inline-toc-title' }, 'Table of Contents ([TOC])'],
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(InlineTocNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
});

/** 行内脚注引用节点视图（所见即所得点击平滑跳转至文末对应脚注定义） */
function FootnoteRefNodeView({ node, editor }: NodeViewProps) {
  const fnId = typeof node.attrs.fnId === 'string' ? node.attrs.fnId : '1';
  const jumpToDef = () => {
    const target = editor.view.dom.querySelector<HTMLElement>(
      `[data-fn-def-id="${CSS.escape(fnId)}"]`,
    );
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const input = target.querySelector<HTMLInputElement>('input');
      input?.focus();
    }
  };
  return (
    <NodeViewWrapper
      as="sup"
      data-type="footnoteRef"
      data-fn-id={fnId}
      className="ap-fn-ref"
      contentEditable={false}
    >
      <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={jumpToDef}
        className="text-[11px] font-semibold px-0.5 rounded-[3px] hover:bg-[var(--accent-soft)] cursor-pointer"
        style={{ color: 'var(--accent)' }}
      >
        [^{fnId}]
      </button>
    </NodeViewWrapper>
  );
}

/** 行内脚注引用节点 `[^id]` */
export const DocFootnoteRef = Node.create({
  name: 'footnoteRef',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes() {
    return {
      fnId: {
        default: '1',
        parseHTML: (el) => el.getAttribute('data-fn-id') || '1',
        renderHTML: (attrs) => ({ 'data-fn-id': attrs.fnId || '1' }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'sup[data-type="footnoteRef"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    const id = String(HTMLAttributes['data-fn-id'] || '1');
    return [
      'sup',
      mergeAttributes(HTMLAttributes, { 'data-type': 'footnoteRef', class: 'ap-fn-ref' }),
      `[^${id}]`,
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(FootnoteRefNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
});

/** 文末脚注列表节点视图（支持原地编辑、反向跳回正文引用、新增与删除脚注定义） */
function FootnotesNodeView({ node, updateAttributes, editor }: NodeViewProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const zh = lang !== 'en';
  const defs: FootnoteDef[] = Array.isArray(node.attrs.defs)
    ? (node.attrs.defs as FootnoteDef[])
    : [];

  /** 从文末脚注条目平滑跳回正文中对应的 [^id] 引用位置并安全归还正文焦点 */
  const jumpBackToRef = (fnId: string) => {
    if (editor.isDestroyed) return;
    const refEl = editor.view.dom.querySelector<HTMLElement>(
      `[data-type="footnoteRef"][data-fn-id="${CSS.escape(fnId)}"]`,
    );
    if (refEl) {
      refEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      try {
        const refPos = editor.view.posAtDOM(refEl, 0);
        const targetPos = Math.min(editor.state.doc.content.size, refPos + 1);
        const sel = TextSelection.near(editor.state.doc.resolve(targetPos), 1);
        editor.view.dispatch(editor.state.tr.setSelection(sel));
      } catch {
        // 节点坐标定位失败时直接聚焦正文
      }
    }
    editor.view.focus();
  };

  const updateItem = (idx: number, nextText: string) => {
    const next = defs.map((item, i) => (i === idx ? { ...item, text: nextText } : item));
    updateAttributes({ defs: next });
  };

  const addItem = () => {
    let nextNum = defs.length + 1;
    const used = new Set(defs.map((d) => d.id));
    while (used.has(String(nextNum))) {
      nextNum += 1;
    }
    updateAttributes({ defs: [...defs, { id: String(nextNum), text: '' }] });
  };

  const removeItem = (idx: number) => {
    const next = defs.filter((_, i) => i !== idx);
    updateAttributes({ defs: next });
  };

  return (
    <NodeViewWrapper className="ap-footnotes" contentEditable={false}>
      <hr />
      <div className="flex items-center justify-between mb-1.5">
        <div
          className="text-[11px] font-semibold"
          style={{ color: 'var(--text-4)' }}
        >
          {zh ? '脚注定义' : 'Footnotes'}
        </div>
        <button
          type="button"
          onClick={addItem}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle)]"
          style={{ color: 'var(--accent)' }}
        >
          <Plus className="w-3 h-3" />
          <span>{zh ? '添加脚注' : 'Add'}</span>
        </button>
      </div>
      <div className="space-y-1.5">
        {defs.map((def, idx) => (
          <div key={`${def.id}-${idx}`} data-fn-def-id={def.id} className="flex items-center gap-2">
            <span className="font-mono text-[11.5px] shrink-0" style={{ color: 'var(--accent)' }}>
              [^{def.id}]
            </span>
            <input
              type="text"
              value={def.text}
              onChange={(e) => updateItem(idx, e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter' || e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  e.currentTarget.blur();
                  jumpBackToRef(def.id);
                }
              }}
              placeholder={zh ? '输入脚注说明…' : 'Footnote text…'}
              className="ap-input flex-1 py-1 px-2 text-[12.5px]"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => jumpBackToRef(def.id)}
              className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)] shrink-0"
              style={{ color: 'var(--text-3)' }}
              title={zh ? '返回正文引用处' : 'Back to reference'}
            >
              <CornerUpLeft className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => removeItem(idx)}
              className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--status-red-soft)] shrink-0"
              style={{ color: 'var(--text-4)' }}
              title={zh ? '删除该脚注' : 'Remove footnote'}
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        ))}
      </div>
    </NodeViewWrapper>
  );
}

/** 文末脚注区节点扩展 */
export const DocFootnotes = Node.create({
  name: 'footnotes',
  group: 'block',
  atom: true,
  addAttributes() {
    return {
      defs: {
        default: [],
        parseHTML: (el) => {
          const raw = el.getAttribute('data-defs');
          if (!raw) return [];
          try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        },
        renderHTML: (attrs) => ({
          'data-defs': JSON.stringify(Array.isArray(attrs.defs) ? attrs.defs : []),
        }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'section[data-type="footnotes"]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      'section',
      mergeAttributes(HTMLAttributes, { 'data-type': 'footnotes', class: 'ap-footnotes' }),
    ];
  },
  addNodeView() {
    return ReactNodeViewRenderer(FootnotesNodeView, { stopEvent: shouldStopNodeViewEvent });
  },
});

/** 键盘按键样式 `<kbd>` 行内标记扩展 */
export const DocKbdMark = Mark.create({
  name: 'kbd',
  parseHTML() {
    return [{ tag: 'kbd' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['kbd', mergeAttributes(HTMLAttributes), 0];
  },
});

/** 支持拖拽调宽、左中右对齐、图注编辑、外链转存与原生离线提字的图片节点视图 */
function createDocImageNodeView(mediaActionsRef: { current: DocEditorMediaActions }) {
  return function DocImageNodeView({ node, updateAttributes, selected, editor, getPos }: NodeViewProps) {
    const lang = useWorkbenchStore((s) => s.config.lang);
    const zh = lang !== 'en';
    const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
    const mdSrc = typeof node.attrs.mdSrc === 'string' ? node.attrs.mdSrc : src;
    const alt = typeof node.attrs.alt === 'string' ? node.attrs.alt : '';
    const title = typeof node.attrs.title === 'string' ? node.attrs.title : '';
    const width = typeof node.attrs.width === 'string' ? node.attrs.width : '';
    const align = (node.attrs.align as ImageAlign) || 'left';

    const figureRef = useRef<HTMLElement | null>(null);
    const imgRef = useRef<HTMLImageElement | null>(null);
    const resizeCleanupRef = useRef<(() => void) | null>(null);
    const [resizingWidth, setResizingWidth] = useState<string | null>(null);
    const [toolbarBelow, setToolbarBelow] = useState(false);
    const [editingCaption, setEditingCaption] = useState(false);
    const prevCaptionRef = useRef(title);
    const [busyAction, setBusyAction] = useState(false);

    /** 检测图片顶沿到滚动容器顶边的剩余空间，首行空间不足时自动将操作条翻转到图片下方防裁切 */
    const syncToolbarPlacement = () => {
      const fig = figureRef.current;
      if (!fig) return;
      const figRect = fig.getBoundingClientRect();
      const scrollHost = fig.closest('.overflow-y-auto') as HTMLElement | null;
      const topLimit = scrollHost ? scrollHost.getBoundingClientRect().top : 0;
      setToolbarBelow(figRect.top - topLimit < 46);
    };

    useLayoutEffect(() => {
      if (selected) {
        syncToolbarPlacement();
      }
    }, [selected]);

    useEffect(() => {
      return () => {
        resizeCleanupRef.current?.();
      };
    }, []);

    const isExternalUrl = /^https?:\/\//i.test(mdSrc);

    const startResize = (e: React.PointerEvent, direction: 1 | -1) => {
      e.preventDefault();
      e.stopPropagation();
      const img = imgRef.current;
      if (!img) return;
      resizeCleanupRef.current?.();
      const startX = e.clientX;
      const startW = img.getBoundingClientRect().width;
      const parentW = img.parentElement?.parentElement?.getBoundingClientRect().width || 720;
      // 居中对齐时单边拖拽向两侧同步伸缩，按 2× 偏移倍率保持光标与边缘严格跟手
      const multiplier = align === 'center' ? 2 : 1;

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        resizeCleanupRef.current = null;
      };
      const onMove = (ev: PointerEvent) => {
        const delta = (ev.clientX - startX) * direction * multiplier;
        const nextPx = Math.max(80, Math.min(parentW, startW + delta));
        const pct = Math.max(15, Math.min(100, Math.round((nextPx / parentW) * 100)));
        setResizingWidth(`${pct}%`);
      };
      const onUp = (ev: PointerEvent) => {
        cleanup();
        const delta = (ev.clientX - startX) * direction * multiplier;
        const nextPx = Math.max(80, Math.min(parentW, startW + delta));
        const pct = Math.max(15, Math.min(100, Math.round((nextPx / parentW) * 100)));
        setResizingWidth(null);
        updateAttributes({ width: pct >= 98 ? '' : `${pct}%` });
      };
      const onCancel = () => {
        cleanup();
        setResizingWidth(null);
      };
      resizeCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    };

    const effectiveWidth = resizingWidth ?? (width || undefined);
    let justifyClass = 'justify-start';
    let toolbarAlignClass = 'left-2';
    if (align === 'center') {
      justifyClass = 'justify-center';
      toolbarAlignClass = 'left-1/2 -translate-x-1/2';
    } else if (align === 'right') {
      justifyClass = 'justify-end';
      toolbarAlignClass = 'right-2';
    }

    return (
      <NodeViewWrapper className={`my-3 flex ${justifyClass}`} contentEditable={false}>
        <figure
          ref={figureRef}
          onMouseEnter={syncToolbarPlacement}
          className="relative inline-block max-w-full group"
          style={{ width: effectiveWidth }}
        >
          {/* 选中或悬停时将玻璃操作条外置到图片上方（首行空间不足时自动翻至下方），绝不遮挡小图内容 */}
          <div
            className={`absolute ${toolbarBelow ? 'top-full pt-1.5' : 'bottom-full pb-1.5'} ${toolbarAlignClass} z-20 transition-opacity duration-150 ${
              selected
                ? 'opacity-100'
                : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto'
            }`}
          >
          <div className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded-[9px] ap-glass-float whitespace-nowrap">
            {(['left', 'center', 'right'] as const).map((a) => {
              const active = align === a;
              return (
                <button
                  key={a}
                  type="button"
                  onClick={() => updateAttributes({ align: a === 'left' ? '' : a })}
                  className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)]"
                  style={{
                    color: active ? 'var(--accent)' : 'var(--text-2)',
                    background: active ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  {a === 'left' && <AlignLeft className="w-3.5 h-3.5" />}
                  {a === 'center' && <AlignCenter className="w-3.5 h-3.5" />}
                  {a === 'right' && <AlignRight className="w-3.5 h-3.5" />}
                </button>
              );
            })}
            <span className="w-px h-3.5 mx-0.5" style={{ background: 'var(--hairline)' }} />
            {(['35%', '60%', '100%'] as const).map((preset) => {
              const normalizedPreset = preset === '100%' ? '' : preset;
              const active = width === normalizedPreset;
              return (
                <button
                  key={preset}
                  type="button"
                  onClick={() => updateAttributes({ width: normalizedPreset })}
                  className="px-1.5 h-6 rounded-[5px] text-[10.5px] font-medium hover:bg-[var(--bg-subtle)]"
                  style={{
                    color: active ? 'var(--accent)' : 'var(--text-2)',
                    background: active ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  {preset}
                </button>
              );
            })}
            <span className="w-px h-3.5 mx-0.5" style={{ background: 'var(--hairline)' }} />
            <button
              type="button"
              onClick={() => {
                if (!editingCaption) {
                  prevCaptionRef.current = title;
                }
                setEditingCaption((v) => !v);
              }}
              className="px-1.5 h-6 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle)]"
              style={{ color: editingCaption || title ? 'var(--accent)' : 'var(--text-2)' }}
            >
              {zh ? '图注' : 'Caption'}
            </button>
            <button
              type="button"
              onClick={() => mediaActionsRef.current.onLightbox?.(src)}
              className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--text-2)' }}
              title={zh ? '大图预览' : 'Preview'}
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            {isExternalUrl && mediaActionsRef.current.onLocalizeExternalImage && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => {
                  setBusyAction(true);
                  void mediaActionsRef.current
                    .onLocalizeExternalImage?.(mdSrc, (nextMdSrc, nextDataUrl) => {
                      updateAttributes({ mdSrc: nextMdSrc, src: nextDataUrl });
                    })
                    .finally(() => setBusyAction(false));
                }}
                className="inline-flex items-center gap-1 px-1.5 h-6 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                style={{ color: 'var(--accent)' }}
                title={zh ? '下载并转存至本地附件目录' : 'Save external image to workspace'}
              >
                <Download className="w-3 h-3" />
                <span>{zh ? '存本地' : 'Localize'}</span>
              </button>
            )}
            {mediaActionsRef.current.onOcrImage && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => {
                  setBusyAction(true);
                  void mediaActionsRef.current
                    .onOcrImage?.(src, mdSrc)
                    .finally(() => setBusyAction(false));
                }}
                className="inline-flex items-center gap-1 px-1.5 h-6 rounded-[5px] text-[11px] hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                style={{ color: 'var(--text-2)' }}
                title={zh ? '离线提取图片中的文字' : 'Extract text via offline OCR'}
              >
                <ScanText className="w-3 h-3" />
                <span>{zh ? '提字' : 'OCR'}</span>
              </button>
            )}
          </div>
          </div>

          <div className="relative inline-block max-w-full">
            <img
              ref={imgRef}
              src={src}
              alt={alt}
              title={title || undefined}
              data-md-src={mdSrc}
              data-width={width || undefined}
              data-align={align || undefined}
              onDoubleClick={() => mediaActionsRef.current.onLightbox?.(src)}
              className="block max-w-full rounded-[10px] border border-[var(--hairline-soft)] m-0"
              style={{
                width: effectiveWidth ? '100%' : undefined,
                maxHeight: effectiveWidth ? 'none' : '440px',
                outline: selected ? '2px solid var(--accent)' : 'none',
              }}
            />
            {/* 拖拽缩放实时宽度百分比气泡 */}
            {resizingWidth && (
              <div
                className="pointer-events-none absolute top-2.5 left-1/2 -translate-x-1/2 px-2 py-0.5 rounded-full text-[11px] font-mono font-semibold tabular-nums shadow-md"
                style={{ background: 'rgba(15, 23, 42, 0.82)', color: '#fff' }}
              >
                {resizingWidth}
              </div>
            )}
            {/* 左右边缘 16px 宽透明热区拖拽缩放手柄（视觉保持精致细条，手抓面积提升 2.6×） */}
            <div
              onPointerDown={(e) => startResize(e, -1)}
              className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-4 h-14 inline-flex items-center justify-center cursor-ew-resize opacity-0 group-hover:opacity-95 transition-opacity"
              title={zh ? '拖动调整宽度' : 'Drag to resize'}
            >
              <span
                className="w-1.5 h-10 rounded-full shadow-sm"
                style={{ background: 'var(--accent)' }}
              />
            </div>
            <div
              onPointerDown={(e) => startResize(e, 1)}
              className="absolute -right-1.5 top-1/2 -translate-y-1/2 w-4 h-14 inline-flex items-center justify-center cursor-ew-resize opacity-0 group-hover:opacity-95 transition-opacity"
              title={zh ? '拖动调整宽度' : 'Drag to resize'}
            >
              <span
                className="w-1.5 h-10 rounded-full shadow-sm"
                style={{ background: 'var(--accent)' }}
              />
            </div>
          </div>

          {(editingCaption || title) && (
            <figcaption className="mt-1.5 text-center">
              {editingCaption ? (
                <input
                  type="text"
                  value={title}
                  onChange={(e) => updateAttributes({ title: e.target.value })}
                  onBlur={() => setEditingCaption(false)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      setEditingCaption(false);
                      restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      updateAttributes({ title: prevCaptionRef.current });
                      setEditingCaption(false);
                      restoreEditorFocusFromNode(editor, getPos, node.nodeSize, 'after');
                    }
                  }}
                  placeholder={zh ? '输入图片说明…' : 'Image caption…'}
                  autoFocus
                  className="ap-input px-2 py-0.5 text-[12px] text-center w-full max-w-[360px]"
                />
              ) : (
                <span
                  onClick={() => {
                    prevCaptionRef.current = title;
                    setEditingCaption(true);
                  }}
                  className="text-[12px] cursor-text"
                  style={{ color: 'var(--text-3)' }}
                >
                  {title}
                </span>
              )}
            </figcaption>
          )}
        </figure>
      </NodeViewWrapper>
    );
  };
}

/** 创建支持便携相对路径、拖拽调宽、对齐、图注与原生提字的图片扩展 */
export function createDocImageExtension(mediaActionsRef: { current: DocEditorMediaActions }) {
  return Image.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        mdSrc: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-md-src') || el.getAttribute('src'),
          renderHTML: (attrs) => (attrs.mdSrc ? { 'data-md-src': attrs.mdSrc } : {}),
        },
        title: {
          default: null,
          parseHTML: (el) => el.getAttribute('title') || null,
          renderHTML: (attrs) => (attrs.title ? { title: attrs.title } : {}),
        },
        width: {
          default: '',
          parseHTML: (el) => el.getAttribute('data-width') || '',
          renderHTML: (attrs) =>
            attrs.width ? { 'data-width': attrs.width, style: `width:${attrs.width}` } : {},
        },
        align: {
          default: '',
          parseHTML: (el) => el.getAttribute('data-align') || '',
          renderHTML: (attrs) => (attrs.align ? { 'data-align': attrs.align } : {}),
        },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(createDocImageNodeView(mediaActionsRef), {
        stopEvent: shouldStopNodeViewEvent,
      });
    },
  });
}

/** 从外层 `.tableWrapper[data-col-align]` 解析当前单元格所属列的对齐方式 */
function resolveCellAlignFromWrapper(el: HTMLElement): string | null {
  const inlineAlign = el.style?.textAlign || el.getAttribute('data-text-align');
  if (inlineAlign === 'left' || inlineAlign === 'center' || inlineAlign === 'right') {
    return inlineAlign;
  }
  const tr = el.parentElement;
  if (!tr) return null;
  const colIdx = Array.from(tr.children).indexOf(el);
  if (colIdx < 0) return null;
  const wrapper = el.closest('.tableWrapper');
  const rawAligns = wrapper?.getAttribute('data-col-align');
  if (!rawAligns) return null;
  const align = rawAligns.split(',')[colIdx]?.trim();
  if (align === 'left' || align === 'center' || align === 'right') return align;
  return null;
}

/** 支持列对齐属性 (`textAlign`) 的表头单元格扩展 */
export const DocTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      textAlign: {
        default: null,
        parseHTML: (el) => resolveCellAlignFromWrapper(el as HTMLElement),
        renderHTML: (attrs) =>
          attrs.textAlign
            ? { 'data-text-align': attrs.textAlign, style: `text-align:${attrs.textAlign}` }
            : {},
      },
    };
  },
});

/** 支持列对齐属性 (`textAlign`) 的正文单元格扩展 */
export const DocTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      textAlign: {
        default: null,
        parseHTML: (el) => resolveCellAlignFromWrapper(el as HTMLElement),
        renderHTML: (attrs) =>
          attrs.textAlign
            ? { 'data-text-align': attrs.textAlign, style: `text-align:${attrs.textAlign}` }
            : {},
      },
    };
  },
});

/** 判定当前位置是否处于代码块或行内代码内，避免内联 Markdown 规则误伤源码内容 */
function isInsideCodeContext(state: Editor['state'], pos: number): boolean {
  const $pos = state.doc.resolve(Math.max(0, Math.min(state.doc.content.size, pos)));
  if ($pos.parent.type.name === 'codeBlock') return true;
  const codeMark = state.schema.marks.code;
  if (!codeMark) return false;
  return $pos.marks().some((m) => m.type === codeMark);
}

/** 构造支持紧邻中文与标点触发的行内标记输入规则（自动跳过代码块与转义反斜杠，并在末尾重置延续标记） */
function createCjkMarkInputRule(find: RegExp, markName: string): InputRule {
  return new InputRule({
    find,
    handler: ({ state, range, match }) => {
      const lead = match[1] || '';
      const inner = match[2] || '';
      if (!inner) return null;
      const start = range.from + lead.length;
      const end = range.to;
      if (isInsideCodeContext(state, start)) return null;
      const markType = state.schema.marks[markName];
      if (!markType) return null;
      const tr = state.tr;
      tr.replaceWith(start, end, state.schema.text(inner, [markType.create()]));
      tr.removeStoredMark(markType);
    },
  });
}

/**
 * 知识库全量中文友好智能输入规则扩展：
 * - 中文句中无前导空格即时触发加粗/斜体/删除线/高亮/行内代码/上下标；
 * - 支持行内数学公式 `$...$`、块级公式 `$$ `、链接 `[文](链)`、五色提示块 `> [!NOTE] ` 与一步直出任务清单 `- [ ] `；
 * - 完整保留 `:rocket:` 表情短码补全。
 */
export const DocSmartInputRules = Extension.create({
  name: 'anchorDocSmartInputRules',
  priority: 120,
  addInputRules() {
    return [
      // 1. 中文无缝行内格式（无需前导空格，严格避免 ** 误触 * 与 ~~ 误触 ~）
      createCjkMarkInputRule(/(^|[^*\\])\*\*([^*\s\n](?:[^*\n]*[^*\s\n])?)\*\*$/, 'bold'),
      createCjkMarkInputRule(/(^|[^_\\A-Za-z0-9])__([^_\s\n](?:[^_\n]*[^_\s\n])?)__$/, 'bold'),
      createCjkMarkInputRule(/(^|[^*\\])\*([^*\s\n](?:[^*\n]*[^*\s\n])?)\*$/, 'italic'),
      createCjkMarkInputRule(/(^|[^_\\A-Za-z0-9])_([^_\s\n](?:[^_\n]*[^_\s\n])?)_$/, 'italic'),
      createCjkMarkInputRule(/(^|[^~\\])~~([^~\s\n](?:[^~\n]*[^~\s\n])?)~~$/, 'strike'),
      createCjkMarkInputRule(/(^|[^=\\])==([^=\s\n](?:[^=\n]*[^=\s\n])?)==$/, 'highlight'),
      createCjkMarkInputRule(/(^|[^`\\])`([^`\n]+)`$/, 'code'),
      createCjkMarkInputRule(/(^|[^\^\\])\^([^\^\s\n]+)\^$/, 'superscript'),
      createCjkMarkInputRule(/(^|[^~\\])~([^~\s\n]+)~$/, 'subscript'),

      // 2. 行内数学公式 `$...$`（严格排除货币数字如 $10、$9.99 与首尾空格）
      new InputRule({
        find: /(^|[^$\\])\$([^$\n]+)\$$/,
        handler: ({ state, range, match }) => {
          const lead = match[1] || '';
          const latex = match[2] || '';
          if (!latex || /^\s|\s$/.test(latex) || /^\d+(?:[.,]\d+)?$/.test(latex)) {
            return null;
          }
          const start = range.from + lead.length;
          if (isInsideCodeContext(state, start)) return null;
          const mathInlineType = state.schema.nodes.mathInline;
          if (!mathInlineType) return null;
          state.tr.replaceWith(start, range.to, mathInlineType.create({ latex }));
        },
      }),

      // 3. 块级数学公式 `$$ `（行首键入立即切入可编辑公式块）
      new InputRule({
        find: /^\$\$\s$/,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.name !== 'paragraph' || $from.depth !== 1) return null;
          const mathBlockType = state.schema.nodes.mathBlock;
          if (!mathBlockType) return null;
          state.tr.replaceWith(
            $from.before(1),
            $from.after(1),
            mathBlockType.create({ latex: '', autoEdit: true }),
          );
        },
      }),

      // 4. 行内链接 `[文字](地址)`（校验安全协议后生成链接并取消延续标记）
      new InputRule({
        find: /(^|[^!\\])\[([^\]\n]+)\]\(([^)\s\n]+)\)$/,
        handler: ({ state, range, match }) => {
          const lead = match[1] || '';
          const label = match[2] || '';
          const rawHref = match[3] || '';
          if (!label || !rawHref) return null;
          const start = range.from + lead.length;
          if (isInsideCodeContext(state, start)) return null;
          const sanitized = sanitizeMarkdownHref(rawHref);
          if (!sanitized) return null;
          const linkType = state.schema.marks.link;
          if (!linkType) return null;
          const tr = state.tr;
          tr.replaceWith(
            start,
            range.to,
            state.schema.text(label, [linkType.create({ href: sanitized.href })]),
          );
          tr.removeStoredMark(linkType);
        },
      }),

      // 5. 五色高亮提示块：支持在引用块内输入 `[!NOTE] ` 或段首直接输入 `> [!NOTE] `
      new InputRule({
        find: /^(?:>\s*)?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s$/i,
        handler: ({ state, range, match }) => {
          const kind = (match[1] || 'note').toLowerCase() as CalloutType;
          const calloutType = state.schema.nodes.callout;
          const paraType = state.schema.nodes.paragraph;
          if (!calloutType || !paraType) return null;
          const $from = state.doc.resolve(range.from);
          // 情形 A：刚输入 `> ` 已进入 blockquote，此时再输入 `[!NOTE] ` 整块升格为 callout（保留后续已有段落）
          for (let d = $from.depth; d >= 1; d -= 1) {
            if ($from.node(d).type.name === 'blockquote') {
              const bqNode = $from.node(d);
              const bStart = $from.before(d);
              const bEnd = $from.after(d);
              const keptChildren = [paraType.create()];
              for (let c = 1; c < bqNode.childCount; c += 1) {
                keptChildren.push(bqNode.child(c));
              }
              const calloutNode = calloutType.create(
                { calloutType: kind, title: '' },
                keptChildren,
              );
              const tr = state.tr.replaceWith(bStart, bEnd, calloutNode);
              tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, bStart + 2)), 1));
              return;
            }
          }
          // 情形 B：直接在顶层段落输入 `> [!NOTE] `
          if ($from.parent.type.name === 'paragraph' && $from.depth === 1) {
            const pStart = $from.before(1);
            const pEnd = $from.after(1);
            const calloutNode = calloutType.create(
              { calloutType: kind, title: '' },
              paraType.create(),
            );
            const tr = state.tr.replaceWith(pStart, pEnd, calloutNode);
            tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, pStart + 2)), 1));
          }
        },
      }),

      // 6A. 一步直出任务清单 `- [ ] ` / `- [x] `（粘贴或连打未先触发无序列表时直接转换）
      new InputRule({
        find: /^\s*[-*+]\s+\[([ xX]?)\]\s$/,
        handler: ({ state, range, match }) => {
          const checked = (match[1] || '').toLowerCase() === 'x';
          const taskListType = state.schema.nodes.taskList;
          const taskItemType = state.schema.nodes.taskItem;
          const paraType = state.schema.nodes.paragraph;
          if (!taskListType || !taskItemType || !paraType) return null;
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.name !== 'paragraph' || $from.depth !== 1) return null;
          const pStart = $from.before(1);
          const pEnd = $from.after(1);
          const listNode = taskListType.create(null, [
            taskItemType.create({ checked }, paraType.create()),
          ]);
          const tr = state.tr.replaceWith(pStart, pEnd, listNode);
          tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, pStart + 3)), 1));
        },
      }),

      // 6B. 逐字输入 `- ` + `[ ] `（或直接 `[ ] `）：若外层刚转为无序列表，平级替换为任务清单杜绝嵌套
      new InputRule({
        find: /^\s*\[([ xX]?)\]\s$/,
        handler: ({ state, range, match }) => {
          const checked = (match[1] || '').toLowerCase() === 'x';
          const taskListType = state.schema.nodes.taskList;
          const taskItemType = state.schema.nodes.taskItem;
          const paraType = state.schema.nodes.paragraph;
          if (!taskListType || !taskItemType || !paraType) return null;
          const $from = state.doc.resolve(range.from);
          if ($from.parent.type.name !== 'paragraph') return null;

          // 情形 A：刚手打 `- ` 被转成 bulletList > listItem > paragraph，平级拆出并转为 taskList
          if (
            $from.depth >= 3 &&
            $from.node($from.depth - 1).type.name === 'listItem' &&
            $from.node($from.depth - 2).type.name === 'bulletList'
          ) {
            const bulletDepth = $from.depth - 2;
            const bulletNode = $from.node(bulletDepth);
            const itemIndex = $from.index(bulletDepth);
            const bulletStart = $from.before(bulletDepth);
            const bulletEnd = $from.after(bulletDepth);

            const beforeItems = [];
            const afterItems = [];
            for (let i = 0; i < bulletNode.childCount; i += 1) {
              if (i < itemIndex) beforeItems.push(bulletNode.child(i));
              else if (i > itemIndex) afterItems.push(bulletNode.child(i));
            }
            const taskListNode = taskListType.create(null, [
              taskItemType.create({ checked }, paraType.create()),
            ]);
            const replacements = [];
            let taskStartOffset = bulletStart;
            if (beforeItems.length > 0) {
              const beforeBullet = bulletNode.type.create(bulletNode.attrs, beforeItems);
              replacements.push(beforeBullet);
              taskStartOffset += beforeBullet.nodeSize;
            }
            replacements.push(taskListNode);
            if (afterItems.length > 0) {
              replacements.push(bulletNode.type.create(bulletNode.attrs, afterItems));
            }
            const tr = state.tr.replaceWith(bulletStart, bulletEnd, replacements);
            tr.setSelection(
              TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, taskStartOffset + 3)), 1),
            );
            return;
          }

          // 情形 B：顶层空段落直接输入 `[ ] ` / `[x] `
          if ($from.depth === 1) {
            const pStart = $from.before(1);
            const pEnd = $from.after(1);
            const listNode = taskListType.create(null, [
              taskItemType.create({ checked }, paraType.create()),
            ]);
            const tr = state.tr.replaceWith(pStart, pEnd, listNode);
            tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, pStart + 3)), 1));
          }
        },
      }),

      // 7. `:rocket:` 表情短码自动补全（严守前导空白/行首边界防误伤 `foo:key:bar`）
      new InputRule({
        find: /(^|[\s(>\[（【，。！？；：]):([a-z0-9_+-]+):$/i,
        handler: ({ state, range, match }) => {
          const lead = match[1] || '';
          const code = (match[2] || '').toLowerCase();
          const emoji = EMOJI_SHORTCODES[code];
          if (!emoji) return null;
          state.tr.insertText(`${lead}${emoji}`, range.from, range.to);
        },
      }),
    ];
  },
});
