import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  Eye,
  Grid2x2,
  Languages,
  Loader2,
  Pin,
  Redo2,
  ScanText,
  Settings,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import {
  ANNOTATION_COLORS,
  ANNOTATION_FONT_FAMILY,
  MOSAIC_BLOCK_SIZE_MAP,
  MOSAIC_BRUSH_RADIUS_MAP,
  STROKE_WIDTH_MAP,
  TEXT_EDITOR_BORDER,
  TEXT_EDITOR_PADDING_X,
  TEXT_EDITOR_PADDING_Y,
  TEXT_FONT_SIZE_MAP,
  commitTextAnnotationEdit,
  computeCanvasTextBaselineOffset,
  computeFloatingToolbarPos,
  computeTextEditorBoxOrigin,
  computeTextLineHeight,
  fontSizeToStrokeSize,
  hitTestDetectedWindow,
  hitTestTextAnnotation,
  isWindowSelectClick,
  measureTextAnnotationBox,
  moveRectWithinBounds,
  normalizeSelectionRect,
  pushAnnotation,
  readRgbaPixel,
  resizeRectByHandle,
  rgbToHex,
  translateAnnotations,
  type AnnotationOp,
  type DetectedWindowRect,
  type LogicalRect,
  type Point2D,
  type ResizeHandle,
  type RgbaFrameBuffer,
  type ScreenshotMonitorSession,
  type ScreenshotTool,
  type StrokeSize,
} from '@/domain/screenshot';
import {
  TRANSLATION_LANGUAGES,
  computeTranslatedOverlayBounds,
  getTranslationLanguageLabel,
  groupOcrLinesIntoParagraphs,
  layoutTranslatedParagraphBlocks,
  resolveSmartTargetLanguage,
  sampleBlockBackdropStyle,
  type OcrResult,
  type ParagraphBlock,
  type RenderedTranslatedBlock,
  type TranslationDownloadProgress,
  type TranslationEngineInfo,
  type TranslationLangCode,
  type TranslationTargetPref,
} from '@/domain/screenshotOcr';
import type { Lang } from '@/domain/types';
import { applyPoeticAppearanceToRoot } from '@/domain/poeticThemes';
import { clipboardApi } from '@/services/clipboard';
import { screenshotApi } from '@/services/screenshot';
import { screenshotOcrApi } from '@/services/screenshotOcr';
import { isMacPlatform, storageApi } from '@/services/storage';

const HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

const HANDLE_CURSORS: Record<ResizeHandle, string> = {
  nw: 'nwse-resize',
  n: 'ns-resize',
  ne: 'nesw-resize',
  e: 'ew-resize',
  se: 'nwse-resize',
  s: 'ns-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
};

function getHandleCenter(rect: LogicalRect, handle: ResizeHandle): Point2D {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const left = rect.x;
  const right = rect.x + rect.width;
  const top = rect.y;
  const bottom = rect.y + rect.height;
  switch (handle) {
    case 'nw':
      return { x: left, y: top };
    case 'n':
      return { x: cx, y: top };
    case 'ne':
      return { x: right, y: top };
    case 'e':
      return { x: right, y: cy };
    case 'se':
      return { x: right, y: bottom };
    case 's':
      return { x: cx, y: bottom };
    case 'sw':
      return { x: left, y: bottom };
    case 'w':
      return { x: left, y: cy };
  }
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  from: Point2D,
  to: Point2D,
  color: string,
  strokeWidth: number,
) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 2) return;
  const angle = Math.atan2(dy, dx);
  const headLen = Math.max(12, strokeWidth * 3.8);
  const headSpread = Math.PI / 6.5;

  const shaftEndX = to.x - Math.cos(angle) * (headLen * 0.65);
  const shaftEndY = to.y - Math.sin(angle) * (headLen * 0.65);

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = strokeWidth;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(shaftEndX, shaftEndY);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(
    to.x - headLen * Math.cos(angle - headSpread),
    to.y - headLen * Math.sin(angle - headSpread),
  );
  ctx.lineTo(
    to.x - headLen * Math.cos(angle + headSpread),
    to.y - headLen * Math.sin(angle + headSpread),
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawMosaicOp(
  ctx: CanvasRenderingContext2D,
  sourceRgba: RgbaFrameBuffer,
  op: Extract<AnnotationOp, { kind: 'mosaic' }>,
  scaleFactor: number,
  offsetX = 0,
  offsetY = 0,
) {
  if (op.points.length === 0) return;
  const cell = Math.max(4, Math.round(op.blockSize));
  const radius = Math.max(cell, op.brushRadius);
  const paintedCells = new Set<string>();

  const paintCircle = (cx: number, cy: number) => {
    const minGx = Math.floor((cx - radius) / cell);
    const maxGx = Math.floor((cx + radius) / cell);
    const minGy = Math.floor((cy - radius) / cell);
    const maxGy = Math.floor((cy + radius) / cell);

    for (let gx = minGx; gx <= maxGx; gx++) {
      for (let gy = minGy; gy <= maxGy; gy++) {
        const cellCx = gx * cell + cell / 2;
        const cellCy = gy * cell + cell / 2;
        if (Math.hypot(cellCx - cx, cellCy - cy) > radius) continue;
        const key = `${gx},${gy}`;
        if (paintedCells.has(key)) continue;
        paintedCells.add(key);

        const [r, g, b] = readRgbaPixel(sourceRgba, cellCx * scaleFactor, cellCy * scaleFactor);
        ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
        ctx.fillRect(gx * cell - offsetX, gy * cell - offsetY, cell + 0.5, cell + 0.5);
      }
    }
  };

  paintCircle(op.points[0].x, op.points[0].y);
  for (let i = 1; i < op.points.length; i++) {
    const prev = op.points[i - 1];
    const cur = op.points[i];
    const dist = Math.hypot(cur.x - prev.x, cur.y - prev.y);
    const steps = Math.max(1, Math.ceil(dist / (cell * 0.6)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      paintCircle(prev.x + (cur.x - prev.x) * t, prev.y + (cur.y - prev.y) * t);
    }
  }
}

function drawAnnotationOp(
  ctx: CanvasRenderingContext2D,
  sourceRgba: RgbaFrameBuffer | null,
  op: AnnotationOp,
  scaleFactor: number,
  offsetX = 0,
  offsetY = 0,
) {
  if (op.kind === 'rect') {
    ctx.save();
    ctx.strokeStyle = op.color;
    ctx.lineWidth = op.strokeWidth;
    ctx.lineJoin = 'round';
    ctx.strokeRect(op.x - offsetX, op.y - offsetY, op.width, op.height);
    ctx.restore();
  } else if (op.kind === 'arrow') {
    drawArrow(
      ctx,
      { x: op.from.x - offsetX, y: op.from.y - offsetY },
      { x: op.to.x - offsetX, y: op.to.y - offsetY },
      op.color,
      op.strokeWidth,
    );
  } else if (op.kind === 'mosaic' && sourceRgba) {
    drawMosaicOp(ctx, sourceRgba, op, scaleFactor, offsetX, offsetY);
  } else if (op.kind === 'text') {
    ctx.save();
    ctx.fillStyle = op.color;
    ctx.font = `600 ${op.fontSize}px ${ANNOTATION_FONT_FAMILY}`;
    // Bug #8 fix: use CSS line-box alphabetic baseline math so Canvas preview & saved PNG
    // align with the inline <textarea> to sub-pixel precision (zero vertical jump!).
    ctx.textBaseline = 'alphabetic';
    const lines = op.text.split('\n');
    const lineH = computeTextLineHeight(op.fontSize);
    const metrics = ctx.measureText('Ag中文');
    const baselineOffset = computeCanvasTextBaselineOffset(op.fontSize, lineH, metrics);
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], op.x - offsetX, op.y - offsetY + i * lineH + baselineOffset);
    }
    ctx.restore();
  }
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawTranslatedBlocks(
  ctx: CanvasRenderingContext2D,
  blocks: readonly RenderedTranslatedBlock[],
  selectionX: number,
  selectionY: number,
  offsetX = 0,
  offsetY = 0,
) {
  const padX = 5;
  const padY = 3;
  for (const block of blocks) {
    const { box, fontSize, lineHeight, lines } = block.layout;
    const rx = selectionX + box.x - offsetX;
    const ry = selectionY + box.y - offsetY;

    ctx.save();
    drawRoundedRectPath(ctx, rx, ry, box.width, box.height, 4);
    ctx.fillStyle = block.backdrop.fillStyle;
    ctx.fill();
    if (block.backdrop.borderColor) {
      ctx.strokeStyle = block.backdrop.borderColor;
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    ctx.fillStyle = block.backdrop.textColor;
    ctx.font = `500 ${fontSize}px ${ANNOTATION_FONT_FAMILY}`;
    ctx.textBaseline = 'alphabetic';
    const metrics = ctx.measureText('Ag中文');
    const baselineOffset = computeCanvasTextBaselineOffset(fontSize, lineHeight, metrics);
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], rx + padX, ry + padY + i * lineHeight + baselineOffset);
    }
    ctx.restore();
  }
}

function fillDimVeilWithCutout(
  ctx: CanvasRenderingContext2D,
  logW: number,
  logH: number,
  cutout: LogicalRect | null,
) {
  ctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
  if (!cutout || cutout.width < 1 || cutout.height < 1) {
    ctx.fillRect(0, 0, logW, logH);
    return;
  }
  const cx = Math.max(0, Math.min(logW, cutout.x));
  const cy = Math.max(0, Math.min(logH, cutout.y));
  const cr = Math.max(cx, Math.min(logW, cutout.x + cutout.width));
  const cb = Math.max(cy, Math.min(logH, cutout.y + cutout.height));
  const cw = cr - cx;
  const ch = cb - cy;
  if (cw < 1 || ch < 1) {
    ctx.fillRect(0, 0, logW, logH);
    return;
  }
  ctx.beginPath();
  ctx.rect(0, 0, logW, logH);
  ctx.rect(cx, cy, cw, ch);
  ctx.fill('evenodd');
}

function sampleEdgePixelsForBlock(
  sourceRgba: RgbaFrameBuffer,
  selection: LogicalRect,
  block: ParagraphBlock,
  actualSf: number,
): [number, number, number][] {
  const samples: [number, number, number][] = [];
  const x0 = Math.round((selection.x + block.x * selection.width) * actualSf);
  const y0 = Math.round((selection.y + block.y * selection.height) * actualSf);
  const x1 = Math.round((selection.x + (block.x + block.width) * selection.width) * actualSf);
  const y1 = Math.round((selection.y + (block.y + block.height) * selection.height) * actualSf);
  const margin = Math.max(2, Math.round(3 * actualSf));

  const pushAt = (px: number, py: number) => {
    samples.push(readRgbaPixel(sourceRgba, px, py));
  };

  const stepsX = 8;
  for (let i = 0; i <= stepsX; i++) {
    const px = Math.round(x0 + ((x1 - x0) * i) / stepsX);
    pushAt(px, y0 - margin);
    pushAt(px, y1 + margin);
  }
  const stepsY = 4;
  for (let i = 1; i < stepsY; i++) {
    const py = Math.round(y0 + ((y1 - y0) * i) / stepsY);
    pushAt(x0 - margin, py);
    pushAt(x1 + margin, py);
  }
  return samples;
}

interface TextDraft {
  editingIndex: number | null;
  x: number;
  y: number;
  value: string;
}

