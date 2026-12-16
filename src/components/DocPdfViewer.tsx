import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2, RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';
import { storageApi } from '@/services/storage';

// 仅在首次按需加载本组件时绑定离线的 PDF.js Worker，零首屏与轻窗开销
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const MIN_SCALE = 0.5;
const MAX_SCALE = 2.5;
const SCALE_STEP = 0.15;

interface PdfPageCanvasProps {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
  visible: boolean;
  fallbackWidth: number;
  fallbackHeight: number;
  registerPageEl: (pageNumber: number, el: HTMLDivElement | null) => void;
}

/** 单页 PDF 离屏窗口化画布：仅在进入扩展视口时按高分屏倍率绘制，滑出后释放显存防百页卡顿 */
function PdfPageCanvas({
  pdfDoc,
  pageNumber,
  scale,
  rotation,
  visible,
  fallbackWidth,
  fallbackHeight,
  registerPageEl,
}: PdfPageCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [boxSize, setBoxSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!visible) {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return;
    }

    let cancelled = false;
    let activeTask: RenderTask | null = null;

    const drawPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;
        const viewport = page.getViewport({ scale, rotation });
        const cssW = Math.max(1, Math.floor(viewport.width));
        const cssH = Math.max(1, Math.floor(viewport.height));
        setBoxSize((prev) =>
          prev && prev.width === cssW && prev.height === cssH ? prev : { width: cssW, height: cssH },
        );

        const targetCanvas = canvasRef.current;
        if (!targetCanvas || cancelled) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        targetCanvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        targetCanvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        targetCanvas.style.width = `${cssW}px`;
        targetCanvas.style.height = `${cssH}px`;

        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
        activeTask = page.render({
          canvas: targetCanvas,
          viewport,
          transform,
        });
        await activeTask.promise;
      } catch (err) {
        if (err instanceof Error && err.name === 'RenderingCancelledException') {
          return;
        }
      }
    };

    void drawPage();

    return () => {
      cancelled = true;
      if (activeTask) {
        try {
          activeTask.cancel();
        } catch {
          // 忽略已结束渲染任务的取消异常
        }
      }
    };
  }, [pdfDoc, pageNumber, scale, rotation, visible]);

  const width = boxSize ? boxSize.width : Math.max(1, Math.floor(fallbackWidth));
  const height = boxSize ? boxSize.height : Math.max(1, Math.floor(fallbackHeight));

  return (
    <div
      ref={(el) => registerPageEl(pageNumber, el)}
      data-pdf-page={pageNumber}
      style={{
        width,
        height,
        background: '#ffffff',
        boxShadow: '0 4px 18px rgba(15, 23, 42, 0.10), 0 0 0 1px var(--hairline-soft)',
      }}
      className="relative mx-auto rounded-[6px] overflow-hidden shrink-0"
    >
      <canvas ref={canvasRef} className="block" />
    </div>
  );
}

export interface DocPdfViewerProps {
  /** 知识库内相对路径（例如 `学习/手册.pdf`） */
  docRelPath: string;
  /** 外部磁盘文件变更刷新信号 */
  refreshSignal?: number;
  lang: 'zh' | 'en';
  /** 滚动比例回调（可选，供双文档对照同步滚动使用） */
  onScrollRatioChange?: (ratio: number) => void;
  /** 页码与缩放状态变化回调（供知识库底部 26px 状态栏实时展示，D6） */
  onStatusChange?: (info: { currentPage: number; pageCount: number; scalePercent: number }) => void;
}

