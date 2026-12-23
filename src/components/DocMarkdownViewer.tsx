import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, ScanText, X, ZoomIn, ZoomOut } from 'lucide-react';
import { buildHeadingAnchorLink } from '@/domain/docs';
import { markdownToHtml, sanitizeHref } from '@/domain/markdown';
import { normalizePoeticSkinId } from '@/domain/types';
import { getDict } from '@/i18n';
import {
  ensureDocumentCodeLanguages,
  getCodeLanguageLabel,
  highlightCodeToHtml,
  wrapCodeHtmlIntoLines,
} from '@/services/codeHighlight';
import { peekCachedMathHtml, renderMathToHtml } from '@/services/mathRender';
import {
  copyMermaidSvgAsPng,
  peekCachedMermaidSvg,
  renderMermaidToSvg,
  resolveCurrentSkinId,
  resolveCurrentThemeMode,
} from '@/services/mermaidRender';
import { storageApi } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';

export interface DocViewerFindHighlight {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  activeIndex?: number;
  /** 匹配定位滚动模式（默认 smooth；预览右栏传 auto 避免平滑动画与双向滚动锁冲突） */
  scrollBehavior?: ScrollBehavior;
  onMatchCountChange?: (count: number) => void;
}

interface DocMarkdownViewerProps {
  markdown: string;
  imageDataMap: Record<string, string>;
  onToggleTask?: (taskIndex: number) => void;
  /** 点击文档内相对 `.md` 链接或 `#章节锚点` 时触发应用内跳转 */
  onNavigateDocLink?: (href: string) => void;
  /** 阅读态划选文本变更时汇报当前选区内容，驱动精细字数统计 */
  onSelectionTextChange?: (selectedText: string) => void;
  /** 阅读态图片灯箱调用离线 OCR 提字的可选回调 */
  onOcrImage?: (src: string, mdSrc: string) => void | Promise<void>;
  /** 阅读态双击非交互正文区域快速切入编辑态的可选回调 */
  onRequestQuickEdit?: () => void;
  /** 可选文内查找高亮配置 */
  findHighlight?: DocViewerFindHighlight | null;
  /** 是否在渲染块输出 1-based data-source-line（仅分屏右栏启用，供黄铜航线精确定位） */
  includeSourceLines?: boolean;
  className?: string;
}

/** 根据查找配置构造安全正则表达式（与源码/所见即所得编辑器保持一致：ASCII 词首尾加边界，中文不做 \p{L} 排斥） */
function buildFindRegex(cfg: DocViewerFindHighlight): RegExp | null {
  const q = cfg.query;
  if (!q) return null;
  try {
    let pattern = cfg.regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (cfg.wholeWord) {
      if (!cfg.regex) {
        const prefix = /^[A-Za-z0-9_]/.test(q) ? '(?<![A-Za-z0-9_])' : '';
        const suffix = /[A-Za-z0-9_]$/.test(q) ? '(?![A-Za-z0-9_])' : '';
        pattern = `${prefix}(?:${pattern})${suffix}`;
      } else {
        pattern = `(?<![A-Za-z0-9_])(?:${pattern})(?![A-Za-z0-9_])`;
      }
    }
    const flags = cfg.caseSensitive ? 'gu' : 'giu';
    const re = new RegExp(pattern, flags);
    // 拦截可匹配空串的正则，避免遍历文本节点死循环
    if (re.test('')) return null;
    re.lastIndex = 0;
    return re;
  } catch {
    return null;
  }
}