export const ScreenshotOverlayWindow: React.FC = () => {
  const [session, setSession] = useState<ScreenshotMonitorSession | null>(null);
  const [frameReady, setFrameReady] = useState(false);
  const [lang, setLang] = useState<Lang>('zh');
  const [selection, setSelection] = useState<LogicalRect | null>(null);
  const [isCreatingSelection, setIsCreatingSelection] = useState(false);
  const [tool, setTool] = useState<ScreenshotTool>('select');
  const [color, setColor] = useState<string>(ANNOTATION_COLORS[0]);
  const [strokeSize, setStrokeSize] = useState<StrokeSize>('md');
  const [annotationHistory, setAnnotationHistory] = useState<{
    past: AnnotationOp[][];
    present: AnnotationOp[];
    future: AnnotationOp[][];
  }>({ past: [], present: [], future: [] });
  const annotations = annotationHistory.present;
  const undoStack = annotationHistory.past;
  const redoStack = annotationHistory.future;
  const [draftOp, setDraftOp] = useState<AnnotationOp | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [hoveredTextIndex, setHoveredTextIndex] = useState<number>(-1);
  const [cursorPos, setCursorPos] = useState<Point2D>({ x: -100, y: -100 });
  const [cursorHex, setCursorHex] = useState<string>('#000000');
  const [busy, setBusy] = useState(false);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [infoToast, setInfoToast] = useState<string | null>(null);
  const [preferredTargetLang, setPreferredTargetLang] = useState<TranslationTargetPref>('auto');
  const [ocrPreferredLang, setOcrPreferredLang] = useState<string>('auto');
  const [toolbarSize, setToolbarSize] = useState<{ width: number; height: number }>({
    width: 584,
    height: 46,
  });
  const [engineInfo, setEngineInfo] = useState<TranslationEngineInfo | null>(null);

  // In-place OCR & offline translation states
  const [ocrResult, setOcrResult] = useState<OcrResult | null>(null);
  const [paragraphBlocks, setParagraphBlocks] = useState<ParagraphBlock[]>([]);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [translateLoading, setTranslateLoading] = useState(false);
  const [sourceLang, setSourceLang] = useState<TranslationLangCode>('en');
  const [targetLang, setTargetLang] = useState<TranslationLangCode>('zh-Hans');
  const [renderedTranslations, setRenderedTranslations] = useState<RenderedTranslatedBlock[]>([]);
  const [translationActive, setTranslationActive] = useState(false);
  const [showOriginalCompare, setShowOriginalCompare] = useState(false);
  const [missingLangs, setMissingLangs] = useState<TranslationLangCode[]>([]);
  const [downloadingLang, setDownloadingLang] = useState<TranslationLangCode | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<TranslationDownloadProgress | null>(null);

  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const magnifierRef = useRef<HTMLCanvasElement | null>(null);
  const toolbarContainerRef = useRef<HTMLDivElement | null>(null);
  const sourceRgbaRef = useRef<RgbaFrameBuffer | null>(null);
  const measureCtxRef = useRef<CanvasRenderingContext2D | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);
  const ocrReqSeqRef = useRef(0);
  const translateReqSeqRef = useRef(0);
  const translationPairCacheRef = useRef<Map<string, string[]>>(new Map());
  const infoToastTimerRef = useRef<number | null>(null);
  const errorToastTimerRef = useRef<number | null>(null);
  const pendingPointerRef = useRef<Point2D | null>(null);
  const pointerRafRef = useRef<number | null>(null);
  const applyPointerMoveRef = useRef<(pt: Point2D) => void>(() => {});
  const draftOpRef = useRef<AnnotationOp | null>(null);

  const dragRef = useRef<
    | { kind: 'none' }
    | { kind: 'pendingCreate'; start: Point2D; hoveredWindow: DetectedWindowRect | null }
    | { kind: 'create'; start: Point2D }
    | {
        kind: 'move';
        start: Point2D;
        originRect: LogicalRect;
        originAnnotations: AnnotationOp[];
        lastAppliedDx: number;
        lastAppliedDy: number;
      }
    | { kind: 'resize'; handle: ResizeHandle; start: Point2D; originRect: LogicalRect }
    | { kind: 'draw'; start: Point2D }
    | { kind: 'dragText'; start: Point2D; originX: number; originY: number }
  >({ kind: 'none' });

  const isEn = lang === 'en';
  const isMac = isMacPlatform();
  const undoKeyHint = isMac ? '⌘Z' : 'Ctrl+Z';
  const redoKeyHint = isMac ? '⇧⌘Z' : 'Ctrl+Y';
  const copyKeyHint = isMac ? '⌘C' : 'Ctrl+C';
  const commitKeyHint = isMac ? '⌘↵' : 'Ctrl+↵';

  /** 提交一次新的标注状态快照到撤销栈并清空重做栈（单一纯函数状态更新，严格模式安全） */
  const applyAnnotationsWithHistory = useCallback((nextOps: AnnotationOp[]) => {
    setAnnotationHistory((prev) => ({
      past: [...prev.past, prev.present],
      present: nextOps,
      future: [],
    }));
  }, []);

  /** 撤销最近一次标注变更并将当前状态推入重做栈 */
  const handleUndoAnnotations = useCallback(() => {
    setAnnotationHistory((prev) => {
      if (prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1];
      return {
        past: prev.past.slice(0, -1),
        present: previous,
        future: [...prev.future, prev.present],
      };
    });
  }, []);

  /** 重做最近一次被撤销的标注变更 */
  const handleRedoAnnotations = useCallback(() => {
    setAnnotationHistory((prev) => {
      if (prev.future.length === 0) return prev;
      const restored = prev.future[prev.future.length - 1];
      return {
        past: [...prev.past, prev.present],
        present: restored,
        future: prev.future.slice(0, -1),
      };
    });
  }, []);

  const showTransientInfo = useCallback((msg: string) => {
    setInfoToast(msg);
    if (infoToastTimerRef.current) window.clearTimeout(infoToastTimerRef.current);
    infoToastTimerRef.current = window.setTimeout(() => setInfoToast(null), 1800);
  }, []);

  const showTransientError = useCallback((msg: string) => {
    setErrorToast(msg);
    if (errorToastTimerRef.current) window.clearTimeout(errorToastTimerRef.current);
    errorToastTimerRef.current = window.setTimeout(() => setErrorToast(null), 3200);
  }, []);

  const clearOcrAndTranslateState = useCallback(() => {
    ocrReqSeqRef.current += 1;
    translateReqSeqRef.current += 1;
    translationPairCacheRef.current.clear();
    setOcrResult(null);
    setParagraphBlocks([]);
    setOcrLoading(false);
    setTranslateLoading(false);
    setRenderedTranslations([]);
    setTranslationActive(false);
    setShowOriginalCompare(false);
    setMissingLangs([]);
    setDownloadingLang(null);
    setDownloadProgress(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  /** 清空并收缩截图画布宽高至 0×0，主动释放 4K/5K GPU 后备显存 */
  const clearDisplayCanvas = useCallback(() => {
    const bg = bgCanvasRef.current;
    if (bg) {
      const bctx = bg.getContext('2d');
      bctx?.clearRect(0, 0, bg.width, bg.height);
      bg.width = 0;
      bg.height = 0;
    }
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      canvas.height = 0;
    }
    sourceRgbaRef.current = null;
  }, []);

  const cancelPendingPointerRaf = useCallback(() => {
    if (pointerRafRef.current !== null) {
      window.cancelAnimationFrame(pointerRafRef.current);
      pointerRafRef.current = null;
    }
    pendingPointerRef.current = null;
  }, []);

  const resetCaptureState = useCallback(() => {
    cancelPendingPointerRaf();
    draftOpRef.current = null;
    setSelection(null);
    setIsCreatingSelection(false);
    setTool('select');
    setAnnotationHistory({ past: [], present: [], future: [] });
    setOcrPreferredLang('auto');
    setDraftOp(null);
    setTextDraft(null);
    setHoveredTextIndex(-1);
    setBusy(false);
    setErrorToast(null);
    setInfoToast(null);
    clearOcrAndTranslateState();
    dragRef.current = { kind: 'none' };
  }, [clearOcrAndTranslateState, cancelPendingPointerRaf]);

  /** 仅在仍处于同一截屏会话时同步清理遮罩状态与画布，防止异步对话框返回后误清新一轮截屏 */
  const clearOverlayIfSameSession = useCallback(
    (capturedSessionId: string | null) => {
      if (capturedSessionId === null || activeSessionIdRef.current !== capturedSessionId) {
        return;
      }
      activeSessionIdRef.current = null;
      resetCaptureState();
      setFrameReady(false);
      clearDisplayCanvas();
    },
    [resetCaptureState, clearDisplayCanvas],
  );

  const loadSessionFrame = useCallback(
    async (nextSession: ScreenshotMonitorSession) => {
      if (activeSessionIdRef.current === nextSession.sessionId) return;
      activeSessionIdRef.current = nextSession.sessionId;
      resetCaptureState();
      setSession(nextSession);
      const initCursor: Point2D = {
        x: typeof nextSession.initialCursorX === 'number' ? nextSession.initialCursorX : -100,
        y: typeof nextSession.initialCursorY === 'number' ? nextSession.initialCursorY : -100,
      };
      setCursorPos(initCursor);
      setFrameReady(false);
      try {
        const rawBuf = await screenshotApi.readFrameRgba(nextSession.sessionId);
        if (activeSessionIdRef.current !== nextSession.sessionId) return;
        const physW = nextSession.physicalWidth;
        const physH = nextSession.physicalHeight;
        const expectedBytes = physW * physH * 4;
        if (!rawBuf || rawBuf.byteLength !== expectedBytes) {
          void screenshotApi.revealOverlay(nextSession.sessionId);
          return;
        }

        // Zero PNG decode & zero CPU readback: keep raw RGBA bytes for O(1) pixel reads and paint
        // the GPU-resident static background canvas ONCE per capture (no CPU software buffer).
        const rgbaBytes = new Uint8ClampedArray(rawBuf);
        const rgbaFrame: RgbaFrameBuffer = { data: rgbaBytes, width: physW, height: physH };
        sourceRgbaRef.current = rgbaFrame;

        const actualSf = physW / Math.max(1, nextSession.logicalWidth);
        if (initCursor.x >= 0 && initCursor.y >= 0) {
          const [r, g, b] = readRgbaPixel(
            rgbaFrame,
            initCursor.x * actualSf,
            initCursor.y * actualSf,
          );
          setCursorHex(rgbToHex(r, g, b));
        }

        const bgCanvas = bgCanvasRef.current;
        if (bgCanvas) {
          bgCanvas.width = physW;
          bgCanvas.height = physH;
          const bctx = bgCanvas.getContext('2d');
          if (bctx) {
            bctx.putImageData(new ImageData(rgbaBytes, physW, physH), 0, 0);
          }
        }

        // Synchronously paint the initial transparent overlay veil (+ hovered App window cutout!)
        // BEFORE revealing the native overlay window so frame 0 already highlights the window under cursor.
        const initHover = hitTestDetectedWindow(initCursor, nextSession.windowRects ?? []);
        const display = canvasRef.current;
        if (display) {
          display.width = physW;
          display.height = physH;
          const dctx = display.getContext('2d');
          if (dctx) {
            dctx.setTransform(1, 0, 0, 1, 0, 0);
            dctx.clearRect(0, 0, physW, physH);
            dctx.setTransform(actualSf, 0, 0, actualSf, 0, 0);
            fillDimVeilWithCutout(
              dctx,
              nextSession.logicalWidth,
              nextSession.logicalHeight,
              initHover,
            );

            if (initHover) {
              dctx.save();
              dctx.strokeStyle = '#007AFF';
              dctx.lineWidth = 2;
              dctx.strokeRect(
                initHover.x + 1,
                initHover.y + 1,
                Math.max(1, initHover.width - 2),
                Math.max(1, initHover.height - 2),
              );
              dctx.restore();
            }
          }
        }

        setFrameReady(true);
        // Do NOT gate reveal on requestAnimationFrame: hidden macOS WKWebView panels
        // throttle/suspend rAF until shown, which caused a ~400ms stall before reveal.
        window.setTimeout(() => {
          if (activeSessionIdRef.current === nextSession.sessionId) {
            void screenshotApi.revealOverlay(nextSession.sessionId);
          }
        }, 16);
      } catch (err) {
        setErrorToast(String(err));
        void screenshotApi.revealOverlay(nextSession.sessionId);
      }
    },
    [resetCaptureState],
  );

  useEffect(() => {
    document.documentElement.classList.add('ap-transparent-root');

    let disposed = false;
    let unlistenReady: (() => void) | null = null;
    let unlistenCleared: (() => void) | null = null;
    let unlistenPrefs: (() => void) | null = null;
    let unlistenDownload: (() => void) | null = null;
    let unlistenPackChanged: (() => void) | null = null;

    const syncOverlayTheme = (
      theme: 'system' | 'light' | 'dark',
      uiAccent?: string,
      uiSkin?: string,
    ) => {
      applyPoeticAppearanceToRoot(document.documentElement, {
        uiSkin,
        theme,
        uiAccent,
      });
    };

    storageApi.getAppConfig().then((cfg) => {
      if (!disposed) {
        setLang(cfg.lang);
        setPreferredTargetLang(cfg.screenshotTranslateTargetLang || 'auto');
        syncOverlayTheme(cfg.theme, cfg.uiAccent, cfg.uiSkin);
      }
    });

    screenshotOcrApi
      .getEngineInfo()
      .then((info) => {
        if (!disposed) setEngineInfo(info);
      })
      .catch(() => {});

    screenshotApi.getSession().then((s) => {
      if (!disposed && s) void loadSessionFrame(s);
    });

    screenshotApi.onReady((s) => {
      if (!disposed) void loadSessionFrame(s);
    }).then((fn) => {
      unlistenReady = fn;
    });

    screenshotApi.onCleared(() => {
      if (disposed) return;
      activeSessionIdRef.current = null;
      resetCaptureState();
      setFrameReady(false);
      clearDisplayCanvas();
    }).then((fn) => {
      unlistenCleared = fn;
    });

    clipboardApi.onPrefsChanged((p) => {
      if (!disposed) {
        setLang(p.lang);
        syncOverlayTheme(p.theme, p.uiAccent, p.uiSkin);
        if (p.screenshotTranslateTargetLang !== undefined) {
          setPreferredTargetLang(p.screenshotTranslateTargetLang || 'auto');
        }
      }
    }).then((fn) => {
      unlistenPrefs = fn;
    });

    screenshotOcrApi
      .onDownloadProgress((prog) => {
        if (!disposed) setDownloadProgress(prog);
      })
      .then((fn) => {
        unlistenDownload = fn;
      });

    // 监听设置页删除翻译语言包事件，驱逐本窗口离线翻译 Worker 缓存，防止继续复用已删除模型
    screenshotOcrApi
      .onLangPackChanged(() => {
        if (!disposed) {
          void screenshotOcrApi.evictLocalTranslationCache();
        }
      })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlistenPackChanged = fn;
        }
      });

    return () => {
      disposed = true;
      cancelPendingPointerRaf();
      unlistenReady?.();
      unlistenCleared?.();
      unlistenPrefs?.();
      unlistenDownload?.();
      unlistenPackChanged?.();
      if (infoToastTimerRef.current) window.clearTimeout(infoToastTimerRef.current);
      if (errorToastTimerRef.current) window.clearTimeout(errorToastTimerRef.current);
    };
  }, [loadSessionFrame, resetCaptureState, clearDisplayCanvas, cancelPendingPointerRaf]);

  const viewportBounds = useMemo(() => {
    if (session) {
      return { width: session.logicalWidth, height: session.logicalHeight };
    }
    return { width: window.innerWidth || 1440, height: window.innerHeight || 900 };
  }, [session]);

  const scaleFactor = session?.scaleFactor || window.devicePixelRatio || 1;

  // Smart App Window hover pre-selection (active whenever no selection is locked yet)
  const hoveredWindow = useMemo(() => {
    if (selection || !session?.windowRects?.length) return null;
    return hitTestDetectedWindow(cursorPos, session.windowRects);
  }, [selection, session, cursorPos]);

  // Open an existing committed TextAnnotation back into the live inline editor (Bug #1 fix)
  const openExistingTextForEdit = useCallback(
    (index: number, list: readonly AnnotationOp[]) => {
      const target = list[index];
      if (!target || target.kind !== 'text') return;
      setColor(target.color);
      setStrokeSize(fontSizeToStrokeSize(target.fontSize));
      setHoveredTextIndex(-1);
      setTextDraft({
        editingIndex: index,
        x: target.x,
        y: target.y,
        value: target.text,
      });
      window.setTimeout(() => {
        const input = textInputRef.current;
        if (input) {
          input.focus();
          const len = input.value.length;
          input.setSelectionRange(len, len);
        }
      }, 20);
    },
    [],
  );

  // Commit any active inline text draft (new OR in-place edit of existing text)
  const commitTextDraft = useCallback((): AnnotationOp[] => {
    if (!textDraft) return annotations;
    const next = commitTextAnnotationEdit(annotations, {
      editingIndex: textDraft.editingIndex,
      x: textDraft.x,
      y: textDraft.y,
      text: textDraft.value,
      color,
      fontSize: TEXT_FONT_SIZE_MAP[strokeSize],
    });
    if (next !== annotations) {
      applyAnnotationsWithHistory(next);
    }
    setTextDraft(null);
    return next;
  }, [textDraft, annotations, color, strokeSize, applyAnnotationsWithHistory]);

  // Render transparent overlay layer (dim veil cutout + selection + handles + annotations).
  // The static frozen frame stays untouched on `bgCanvasRef` underneath (zero full-screen drawImage!).
  useEffect(() => {
    const canvas = canvasRef.current;
    const bgCanvas = bgCanvasRef.current;
    const sourceRgba = sourceRgbaRef.current;
    if (!canvas || !bgCanvas || !frameReady) return;

    const logW = viewportBounds.width;
    const logH = viewportBounds.height;
    const physW = bgCanvas.width;
    const physH = bgCanvas.height;
    const actualSf = physW / Math.max(1, logW);

    if (canvas.width !== physW || canvas.height !== physH) {
      canvas.width = physW;
      canvas.height = physH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, physW, physH);
    ctx.setTransform(actualSf, 0, 0, actualSf, 0, 0);

    if (selection && selection.width >= 2 && selection.height >= 2) {
      const showTranslated =
        translationActive && !showOriginalCompare && renderedTranslations.length > 0;
      const revealRect = showTranslated
        ? computeTranslatedOverlayBounds(selection, renderedTranslations, viewportBounds)
        : selection;

      fillDimVeilWithCutout(ctx, logW, logH, revealRect);

      // Clip annotations & translations to revealRect so long translations never clip
      ctx.save();
      ctx.beginPath();
      ctx.rect(revealRect.x, revealRect.y, revealRect.width, revealRect.height);
      ctx.clip();

      if (showTranslated) {
        drawTranslatedBlocks(ctx, renderedTranslations, selection.x, selection.y);
      }
      for (let i = 0; i < annotations.length; i++) {
        // Hide the currently re-edited text op on canvas so there is no ghost duplicate behind the textarea
        if (textDraft && textDraft.editingIndex === i) continue;
        drawAnnotationOp(ctx, sourceRgba, annotations[i], actualSf);
      }

      // Subtle dashed edit-target highlight when hovering over a committed text annotation
      if (
        !textDraft &&
        hoveredTextIndex >= 0 &&
        hoveredTextIndex < annotations.length &&
        annotations[hoveredTextIndex].kind === 'text'
      ) {
        const box = measureTextAnnotationBox(
          annotations[hoveredTextIndex] as Extract<AnnotationOp, { kind: 'text' }>,
        );
        ctx.save();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 3]);
        ctx.strokeRect(box.x, box.y, box.width, box.height);
        ctx.restore();
      }

      if (draftOp) {
        drawAnnotationOp(ctx, sourceRgba, draftOp, actualSf);
      }
      ctx.restore();

      // Selection border (wraps expanded translation bounds when active so border never cuts across lines)
      ctx.save();
      ctx.strokeStyle = '#007AFF';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(revealRect.x, revealRect.y, revealRect.width, revealRect.height);

      // 8 circular resize handles when in select mode
      if (tool === 'select') {
        for (const h of HANDLES) {
          const pt = getHandleCenter(selection, h);
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = '#007AFF';
          ctx.stroke();
        }
      }
      ctx.restore();
    } else if (hoveredWindow) {
      // Smart App Window hover pre-selection highlight: transparent cutout + vibrant blue frame
      fillDimVeilWithCutout(ctx, logW, logH, hoveredWindow);

      ctx.save();
      ctx.strokeStyle = '#007AFF';
      ctx.lineWidth = 2;
      ctx.strokeRect(
        hoveredWindow.x + 1,
        hoveredWindow.y + 1,
        Math.max(1, hoveredWindow.width - 2),
        Math.max(1, hoveredWindow.height - 2),
      );
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 1;
      ctx.strokeRect(
        hoveredWindow.x + 2.5,
        hoveredWindow.y + 2.5,
        Math.max(1, hoveredWindow.width - 5),
        Math.max(1, hoveredWindow.height - 5),
      );
      ctx.restore();
    } else {
      fillDimVeilWithCutout(ctx, logW, logH, null);
    }
  }, [
    frameReady,
    viewportBounds,
    selection,
    hoveredWindow,
    annotations,
    draftOp,
    tool,
    textDraft,
    hoveredTextIndex,
    translationActive,
    showOriginalCompare,
    renderedTranslations,
  ]);

  // Render live 8x pixel magnifier from the GPU-resident static background canvas
  // (color hex is already computed synchronously from `sourceRgbaRef` inside pointer move).
  const showMagnifier = frameReady && (!selection || isCreatingSelection);
  useEffect(() => {
    if (!showMagnifier) return;
    const mag = magnifierRef.current;
    const bgCanvas = bgCanvasRef.current;
    if (!mag || !bgCanvas || bgCanvas.width < 1 || bgCanvas.height < 1) return;
    const mctx = mag.getContext('2d');
    if (!mctx) return;

    const actualSf = bgCanvas.width / Math.max(1, viewportBounds.width);
    const px = Math.max(0, Math.min(bgCanvas.width - 1, Math.round(cursorPos.x * actualSf)));
    const py = Math.max(0, Math.min(bgCanvas.height - 1, Math.round(cursorPos.y * actualSf)));

    const sampleRadius = 7;
    const sampleSize = sampleRadius * 2 + 1;
    mctx.imageSmoothingEnabled = false;
    mctx.clearRect(0, 0, 120, 120);
    mctx.drawImage(
      bgCanvas,
      px - sampleRadius,
      py - sampleRadius,
      sampleSize,
      sampleSize,
      0,
      0,
      120,
      120,
    );

    const cell = 120 / sampleSize;
    mctx.strokeStyle = 'rgba(255,255,255,0.18)';
    mctx.lineWidth = 0.5;
    for (let i = 1; i < sampleSize; i++) {
      const p = i * cell;
      mctx.beginPath();
      mctx.moveTo(p, 0);
      mctx.lineTo(p, 120);
      mctx.moveTo(0, p);
      mctx.lineTo(120, p);
      mctx.stroke();
    }
    const centerBox = sampleRadius * cell;
    mctx.strokeStyle = '#007AFF';
    mctx.lineWidth = 1.6;
    mctx.strokeRect(centerBox, centerBox, cell, cell);
  }, [showMagnifier, cursorPos, viewportBounds.width]);

  // High-DPI lossless PNG export compositor
  const compositeCroppedPng = useCallback(async (): Promise<{
    bytes: Uint8Array;
    width: number;
    height: number;
    exportRect: LogicalRect;
  } | null> => {
    const bgCanvas = bgCanvasRef.current;
    const sourceRgba = sourceRgbaRef.current;
    if (!bgCanvas || bgCanvas.width < 1 || !selection || selection.width < 2 || selection.height < 2) {
      return null;
    }

    const allOps = textDraft
      ? commitTextAnnotationEdit(annotations, {
          editingIndex: textDraft.editingIndex,
          x: textDraft.x,
          y: textDraft.y,
          text: textDraft.value,
          color,
          fontSize: TEXT_FONT_SIZE_MAP[strokeSize],
        })
      : annotations;

    const showTranslated =
      translationActive && !showOriginalCompare && renderedTranslations.length > 0;
    const exportRect = showTranslated
      ? computeTranslatedOverlayBounds(selection, renderedTranslations, viewportBounds)
      : selection;

    const actualSf = bgCanvas.width / Math.max(1, viewportBounds.width);
    const sx = Math.max(0, Math.round(exportRect.x * actualSf));
    const sy = Math.max(0, Math.round(exportRect.y * actualSf));
    const sw = Math.max(1, Math.min(bgCanvas.width - sx, Math.round(exportRect.width * actualSf)));
    const sh = Math.max(1, Math.min(bgCanvas.height - sy, Math.round(exportRect.height * actualSf)));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = sw;
    outCanvas.height = sh;
    const octx = outCanvas.getContext('2d');
    if (!octx) return null;

    octx.drawImage(bgCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    octx.setTransform(actualSf, 0, 0, actualSf, 0, 0);
    if (showTranslated) {
      drawTranslatedBlocks(
        octx,
        renderedTranslations,
        selection.x,
        selection.y,
        exportRect.x,
        exportRect.y,
      );
    }
    for (const op of allOps) {
      drawAnnotationOp(
        octx,
        sourceRgba,
        op,
        actualSf,
        exportRect.x,
        exportRect.y,
      );
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      outCanvas.toBlob(resolve, 'image/png'),
    );
    if (!blob) return null;
    const buf = await blob.arrayBuffer();
    return { bytes: new Uint8Array(buf), width: sw, height: sh, exportRect };
  }, [
    selection,
    annotations,
    textDraft,
    color,
    strokeSize,
    viewportBounds,
    translationActive,
    showOriginalCompare,
    renderedTranslations,
  ]);

  const handleCompleteCopy = useCallback(async () => {
    if (busy || !selection) return;
    const capturedSessionId = activeSessionIdRef.current;
    setBusy(true);
    try {
      const res = await compositeCroppedPng();
      if (res) {
        await screenshotApi.completeCopy(res.bytes, res.width, res.height);
        clearOverlayIfSameSession(capturedSessionId);
      }
    } catch (err) {
      if (activeSessionIdRef.current === capturedSessionId) {
        setErrorToast(String(err));
      }
    } finally {
      if (activeSessionIdRef.current === capturedSessionId || activeSessionIdRef.current === null) {
        setBusy(false);
      }
    }
  }, [busy, selection, compositeCroppedPng, clearOverlayIfSameSession]);

  const handleSaveFile = useCallback(async () => {
    if (busy || !selection) return;
    const capturedSessionId = activeSessionIdRef.current;
    setBusy(true);
    try {
      const res = await compositeCroppedPng();
      if (res) {
        await screenshotApi.saveFile(res.bytes);
        clearOverlayIfSameSession(capturedSessionId);
      }
    } catch (err) {
      if (activeSessionIdRef.current === capturedSessionId) {
        setErrorToast(String(err));
      }
    } finally {
      if (activeSessionIdRef.current === capturedSessionId || activeSessionIdRef.current === null) {
        setBusy(false);
      }
    }
  }, [busy, selection, compositeCroppedPng, clearOverlayIfSameSession]);

  const handlePinScreenshot = useCallback(async () => {
    if (busy || !selection) return;
    const capturedSessionId = activeSessionIdRef.current;
    setBusy(true);
    try {
      const res = await compositeCroppedPng();
      if (res) {
        // 传入包含译文扩展外框的 `res.exportRect`，避免翻译溢出选区时贴图被裁切或变形
        await screenshotApi.pinScreenshot(res.bytes, res.width, res.height, res.exportRect);
        clearOverlayIfSameSession(capturedSessionId);
      }
    } catch (err) {
      if (activeSessionIdRef.current === capturedSessionId) {
        setErrorToast(String(err));
      }
    } finally {
      if (activeSessionIdRef.current === capturedSessionId || activeSessionIdRef.current === null) {
        setBusy(false);
      }
    }
  }, [busy, selection, compositeCroppedPng, clearOverlayIfSameSession]);

  const handleCancel = useCallback(async () => {
    const capturedSessionId = activeSessionIdRef.current;
    clearOverlayIfSameSession(capturedSessionId);
    await screenshotApi.cancelScreenshot();
  }, [clearOverlayIfSameSession]);

  const measureTextWidth = useCallback((segment: string, fontSize: number): number => {
    if (!measureCtxRef.current) {
      const c = document.createElement('canvas');
      measureCtxRef.current = c.getContext('2d');
    }
    const mctx = measureCtxRef.current;
    if (!mctx) return segment.length * fontSize * 0.72;
    mctx.font = `500 ${fontSize}px ${ANNOTATION_FONT_FAMILY}`;
    return mctx.measureText(segment).width;
  }, []);

  const buildRenderedTranslations = useCallback(
    (
      blocks: readonly ParagraphBlock[],
      translations: readonly string[],
      sel: LogicalRect,
    ): RenderedTranslatedBlock[] => {
      const sourceRgba = sourceRgbaRef.current;
      const actualSf = sourceRgba ? sourceRgba.width / Math.max(1, viewportBounds.width) : 1;

      const backdrops = blocks.map((block) => {
        const samples = sourceRgba
          ? sampleEdgePixelsForBlock(sourceRgba, sel, block, actualSf)
          : [];
        return sampleBlockBackdropStyle(samples);
      });

      return layoutTranslatedParagraphBlocks(
        blocks,
        translations,
        backdrops,
        { width: sel.width, height: sel.height },
        measureTextWidth,
      );
    },
    [viewportBounds.width, measureTextWidth],
  );

  const ensureOcrForSelection = useCallback(
    async (
      preferredOcrLang?: string,
      forceRefresh = false,
    ): Promise<{ ocr: OcrResult; blocks: ParagraphBlock[] } | null> => {
      if (!session || !selection || selection.width < 4 || selection.height < 4) return null;
      if (!forceRefresh && !preferredOcrLang && ocrResult && paragraphBlocks.length > 0) {
        return { ocr: ocrResult, blocks: paragraphBlocks };
      }
      const seq = ++ocrReqSeqRef.current;
      setOcrLoading(true);
      try {
        let effectiveLang: string | undefined;
        if (preferredOcrLang !== undefined) {
          effectiveLang = preferredOcrLang === 'auto' ? undefined : preferredOcrLang;
        } else if (ocrPreferredLang !== 'auto') {
          effectiveLang = ocrPreferredLang;
        }
        const res = await screenshotOcrApi.ocrRegion(session.sessionId, selection, effectiveLang);
        if (ocrReqSeqRef.current !== seq) return null;
        const blocks = groupOcrLinesIntoParagraphs(res.lines);
        setOcrResult(res);
        setParagraphBlocks(blocks);
        setOcrLoading(false);
        return { ocr: res, blocks };
      } catch (err) {
        if (ocrReqSeqRef.current === seq) {
          setOcrLoading(false);
          showTransientError(err instanceof Error ? err.message : String(err));
        }
        return null;
      }
    },
    [session, selection, ocrResult, paragraphBlocks, ocrPreferredLang, showTransientError],
  );

  /** Windows 端切换 OCR 识别语种时即时重新识别当前选区并清理旧翻译缓存（显式透传 `auto` 防止读到旧闭包） */
  const handleChangeWindowsOcrLang = useCallback(
    async (nextPref: string) => {
      setOcrPreferredLang(nextPref);
      translationPairCacheRef.current.clear();
      await ensureOcrForSelection(nextPref, true);
    },
    [ensureOcrForSelection],
  );

  const handleActivateOcr = useCallback(async () => {
    if (!selection || ocrLoading) return;
    commitTextDraft();
    setMissingLangs([]);
    setTool('ocr');
    const data = await ensureOcrForSelection();
    if (!data) return;
    if (data.ocr.lines.length === 0) {
      showTransientInfo(isEn ? 'No text detected in selection' : '未在选区内识别到文字');
      setTool('select');
    }
  }, [selection, ocrLoading, commitTextDraft, ensureOcrForSelection, showTransientInfo, isEn]);

  const executeTranslation = useCallback(
    async (
      src: TranslationLangCode,
      tgt: TranslationLangCode,
      blocks: readonly ParagraphBlock[],
      sel: LogicalRect,
    ) => {
      if (blocks.length === 0) return;
      const cacheKey = `${src}->${tgt}`;
      const cached = translationPairCacheRef.current.get(cacheKey);
      if (cached && cached.length === blocks.length) {
        setMissingLangs([]);
        setRenderedTranslations(buildRenderedTranslations(blocks, cached, sel));
        setTranslationActive(true);
        setShowOriginalCompare(false);
        return;
      }

      const seq = ++translateReqSeqRef.current;
      setTranslateLoading(true);
      setMissingLangs([]);
      try {
        const res = await screenshotOcrApi.translateBatch(
          src,
          tgt,
          blocks.map((b) => b.text),
        );
        if (translateReqSeqRef.current !== seq) return;
        setTranslateLoading(false);

        if (!res.ok) {
          if (res.missingLangs.length > 0) {
            setMissingLangs(res.missingLangs);
            return;
          }
          showTransientError(
            res.error || (isEn ? 'Offline translation failed' : '本地离线翻译失败'),
          );
          return;
        }

        translationPairCacheRef.current.set(cacheKey, res.translations);
        setRenderedTranslations(buildRenderedTranslations(blocks, res.translations, sel));
        setTranslationActive(true);
        setShowOriginalCompare(false);
      } catch (err) {
        if (translateReqSeqRef.current === seq) {
          setTranslateLoading(false);
          showTransientError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [buildRenderedTranslations, showTransientError, isEn],
  );

  const handleActivateTranslate = useCallback(async () => {
    if (!selection || ocrLoading || translateLoading) return;
    commitTextDraft();
    setTool('translate');
    const data = await ensureOcrForSelection();
    if (!data) return;
    if (data.blocks.length === 0) {
      showTransientInfo(isEn ? 'No text detected to translate' : '未在选区内识别到可翻译文字');
      setTool('select');
      return;
    }

    const detected = data.ocr.detectedLang;
    const nextSrc: TranslationLangCode =
      ocrResult && translationActive ? sourceLang : detected;
    const nextTgt: TranslationLangCode =
      ocrResult && translationActive && targetLang !== nextSrc
        ? targetLang
        : resolveSmartTargetLanguage(nextSrc, preferredTargetLang);

    setSourceLang(nextSrc);
    setTargetLang(nextTgt);
    await executeTranslation(nextSrc, nextTgt, data.blocks, selection);
  }, [
    selection,
    ocrLoading,
    translateLoading,
    commitTextDraft,
    ensureOcrForSelection,
    showTransientInfo,
    isEn,
    ocrResult,
    translationActive,
    sourceLang,
    targetLang,
    preferredTargetLang,
    executeTranslation,
  ]);

  const handleChangeTranslateLanguages = useCallback(
    async (nextSrc: TranslationLangCode, nextTgt: TranslationLangCode) => {
      if (!selection) return;
      const adjustedTgt =
        nextSrc === nextTgt ? resolveSmartTargetLanguage(nextSrc, 'auto') : nextTgt;
      setSourceLang(nextSrc);
      setTargetLang(adjustedTgt);
      setMissingLangs([]);

      // On Windows, if user switches source language manually (e.g. Japanese), re-run OCR with preferredLang
      let blocksToUse = paragraphBlocks;
      if (!isMac && nextSrc !== ocrResult?.detectedLang) {
        const refreshed = await ensureOcrForSelection(nextSrc);
        if (refreshed && refreshed.blocks.length > 0) {
          blocksToUse = refreshed.blocks;
          translationPairCacheRef.current.clear();
        }
      }
      if (blocksToUse.length > 0) {
        await executeTranslation(nextSrc, adjustedTgt, blocksToUse, selection);
      }
    },
    [selection, paragraphBlocks, isMac, ocrResult, ensureOcrForSelection, executeTranslation],
  );

  /** 复制当前选中的 OCR 文字或全部识别/翻译文本，并在复制成功后立即关闭截图窗口 */
  const handleCopyActiveText = useCallback(
    async (preferSelection = true) => {
      if (busy) return;
      const rawSelected = preferSelection ? (window.getSelection()?.toString() ?? '') : '';
      const selected = rawSelected.trim().length > 0 ? rawSelected : '';
      let textToCopy = selected;

      if (!textToCopy) {
        if (tool === 'translate' && renderedTranslations.length > 0 && !showOriginalCompare) {
          textToCopy = renderedTranslations.map((b) => b.translatedText).join('\n');
        } else if (ocrResult?.fullText) {
          textToCopy = ocrResult.fullText;
        }
      }
      if (!textToCopy) return;
      const capturedSessionId = activeSessionIdRef.current;
      setBusy(true);
      try {
        await screenshotOcrApi.copyText(textToCopy);
        window.getSelection()?.removeAllRanges();
        clearOverlayIfSameSession(capturedSessionId);
      } catch (err) {
        showTransientError(err instanceof Error ? err.message : String(err));
      } finally {
        if (activeSessionIdRef.current === capturedSessionId || activeSessionIdRef.current === null) {
          setBusy(false);
        }
      }
    },
    [
      busy,
      tool,
      renderedTranslations,
      showOriginalCompare,
      ocrResult,
      clearOverlayIfSameSession,
      showTransientError,
    ],
  );

  const handleDownloadMissingPacks = useCallback(async () => {
    if (!selection || missingLangs.length === 0) return;
    const isNativeMac = engineInfo?.engine === 'macos_native';

    if (isNativeMac) {
      // Dismiss fullscreen overlay first so macOS's native Download Languages sheet is never obscured.
      resetCaptureState();
      try {
        await screenshotOcrApi.requestMacosDownload(sourceLang, targetLang, true);
      } catch {
        // User may cancel native sheet
      }
      return;
    }

    const targets = [...missingLangs];
    for (const langCode of targets) {
      setDownloadingLang(langCode);
      setDownloadProgress({
        lang: langCode,
        phase: 'fetching_manifest',
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 0,
      });
      try {
        await screenshotOcrApi.downloadLangPack(langCode);
      } catch (err) {
        setDownloadingLang(null);
        setDownloadProgress(null);
        showTransientError(err instanceof Error ? err.message : String(err));
        return;
      }
    }

    setDownloadingLang(null);
    setDownloadProgress(null);
    setMissingLangs([]);
    if (paragraphBlocks.length > 0 && selection) {
      await executeTranslation(sourceLang, targetLang, paragraphBlocks, selection);
    }
  }, [
    selection,
    missingLangs,
    engineInfo,
    resetCaptureState,
    sourceLang,
    targetLang,
    showTransientError,
    paragraphBlocks,
    executeTranslation,
  ]);

  // Keyboard shortcuts inside overlay
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingRef.current || e.isComposing) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inFormControl = tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA';

      if (textDraft) {
        if (e.key === 'Escape') {
          e.preventDefault();
          // Escape discards unsaved changes to this edit without deleting existing text
          setTextDraft(null);
        } else if (mod && e.key === 'Enter') {
          e.preventDefault();
          commitTextDraft();
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        if (tool === 'ocr' || tool === 'translate') {
          window.getSelection()?.removeAllRanges();
          if (tool === 'translate') {
            setTranslationActive(false);
            setMissingLangs([]);
          }
          setTool('select');
          return;
        }
        void handleCancel();
        return;
      }

      if ((tool === 'ocr' || tool === 'translate') && mod && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        void handleCopyActiveText(true);
        return;
      }

      if (!selection && (e.key === 'c' || e.key === 'C') && !mod) {
        e.preventDefault();
        const capturedSessionId = activeSessionIdRef.current;
        void screenshotApi.copyColor(cursorHex).then(() => {
          clearOverlayIfSameSession(capturedSessionId);
        });
        return;
      }

      if (selection && !inFormControl && !mod && (e.key === 'o' || e.key === 'O')) {
        e.preventDefault();
        void handleActivateOcr();
        return;
      }

      if (selection && !inFormControl && !mod && (e.key === 'l' || e.key === 'L')) {
        e.preventDefault();
        void handleActivateTranslate();
        return;
      }

      if (mod && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        handleUndoAnnotations();
        return;
      }

      if (
        (mod && e.shiftKey && (e.key === 'z' || e.key === 'Z')) ||
        (!isMac && mod && !e.shiftKey && (e.key === 'y' || e.key === 'Y'))
      ) {
        e.preventDefault();
        handleRedoAnnotations();
        return;
      }

      if (selection && !inFormControl && e.key === 'Enter') {
        e.preventDefault();
        void handleCompleteCopy();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isMac,
    textDraft,
    tool,
    selection,
    cursorHex,
    commitTextDraft,
    clearOverlayIfSameSession,
    handleCancel,
    handleCompleteCopy,
    handleCopyActiveText,
    handleActivateOcr,
    handleActivateTranslate,
    handleUndoAnnotations,
    handleRedoAnnotations,
  ]);

  const hitTestHandle = (pt: Point2D, rect: LogicalRect): ResizeHandle | null => {
    for (const h of HANDLES) {
      const c = getHandleCenter(rect, h);
      if (Math.hypot(pt.x - c.x, pt.y - c.y) <= 9) return h;
    }
    return null;
  };

  const isInsideRect = (pt: Point2D, rect: LogicalRect) =>
    pt.x >= rect.x && pt.x <= rect.x + rect.width && pt.y >= rect.y && pt.y <= rect.y + rect.height;

  /**
   * 判断拖拽绘制的临时标注是否达到有效落笔位移阈值：
   * 矩形、箭头与马赛克均需存在真实拖拽距离，防止原地双击确认截图时误落单点马赛克斑点。
   */
  const isMeaningfulDraftAnnotation = (op: AnnotationOp): boolean => {
    if (op.kind === 'rect') {
      return op.width >= 4 && op.height >= 4;
    }
    if (op.kind === 'arrow') {
      return Math.hypot(op.to.x - op.from.x, op.to.y - op.from.y) >= 6;
    }
    if (op.kind === 'mosaic') {
      if (op.points.length < 2) return false;
      const start = op.points[0];
      return op.points.some((p) => Math.hypot(p.x - start.x, p.y - start.y) >= 4);
    }
    return false;
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-screenshot-ui]')) return;

    if (e.button === 2) {
      e.preventDefault();
      if (!selection) {
        void handleCancel();
      } else if (textDraft) {
        commitTextDraft();
      } else if (tool !== 'select') {
        window.getSelection()?.removeAllRanges();
        if (tool === 'translate') {
          setTranslationActive(false);
          setMissingLangs([]);
        }
        setTool('select');
      } else {
        setSelection(null);
        setAnnotationHistory({ past: [], present: [], future: [] });
        clearOcrAndTranslateState();
      }
      return;
    }

    // Allow native browser text drag-selection inside OCR / Translated text overlay!
    if (target.closest('[data-screenshot-text-layer]')) return;
    if (e.button !== 0) return;

    const pt = { x: e.clientX, y: e.clientY };
    // Discard any pending hover rAF so an older cursor coordinate cannot fire after pointerdown
    cancelPendingPointerRaf();
    setCursorPos(pt);
    const rgba = sourceRgbaRef.current;
    if (rgba) {
      const actualSf = rgba.width / Math.max(1, viewportBounds.width);
      const [r, g, b] = readRgbaPixel(rgba, pt.x * actualSf, pt.y * actualSf);
      const nextHex = rgbToHex(r, g, b);
      setCursorHex((prev) => (prev === nextHex ? prev : nextHex));
    }

    // If a text draft is currently open, commit it first; if user clicked another existing text
    // annotation, seamlessly switch into editing that one!
    if (textDraft) {
      const committed = commitTextDraft();
      const hitOther = hitTestTextAnnotation(pt, committed);
      if (hitOther >= 0) {
        openExistingTextForEdit(hitOther, committed);
      }
      return;
    }

    if (!selection) {
      // Wait for small movement threshold: quick click locks hovered App window;
      // dragging >= 4px seamlessly transitions into freeform custom selection!
      dragRef.current = { kind: 'pendingCreate', start: pt, hoveredWindow };
      setIsCreatingSelection(true);
      return;
    }

    if (tool === 'select') {
      const handle = hitTestHandle(pt, selection);
      if (handle) {
        clearOcrAndTranslateState();
        dragRef.current = { kind: 'resize', handle, start: pt, originRect: selection };
        return;
      }
      // Bug #1 fix: clicking an existing text annotation in select mode re-opens it for editing/moving!
      const hitTextIdx = hitTestTextAnnotation(pt, annotations);
      if (hitTextIdx >= 0) {
        openExistingTextForEdit(hitTextIdx, annotations);
        return;
      }
      if (isInsideRect(pt, selection)) {
        clearOcrAndTranslateState();
        dragRef.current = {
          kind: 'move',
          start: pt,
          originRect: selection,
          originAnnotations: annotations,
          lastAppliedDx: 0,
          lastAppliedDy: 0,
        };
        return;
      }
      return;
    }

    if (tool === 'ocr' || tool === 'translate') return;
    if (!isInsideRect(pt, selection)) return;

    if (tool === 'text') {
      // Bug #1 fix: clicking an existing text annotation edits it in-place instead of creating a duplicate!
      const hitTextIdx = hitTestTextAnnotation(pt, annotations);
      if (hitTextIdx >= 0) {
        openExistingTextForEdit(hitTextIdx, annotations);
        return;
      }
      setTextDraft({ editingIndex: null, x: pt.x, y: pt.y, value: '' });
      window.setTimeout(() => textInputRef.current?.focus(), 20);
      return;
    }

    dragRef.current = { kind: 'draw', start: pt };
    if (tool === 'rect') {
      const nextOp: AnnotationOp = {
        kind: 'rect',
        x: pt.x,
        y: pt.y,
        width: 0,
        height: 0,
        color,
        strokeWidth: STROKE_WIDTH_MAP[strokeSize],
      };
      draftOpRef.current = nextOp;
      setDraftOp(nextOp);
    } else if (tool === 'arrow') {
      const nextOp: AnnotationOp = {
        kind: 'arrow',
        from: pt,
        to: pt,
        color,
        strokeWidth: STROKE_WIDTH_MAP[strokeSize],
      };
      draftOpRef.current = nextOp;
      setDraftOp(nextOp);
    } else if (tool === 'mosaic') {
      const nextOp: AnnotationOp = {
        kind: 'mosaic',
        points: [pt],
        brushRadius: MOSAIC_BRUSH_RADIUS_MAP[strokeSize],
        blockSize: MOSAIC_BLOCK_SIZE_MAP[strokeSize],
      };
      // 仅记录起点，待真正拖动涂抹时再渲染预览，避免原地双击确认截图时闪现单点马赛克
      draftOpRef.current = nextOp;
    }
  };

  const applyPointerMove = (pt: Point2D) => {
    setCursorPos(pt);
    const rgba = sourceRgbaRef.current;
    if (rgba) {
      const actualSf = rgba.width / Math.max(1, viewportBounds.width);
      const [r, g, b] = readRgbaPixel(rgba, pt.x * actualSf, pt.y * actualSf);
      const nextHex = rgbToHex(r, g, b);
      setCursorHex((prev) => (prev === nextHex ? prev : nextHex));
    }

    const drag = dragRef.current;
    if (drag.kind === 'none') {
      // Update text annotation hover highlight when idle in select/text mode
      if (selection && !textDraft && (tool === 'select' || tool === 'text')) {
        const hit = hitTestTextAnnotation(pt, annotations);
        if (hit !== hoveredTextIndex) setHoveredTextIndex(hit);
      } else if (hoveredTextIndex !== -1) {
        setHoveredTextIndex(-1);
      }
      return;
    }

    if (drag.kind === 'pendingCreate') {
      if (!isWindowSelectClick(drag.start, pt)) {
        dragRef.current = { kind: 'create', start: drag.start };
        setSelection(normalizeSelectionRect(drag.start, pt, viewportBounds));
      }
    } else if (drag.kind === 'create') {
      setSelection(normalizeSelectionRect(drag.start, pt, viewportBounds));
    } else if (drag.kind === 'move') {
      const dx = pt.x - drag.start.x;
      const dy = pt.y - drag.start.y;
      const nextRect = moveRectWithinBounds(drag.originRect, dx, dy, viewportBounds);
      const actualDx = nextRect.x - drag.originRect.x;
      const actualDy = nextRect.y - drag.originRect.y;
      drag.lastAppliedDx = actualDx;
      drag.lastAppliedDy = actualDy;
      setSelection(nextRect);
      if (drag.originAnnotations.length > 0) {
        const translated = translateAnnotations(drag.originAnnotations, actualDx, actualDy);
        setAnnotationHistory((prev) => ({ ...prev, present: translated }));
      }
    } else if (drag.kind === 'resize') {
      const dx = pt.x - drag.start.x;
      const dy = pt.y - drag.start.y;
      setSelection(resizeRectByHandle(drag.originRect, drag.handle, dx, dy, viewportBounds));
    } else if (drag.kind === 'dragText' && textDraft) {
      setTextDraft({
        ...textDraft,
        x: drag.originX + (pt.x - drag.start.x),
        y: drag.originY + (pt.y - drag.start.y),
      });
    } else if (drag.kind === 'draw') {
      if (tool === 'rect') {
        const r = normalizeSelectionRect(drag.start, pt, viewportBounds);
        const nextOp: AnnotationOp = {
          kind: 'rect',
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          color,
          strokeWidth: STROKE_WIDTH_MAP[strokeSize],
        };
        draftOpRef.current = nextOp;
        setDraftOp(nextOp);
      } else if (tool === 'arrow') {
        const nextOp: AnnotationOp = {
          kind: 'arrow',
          from: drag.start,
          to: pt,
          color,
          strokeWidth: STROKE_WIDTH_MAP[strokeSize],
        };
        draftOpRef.current = nextOp;
        setDraftOp(nextOp);
      } else if (tool === 'mosaic') {
        const prev = draftOpRef.current;
        if (prev && prev.kind === 'mosaic') {
          const nextOp: AnnotationOp = { ...prev, points: [...prev.points, pt] };
          draftOpRef.current = nextOp;
          setDraftOp(nextOp);
        }
      }
    }
  };
  applyPointerMoveRef.current = applyPointerMove;

  const flushPendingPointerMove = useCallback((finalPt?: Point2D) => {
    if (pointerRafRef.current !== null) {
      window.cancelAnimationFrame(pointerRafRef.current);
      pointerRafRef.current = null;
    }
    const pt = finalPt ?? pendingPointerRef.current;
    pendingPointerRef.current = null;
    if (pt) {
      applyPointerMoveRef.current(pt);
    }
  }, []);

  const handlePointerMove = (e: React.PointerEvent) => {
    pendingPointerRef.current = { x: e.clientX, y: e.clientY };
    if (pointerRafRef.current === null) {
      pointerRafRef.current = window.requestAnimationFrame(() => {
        pointerRafRef.current = null;
        const pt = pendingPointerRef.current;
        if (!pt) return;
        pendingPointerRef.current = null;
        applyPointerMoveRef.current(pt);
      });
    }
  };

  const finishPointerDrag = useCallback(
    (e?: PointerEvent | React.PointerEvent) => {
      if (dragRef.current.kind === 'none') return;
      // Flush the latest pointer coordinate synchronously before ending the drag so
      // high-speed flick releases never lose the final pixel delta between rAF ticks.
      const releasePt =
        e && typeof e.clientX === 'number' && typeof e.clientY === 'number'
          ? { x: e.clientX, y: e.clientY }
          : undefined;
      flushPendingPointerMove(releasePt);

      const drag = dragRef.current;
      dragRef.current = { kind: 'none' };

      if (drag.kind === 'pendingCreate') {
        setIsCreatingSelection(false);
        if (drag.hoveredWindow) {
          const w = drag.hoveredWindow;
          setSelection({ x: w.x, y: w.y, width: w.width, height: w.height });
        }
      } else if (drag.kind === 'create') {
        // Bug #2 fix: flip reactive state so React immediately renders the toolbar on pointerup!
        setIsCreatingSelection(false);
        setSelection((cur) => {
          if (!cur || cur.width < 6 || cur.height < 6) return null;
          return cur;
        });
      } else if (drag.kind === 'move') {
        if (drag.lastAppliedDx !== 0 || drag.lastAppliedDy !== 0) {
          const shiftX = drag.lastAppliedDx;
          const shiftY = drag.lastAppliedDy;
          setAnnotationHistory((prev) => ({
            ...prev,
            past: prev.past.map((snap) => translateAnnotations(snap, shiftX, shiftY)),
            future: prev.future.map((snap) => translateAnnotations(snap, shiftX, shiftY)),
          }));
        }
      } else if (drag.kind === 'draw' && draftOpRef.current) {
        const finalOp = draftOpRef.current;
        if (isMeaningfulDraftAnnotation(finalOp)) {
          setAnnotationHistory((prev) => ({
            past: [...prev.past, prev.present],
            present: pushAnnotation(prev.present, finalOp),
            future: [],
          }));
        }
        draftOpRef.current = null;
        setDraftOp(null);
      }
    },
    [flushPendingPointerMove],
  );

  // Ensure releasing pointer even at screen edges always finalizes selection & reveals toolbar
  useEffect(() => {
    window.addEventListener('pointerup', finishPointerDrag);
    return () => window.removeEventListener('pointerup', finishPointerDrag);
  }, [finishPointerDrag]);

  const cursorStyle = useMemo(() => {
    if (!selection || isCreatingSelection) return 'crosshair';
    if (tool === 'ocr' || tool === 'translate') {
      return isInsideRect(cursorPos, selection) ? 'text' : 'default';
    }
    if (tool === 'select') {
      const h = hitTestHandle(cursorPos, selection);
      if (h) return HANDLE_CURSORS[h];
      if (hoveredTextIndex >= 0) return 'text';
      if (isInsideRect(cursorPos, selection)) return 'move';
      return 'default';
    }
    if (tool === 'text') return 'text';
    return 'crosshair';
  }, [selection, isCreatingSelection, tool, cursorPos, hoveredTextIndex]);

  // Bug #2 fix: depends on reactive `isCreatingSelection` so toolbar snaps in immediately on release!
  const showToolbar = Boolean(
    selection && selection.width >= 8 && selection.height >= 8 && !isCreatingSelection,
  );

  // 通过 ResizeObserver 实时追踪悬浮工具栏及子栏/提示卡总尺寸，防止展开后超出屏幕底边或顶边
  useEffect(() => {
    if (!showToolbar) return;
    const node = toolbarContainerRef.current;
    if (!node) return;
    const updateSize = () => {
      const rect = node.getBoundingClientRect();
      const nextW = Math.max(240, Math.ceil(rect.width));
      const nextH = Math.max(40, Math.ceil(rect.height));
      setToolbarSize((prev) => {
        if (Math.abs(prev.width - nextW) < 1 && Math.abs(prev.height - nextH) < 1) {
          return prev;
        }
        return { width: nextW, height: nextH };
      });
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateSize);
    ro.observe(node);
    return () => ro.disconnect();
  }, [showToolbar, tool, textDraft, missingLangs.length, ocrLoading, translateLoading, downloadingLang]);

  const toolbarPlacement = useMemo(() => {
    if (!showToolbar || !selection) {
      return null;
    }
    const anchorRect =
      translationActive && !showOriginalCompare && renderedTranslations.length > 0
        ? computeTranslatedOverlayBounds(selection, renderedTranslations, viewportBounds)
        : selection;
    return computeFloatingToolbarPos(anchorRect, viewportBounds, toolbarSize);
  }, [
    showToolbar,
    selection,
    viewportBounds,
    toolbarSize,
    translationActive,
    showOriginalCompare,
    renderedTranslations,
  ]);

  const magLeft = cursorPos.x + 22 + 132 > viewportBounds.width ? cursorPos.x - 152 : cursorPos.x + 22;
  const magTop = cursorPos.y + 22 + 168 > viewportBounds.height ? cursorPos.y - 186 : cursorPos.y + 22;

  const showStyleBar =
    tool === 'rect' || tool === 'arrow' || tool === 'mosaic' || tool === 'text' || textDraft !== null;

  /**
   * 处理截图选区内的双击确认完成动作：
   * 支持默认选区模式及矩形、箭头、马赛克、文字标注模式下的空白处双击直接完成复制；
   * 提字与翻译模式继续保留双击选词，工具栏、已有文字标注及非空文字输入框继续保留原有交互。
   */
  const handleOverlayDoubleClick = (e: React.MouseEvent) => {
    if (tool === 'ocr' || tool === 'translate') return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-screenshot-ui]')) {
      // 文字工具态下第 1 下点击刚弹出的全新零字符空输入框不阻断双击完成截图
      const isFreshEmptyTextDraft =
        target.tagName === 'TEXTAREA' &&
        textDraft !== null &&
        textDraft.editingIndex === null &&
        textDraft.value.length === 0;
      if (!isFreshEmptyTextDraft) return;
    }
    const pt = { x: e.clientX, y: e.clientY };
    if (hitTestTextAnnotation(pt, annotations) >= 0) return;
    if (!selection || !isInsideRect(pt, selection)) return;
    if (textDraft && textDraft.editingIndex === null && textDraft.value.length === 0) {
      setTextDraft(null);
    }
    void handleCompleteCopy();
  };

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointerDrag}
      onDoubleClick={handleOverlayDoubleClick}
      onContextMenu={(e) => e.preventDefault()}
      className="relative w-screen h-screen overflow-hidden select-none"
      style={{ cursor: cursorStyle, background: 'transparent' }}
    >
      {/* Static Full-Screen Frozen High-DPI Background Canvas (painted once per capture, GPU-resident) */}
      <canvas
        ref={bgCanvasRef}
        className="block pointer-events-none"
        style={{
          width: session ? `${session.logicalWidth}px` : '100%',
          height: session ? `${session.logicalHeight}px` : '100%',
        }}
      />

      {/* Transparent Interactive Overlay Canvas (veil cutout + selection border + handles + annotations) */}
      <canvas
        ref={canvasRef}
        className="block absolute inset-0 pointer-events-none"
        style={{
          width: session ? `${session.logicalWidth}px` : '100%',
          height: session ? `${session.logicalHeight}px` : '100%',
        }}
      />

      {/* Live Selection / Hovered App Window Dimensions Pill */}
      {(() => {
        const activeRect =
          selection && selection.width >= 6 && selection.height >= 6 ? selection : hoveredWindow;
        if (!activeRect) return null;
        const winTitle = !selection && hoveredWindow?.title ? hoveredWindow.title : null;
        const pillX = Math.round(Math.max(8, activeRect.x));
        const pillY = Math.round(activeRect.y >= 30 ? activeRect.y - 26 : activeRect.y + 8);
        return (
          <div
            className="pointer-events-none fixed z-30 px-2 py-0.5 rounded-md text-[11px] font-mono tabular-nums text-white shadow-md flex items-center gap-1.5"
            style={{
              left: 0,
              top: 0,
              transform: `translate3d(${pillX}px, ${pillY}px, 0)`,
              willChange: 'transform',
              background: 'rgba(15, 23, 42, 0.86)',
            }}
          >
            {winTitle && <span className="font-sans font-medium" style={{ color: 'var(--accent)' }}>{winTitle}</span>}
            <span className="ap-din">
              {Math.round(activeRect.width * scaleFactor)} ×{' '}
              {Math.round(activeRect.height * scaleFactor)}
            </span>
          </div>
        );
      })()}

      {/* 8x Pixel Magnifier + Color Hex Pick (`C`) */}
      {showMagnifier && cursorPos.x >= 0 && (
        <div
          className="pointer-events-none fixed z-40 rounded-[14px] overflow-hidden ap-lg ap-lg-thick"
          style={{
            left: 0,
            top: 0,
            transform: `translate3d(${Math.round(Math.max(8, magLeft))}px, ${Math.round(Math.max(8, magTop))}px, 0)`,
            willChange: 'transform',
            width: 126,
            background: 'rgba(14, 20, 24, 0.90)',
            color: '#EFF4F7',
            boxShadow: 'var(--shadow-modal)',
          }}
        >
          <canvas ref={magnifierRef} width={120} height={120} className="block m-[3px] rounded-lg" />
          <div className="px-2 pb-1.5 pt-0.5 text-[10.5px] ap-din leading-tight space-y-0.5">
            <div className="flex items-center justify-between opacity-80">
              <span>
                {Math.round(cursorPos.x)}, {Math.round(cursorPos.y)}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <span
                className="w-2.5 h-2.5 rounded-sm border border-white/40 shrink-0"
                style={{ background: cursorHex }}
              />
              <span>{cursorHex}</span>
            </div>
            <div className="text-[10px] opacity-90" style={{ color: 'var(--accent)' }}>
              {hoveredWindow && !selection
                ? isEn
                  ? 'Click window · Drag · C'
                  : '单击选窗口 · 拖动框选'
                : isEn
                  ? 'C: Copy color · Esc'
                  : '按 C 取色 · 拖动框选'}
            </div>
          </div>
        </div>
      )}

      {/* Inline IME-Safe Text Annotation Editor (sub-pixel aligned with Canvas & saved PNG!) */}
      {textDraft &&
        (() => {
          const fontSize = TEXT_FONT_SIZE_MAP[strokeSize];
          const lineH = computeTextLineHeight(fontSize);
          const editorOrigin = computeTextEditorBoxOrigin({ x: textDraft.x, y: textDraft.y });
          const lines = textDraft.value.split('\n');
          const placeHandleBelow = editorOrigin.y < 22;
          let maxLineUnits = 0;
          for (const line of lines) {
            let u = 0;
            for (const ch of line) u += (ch.codePointAt(0) ?? 0) > 0xff ? 1.04 : 0.64;
            if (u > maxLineUnits) maxLineUnits = u;
          }
          const editorWidth = Math.min(
            Math.max(
              156,
              Math.ceil(maxLineUnits * fontSize) +
                TEXT_EDITOR_PADDING_X * 2 +
                TEXT_EDITOR_BORDER * 2 +
                28,
            ),
            Math.max(200, viewportBounds.width - Math.max(8, editorOrigin.x) - 12),
          );
          return (
            <div
              data-screenshot-ui
              className="fixed z-40"
              style={{ left: editorOrigin.x, top: editorOrigin.y }}
            >
              <div
                onPointerDown={(e) => {
                  e.stopPropagation();
                  dragRef.current = {
                    kind: 'dragText',
                    start: { x: e.clientX, y: e.clientY },
                    originX: textDraft.x,
                    originY: textDraft.y,
                  };
                }}
                className="absolute left-0 h-4 px-1.5 bg-blue-600/92 text-[9.5px] text-white cursor-move flex items-center justify-between gap-2 select-none whitespace-nowrap"
                style={
                  placeHandleBelow
                    ? { top: '100%', borderRadius: '0 0 4px 4px' }
                    : { bottom: '100%', borderRadius: '4px 4px 0 0' }
                }
              >
                <span>
                  {(() => {
                    if (textDraft.editingIndex !== null) {
                      return isEn
                        ? `Edit Text · Drag · ${commitKeyHint}`
                        : `编辑文字 · 拖动 · ${commitKeyHint} 完成`;
                    }
                    return isEn
                      ? `Drag · ${commitKeyHint}`
                      : `拖动定位 · ${commitKeyHint} 完成`;
                  })()}
                </span>
              </div>
              <textarea
                ref={textInputRef}
                value={textDraft.value}
                onChange={(e) => setTextDraft({ ...textDraft, value: e.target.value })}
                onCompositionStart={() => {
                  isComposingRef.current = true;
                }}
                onCompositionEnd={() => {
                  isComposingRef.current = false;
                }}
                rows={Math.max(1, lines.length)}
                wrap="off"
                placeholder={isEn ? 'Type text...' : '输入标注文字...'}
                className="block border border-blue-500 bg-black/40 backdrop-blur-xs outline-none resize-none overflow-hidden"
                style={{
                  width: editorWidth,
                  margin: 0,
                  padding: `${TEXT_EDITOR_PADDING_Y}px ${TEXT_EDITOR_PADDING_X}px`,
                  borderWidth: TEXT_EDITOR_BORDER,
                  borderRadius: placeHandleBelow ? '4px 4px 4px 0' : '0 4px 4px 4px',
                  color,
                  fontFamily: ANNOTATION_FONT_FAMILY,
                  fontSize,
                  fontWeight: 600,
                  lineHeight: `${lineH}px`,
                  letterSpacing: 0,
                  whiteSpace: 'pre',
                  boxSizing: 'border-box',
                }}
              />
            </div>
          );
        })()}

      {/* WeChat-Style In-Place Selectable OCR Text Layer */}
      {selection && tool === 'ocr' && ocrResult && ocrResult.lines.length > 0 && (
        <div
          data-screenshot-text-layer
          className="fixed z-30 overflow-hidden select-text"
          style={{
            left: selection.x,
            top: selection.y,
            width: selection.width,
            height: selection.height,
            userSelect: 'text',
            WebkitUserSelect: 'text',
          }}
        >
          {ocrResult.lines.map((line, idx) => {
            const lx = line.x * selection.width;
            const ly = line.y * selection.height;
            const lw = Math.max(8, line.width * selection.width);
            const lh = Math.max(10, line.height * selection.height);
            const fs = Math.max(10, Math.round(lh * 0.84 * 10) / 10);
            const measuredW = Math.max(1, measureTextWidth(line.text, fs));
            const scaleX = Math.max(0.45, Math.min(2.2, lw / measuredW));
            return (
              <span
                key={`${idx}_${Math.round(lx)}_${Math.round(ly)}`}
                className="ap-ocr-line-span absolute block whitespace-pre leading-none rounded-[3px]"
                style={{
                  left: lx,
                  top: ly,
                  width: lw,
                  height: lh,
                  fontSize: fs,
                  lineHeight: `${lh}px`,
                  fontFamily: ANNOTATION_FONT_FAMILY,
                  color: 'transparent',
                  background: 'rgba(59, 130, 246, 0.10)',
                  boxShadow: 'inset 0 0 0 1px rgba(96, 165, 250, 0.28)',
                  cursor: 'text',
                  overflow: 'visible',
                  userSelect: 'text',
                  WebkitUserSelect: 'text',
                }}
              >
                <span
                  className="ap-ocr-line-span inline-block origin-left whitespace-pre"
                  style={{
                    transform: `scaleX(${scaleX})`,
                    color: 'transparent',
                    userSelect: 'text',
                    WebkitUserSelect: 'text',
                  }}
                >
                  {line.text}
                </span>
                {'\n'}
              </span>
            );
          })}
        </div>
      )}

      {/* Selectable Transparent Overlay over In-Place Translated Blocks */}
      {selection &&
        tool === 'translate' &&
        translationActive &&
        !showOriginalCompare &&
        renderedTranslations.length > 0 && (
          <div
            data-screenshot-text-layer
            className="fixed z-30 overflow-visible select-text"
            style={{
              left: selection.x,
              top: selection.y,
              width: selection.width,
              height: selection.height,
              userSelect: 'text',
              WebkitUserSelect: 'text',
            }}
          >
            {renderedTranslations.map((block) => (
              <div
                key={block.id}
                className="ap-translated-select-span absolute overflow-visible"
                style={{
                  left: block.layout.box.x,
                  top: block.layout.box.y,
                  width: block.layout.box.width,
                  height: block.layout.box.height,
                  padding: '3px 5px',
                  fontFamily: ANNOTATION_FONT_FAMILY,
                  fontSize: block.layout.fontSize,
                  fontWeight: 500,
                  lineHeight: `${block.layout.lineHeight}px`,
                  color: 'transparent',
                  whiteSpace: 'pre-wrap',
                  cursor: 'text',
                  userSelect: 'text',
                  WebkitUserSelect: 'text',
                }}
              >
                {block.layout.lines.join('\n')}
                {'\n'}
              </div>
            ))}
          </div>
        )}

      {/* Floating Annotation & Action Toolbar */}
      {toolbarPlacement && (
        <div
          ref={toolbarContainerRef}
          data-screenshot-ui
          className={`fixed z-40 flex items-end gap-1.5 ${
            toolbarPlacement.side === 'top' ? 'flex-col-reverse' : 'flex-col'
          }`}
          style={{ left: toolbarPlacement.x, top: toolbarPlacement.y }}
        >
          {/* Main Toolbar（G3 液态玻璃胶囊 + 强调色激活态） */}
          <div className="flex items-center gap-1 px-2.5 py-1.5 rounded-full ap-lg ap-lg-thick text-[var(--text-1)]" style={{ boxShadow: 'var(--shadow-modal)' }}>
            {(
              [
                { key: 'rect', icon: Square, label: isEn ? 'Rectangle' : '矩形' },
                { key: 'arrow', icon: ArrowUpRight, label: isEn ? 'Arrow' : '箭头' },
                { key: 'mosaic', icon: Grid2x2, label: isEn ? 'Mosaic' : '马赛克' },
                { key: 'text', icon: Type, label: isEn ? 'Text' : '文字' },
              ] as const
            ).map(({ key, icon: Icon, label }) => {
              const active = tool === key;
              return (
                <button
                  key={key}
                  type="button"
                  title={label}
                  onClick={() => {
                    commitTextDraft();
                    setTool((cur) => (cur === key ? 'select' : key));
                  }}
                  className="p-1.5 rounded-full transition-colors cursor-pointer"
                  style={{
                    background: active ? 'var(--accent)' : 'transparent',
                    color: active ? 'var(--accent-ink)' : 'var(--text-1)',
                  }}
                >
                  <Icon className="w-4 h-4" />
                </button>
              );
            })}

            <div className="w-px h-5 mx-0.5" style={{ background: 'var(--hairline)' }} />

            {/* OCR Text Extract */}
            <button
              type="button"
              title={isEn ? 'Extract Text (O)' : '提取文字 (O)'}
              disabled={ocrLoading}
              onClick={() => {
                if (tool === 'ocr') {
                  window.getSelection()?.removeAllRanges();
                  setTool('select');
                } else {
                  void handleActivateOcr();
                }
              }}
              className="px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              style={{
                background: tool === 'ocr' ? 'var(--accent)' : 'transparent',
                color: tool === 'ocr' ? 'var(--accent-ink)' : 'var(--text-1)',
              }}
            >
              {ocrLoading && tool === 'ocr' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ScanText className="w-3.5 h-3.5" />
              )}
              <span>{isEn ? 'Text' : '提字'}</span>
            </button>

            {/* Offline In-Place Translation */}
            <button
              type="button"
              title={isEn ? 'Offline Translate (L)' : '本地离线翻译 (L)'}
              disabled={ocrLoading || translateLoading}
              onClick={() => {
                if (tool === 'translate') {
                  setTranslationActive(false);
                  setMissingLangs([]);
                  setTool('select');
                } else {
                  void handleActivateTranslate();
                }
              }}
              className="px-2.5 py-1 rounded-full text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              style={{
                background:
                  tool === 'translate' || translationActive ? 'var(--accent)' : 'transparent',
                color: tool === 'translate' || translationActive ? 'var(--accent-ink)' : 'var(--text-1)',
              }}
            >
              {(ocrLoading || translateLoading) && tool === 'translate' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Languages className="w-3.5 h-3.5" />
              )}
              <span>{isEn ? 'Translate' : '翻译'}</span>
            </button>

            <div className="w-px h-5 bg-white/15 mx-0.5" />

            <button
              type="button"
              title={isEn ? `Undo (${undoKeyHint})` : `撤销 (${undoKeyHint})`}
              disabled={undoStack.length === 0}
              onClick={() => {
                commitTextDraft();
                handleUndoAnnotations();
              }}
              className="p-1.5 rounded-lg hover:bg-white/12 disabled:opacity-35 transition-colors cursor-pointer"
            >
              <Undo2 className="w-4 h-4" />
            </button>

            <button
              type="button"
              title={isEn ? `Redo (${redoKeyHint})` : `重做 (${redoKeyHint})`}
              disabled={redoStack.length === 0}
              onClick={() => {
                commitTextDraft();
                handleRedoAnnotations();
              }}
              className="p-1.5 rounded-lg hover:bg-white/12 disabled:opacity-35 transition-colors cursor-pointer"
            >
              <Redo2 className="w-4 h-4" />
            </button>

            <div className="w-px h-5 bg-white/15 mx-0.5" />

            <button
              type="button"
              title={isEn ? 'Pin to Screen & Copy' : '屏幕贴图（置顶对照并同步入剪贴板）'}
              disabled={busy}
              onClick={() => void handlePinScreenshot()}
              className="px-2 py-1 rounded-full hover:bg-[var(--accent-soft)] text-xs font-medium flex items-center gap-1 cursor-pointer"
              style={{ color: 'var(--accent)' }}
            >
              <Pin className="w-3.5 h-3.5" />
              <span>{isEn ? 'Pin' : '贴图'}</span>
            </button>

            <button
              type="button"
              title={isEn ? 'Save PNG' : '另存为 PNG'}
              disabled={busy}
              onClick={() => void handleSaveFile()}
              className="p-1.5 rounded-full hover:bg-[var(--bg-subtle-hover)] transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
            </button>

            <button
              type="button"
              title={isEn ? 'Cancel (Esc)' : '取消 (Esc)'}
              onClick={() => void handleCancel()}
              className="p-1.5 rounded-full hover:bg-[var(--status-red-soft)] transition-colors cursor-pointer"
              style={{ color: 'var(--status-red)' }}
            >
              <X className="w-4 h-4" />
            </button>

            <button
              type="button"
              title={isEn ? 'Copy to Clipboard (Enter)' : '完成并复制 (Enter)'}
              disabled={busy}
              onClick={() => void handleCompleteCopy()}
              className="px-3 py-1 rounded-full text-xs font-semibold flex items-center gap-1 cursor-pointer ml-0.5 hover:opacity-90"
              style={{ background: 'var(--accent)', color: 'var(--accent-ink)' }}
            >
              <Check className="w-3.5 h-3.5" />
              <span>{isEn ? 'Done' : '完成'}</span>
            </button>
          </div>

          {/* Secondary Style Bar (7 Colors + 3 Stroke/Brush Sizes，G3 玻璃胶囊) */}
          {showStyleBar && (
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-full ap-lg ap-lg-thick text-[var(--text-1)] text-xs" style={{ boxShadow: 'var(--shadow-float)' }}>
              <div className="flex items-center gap-1">
                {(
                  [
                    { k: 'sm', dot: 5, label: isEn ? 'S' : '细' },
                    { k: 'md', dot: 8, label: isEn ? 'M' : '中' },
                    { k: 'lg', dot: 11, label: isEn ? 'L' : '粗' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.k}
                    type="button"
                    title={s.label}
                    onClick={() => setStrokeSize(s.k)}
                    className="w-6 h-6 rounded-md flex items-center justify-center cursor-pointer"
                    style={{
                      background: strokeSize === s.k ? 'var(--accent-soft)' : 'transparent',
                      color: strokeSize === s.k ? 'var(--accent)' : 'var(--text-1)',
                    }}
                  >
                    <span
                      className="rounded-full"
                      style={{ width: s.dot, height: s.dot, background: 'currentColor' }}
                    />
                  </button>
                ))}
              </div>

              {tool !== 'mosaic' && (
                <>
                  <div className="w-px h-4" style={{ background: 'var(--hairline)' }} />
                  <div className="flex items-center gap-1.5">
                    {ANNOTATION_COLORS.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setColor(hex)}
                        className="w-4 h-4 rounded-full cursor-pointer transition-transform"
                        style={{
                          background: hex,
                          border:
                            color === hex
                              ? '2px solid var(--accent)'
                              : '1.5px solid var(--hairline)',
                          transform: color === hex ? 'scale(1.18)' : 'scale(1)',
                        }}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {/* Secondary OCR Bar（G3 玻璃胶囊） */}
          {tool === 'ocr' && (
            <div
              className="flex items-center gap-2 px-3 py-1.5 rounded-full ap-lg ap-lg-thick text-xs"
              style={{ color: 'var(--text-1)', boxShadow: 'var(--shadow-float)' }}
            >
              {ocrLoading ? (
                <span className="flex items-center gap-1.5" style={{ color: 'var(--accent)' }}>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {isEn ? 'Extracting text locally...' : '正在本地识别文字...'}
                </span>
              ) : (
                <>
                  <span style={{ color: 'var(--text-2)' }}>
                    {isEn
                      ? `${ocrResult?.lines.length ?? 0} lines · Drag on image to select`
                      : `已识别 ${ocrResult?.lines.length ?? 0} 行 · 可在图上直接划选`}
                  </span>
                  {!isMac && (
                    <>
                      <div className="w-px h-4" style={{ background: 'var(--hairline)' }} />
                      <select
                        aria-label={isEn ? 'OCR language' : '识别语种'}
                        value={ocrPreferredLang}
                        onChange={(e) => void handleChangeWindowsOcrLang(e.target.value)}
                        className="rounded-md px-1.5 py-0.5 text-xs outline-none cursor-pointer"
                        style={{
                          background: 'var(--field)',
                          color: 'var(--text-1)',
                          border: '0.5px solid var(--hairline)',
                        }}
                      >
                        <option value="auto">{isEn ? 'Auto' : '自动'}</option>
                        {TRANSLATION_LANGUAGES.map((item) => (
                          <option key={item.code} value={item.code}>
                            {isEn ? item.labelEn : item.labelZh}
                          </option>
                        ))}
                      </select>
                    </>
                  )}
                  <div className="w-px h-4" style={{ background: 'var(--hairline)' }} />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCopyActiveText(true)}
                    className="px-2.5 py-0.5 rounded-full font-medium flex items-center gap-1 cursor-pointer hover:opacity-90 disabled:opacity-50"
                    style={{ background: 'var(--accent)', color: 'var(--accent-ink)' }}
                  >
                    <Copy className="w-3 h-3" />
                    <span>{isEn ? `Copy (${copyKeyHint})` : `复制 (${copyKeyHint})`}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleActivateTranslate()}
                    className="px-2 py-0.5 rounded-full hover:bg-[var(--accent-soft)] flex items-center gap-1 cursor-pointer"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Languages className="w-3 h-3" />
                    <span>{isEn ? 'Translate' : '翻译'}</span>
                  </button>
                  {ocrResult?.missingWindowsOcrLang && (
                    <button
                      type="button"
                      onClick={() =>
                        void screenshotOcrApi.openOsLanguageSettings('windows_language', true)
                      }
                      className="px-2 py-0.5 rounded-full flex items-center gap-1 cursor-pointer"
                      style={{
                        background: 'var(--status-orange-soft)',
                        color: 'var(--status-orange)',
                      }}
                    >
                      <Settings className="w-3 h-3" />
                      <span>{isEn ? 'Install OCR Pack' : '安装系统 OCR 语言包'}</span>
                    </button>
                  )}
                </>
              )}
            </div>
          )}

          {/* Secondary Translation Control Bar（G3 玻璃胶囊与卡片） */}
          {tool === 'translate' && (
            <div className="flex flex-col items-end gap-1.5">
              <div
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full ap-lg ap-lg-thick text-xs"
                style={{ color: 'var(--text-1)', boxShadow: 'var(--shadow-float)' }}
              >
                {ocrLoading || translateLoading ? (
                  <span className="flex items-center gap-1.5 px-1" style={{ color: 'var(--accent)' }}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    {resolveOverlayTranslateStatusText(ocrLoading, isEn)}
                  </span>
                ) : (
                  <>
                    <select
                      aria-label={isEn ? 'Source language' : '源语言'}
                      value={sourceLang}
                      onChange={(e) =>
                        void handleChangeTranslateLanguages(
                          e.target.value as TranslationLangCode,
                          targetLang,
                        )
                      }
                      className="rounded-md px-1.5 py-0.5 text-xs outline-none cursor-pointer"
                      style={{
                        background: 'var(--field)',
                        color: 'var(--text-1)',
                        border: '0.5px solid var(--hairline)',
                      }}
                    >
                      {TRANSLATION_LANGUAGES.map((item) => (
                        <option key={item.code} value={item.code}>
                          {isEn ? item.labelEn : item.labelZh}
                        </option>
                      ))}
                    </select>
                    <ArrowRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-3)' }} />
                    <select
                      aria-label={isEn ? 'Target language' : '目标语言'}
                      value={targetLang}
                      onChange={(e) =>
                        void handleChangeTranslateLanguages(
                          sourceLang,
                          e.target.value as TranslationLangCode,
                        )
                      }
                      className="rounded-md px-1.5 py-0.5 text-xs outline-none cursor-pointer"
                      style={{
                        background: 'var(--field)',
                        color: 'var(--text-1)',
                        border: '0.5px solid var(--hairline)',
                      }}
                    >
                      {TRANSLATION_LANGUAGES.filter((l) => l.code !== sourceLang).map((item) => (
                        <option key={item.code} value={item.code}>
                          {isEn ? item.labelEn : item.labelZh}
                        </option>
                      ))}
                    </select>

                    {renderedTranslations.length > 0 && (
                      <>
                        <div className="w-px h-4 mx-0.5" style={{ background: 'var(--hairline)' }} />
                        <button
                          type="button"
                          onClick={() => setShowOriginalCompare((v) => !v)}
                          className="px-2.5 py-0.5 rounded-full flex items-center gap-1 cursor-pointer transition-colors"
                          style={{
                            background: showOriginalCompare ? 'var(--accent)' : 'var(--bg-subtle)',
                            color: showOriginalCompare ? 'var(--accent-ink)' : 'var(--text-1)',
                          }}
                        >
                          <Eye className="w-3 h-3" />
                          <span>{resolveCompareBtnLabel(showOriginalCompare, isEn)}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleCopyActiveText(true)}
                          className="px-2 py-0.5 rounded-full hover:bg-[var(--bg-subtle-hover)] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          style={{ color: 'var(--text-1)' }}
                        >
                          <Copy className="w-3 h-3" />
                          <span>{isEn ? 'Copy' : '复制译文'}</span>
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>

              {/* Missing Local Language Pack Prompt Card（G3 厚玻璃卡片） */}
              {missingLangs.length > 0 && (
                <div
                  className="max-w-[440px] px-3.5 py-2.5 rounded-[14px] ap-lg ap-lg-thick text-xs space-y-2"
                  style={{
                    color: 'var(--text-1)',
                    borderColor: 'color-mix(in srgb, var(--status-orange) 42%, var(--hairline))',
                    boxShadow: 'var(--shadow-float)',
                  }}
                >
                  <div className="font-medium leading-snug" style={{ color: 'var(--status-orange)' }}>
                    {isEn
                      ? `Missing local offline language pack: ${missingLangs
                          .map((c) => getTranslationLanguageLabel(c, true))
                          .join(', ')}`
                      : `本地缺少离线语言包：${missingLangs
                          .map((c) => `「${getTranslationLanguageLabel(c, false)}」`)
                          .join('、')}`}
                  </div>
                  <div className="text-[11px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                    {resolveMissingPackHint(engineInfo?.engine, isEn)}
                  </div>

                  {downloadingLang && downloadProgress ? (
                    <div className="space-y-1.5">
                      <div
                        className="flex items-center justify-between text-[11px]"
                        style={{ color: 'var(--accent)' }}
                      >
                        <span>
                          {isEn
                            ? `Downloading ${getTranslationLanguageLabel(downloadingLang, true)}...`
                            : `正在下载「${getTranslationLanguageLabel(downloadingLang, false)}」语言包...`}
                        </span>
                        <span className="ap-din font-semibold">{downloadProgress.percent}%</span>
                      </div>
                      <div
                        className="h-1.5 rounded-full overflow-hidden"
                        style={{ background: 'var(--bg-subtle)' }}
                      >
                        <div
                          className="h-full transition-all duration-150"
                          style={{
                            width: `${Math.max(4, downloadProgress.percent)}%`,
                            background: 'var(--accent)',
                          }}
                        />
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => void screenshotOcrApi.cancelDownload(downloadingLang)}
                          className="px-2.5 py-0.5 rounded-full hover:bg-[var(--bg-subtle-hover)] cursor-pointer"
                          style={{ background: 'var(--bg-subtle)', color: 'var(--text-1)' }}
                        >
                          {isEn ? 'Cancel' : '取消下载'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-end gap-2">
                      {engineInfo?.engine === 'macos_native' && (
                        <button
                          type="button"
                          onClick={() =>
                            void screenshotOcrApi.openOsLanguageSettings('macos_translation', true)
                          }
                          className="px-2.5 py-1 rounded-full hover:bg-[var(--bg-subtle-hover)] cursor-pointer"
                          style={{ background: 'var(--bg-subtle)', color: 'var(--text-1)' }}
                        >
                          {isEn ? 'System Settings' : '打开系统设置'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDownloadMissingPacks()}
                        className="px-3 py-1 rounded-full font-medium flex items-center gap-1 cursor-pointer hover:opacity-90"
                        style={{ background: 'var(--accent)', color: 'var(--accent-ink)' }}
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{isEn ? 'Download Pack' : '下载语言包'}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Info Toast（实色高对比圆角 12px 条） */}
      {infoToast && (
        <div
          data-screenshot-ui
          className="fixed top-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-[12px] text-xs font-medium"
          style={{
            background: 'var(--toast-bg)',
            color: 'var(--toast-fg)',
            boxShadow: 'var(--shadow-float)',
          }}
        >
          {infoToast}
        </div>
      )}

      {/* Error Toast（实色高对比圆角 12px 条） */}
      {errorToast && (
        <div
          data-screenshot-ui
          className="fixed top-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-[12px] text-xs font-medium text-white"
          style={{
            background: 'var(--status-red)',
            boxShadow: 'var(--shadow-float)',
          }}
        >
          {errorToast}
        </div>
      )}
    </div>
  );
};

/** 返回截图翻译栏加载状态文案 */
function resolveOverlayTranslateStatusText(ocrLoading: boolean, isEn: boolean): string {
  if (ocrLoading) {
    return isEn ? 'Recognizing text...' : '正在识别文字...';
  }
  return isEn ? 'Translating locally...' : '正在本地离线翻译...';
}

/** 返回译文对比切换按钮文案 */
function resolveCompareBtnLabel(showOriginalCompare: boolean, isEn: boolean): string {
  if (showOriginalCompare) {
    return isEn ? 'Show Translated' : '显示译文';
  }
  return isEn ? 'Compare' : '对比原文';
}

/** 返回离线翻译语言包缺失引导文案 */
function resolveMissingPackHint(engine: string | undefined, isEn: boolean): string {
  if (engine === 'macos_native') {
    if (isEn) {
      return 'Download once via macOS System Translation to unlock bidirectional offline translation with your installed languages.';
    }
    return '通过 macOS 系统语言包下载一次，此后即可与本地已有语言包永久离线双向互转。';
  }
  if (isEn) {
    return 'Download once to your local cache (~50–72 MB per language) for 100% offline bidirectional translation.';
  }
  return '下载一次到本地缓存（单语种约 48–72 MB），完成后即可与本地已有语言包 100% 离线双向互转。';
}