/** 知识库只读 PDF 按需懒加载预览组件（支持视口虚拟化、适宽/缩放、旋转与快速翻页） */
export function DocPdfViewer({
  docRelPath,
  refreshSignal = 0,
  lang,
  onScrollRatioChange,
  onStatusChange,
}: DocPdfViewerProps) {
  const zh = lang !== 'en';
  const scrollHostRef = useRef<HTMLDivElement | null>(null);
  const pageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const onScrollRatioRef = useRef(onScrollRatioChange);
  onScrollRatioRef.current = onScrollRatioChange;

  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [baseSize, setBaseSize] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [containerWidth, setContainerWidth] = useState(0);
  const [fitWidth, setFitWidth] = useState(true);
  const [manualScale, setManualScale] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => new Set([1, 2, 3]));
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // 监听预览容器宽度变化，实时维持「适合宽度」模式缩放比例
  useEffect(() => {
    const el = scrollHostRef.current;
    if (!el) return;
    const syncWidth = () => {
      setContainerWidth(el.clientWidth);
    };
    syncWidth();
    const ro = new ResizeObserver(syncWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 按需通过二进制 IPC 加载 PDF 文档并在切换或卸载时彻底释放底层资源
  useEffect(() => {
    let cancelled = false;
    let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;

    setLoading(true);
    setErrorMsg(null);
    setPdfDoc(null);
    setPageCount(0);
    setCurrentPage(1);
    setPageInput('1');
    setVisiblePages(new Set([1, 2, 3]));
    if (scrollHostRef.current) {
      scrollHostRef.current.scrollTop = 0;
    }

    const load = async () => {
      try {
        const bytes = await storageApi.readDocPdfBytes(docRelPath);
        if (cancelled) return;
        const base = import.meta.env.BASE_URL || '/';
        const cMapUrl = `${base.endsWith('/') ? base : `${base}/`}pdf-cmaps/`;
        loadingTask = pdfjsLib.getDocument({
          data: bytes,
          cMapUrl,
          cMapPacked: true,
        });
        const doc = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy().catch(() => {});
          return;
        }
        const firstPage = await doc.getPage(1);
        if (cancelled) {
          void loadingTask.destroy().catch(() => {});
          return;
        }
        const vp = firstPage.getViewport({ scale: 1 });
        setBaseSize({ width: vp.width, height: vp.height });
        setPageCount(doc.numPages);
        setPdfDoc(doc);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg || (zh ? 'PDF 文件加载失败' : 'Failed to load PDF'));
        setLoading(false);
      }
    };

    void load();

    return () => {
      cancelled = true;
      if (loadingTask) {
        void loadingTask.destroy().catch(() => {});
      }
    };
  }, [docRelPath, refreshSignal, zh]);

  // 基于视口交叉观察器驱动页面窗口化绘制，同时避免百页 PDF 内存暴涨
  useEffect(() => {
    const root = scrollHostRef.current;
    if (!root || !pdfDoc || pageCount === 0) return;

    const io = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const raw = (entry.target as HTMLElement).dataset.pdfPage;
            const num = raw ? Number(raw) : 0;
            if (!num) continue;
            if (entry.isIntersecting) {
              if (!next.has(num)) {
                next.add(num);
                changed = true;
              }
            } else if (next.has(num)) {
              next.delete(num);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root, rootMargin: '420px 0px', threshold: 0.01 },
    );
    observerRef.current = io;
    for (const el of pageElsRef.current.values()) {
      io.observe(el);
    }
    return () => {
      io.disconnect();
      observerRef.current = null;
    };
  }, [pdfDoc, pageCount]);

  /** 注册或反注册单页 DOM 引用至视口交叉观察器 */
  const registerPageEl = useCallback((pageNumber: number, el: HTMLDivElement | null) => {
    const prev = pageElsRef.current.get(pageNumber);
    if (prev && prev !== el) {
      observerRef.current?.unobserve(prev);
    }
    if (el) {
      pageElsRef.current.set(pageNumber, el);
      observerRef.current?.observe(el);
    } else {
      pageElsRef.current.delete(pageNumber);
    }
  }, []);

  // 计算当前旋转角度下的逻辑页宽与实际渲染倍率
  const isSideways = rotation % 180 !== 0;
  const rotatedBaseW = isSideways ? baseSize.height : baseSize.width;
  const rotatedBaseH = isSideways ? baseSize.width : baseSize.height;
  let effectiveScale = manualScale;
  if (fitWidth && containerWidth > 0 && rotatedBaseW > 0) {
    const availW = Math.max(240, containerWidth - 48);
    effectiveScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, availW / rotatedBaseW));
  }

  /** 根据滚动位置实时更新当前页码与同步滚动比例 */
  const handleScroll = () => {
    const host = scrollHostRef.current;
    if (!host) return;
    const maxScroll = Math.max(1, host.scrollHeight - host.clientHeight);
    onScrollRatioRef.current?.(Math.min(1, Math.max(0, host.scrollTop / maxScroll)));
    if (pageCount <= 1) return;

    const hostRect = host.getBoundingClientRect();
    const probeY = hostRect.top + hostRect.height * 0.35;
    let nearestPage = currentPage;
    let bestDist = Infinity;
    for (const [num, el] of pageElsRef.current.entries()) {
      const r = el.getBoundingClientRect();
      const center = (r.top + r.bottom) / 2;
      const dist = Math.abs(center - probeY);
      if (dist < bestDist) {
        bestDist = dist;
        nearestPage = num;
      }
    }
    if (nearestPage !== currentPage) {
      setCurrentPage(nearestPage);
      setPageInput(String(nearestPage));
    }
  };

  /** 平滑跳转至指定页码 */
  const scrollToPage = (targetPage: number) => {
    if (pageCount === 0) return;
    const clamped = Math.max(1, Math.min(pageCount, targetPage));
    setCurrentPage(clamped);
    setPageInput(String(clamped));
    const el = pageElsRef.current.get(clamped);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  /** 调整缩放比例并切出自动适宽模式 */
  const stepZoom = (delta: number) => {
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Number((effectiveScale + delta).toFixed(2))));
    setFitWidth(false);
    setManualScale(next);
  };

  const zoomPercent = Math.round(effectiveScale * 100);
  const pageNumbers = Array.from({ length: pageCount }, (_, i) => i + 1);

  // 向知识库底部 26px 状态栏同步当前页码、总页数与缩放比例
  useEffect(() => {
    onStatusChange?.({ currentPage, pageCount, scalePercent: zoomPercent });
  }, [currentPage, pageCount, zoomPercent, onStatusChange]);

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden relative">
      {/* 悬浮玻璃胶囊 PDF 控制条（页码跳转 / 缩放 / 适宽 / 旋转） */}
      <div className="px-4 pt-2.5 pb-1 shrink-0 flex items-center justify-center select-none pointer-events-none">
        <div className="pointer-events-auto ap-lg ap-lg-thick rounded-full h-9 px-3 inline-flex items-center gap-2.5">
          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={pageCount <= 1 || currentPage <= 1}
              onClick={() => scrollToPage(currentPage - 1)}
              title={zh ? '上一页' : 'Previous page'}
              className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-35 ap-ease"
              style={{ color: 'var(--text-2)' }}
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <div className="inline-flex items-center gap-1 text-[12px] ap-din" style={{ color: 'var(--text-2)' }}>
              <input
                type="text"
                inputMode="numeric"
                value={pageInput}
                disabled={pageCount === 0}
                onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
                onBlur={() => {
                  const parsed = Number(pageInput);
                  if (Number.isFinite(parsed) && parsed >= 1) {
                    scrollToPage(parsed);
                  } else {
                    setPageInput(String(currentPage));
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const parsed = Number(pageInput);
                    if (Number.isFinite(parsed) && parsed >= 1) {
                      scrollToPage(parsed);
                    } else {
                      setPageInput(String(currentPage));
                    }
                    e.currentTarget.blur();
                  }
                }}
                className="w-10 h-6 px-1 rounded-[6px] text-center text-[12px] ap-din outline-none"
                style={{
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-1)',
                  border: '1px solid var(--hairline-soft)',
                }}
              />
              <span style={{ color: 'var(--text-4)' }}>/ {pageCount || '-'}</span>
            </div>
            <button
              type="button"
              disabled={pageCount <= 1 || currentPage >= pageCount}
              onClick={() => scrollToPage(currentPage + 1)}
              title={zh ? '下一页' : 'Next page'}
              className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-35 ap-ease"
              style={{ color: 'var(--text-2)' }}
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <span className="w-px h-4" style={{ background: 'var(--hairline)' }} />

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={effectiveScale <= MIN_SCALE}
              onClick={() => stepZoom(-SCALE_STEP)}
              title={zh ? '缩小' : 'Zoom out'}
              className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-35 ap-ease"
              style={{ color: 'var(--text-2)' }}
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span
              className="min-w-[44px] text-center text-[12px] font-medium ap-din"
              style={{ color: 'var(--text-2)' }}
            >
              {zoomPercent}%
            </span>
            <button
              type="button"
              disabled={effectiveScale >= MAX_SCALE}
              onClick={() => stepZoom(SCALE_STEP)}
              title={zh ? '放大' : 'Zoom in'}
              className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-35 ap-ease"
              style={{ color: 'var(--text-2)' }}
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setFitWidth(true)}
              title={zh ? '适合宽度' : 'Fit width'}
              className="h-6 px-2.5 rounded-full inline-flex items-center gap-1 text-[11.5px] font-medium hover:bg-[var(--bg-subtle-hover)] ap-ease"
              style={{
                background: fitWidth ? 'var(--accent-soft)' : 'transparent',
                color: fitWidth ? 'var(--accent)' : 'var(--text-2)',
              }}
            >
              <Maximize2 className="w-3 h-3" />
              <span>{zh ? '适宽' : 'Fit'}</span>
            </button>
            <button
              type="button"
              onClick={() => setRotation((prev) => (prev + 90) % 360)}
              title={zh ? '顺时针旋转 90°' : 'Rotate 90° clockwise'}
              className="w-6 h-6 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] ap-ease"
              style={{ color: 'var(--text-2)' }}
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 滚页预览主画布（页面直接置于等深线海图画布之上） */}
      <div
        ref={scrollHostRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-auto px-6 py-4"
      >
        {loading && (
          <div
            className="h-full flex items-center justify-center text-[12.5px]"
            style={{ color: 'var(--text-4)' }}
          >
            {zh ? '正在加载 PDF 预览…' : 'Loading PDF preview…'}
          </div>
        )}
        {!loading && errorMsg && (
          <div
            className="h-full flex flex-col items-center justify-center gap-1.5 text-center px-6"
            style={{ color: 'var(--status-red)' }}
          >
            <div className="text-[13px] font-medium">
              {zh ? '无法预览该 PDF 文件' : 'Unable to preview PDF'}
            </div>
            <div className="text-[11.5px] opacity-80 max-w-[420px] break-all">{errorMsg}</div>
          </div>
        )}
        {!loading && !errorMsg && pdfDoc && (
          <div className="flex flex-col items-center gap-4 pb-6">
            {pageNumbers.map((num) => (
              <PdfPageCanvas
                key={`${docRelPath}:${refreshSignal}:${num}`}
                pdfDoc={pdfDoc}
                pageNumber={num}
                scale={effectiveScale}
                rotation={rotation}
                visible={visiblePages.has(num)}
                fallbackWidth={rotatedBaseW * effectiveScale}
                fallbackHeight={rotatedBaseH * effectiveScale}
                registerPageEl={registerPageEl}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default DocPdfViewer;