/** 知识库专业阅读器：集成代码高亮卡片、视口懒加载 Mermaid、KaTeX 公式、列对齐、脚注气泡、文内跳转与查找高亮 */
export function DocMarkdownViewer({
  markdown,
  imageDataMap,
  onToggleTask,
  onNavigateDocLink,
  onSelectionTextChange,
  onOcrImage,
  onRequestQuickEdit,
  findHighlight,
  includeSourceLines = false,
  className = '',
}: DocMarkdownViewerProps) {
  const lang = useWorkbenchStore((s) => s.config.lang);
  const themePref = useWorkbenchStore((s) => s.config.theme);
  const uiSkin = useWorkbenchStore((s) => s.config.uiSkin);
  const activeSkin = normalizePoeticSkinId(uiSkin);
  const pushToast = useWorkbenchStore((s) => s.pushToast);
  const t = getDict(lang);
  const zh = lang !== 'en';
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lightboxRef = useRef<HTMLDivElement | null>(null);
  const [lightboxGallery, setLightboxGallery] = useState<
    Array<{ src: string; mdSrc: string; alt: string }>
  >([]);
  const [lightboxIndex, setLightboxIndex] = useState<number>(-1);
  const [lightboxSvg, setLightboxSvg] = useState<string | null>(null);
  const [lightboxZoom, setLightboxZoom] = useState(1);
  const [lightboxPan, setLightboxPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [lightboxPanning, setLightboxPanning] = useState(false);
  const lightboxPanDragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const lightboxDidPanRef = useRef(false);
  const lightboxPanResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hoverLinkHref, setHoverLinkHref] = useState<string | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [codeLangEpoch, setCodeLangEpoch] = useState(0);
  const [domThemeEpoch, setDomThemeEpoch] = useState(0);
  const [systemThemeEpoch, setSystemThemeEpoch] = useState(0);
  const [fnTooltip, setFnTooltip] = useState<{ text: string; top: number; left: number } | null>(
    null,
  );
  const lastFindSigRef = useRef<string>('');
  const hadSelectionRef = useRef(false);
  const onSelectionTextChangeRef = useRef(onSelectionTextChange);
  onSelectionTextChangeRef.current = onSelectionTextChange;

  const lightboxImg =
    lightboxIndex >= 0 && lightboxIndex < lightboxGallery.length
      ? lightboxGallery[lightboxIndex]
      : null;

  let lightboxCursor = 'zoom-in';
  if (lightboxPanning) {
    lightboxCursor = 'grabbing';
  } else if (lightboxZoom > 1) {
    lightboxCursor = 'grab';
  }

  const closeLightbox = () => {
    setLightboxIndex(-1);
    setLightboxGallery([]);
    setLightboxSvg(null);
    setLightboxZoom(1);
    setLightboxPan({ x: 0, y: 0 });
    setLightboxPanning(false);
    lightboxPanDragRef.current = null;
    lightboxDidPanRef.current = false;
  };

  /** 结束灯箱平移拖拽并在下个事件循环清空防误关标记，防止拖移松手关闭遮罩 */
  const finishLightboxPan = () => {
    lightboxPanDragRef.current = null;
    setLightboxPanning(false);
    if (lightboxDidPanRef.current) {
      if (lightboxPanResetTimerRef.current) clearTimeout(lightboxPanResetTimerRef.current);
      lightboxPanResetTimerRef.current = setTimeout(() => {
        lightboxPanResetTimerRef.current = null;
        lightboxDidPanRef.current = false;
      }, 0);
    }
  };

  useEffect(() => {
    return () => {
      if (lightboxPanResetTimerRef.current) {
        clearTimeout(lightboxPanResetTimerRef.current);
        lightboxPanResetTimerRef.current = null;
      }
    };
  }, []);

  // 文档内容变化或窗口失焦时清理残留的悬停链接微条与脚注气泡
  useEffect(() => {
    setHoverLinkHref(null);
    setFnTooltip(null);
  }, [markdown]);

  useEffect(() => {
    const clearHoverPopups = () => {
      setHoverLinkHref(null);
      setFnTooltip(null);
    };
    window.addEventListener('blur', clearHoverPopups);
    return () => window.removeEventListener('blur', clearHoverPopups);
  }, []);

  const isLightboxOpen = Boolean(lightboxImg) || Boolean(lightboxSvg);
  // 原生非被动 wheel 监听灯箱滚轮缩放，杜绝 React 19 根 passive 监听触发 preventDefault 失效警告
  useEffect(() => {
    if (!isLightboxOpen) return;
    const el = lightboxRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const step = e.deltaY < 0 ? 0.2 : -0.2;
      setLightboxZoom((prev) => {
        const clamped = Math.round(Math.max(0.5, Math.min(4, prev + step)) * 100) / 100;
        if (clamped <= 1) {
          setLightboxPan({ x: 0, y: 0 });
        }
        return clamped;
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [isLightboxOpen]);

  /** 调整灯箱缩放倍率（50% ~ 400%），复位至 <= 100% 时同步归零平移偏移 */
  const setClampedZoom = (nextZoom: number) => {
    const clamped = Math.round(Math.max(0.5, Math.min(4, nextZoom)) * 100) / 100;
    setLightboxZoom(clamped);
    if (clamped <= 1) {
      setLightboxPan({ x: 0, y: 0 });
    }
  };

  /** 在同篇多图画廊中切换上一张 / 下一张图片并复位缩放平移 */
  const stepLightboxGallery = (delta: -1 | 1) => {
    if (lightboxGallery.length <= 1) return;
    setLightboxIndex((prev) => (prev + delta + lightboxGallery.length) % lightboxGallery.length);
    setLightboxZoom(1);
    setLightboxPan({ x: 0, y: 0 });
  };

  useDialogA11y(Boolean(lightboxImg) || Boolean(lightboxSvg), closeLightbox);

  // 灯箱开启时支持 ← / → 切换同篇图片以及 +/-/0 快捷缩放
  useEffect(() => {
    if (!lightboxImg && !lightboxSvg) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (lightboxImg && lightboxGallery.length > 1) {
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          stepLightboxGallery(-1);
          return;
        }
        if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          stepLightboxGallery(1);
          return;
        }
      }
      if (ev.key === '+' || ev.key === '=') {
        ev.preventDefault();
        setClampedZoom(lightboxZoom + 0.25);
      } else if (ev.key === '-') {
        ev.preventDefault();
        setClampedZoom(lightboxZoom - 0.25);
      } else if (ev.key === '0') {
        ev.preventDefault();
        setClampedZoom(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightboxGallery.length, lightboxImg, lightboxSvg, lightboxZoom]);

  // 按需懒加载文档内用到的冷门代码高亮语言包，加载完成后自动重算代码高亮 HTML
  useEffect(() => {
    let cancelled = false;
    void ensureDocumentCodeLanguages(markdown).then((loadedAny) => {
      if (!cancelled && loadedAny) {
        setCodeLangEpoch((n) => n + 1);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [markdown]);

  // 监听根节点 data-theme / data-skin 属性真实变化再触发 Mermaid 重绘，避免读到旧主题
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setDomThemeEpoch((n) => n + 1);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-skin'],
    });
    return () => observer.disconnect();
  }, []);

  // 仅在原生「海月潮生」跟随系统明暗主题时监听操作系统深浅切换，触发 Mermaid 矢量图重绘
  useEffect(() => {
    if (
      activeSkin !== 'nautical' ||
      themePref !== 'system' ||
      typeof window === 'undefined' ||
      !window.matchMedia
    ) {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemThemeEpoch((n) => n + 1);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [activeSkin, themePref]);

  // 监听 document selectionchange，确保在阅读容器外点击或拖出松手取消选区时能可靠清零选区字数
  useEffect(() => {
    if (typeof document === 'undefined') return;
    let rafId: number | null = null;
    const onSelectionChange = () => {
      if (!onSelectionTextChangeRef.current) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const root = containerRef.current;
        const sel = window.getSelection();
        if (!root || !sel || sel.isCollapsed) {
          if (hadSelectionRef.current) {
            hadSelectionRef.current = false;
            onSelectionTextChangeRef.current?.('');
          }
          return;
        }
        const inside =
          (sel.anchorNode && root.contains(sel.anchorNode)) ||
          (sel.focusNode && root.contains(sel.focusNode));
        if (inside) {
          hadSelectionRef.current = true;
          onSelectionTextChangeRef.current?.(sel.toString());
        } else if (hadSelectionRef.current) {
          hadSelectionRef.current = false;
          onSelectionTextChangeRef.current?.('');
        }
      });
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => {
      document.removeEventListener('selectionchange', onSelectionChange);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  const html = useMemo(
    () =>
      markdownToHtml(markdown, {
        addHeadingIds: true,
        resolveImageSrc: (src) => imageDataMap[src] || src,
        highlightCode: highlightCodeToHtml,
        allowInternalLinks: true,
        renderImageCaptions: true,
        includeSourceLines,
        lang,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [markdown, imageDataMap, lang, codeLangEpoch, includeSourceLines],
  );

  // 增强代码块（语言标、折行、复制按钮与尾部换行对齐）、表格列对齐、KaTeX 公式与视口懒加载 Mermaid
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    let cancelled = false;
    const cleanups: Array<() => void> = [];

    // 1. 应用表格列对齐属性（从外层 .tableWrapper[data-col-align] 读取）
    const wrappers = Array.from(root.querySelectorAll('.tableWrapper[data-col-align]'));
    for (const wrap of wrappers) {
      const aligns = (wrap.getAttribute('data-col-align') || '').split(',');
      const rows = Array.from(wrap.querySelectorAll('tr'));
      for (const row of rows) {
        const cells = Array.from(row.children) as HTMLElement[];
        cells.forEach((cell, idx) => {
          const a = aligns[idx]?.trim();
          if (a === 'left' || a === 'center' || a === 'right') {
            cell.style.textAlign = a;
          }
        });
      }
    }

    // 2. 增强围栏代码块（普通代码加工具条，Mermaid 块接入视口懒加载矢量渲染）
    const pres = Array.from(root.querySelectorAll('pre'));
    const observers: IntersectionObserver[] = [];

    for (const pre of pres) {
      if (pre.querySelector('.ap-code-copy-btn') || pre.dataset.mermaidEnhanced === '1') continue;
      const codeEl = pre.querySelector('code');
      const rawCode = codeEl?.textContent || '';
      const langClass = codeEl?.className.match(/language-([^\s]+)/)?.[1] || '';

      if (langClass.toLowerCase() === 'mermaid') {
        pre.dataset.mermaidEnhanced = '1';
        const card = document.createElement('div');
        card.className = 'ap-mermaid-card';

        const header = document.createElement('div');
        header.className = 'ap-code-card-header';
        const titleSpan = document.createElement('span');
        titleSpan.textContent = 'Mermaid';
        titleSpan.style.cssText = 'color:var(--text-2);font-family:ui-monospace,monospace;';
        header.appendChild(titleSpan);

        const actions = document.createElement('div');
        actions.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.textContent = zh ? '源码' : 'Code';
        toggleBtn.style.cssText =
          'padding:2px 7px;border-radius:5px;background:var(--bg-card);border:1px solid var(--hairline);color:var(--text-2);cursor:pointer;font-size:11px;';

        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.textContent = zh ? '放大' : 'Zoom';
        zoomBtn.style.cssText = toggleBtn.style.cssText;

        const copyPngBtn = document.createElement('button');
        copyPngBtn.type = 'button';
        copyPngBtn.textContent = zh ? '复制图片' : 'Copy PNG';
        copyPngBtn.style.cssText = toggleBtn.style.cssText;

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.textContent = t.kbCodeCopy;
        copyBtn.style.cssText = toggleBtn.style.cssText;

        actions.appendChild(toggleBtn);
        actions.appendChild(zoomBtn);
        actions.appendChild(copyPngBtn);
        actions.appendChild(copyBtn);
        header.appendChild(actions);

        const stage = document.createElement('div');
        stage.className = 'ap-mermaid-stage';

        // 优先同步读取 LRU 缓存，命中时直接填充 SVG 彻底消除分屏编辑闪烁
        const initialTheme = resolveCurrentThemeMode();
        const initialSkin = resolveCurrentSkinId();
        const initialCachedSvg = peekCachedMermaidSvg(rawCode, initialTheme, initialSkin);
        let renderedSvg = '';
        if (initialCachedSvg !== null) {
          renderedSvg = initialCachedSvg;
          stage.innerHTML = initialCachedSvg;
        } else {
          stage.textContent = zh ? '加载图表中…' : 'Rendering diagram…';
          stage.style.color = 'var(--text-4)';
          stage.style.fontSize = '12px';
        }

        const sourcePre = document.createElement('pre');
        sourcePre.style.display = 'none';
        sourcePre.style.margin = '0';
        sourcePre.style.border = '0';
        const sourceCode = document.createElement('code');
        sourceCode.textContent = rawCode;
        sourcePre.appendChild(sourceCode);

        card.appendChild(header);
        card.appendChild(stage);
        card.appendChild(sourcePre);

        let showingSource = false;

        const onToggle = (ev: MouseEvent) => {
          ev.stopPropagation();
          showingSource = !showingSource;
          stage.style.display = showingSource ? 'none' : 'flex';
          sourcePre.style.display = showingSource ? 'block' : 'none';
          if (showingSource) {
            toggleBtn.textContent = zh ? '图表' : 'Diagram';
          } else {
            toggleBtn.textContent = zh ? '源码' : 'Code';
          }
        };
        const onZoom = (ev: MouseEvent) => {
          ev.stopPropagation();
          if (renderedSvg) {
            setLightboxIndex(-1);
            setLightboxGallery([]);
            setLightboxZoom(1);
            setLightboxPan({ x: 0, y: 0 });
            setLightboxSvg(renderedSvg);
          }
        };
        const onCopyPng = (ev: MouseEvent) => {
          ev.stopPropagation();
          if (!renderedSvg) return;
          void copyMermaidSvgAsPng(renderedSvg, resolveCurrentThemeMode(), resolveCurrentSkinId())
            .then((kind) => {
              let msg = zh ? '已复制 SVG 源码' : 'Copied SVG markup';
              if (kind === 'png') {
                msg = zh ? '已复制高清 PNG 图表' : 'Copied PNG diagram';
              }
              pushToast(msg, 'ok');
            })
            .catch(() => {
              pushToast(zh ? '复制图表图片失败' : 'Failed to copy diagram image', 'err');
            });
        };
        const onCopy = (ev: MouseEvent) => {
          ev.stopPropagation();
          void navigator.clipboard?.writeText(rawCode).then(() => {
            pushToast(t.kbCodeCopied, 'ok');
          });
        };
        toggleBtn.addEventListener('click', onToggle);
        zoomBtn.addEventListener('click', onZoom);
        copyPngBtn.addEventListener('click', onCopyPng);
        copyBtn.addEventListener('click', onCopy);

        const parent = pre.parentNode;
        if (parent) {
          parent.insertBefore(card, pre);
          pre.style.display = 'none';
        }

        const renderNow = () => {
          const activeTheme = resolveCurrentThemeMode();
          const currentSkin = resolveCurrentSkinId();
          const cached = peekCachedMermaidSvg(rawCode, activeTheme, currentSkin);
          if (cached !== null) {
            renderedSvg = cached;
            stage.innerHTML = cached;
            return;
          }
          void renderMermaidToSvg(rawCode, activeTheme, currentSkin).then((res) => {
            if (cancelled) return;
            if (res.error) {
              stage.textContent = res.error;
              stage.style.color = 'var(--status-red)';
            } else if (res.svg) {
              renderedSvg = res.svg;
              stage.innerHTML = res.svg;
            }
          });
        };

        if (initialCachedSvg === null) {
          if (typeof IntersectionObserver !== 'undefined') {
            const io = new IntersectionObserver(
              (entries) => {
                if (entries.some((e) => e.isIntersecting)) {
                  io.disconnect();
                  renderNow();
                }
              },
              { rootMargin: '180px' },
            );
            io.observe(card);
            observers.push(io);
          } else {
            renderNow();
          }
        }

        cleanups.push(() => {
          toggleBtn.removeEventListener('click', onToggle);
          zoomBtn.removeEventListener('click', onZoom);
          copyPngBtn.removeEventListener('click', onCopyPng);
          copyBtn.removeEventListener('click', onCopy);
          card.remove();
          pre.style.display = '';
          delete pre.dataset.mermaidEnhanced;
        });
        continue;
      }

      if (pre.dataset.codeCardEnhanced === '1') continue;
      pre.dataset.codeCardEnhanced = '1';

      // 按逻辑行包裹 `.ap-code-line` 以支持折行续行缩进，并在尾部空行保留 `<br>` 与 ProseMirror 高度对齐
      const origCodeHtml = codeEl ? codeEl.innerHTML : null;
      if (codeEl && origCodeHtml !== null) {
        codeEl.innerHTML = wrapCodeHtmlIntoLines(origCodeHtml);
        if (rawCode === '' || rawCode.endsWith('\n')) {
          const lastLine = codeEl.lastElementChild;
          if (lastLine) {
            const trailingBreak = document.createElement('br');
            trailingBreak.className = 'ap-code-trailing-break';
            trailingBreak.setAttribute('aria-hidden', 'true');
            lastLine.appendChild(trailingBreak);
          }
        }
      }

      const card = document.createElement('div');
      card.className = 'ap-code-card';

      const header = document.createElement('div');
      header.className = 'ap-code-card-header';

      const langSpan = document.createElement('span');
      if (langClass) {
        langSpan.textContent = getCodeLanguageLabel(langClass);
      } else {
        langSpan.textContent = zh ? '纯文本' : 'Plain Text';
      }
      langSpan.style.cssText = 'color:var(--code-operator);font-family:ui-monospace,monospace;';
      header.appendChild(langSpan);

      const actions = document.createElement('div');
      actions.style.cssText = 'display:inline-flex;align-items:center;gap:6px;';

      // 按钮配色基于代码卡前景色派生，兼顾浅色代码卡与「茂林修竹」「红炉点雪」深色代码卡
      const actionBtnStyle =
        'padding:2px 6px;border-radius:5px;background:color-mix(in srgb, var(--code-fg) 8%, transparent);border:1px solid color-mix(in srgb, var(--code-fg) 18%, transparent);color:var(--code-operator);cursor:pointer;font-size:11px;';

      const lineBtn = document.createElement('button');
      lineBtn.type = 'button';
      lineBtn.textContent = '#';
      lineBtn.title = zh ? '显示/隐藏行号（开启时自动切换为横向滚动对齐）' : 'Toggle line numbers';
      lineBtn.style.cssText = actionBtnStyle;

      const wrapBtn = document.createElement('button');
      wrapBtn.type = 'button';
      wrapBtn.textContent = zh ? '折行' : 'Wrap';
      wrapBtn.style.cssText = actionBtnStyle;
      wrapBtn.style.color = 'var(--code-keyword)';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.textContent = t.kbCodeCopy;
      copyBtn.style.cssText =
        'padding:2px 7px;border-radius:5px;background:color-mix(in srgb, var(--code-fg) 8%, transparent);border:1px solid color-mix(in srgb, var(--code-fg) 18%, transparent);color:var(--code-fg);cursor:pointer;font-size:11px;';

      actions.appendChild(lineBtn);
      actions.appendChild(wrapBtn);
      actions.appendChild(copyBtn);
      header.appendChild(actions);

      const body = document.createElement('div');
      body.className = 'ap-code-card-body';

      const gutter = document.createElement('div');
      gutter.className = 'ap-code-gutter';
      gutter.style.display = 'none';
      gutter.setAttribute('aria-hidden', 'true');

      const origParent = pre.parentNode;
      if (origParent) {
        origParent.insertBefore(card, pre);
        body.appendChild(gutter);
        body.appendChild(pre);
        card.appendChild(header);
        card.appendChild(body);
      }

      let showLines = false;
      let wrapOn = true;

      const syncCodeLayoutButtons = () => {
        if (showLines) {
          // 尾部空行已由 trailingBreak 占位显示，行号与编辑态一致按完整行数计算
          const count = Math.max(1, rawCode.split('\n').length);
          const nums: string[] = [];
          for (let n = 1; n <= count; n += 1) nums.push(String(n));
          gutter.textContent = nums.join('\n');
          gutter.style.whiteSpace = 'pre';
          gutter.style.display = 'block';
          lineBtn.style.color = 'var(--code-keyword)';
        } else {
          gutter.style.display = 'none';
          lineBtn.style.color = 'var(--code-operator)';
        }
        if (wrapOn) {
          pre.classList.remove('ap-code-nowrap');
          wrapBtn.style.color = 'var(--code-keyword)';
        } else {
          pre.classList.add('ap-code-nowrap');
          wrapBtn.style.color = 'var(--code-operator)';
        }
      };

      const onLineClick = (ev: MouseEvent) => {
        ev.stopPropagation();
        showLines = !showLines;
        if (showLines) {
          wrapOn = false;
        }
        syncCodeLayoutButtons();
      };
      const onWrapClick = (ev: MouseEvent) => {
        ev.stopPropagation();
        wrapOn = !wrapOn;
        if (wrapOn) {
          showLines = false;
        }
        syncCodeLayoutButtons();
      };
      const onCopyClick = (ev: MouseEvent) => {
        ev.stopPropagation();
        void navigator.clipboard?.writeText(rawCode).then(() => {
          copyBtn.textContent = t.kbCodeCopied;
          pushToast(t.kbCodeCopied, 'ok');
          setTimeout(() => {
            copyBtn.textContent = t.kbCodeCopy;
          }, 1400);
        });
      };

      lineBtn.addEventListener('click', onLineClick);
      wrapBtn.addEventListener('click', onWrapClick);
      copyBtn.addEventListener('click', onCopyClick);

      cleanups.push(() => {
        lineBtn.removeEventListener('click', onLineClick);
        wrapBtn.removeEventListener('click', onWrapClick);
        copyBtn.removeEventListener('click', onCopyClick);
        if (codeEl && origCodeHtml !== null) {
          codeEl.innerHTML = origCodeHtml;
        }
        pre.classList.remove('ap-code-nowrap');
        if (card.parentNode) {
          card.parentNode.insertBefore(pre, card);
          card.remove();
        }
        delete pre.dataset.codeCardEnhanced;
      });
    }

    // 3. 按需异步渲染块级与行内 KaTeX 数学公式
    const mathBlocks = Array.from(root.querySelectorAll<HTMLElement>('[data-type="mathBlock"]'));
    const mathInlines = Array.from(root.querySelectorAll<HTMLElement>('[data-type="mathInline"]'));
    for (const el of mathBlocks) {
      const latex = el.getAttribute('data-latex') || '';
      if (!latex) continue;
      const cached = peekCachedMathHtml(latex, true);
      if (cached !== null) {
        el.innerHTML = cached;
      } else {
        void renderMathToHtml(latex, true).then((res) => {
          if (!cancelled && res.html) el.innerHTML = res.html;
        });
      }
    }
    for (const el of mathInlines) {
      const latex = el.getAttribute('data-latex') || '';
      if (!latex) continue;
      const cached = peekCachedMathHtml(latex, false);
      if (cached !== null) {
        el.innerHTML = cached;
      } else {
        void renderMathToHtml(latex, false).then((res) => {
          if (!cancelled && res.html) el.innerHTML = res.html;
        });
      }
    }

    // 3.5 阅读态全级别章节折叠手柄（H1~H6）与悬停 `#` 锚点复制按钮
    const headings = Array.from(root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'));
    const headingLevelOf = (el: Element): number => {
      const match = el.tagName.match(/^H([1-6])$/i);
      return match ? Number(match[1]) : 99;
    };
    const foldedHeadingSet = new Set<HTMLElement>();

    /** 重新计算受任意已折叠标题影响的后续兄弟块显隐状态 */
    const recomputeFoldedBlocks = () => {
      const children = Array.from(root.children) as HTMLElement[];
      let activeFoldLevel: number | null = null;
      for (const child of children) {
        const lvl = headingLevelOf(child);
        if (activeFoldLevel !== null && lvl <= activeFoldLevel) {
          activeFoldLevel = null;
        }
        if (activeFoldLevel !== null) {
          child.classList.add('ap-section-folded');
        } else {
          child.classList.remove('ap-section-folded');
          if (foldedHeadingSet.has(child)) {
            activeFoldLevel = lvl;
          }
        }
      }
    };

    for (const h of headings) {
      if (h.closest('.ap-inline-toc')) continue;
      const headingText = (h.textContent || '').trim();
      if (h.parentElement === root) {
        const foldBtn = document.createElement('button');
        foldBtn.type = 'button';
        foldBtn.className = 'ap-heading-fold-btn';
        foldBtn.textContent = '▾';
        foldBtn.title = zh ? '折叠/展开本节内容' : 'Fold / unfold section';
        const onFoldClick = (ev: MouseEvent) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (foldedHeadingSet.has(h)) {
            foldedHeadingSet.delete(h);
            foldBtn.textContent = '▾';
            delete foldBtn.dataset.folded;
          } else {
            foldedHeadingSet.add(h);
            foldBtn.textContent = '▸';
            foldBtn.dataset.folded = '1';
          }
          recomputeFoldedBlocks();
        };
        foldBtn.addEventListener('click', onFoldClick);
        h.insertBefore(foldBtn, h.firstChild);
        cleanups.push(() => {
          foldBtn.removeEventListener('click', onFoldClick);
          foldBtn.remove();
        });
      }

      if (headingText) {
        const anchorBtn = document.createElement('button');
        anchorBtn.type = 'button';
        anchorBtn.className = 'ap-heading-anchor-btn';
        anchorBtn.textContent = '#';
        anchorBtn.title = zh ? '复制页内章节锚点链接' : 'Copy heading anchor link';
        const onAnchorClick = (ev: MouseEvent) => {
          ev.preventDefault();
          ev.stopPropagation();
          const anchorLink = buildHeadingAnchorLink(headingText);
          if (!anchorLink) return;
          void navigator.clipboard?.writeText(anchorLink).then(() => {
            pushToast(zh ? '已复制章节锚点链接' : 'Copied heading anchor link', 'ok');
          });
        };
        anchorBtn.addEventListener('click', onAnchorClick);
        h.appendChild(anchorBtn);
        cleanups.push(() => {
          anchorBtn.removeEventListener('click', onAnchorClick);
          anchorBtn.remove();
        });
      }
    }
    cleanups.push(() => {
      foldedHeadingSet.clear();
      for (const child of Array.from(root.children)) {
        child.classList.remove('ap-section-folded');
      }
    });

    return () => {
      cancelled = true;
      observers.forEach((io) => io.disconnect());
      cleanups.forEach((fn) => fn());
    };
  }, [html, domThemeEpoch, systemThemeEpoch, zh, t.kbCodeCopy, t.kbCodeCopied, pushToast]);

  // 4. 阅读态文内查找与高亮命中定位
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;

    const clearHighlights = () => {
      const marks = Array.from(root.querySelectorAll('mark.ap-find-mark'));
      for (const mark of marks) {
        const parent = mark.parentNode;
        if (!parent) continue;
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
        parent.normalize();
      }
    };

    clearHighlights();

    if (!findHighlight || !findHighlight.query) {
      lastFindSigRef.current = '';
      findHighlight?.onMatchCountChange?.(0);
      return;
    }

    const re = buildFindRegex(findHighlight);
    if (!re) {
      lastFindSigRef.current = '';
      findHighlight.onMatchCountChange?.(0);
      return;
    }

    const findSig = JSON.stringify([
      findHighlight.query,
      Boolean(findHighlight.caseSensitive),
      Boolean(findHighlight.wholeWord),
      Boolean(findHighlight.regex),
      findHighlight.activeIndex ?? 0,
    ]);
    const shouldScroll = lastFindSigRef.current !== findSig;
    lastFindSigRef.current = findSig;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(textNode) {
        const parent = textNode.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (
          parent.closest(
            '.ap-code-copy-btn, .ap-code-card-header, .ap-code-gutter, .ap-heading-fold-btn, .ap-heading-anchor-btn, .ap-mermaid-stage, pre[data-mermaid-enhanced="1"], .katex-mathml, script, style',
          )
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        // 排除隐藏态的 Mermaid 源码 <pre>，避免同一图表被重复计数或滚向不可见节点
        const enclosingPre = parent.closest('pre');
        if (enclosingPre && enclosingPre.style.display === 'none') {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const textNodes: Text[] = [];
    let current = walker.nextNode();
    while (current) {
      textNodes.push(current as Text);
      current = walker.nextNode();
    }

    const createdMarks: HTMLElement[] = [];
    for (const node of textNodes) {
      const text = node.nodeValue || '';
      re.lastIndex = 0;
      if (!re.test(text)) continue;
      re.lastIndex = 0;

      const frag = document.createDocumentFragment();
      let lastPos = 0;
      let match = re.exec(text);
      while (match) {
        const start = match.index;
        const end = start + match[0].length;
        if (start > lastPos) {
          frag.appendChild(document.createTextNode(text.slice(lastPos, start)));
        }
        const mark = document.createElement('mark');
        mark.className = 'ap-find-mark';
        mark.textContent = match[0];
        frag.appendChild(mark);
        createdMarks.push(mark);
        lastPos = end;
        match = re.exec(text);
      }
      if (lastPos < text.length) {
        frag.appendChild(document.createTextNode(text.slice(lastPos)));
      }
      node.parentNode?.replaceChild(frag, node);
    }

    findHighlight.onMatchCountChange?.(createdMarks.length);
    if (createdMarks.length > 0) {
      const idx =
        typeof findHighlight.activeIndex === 'number'
          ? ((findHighlight.activeIndex % createdMarks.length) + createdMarks.length) %
            createdMarks.length
          : 0;
      const activeMark = createdMarks[idx];
      if (activeMark) {
        activeMark.classList.add('ap-find-mark-active');
        if (shouldScroll) {
          // 若命中词位于收起态 <details> 折叠块内，先向上逐层展开
          let det = activeMark.closest('details') as HTMLDetailsElement | null;
          while (det) {
            if (!det.open) det.open = true;
            det = det.parentElement?.closest('details') as HTMLDetailsElement | null;
          }
          // 若命中词位于已折叠章节内部，先精确展开遮挡它的祖先标题再滚入视口
          const headingLvl = (el: Element): number => {
            const m = el.tagName.match(/^H([1-6])$/i);
            return m ? Number(m[1]) : 99;
          };
          let guard = 0;
          while (activeMark.closest('.ap-section-folded') && guard < 12) {
            guard += 1;
            const foldedTop = activeMark.closest('.ap-section-folded') as HTMLElement | null;
            if (!foldedTop) break;
            let minLvlSeen = headingLvl(foldedTop);
            let prev = foldedTop.previousElementSibling as HTMLElement | null;
            let unfolded = false;
            while (prev) {
              const lvl = headingLvl(prev);
              if (lvl < minLvlSeen) {
                minLvlSeen = lvl;
                const btn = prev.querySelector<HTMLButtonElement>(
                  ':scope > .ap-heading-fold-btn[data-folded="1"]',
                );
                if (btn) {
                  btn.click();
                  unfolded = true;
                  break;
                }
              }
              prev = prev.previousElementSibling as HTMLElement | null;
            }
            if (!unfolded) break;
          }
          activeMark.scrollIntoView({
            behavior: findHighlight.scrollBehavior ?? 'smooth',
            block: 'center',
          });
        }
      }
    }

    return () => {
      clearHighlights();
    };
  }, [
    html,
    findHighlight?.query,
    findHighlight?.caseSensitive,
    findHighlight?.wholeWord,
    findHighlight?.regex,
    findHighlight?.activeIndex,
  ]);

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // 1. 优先拦截文内锚点与站内相对 `.md` 文档链接
    const anchor = target.closest('a') as HTMLAnchorElement | null;
    if (anchor) {
      e.preventDefault();
      e.stopPropagation();
      setHoverLinkHref(null);
      setFnTooltip(null);
      const docLink = anchor.getAttribute('data-doc-link');
      const rawHref = anchor.getAttribute('href') || '';
      if (docLink || rawHref.startsWith('#')) {
        const targetHref = docLink || rawHref;
        if (targetHref.startsWith('#fn-') || targetHref.startsWith('#fnref-')) {
          const el = containerRef.current?.querySelector(
            `#${CSS.escape(targetHref.slice(1))}`,
          ) as HTMLElement | null;
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          return;
        }
        if (onNavigateDocLink) {
          onNavigateDocLink(targetHref);
          return;
        }
      }
      const href = sanitizeHref(rawHref);
      if (href) void storageApi.openExternalUrl(href);
      return;
    }

    // 2. 图片灯箱放大（收集同篇全部正文图片以支持 ← / → 连翻与 alt 说明）
    const img = target.closest('img') as HTMLImageElement | null;
    if (img && img.src) {
      e.stopPropagation();
      const allImgs = Array.from(containerRef.current?.querySelectorAll('img') ?? []).filter(
        (el): el is HTMLImageElement => Boolean(el.src),
      );
      const gallery = allImgs.map((el) => ({
        src: el.src,
        mdSrc: el.getAttribute('data-md-src') || el.getAttribute('src') || '',
        alt: el.getAttribute('title') || el.getAttribute('alt') || '',
      }));
      const clickedIdx = allImgs.indexOf(img);
      setLightboxSvg(null);
      setLightboxZoom(1);
      setLightboxPan({ x: 0, y: 0 });
      if (clickedIdx >= 0 && gallery.length > 0) {
        setLightboxGallery(gallery);
        setLightboxIndex(clickedIdx);
      } else {
        const mdSrc = img.getAttribute('data-md-src') || img.getAttribute('src') || '';
        const alt = img.getAttribute('title') || img.getAttribute('alt') || '';
        setLightboxGallery([{ src: img.src, mdSrc, alt }]);
        setLightboxIndex(0);
      }
      return;
    }

    // 3. 阅读态交互式勾选任务清单复选框
    const input = target.closest('input[type="checkbox"]') as HTMLInputElement | null;
    const label = target.closest('li[data-type="taskItem"] > label');
    if ((input || label) && onToggleTask && containerRef.current) {
      e.preventDefault();
      e.stopPropagation();
      const item = target.closest('li[data-type="taskItem"]');
      const allItems = Array.from(
        containerRef.current.querySelectorAll('li[data-type="taskItem"]'),
      );
      const idx = item ? allItems.indexOf(item) : -1;
      if (idx >= 0) onToggleTask(idx);
    }
  };

  const handleMouseOver = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const anchor = target?.closest('a') as HTMLAnchorElement | null;
    if (anchor) {
      const linkPreviewHref =
        anchor.getAttribute('data-doc-link') || anchor.getAttribute('href') || '';
      if (linkPreviewHref) {
        setHoverLinkHref(linkPreviewHref);
      }
    }
    const fnLink = target?.closest('a[data-fn-preview]') as HTMLElement | null;
    if (!fnLink) return;
    const preview = fnLink.getAttribute('data-fn-preview') || '';
    if (!preview) return;
    const rect = fnLink.getBoundingClientRect();
    const top =
      rect.top >= 56
        ? rect.top - 44
        : Math.min(window.innerHeight - 60, rect.bottom + 8);
    setFnTooltip({
      text: preview,
      top,
      left: Math.min(window.innerWidth - 280, Math.max(12, rect.left - 24)),
    });
  };

  /** 阅读态划选正文后向父级同步选区文本，驱动实时选区字数统计 */
  const syncViewerSelection = () => {
    if (!onSelectionTextChange) return;
    const root = containerRef.current;
    const sel = window.getSelection();
    if (!root || !sel || sel.isCollapsed) {
      hadSelectionRef.current = false;
      onSelectionTextChange('');
      return;
    }
    const inside =
      (sel.anchorNode && root.contains(sel.anchorNode)) ||
      (sel.focusNode && root.contains(sel.focusNode));
    hadSelectionRef.current = Boolean(inside);
    onSelectionTextChange(inside ? sel.toString() : '');
  };

  const handleMouseOut = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const related = e.relatedTarget as HTMLElement | null;
    const leftAnchor = target?.closest('a');
    if (leftAnchor && (!related || !leftAnchor.contains(related))) {
      setHoverLinkHref(null);
    }
    const leftFn = target?.closest('a[data-fn-preview]');
    if (leftFn && (!related || !leftFn.contains(related))) {
      setFnTooltip(null);
    }
  };

  /** 阅读态双击正文快进编辑（排除链接、图片、任务复选框、按钮、代码块与长划词选区） */
  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onRequestQuickEdit) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'a, img, button, input, label, summary, pre, code, .ap-mermaid-card, .ap-heading-fold-btn, .ap-code-copy-btn, .ap-heading-copy-btn',
      )
    ) {
      return;
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 24) {
      return;
    }
    sel?.removeAllRanges();
    onRequestQuickEdit();
  };

  if (!markdown.trim()) {
    return (
      <div
        onDoubleClick={onRequestQuickEdit ? () => onRequestQuickEdit() : undefined}
        className={`text-[13.5px] italic ${className}`}
        style={{ color: 'var(--text-4)' }}
      >
        {t.kbEmptyTitle}
      </div>
    );
  }

  return (
    <>
      <div
        ref={containerRef}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onMouseOver={handleMouseOver}
        onMouseOut={handleMouseOut}
        onMouseLeave={() => {
          setHoverLinkHref(null);
          setFnTooltip(null);
        }}
        onMouseUp={syncViewerSelection}
        onKeyUp={syncViewerSelection}
        data-doc-skin={activeSkin}
        className={`ap-prose ap-prose-doc ap-prose-published ${className}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />

      {fnTooltip && (
        <div
          className="fixed z-50 max-w-[260px] px-2.5 py-1.5 rounded-[8px] text-[12px] pointer-events-none ap-glass-float"
          style={{
            top: fnTooltip.top,
            left: fnTooltip.left,
            color: 'var(--text-1)',
          }}
        >
          {fnTooltip.text}
        </div>
      )}

      {hoverLinkHref && (
        <div
          className="fixed left-3 bottom-3 z-40 max-w-[440px] px-2.5 py-1 rounded-[7px] font-mono text-[11px] truncate pointer-events-none ap-glass-float"
          style={{ color: 'var(--text-2)' }}
        >
          {hoverLinkHref}
        </div>
      )}

      {(lightboxImg || lightboxSvg) && (
        <div
          ref={lightboxRef}
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-6 overflow-hidden select-none"
          style={{ background: 'rgba(0,0,0,0.82)' }}
          onClick={() => {
            if (lightboxDidPanRef.current) {
              lightboxDidPanRef.current = false;
              return;
            }
            closeLightbox();
          }}
        >
          {/* 顶部缩放与操作栏 */}
          <div
            className="fixed top-4 right-4 z-10 flex items-center gap-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="h-9 px-1.5 rounded-full inline-flex items-center gap-0.5"
              style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}
            >
              <button
                type="button"
                onClick={() => setClampedZoom(lightboxZoom - 0.25)}
                className="w-7 h-7 rounded-full inline-flex items-center justify-center hover:bg-white/15"
                title={zh ? '缩小 (-)' : 'Zoom out (-)'}
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setClampedZoom(1)}
                className="px-1.5 h-7 rounded-full text-[11.5px] font-mono tabular-nums hover:bg-white/15"
                title={zh ? '重置缩放 (0)' : 'Reset zoom (0)'}
              >
                {Math.round(lightboxZoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setClampedZoom(lightboxZoom + 0.25)}
                className="w-7 h-7 rounded-full inline-flex items-center justify-center hover:bg-white/15"
                title={zh ? '放大 (+)' : 'Zoom in (+)'}
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              {lightboxZoom !== 1 && (
                <button
                  type="button"
                  onClick={() => setClampedZoom(1)}
                  className="w-7 h-7 rounded-full inline-flex items-center justify-center hover:bg-white/15"
                  title={zh ? '恢复原始比例' : 'Reset'}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            {lightboxImg && onOcrImage && (
              <button
                type="button"
                disabled={ocrBusy}
                onClick={async () => {
                  if (ocrBusy) return;
                  setOcrBusy(true);
                  try {
                    await onOcrImage(lightboxImg.src, lightboxImg.mdSrc);
                  } finally {
                    setOcrBusy(false);
                  }
                }}
                className="h-9 px-3 rounded-full inline-flex items-center gap-1.5 text-[12.5px] font-medium disabled:opacity-55"
                style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}
              >
                <ScanText className="w-4 h-4" />
                <span>
                  {(() => {
                    if (ocrBusy) return zh ? '识别中…' : 'Extracting…';
                    return zh ? '识别文字 (OCR)' : 'Extract Text';
                  })()}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={closeLightbox}
              className="w-9 h-9 rounded-full inline-flex items-center justify-center"
              style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}
              aria-label={t.close}
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* 同篇多图左右翻页按钮 */}
          {lightboxImg && lightboxGallery.length > 1 && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  stepLightboxGallery(-1);
                }}
                className="fixed left-4 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full inline-flex items-center justify-center hover:bg-white/25"
                style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}
                title={zh ? '上一张 (←)' : 'Previous (←)'}
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  stepLightboxGallery(1);
                }}
                className="fixed right-4 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full inline-flex items-center justify-center hover:bg-white/25"
                style={{ background: 'rgba(255,255,255,0.16)', color: '#fff' }}
                title={zh ? '下一张 (→)' : 'Next (→)'}
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}

          {lightboxImg && (
            <img
              src={lightboxImg.src}
              alt={lightboxImg.alt}
              draggable={false}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setClampedZoom(lightboxZoom > 1.05 ? 1 : 2);
              }}
              onPointerDown={(e) => {
                if (lightboxZoom <= 1) return;
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                lightboxDidPanRef.current = false;
                setLightboxPanning(true);
                lightboxPanDragRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  originX: lightboxPan.x,
                  originY: lightboxPan.y,
                };
              }}
              onPointerMove={(e) => {
                const drag = lightboxPanDragRef.current;
                if (!drag) return;
                const dx = e.clientX - drag.startX;
                const dy = e.clientY - drag.startY;
                if (Math.abs(dx) >= 4 || Math.abs(dy) >= 4) {
                  lightboxDidPanRef.current = true;
                }
                setLightboxPan({
                  x: drag.originX + dx,
                  y: drag.originY + dy,
                });
              }}
              onPointerUp={finishLightboxPan}
              onPointerCancel={finishLightboxPan}
              className={`max-w-[90vw] max-h-[82vh] rounded-[12px] object-contain shadow-2xl${lightboxPanning ? '' : ' transition-transform duration-75'}`}
              style={{
                transform: `translate3d(${lightboxPan.x}px, ${lightboxPan.y}px, 0) scale(${lightboxZoom})`,
                cursor: lightboxCursor,
              }}
              onClick={(e) => e.stopPropagation()}
            />
          )}

          {lightboxSvg && (
            <div
              onDoubleClick={(e) => {
                e.stopPropagation();
                setClampedZoom(lightboxZoom > 1.05 ? 1 : 1.75);
              }}
              onPointerDown={(e) => {
                if (lightboxZoom <= 1) return;
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                lightboxDidPanRef.current = false;
                setLightboxPanning(true);
                lightboxPanDragRef.current = {
                  startX: e.clientX,
                  startY: e.clientY,
                  originX: lightboxPan.x,
                  originY: lightboxPan.y,
                };
              }}
              onPointerMove={(e) => {
                const drag = lightboxPanDragRef.current;
                if (!drag) return;
                const dx = e.clientX - drag.startX;
                const dy = e.clientY - drag.startY;
                if (Math.abs(dx) >= 4 || Math.abs(dy) >= 4) {
                  lightboxDidPanRef.current = true;
                }
                setLightboxPan({
                  x: drag.originX + dx,
                  y: drag.originY + dy,
                });
              }}
              onPointerUp={finishLightboxPan}
              onPointerCancel={finishLightboxPan}
              className={`max-w-[90vw] max-h-[84vh] overflow-auto p-6 rounded-[14px] shadow-2xl${lightboxPanning ? '' : ' transition-transform duration-75'}`}
              style={{
                background: 'var(--bg-card-solid)',
                transform: `translate3d(${lightboxPan.x}px, ${lightboxPan.y}px, 0) scale(${lightboxZoom})`,
                cursor: lightboxCursor,
              }}
              onClick={(e) => e.stopPropagation()}
              dangerouslySetInnerHTML={{ __html: lightboxSvg }}
            />
          )}

          {/* 底部画廊计数与图片 alt 说明胶囊 */}
          {lightboxImg && (lightboxGallery.length > 1 || lightboxImg.alt) && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="fixed bottom-5 left-1/2 -translate-x-1/2 z-10 px-3.5 py-1.5 rounded-full flex items-center gap-2.5 text-[12px] max-w-[78vw]"
              style={{ background: 'rgba(15,23,42,0.72)', color: '#fff' }}
            >
              {lightboxGallery.length > 1 && (
                <span className="font-mono tabular-nums opacity-85 shrink-0">
                  {lightboxIndex + 1} / {lightboxGallery.length}
                </span>
              )}
              {lightboxImg.alt && <span className="truncate">{lightboxImg.alt}</span>}
            </div>
          )}
        </div>
      )}
    </>
  );
}
