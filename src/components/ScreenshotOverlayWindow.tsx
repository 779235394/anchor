import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Download,
  Grid2x2,
  Pin,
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
  resizeRectByHandle,
  rgbToHex,
  undoAnnotation,
  type AnnotationOp,
  type DetectedWindowRect,
  type LogicalRect,
  type Point2D,
  type ResizeHandle,
  type ScreenshotMonitorSession,
  type ScreenshotTool,
  type StrokeSize,
} from '@/domain/screenshot';
import type { Lang } from '@/domain/types';
import { clipboardApi } from '@/services/clipboard';
import { screenshotApi } from '@/services/screenshot';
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
  sourceCtx: CanvasRenderingContext2D,
  sourceWidth: number,
  sourceHeight: number,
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

        const sx = Math.max(
          0,
          Math.min(sourceWidth - 1, Math.round(cellCx * scaleFactor)),
        );
        const sy = Math.max(
          0,
          Math.min(sourceHeight - 1, Math.round(cellCy * scaleFactor)),
        );
        const px = sourceCtx.getImageData(sx, sy, 1, 1).data;
        ctx.fillStyle = `rgb(${px[0]}, ${px[1]}, ${px[2]})`;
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
  sourceCtx: CanvasRenderingContext2D | null,
  sourceW: number,
  sourceH: number,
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
  } else if (op.kind === 'mosaic' && sourceCtx) {
    drawMosaicOp(ctx, sourceCtx, sourceW, sourceH, op, scaleFactor, offsetX, offsetY);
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
  const [annotations, setAnnotations] = useState<AnnotationOp[]>([]);
  const [draftOp, setDraftOp] = useState<AnnotationOp | null>(null);
  const [textDraft, setTextDraft] = useState<TextDraft | null>(null);
  const [hoveredTextIndex, setHoveredTextIndex] = useState<number>(-1);
  const [cursorPos, setCursorPos] = useState<Point2D>({ x: -100, y: -100 });
  const [cursorHex, setCursorHex] = useState<string>('#000000');
  const [busy, setBusy] = useState(false);
  const [errorToast, setErrorToast] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const magnifierRef = useRef<HTMLCanvasElement | null>(null);
  const sourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = useRef(false);
  const activeSessionIdRef = useRef<string | null>(null);

  const dragRef = useRef<
    | { kind: 'none' }
    | { kind: 'pendingCreate'; start: Point2D; hoveredWindow: DetectedWindowRect | null }
    | { kind: 'create'; start: Point2D }
    | { kind: 'move'; start: Point2D; originRect: LogicalRect }
    | { kind: 'resize'; handle: ResizeHandle; start: Point2D; originRect: LogicalRect }
    | { kind: 'draw'; start: Point2D }
    | { kind: 'dragText'; start: Point2D; originX: number; originY: number }
  >({ kind: 'none' });

  const isEn = lang === 'en';
  const isMac = isMacPlatform();

  const clearDisplayCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    sourceCanvasRef.current = null;
  }, []);

  const resetCaptureState = useCallback(() => {
    setSelection(null);
    setIsCreatingSelection(false);
    setTool('select');
    setAnnotations([]);
    setDraftOp(null);
    setTextDraft(null);
    setHoveredTextIndex(-1);
    setBusy(false);
    setErrorToast(null);
    dragRef.current = { kind: 'none' };
  }, []);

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

        // Zero PNG decode: blit raw RGBA bytes directly via ImageData -> putImageData!
        const srcCanvas = document.createElement('canvas');
        srcCanvas.width = physW;
        srcCanvas.height = physH;
        const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
        if (sctx) {
          const imgData = new ImageData(new Uint8ClampedArray(rawBuf), physW, physH);
          sctx.putImageData(imgData, 0, 0);
        }
        sourceCanvasRef.current = srcCanvas;

        // Synchronously paint the initial frozen frame + dim veil (+ hovered App window cutout!)
        // BEFORE revealing the native overlay window so frame 0 already highlights the window under cursor.
        const initHover = hitTestDetectedWindow(initCursor, nextSession.windowRects ?? []);
        const display = canvasRef.current;
        if (display) {
          display.width = physW;
          display.height = physH;
          const dctx = display.getContext('2d');
          if (dctx) {
            const actualSf = physW / Math.max(1, nextSession.logicalWidth);
            dctx.setTransform(1, 0, 0, 1, 0, 0);
            dctx.drawImage(srcCanvas, 0, 0);
            dctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
            dctx.fillRect(0, 0, physW, physH);

            if (initHover) {
              dctx.save();
              dctx.setTransform(actualSf, 0, 0, actualSf, 0, 0);
              dctx.beginPath();
              dctx.rect(initHover.x, initHover.y, initHover.width, initHover.height);
              dctx.clip();
              dctx.setTransform(1, 0, 0, 1, 0, 0);
              dctx.drawImage(srcCanvas, 0, 0);
              dctx.restore();

              dctx.save();
              dctx.setTransform(actualSf, 0, 0, actualSf, 0, 0);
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

    storageApi.getAppConfig().then((cfg) => {
      if (!disposed) setLang(cfg.lang);
    });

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
      if (!disposed) setLang(p.lang);
    }).then((fn) => {
      unlistenPrefs = fn;
    });

    return () => {
      disposed = true;
      unlistenReady?.();
      unlistenCleared?.();
      unlistenPrefs?.();
    };
  }, [loadSessionFrame, resetCaptureState, clearDisplayCanvas]);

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
    setAnnotations(next);
    setTextDraft(null);
    return next;
  }, [textDraft, annotations, color, strokeSize]);

  // Render frozen frame + veil + selection + all annotations onto full-screen canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const srcCanvas = sourceCanvasRef.current;
    if (!canvas || !srcCanvas || !frameReady) return;

    const logW = viewportBounds.width;
    const logH = viewportBounds.height;
    const physW = srcCanvas.width;
    const physH = srcCanvas.height;
    const actualSf = physW / Math.max(1, logW);

    if (canvas.width !== physW || canvas.height !== physH) {
      canvas.width = physW;
      canvas.height = physH;
    }

    const ctx = canvas.getContext('2d');
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(srcCanvas, 0, 0);

    // Dimmed overlay outside selection
    ctx.setTransform(actualSf, 0, 0, actualSf, 0, 0);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
    ctx.fillRect(0, 0, logW, logH);

    if (selection && selection.width >= 2 && selection.height >= 2) {
      // Clip to selection and reveal crisp un-dimmed frame + annotations
      ctx.save();
      ctx.beginPath();
      ctx.rect(selection.x, selection.y, selection.width, selection.height);
      ctx.clip();

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(srcCanvas, 0, 0);

      ctx.setTransform(actualSf, 0, 0, actualSf, 0, 0);
      for (let i = 0; i < annotations.length; i++) {
        // Hide the currently re-edited text op on canvas so there is no ghost duplicate behind the textarea
        if (textDraft && textDraft.editingIndex === i) continue;
        drawAnnotationOp(ctx, srcCtx, physW, physH, annotations[i], actualSf);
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
        drawAnnotationOp(ctx, srcCtx, physW, physH, draftOp, actualSf);
      }
      ctx.restore();

      // Selection border
      ctx.save();
      ctx.strokeStyle = '#007AFF';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(selection.x, selection.y, selection.width, selection.height);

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
      // Smart App Window hover pre-selection highlight: crisp bright cutout + vibrant blue frame
      ctx.save();
      ctx.beginPath();
      ctx.rect(hoveredWindow.x, hoveredWindow.y, hoveredWindow.width, hoveredWindow.height);
      ctx.clip();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(srcCanvas, 0, 0);
      ctx.restore();

      ctx.save();
      ctx.setTransform(actualSf, 0, 0, actualSf, 0, 0);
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
  ]);

  // Render live 8x pixel magnifier when selecting (reactive state `isCreatingSelection`!)
  const showMagnifier = frameReady && (!selection || isCreatingSelection);
  useEffect(() => {
    if (!showMagnifier) return;
    const mag = magnifierRef.current;
    const srcCanvas = sourceCanvasRef.current;
    if (!mag || !srcCanvas) return;
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    const mctx = mag.getContext('2d');
    if (!srcCtx || !mctx) return;

    const actualSf = srcCanvas.width / Math.max(1, viewportBounds.width);
    const px = Math.max(0, Math.min(srcCanvas.width - 1, Math.round(cursorPos.x * actualSf)));
    const py = Math.max(0, Math.min(srcCanvas.height - 1, Math.round(cursorPos.y * actualSf)));

    const sampleRadius = 7;
    const sampleSize = sampleRadius * 2 + 1;
    mctx.imageSmoothingEnabled = false;
    mctx.clearRect(0, 0, 120, 120);
    mctx.drawImage(
      srcCanvas,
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

    const data = srcCtx.getImageData(px, py, 1, 1).data;
    setCursorHex(rgbToHex(data[0], data[1], data[2]));
  }, [showMagnifier, cursorPos, viewportBounds.width]);

  // High-DPI lossless PNG export compositor
  const compositeCroppedPng = useCallback(async (): Promise<{
    bytes: Uint8Array;
    width: number;
    height: number;
  } | null> => {
    const srcCanvas = sourceCanvasRef.current;
    if (!srcCanvas || !selection || selection.width < 2 || selection.height < 2) {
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

    const actualSf = srcCanvas.width / Math.max(1, viewportBounds.width);
    const sx = Math.max(0, Math.round(selection.x * actualSf));
    const sy = Math.max(0, Math.round(selection.y * actualSf));
    const sw = Math.max(1, Math.min(srcCanvas.width - sx, Math.round(selection.width * actualSf)));
    const sh = Math.max(1, Math.min(srcCanvas.height - sy, Math.round(selection.height * actualSf)));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = sw;
    outCanvas.height = sh;
    const octx = outCanvas.getContext('2d');
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    if (!octx) return null;

    octx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    octx.setTransform(actualSf, 0, 0, actualSf, 0, 0);
    for (const op of allOps) {
      drawAnnotationOp(
        octx,
        srcCtx,
        srcCanvas.width,
        srcCanvas.height,
        op,
        actualSf,
        selection.x,
        selection.y,
      );
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      outCanvas.toBlob(resolve, 'image/png'),
    );
    if (!blob) return null;
    const buf = await blob.arrayBuffer();
    return { bytes: new Uint8Array(buf), width: sw, height: sh };
  }, [selection, annotations, textDraft, color, strokeSize, viewportBounds.width]);

  const handleCompleteCopy = useCallback(async () => {
    if (busy || !selection) return;
    setBusy(true);
    try {
      const res = await compositeCroppedPng();
      if (res) {
        await screenshotApi.completeCopy(res.bytes, res.width, res.height);
      }
    } catch (err) {
      setErrorToast(String(err));
      setBusy(false);
    }
  }, [busy, selection, compositeCroppedPng]);

  const handleSaveFile = useCallback(async () => {
    if (busy || !selection) return;
    setBusy(true);
    try {
      const res = await compositeCroppedPng();
      if (res) {
        await screenshotApi.saveFile(res.bytes);
      }
    } catch (err) {
      setErrorToast(String(err));
      setBusy(false);
    }
  }, [busy, selection, compositeCroppedPng]);

  const handlePinScreenshot = useCallback(async () => {
    if (busy || !selection) return;
    setBusy(true);
    try {
      const res = await compositeCroppedPng();
      if (res) {
        await screenshotApi.pinScreenshot(res.bytes, res.width, res.height, selection);
      }
    } catch (err) {
      setErrorToast(String(err));
      setBusy(false);
    }
  }, [busy, selection, compositeCroppedPng]);

  const handleCancel = useCallback(async () => {
    resetCaptureState();
    await screenshotApi.cancelScreenshot();
  }, [resetCaptureState]);

  // Keyboard shortcuts inside overlay
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposingRef.current || e.isComposing) return;
      const mod = isMac ? e.metaKey : e.ctrlKey;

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
        void handleCancel();
        return;
      }

      if (!selection && (e.key === 'c' || e.key === 'C') && !mod) {
        e.preventDefault();
        void screenshotApi.copyColor(cursorHex);
        return;
      }

      if (mod && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        setAnnotations((prev) => undoAnnotation(prev));
        return;
      }

      if (selection && e.key === 'Enter') {
        e.preventDefault();
        void handleCompleteCopy();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isMac, textDraft, selection, cursorHex, commitTextDraft, handleCancel, handleCompleteCopy]);

  const hitTestHandle = (pt: Point2D, rect: LogicalRect): ResizeHandle | null => {
    for (const h of HANDLES) {
      const c = getHandleCenter(rect, h);
      if (Math.hypot(pt.x - c.x, pt.y - c.y) <= 9) return h;
    }
    return null;
  };

  const isInsideRect = (pt: Point2D, rect: LogicalRect) =>
    pt.x >= rect.x && pt.x <= rect.x + rect.width && pt.y >= rect.y && pt.y <= rect.y + rect.height;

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
        setTool('select');
      } else {
        setSelection(null);
        setAnnotations([]);
      }
      return;
    }
    if (e.button !== 0) return;

    const pt = { x: e.clientX, y: e.clientY };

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
        dragRef.current = { kind: 'move', start: pt, originRect: selection };
        return;
      }
      return;
    }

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
      setDraftOp({
        kind: 'rect',
        x: pt.x,
        y: pt.y,
        width: 0,
        height: 0,
        color,
        strokeWidth: STROKE_WIDTH_MAP[strokeSize],
      });
    } else if (tool === 'arrow') {
      setDraftOp({
        kind: 'arrow',
        from: pt,
        to: pt,
        color,
        strokeWidth: STROKE_WIDTH_MAP[strokeSize],
      });
    } else if (tool === 'mosaic') {
      setDraftOp({
        kind: 'mosaic',
        points: [pt],
        brushRadius: MOSAIC_BRUSH_RADIUS_MAP[strokeSize],
        blockSize: MOSAIC_BLOCK_SIZE_MAP[strokeSize],
      });
    }
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const pt = { x: e.clientX, y: e.clientY };
    setCursorPos(pt);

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
      setSelection(moveRectWithinBounds(drag.originRect, dx, dy, viewportBounds));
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
        setDraftOp({
          kind: 'rect',
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          color,
          strokeWidth: STROKE_WIDTH_MAP[strokeSize],
        });
      } else if (tool === 'arrow') {
        setDraftOp({
          kind: 'arrow',
          from: drag.start,
          to: pt,
          color,
          strokeWidth: STROKE_WIDTH_MAP[strokeSize],
        });
      } else if (tool === 'mosaic') {
        setDraftOp((prev) => {
          if (!prev || prev.kind !== 'mosaic') return prev;
          return { ...prev, points: [...prev.points, pt] };
        });
      }
    }
  };

  const finishPointerDrag = useCallback(() => {
    const drag = dragRef.current;
    if (drag.kind === 'none') return;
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
    } else if (drag.kind === 'draw' && draftOp) {
      const meaningful =
        draftOp.kind === 'mosaic'
          ? draftOp.points.length > 0
          : draftOp.kind === 'rect'
            ? draftOp.width >= 4 && draftOp.height >= 4
            : draftOp.kind === 'arrow'
              ? Math.hypot(draftOp.to.x - draftOp.from.x, draftOp.to.y - draftOp.from.y) >= 6
              : false;
      if (meaningful) {
        setAnnotations((prev) => pushAnnotation(prev, draftOp));
      }
      setDraftOp(null);
    }
  }, [draftOp]);

  // Ensure releasing pointer even at screen edges always finalizes selection & reveals toolbar
  useEffect(() => {
    window.addEventListener('pointerup', finishPointerDrag);
    return () => window.removeEventListener('pointerup', finishPointerDrag);
  }, [finishPointerDrag]);

  const cursorStyle = useMemo(() => {
    if (!selection || isCreatingSelection) return 'crosshair';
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
  const toolbarPlacement = useMemo(() => {
    if (!selection || selection.width < 8 || selection.height < 8 || isCreatingSelection) {
      return null;
    }
    return computeFloatingToolbarPos(selection, viewportBounds, { width: 452, height: 46 });
  }, [selection, viewportBounds, isCreatingSelection]);

  const magLeft = cursorPos.x + 22 + 132 > viewportBounds.width ? cursorPos.x - 152 : cursorPos.x + 22;
  const magTop = cursorPos.y + 22 + 168 > viewportBounds.height ? cursorPos.y - 186 : cursorPos.y + 22;

  const showStyleBar =
    tool === 'rect' || tool === 'arrow' || tool === 'mosaic' || tool === 'text' || textDraft !== null;

  return (
    <div
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPointerDrag}
      onDoubleClick={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest('[data-screenshot-ui]')) return;
        const pt = { x: e.clientX, y: e.clientY };
        if (hitTestTextAnnotation(pt, annotations) >= 0) return;
        if (selection && tool === 'select' && isInsideRect(pt, selection)) {
          void handleCompleteCopy();
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
      className="relative w-screen h-screen overflow-hidden select-none"
      style={{ cursor: cursorStyle, background: 'transparent' }}
    >
      {/* Full-Screen Frozen High-DPI Canvas (explicit logical px prevents intermediate viewport zoom/stretch) */}
      <canvas
        ref={canvasRef}
        className="block"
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
        return (
          <div
            className="pointer-events-none fixed z-30 px-2 py-0.5 rounded-md text-[11px] font-mono tabular-nums text-white shadow-md flex items-center gap-1.5"
            style={{
              left: Math.max(8, activeRect.x),
              top: activeRect.y >= 30 ? activeRect.y - 26 : activeRect.y + 8,
              background: 'rgba(15, 23, 42, 0.86)',
            }}
          >
            {winTitle && <span className="font-sans font-medium text-sky-300">{winTitle}</span>}
            <span>
              {Math.round(activeRect.width * scaleFactor)} ×{' '}
              {Math.round(activeRect.height * scaleFactor)}
            </span>
          </div>
        );
      })()}

      {/* 8x Pixel Magnifier + Color Hex Pick (`C`) */}
      {showMagnifier && cursorPos.x >= 0 && (
        <div
          className="pointer-events-none fixed z-40 rounded-xl overflow-hidden border border-white/25 shadow-2xl"
          style={{
            left: Math.max(8, magLeft),
            top: Math.max(8, magTop),
            width: 126,
            background: 'rgba(15, 23, 42, 0.90)',
            color: '#f8fafc',
          }}
        >
          <canvas ref={magnifierRef} width={120} height={120} className="block m-[3px] rounded-lg" />
          <div className="px-2 pb-1.5 pt-0.5 text-[10.5px] font-mono leading-tight space-y-0.5">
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
            <div className="text-[10px] text-blue-300 opacity-90">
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
                  {textDraft.editingIndex !== null
                    ? isEn
                      ? 'Edit Text · Drag · ⌘↵'
                      : '编辑文字 · 拖动 · ⌘↵ 完成'
                    : isEn
                      ? 'Drag · ⌘↵'
                      : '拖动定位 · ⌘↵ 完成'}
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

      {/* Floating Annotation & Action Toolbar */}
      {toolbarPlacement && (
        <div
          data-screenshot-ui
          className="fixed z-40 flex flex-col items-end gap-1.5"
          style={{ left: toolbarPlacement.x, top: toolbarPlacement.y }}
        >
          {/* Main Toolbar */}
          <div className="flex items-center gap-1 px-2 py-1.5 rounded-xl bg-slate-900/92 text-slate-100 border border-white/15 shadow-2xl backdrop-blur-xl">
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
                  className="p-1.5 rounded-lg transition-colors cursor-pointer"
                  style={{
                    background: active ? '#2563EB' : 'transparent',
                    color: active ? '#ffffff' : '#e2e8f0',
                  }}
                >
                  <Icon className="w-4 h-4" />
                </button>
              );
            })}

            <div className="w-px h-5 bg-white/15 mx-0.5" />

            <button
              type="button"
              title={isEn ? 'Undo (⌘Z)' : '撤销 (⌘Z)'}
              disabled={annotations.length === 0}
              onClick={() => {
                commitTextDraft();
                setAnnotations((prev) => undoAnnotation(prev));
              }}
              className="p-1.5 rounded-lg hover:bg-white/12 disabled:opacity-35 transition-colors cursor-pointer"
            >
              <Undo2 className="w-4 h-4" />
            </button>

            <div className="w-px h-5 bg-white/15 mx-0.5" />

            <button
              type="button"
              title={isEn ? 'Pin to Screen & Copy' : '屏幕贴图（置顶对照并同步入剪贴板）'}
              disabled={busy}
              onClick={() => void handlePinScreenshot()}
              className="px-2 py-1 rounded-lg hover:bg-blue-500/25 text-blue-300 text-xs font-medium flex items-center gap-1 cursor-pointer"
            >
              <Pin className="w-3.5 h-3.5" />
              <span>{isEn ? 'Pin' : '贴图'}</span>
            </button>

            <button
              type="button"
              title={isEn ? 'Save PNG' : '另存为 PNG'}
              disabled={busy}
              onClick={() => void handleSaveFile()}
              className="p-1.5 rounded-lg hover:bg-white/12 transition-colors cursor-pointer"
            >
              <Download className="w-4 h-4" />
            </button>

            <button
              type="button"
              title={isEn ? 'Cancel (Esc)' : '取消 (Esc)'}
              onClick={() => void handleCancel()}
              className="p-1.5 rounded-lg hover:bg-rose-500/25 text-rose-300 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <button
              type="button"
              title={isEn ? 'Copy to Clipboard (Enter)' : '完成并复制 (Enter)'}
              disabled={busy}
              onClick={() => void handleCompleteCopy()}
              className="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-white text-xs font-semibold flex items-center gap-1 cursor-pointer ml-0.5"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{isEn ? 'Done' : '完成'}</span>
            </button>
          </div>

          {/* Secondary Style Bar (7 Colors + 3 Stroke/Brush Sizes) */}
          {showStyleBar && (
            <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl bg-slate-900/90 text-slate-100 border border-white/15 shadow-xl backdrop-blur-xl text-xs">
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
                      background: strokeSize === s.k ? 'rgba(59,130,246,0.38)' : 'transparent',
                    }}
                  >
                    <span
                      className="rounded-full bg-white"
                      style={{ width: s.dot, height: s.dot }}
                    />
                  </button>
                ))}
              </div>

              {tool !== 'mosaic' && (
                <>
                  <div className="w-px h-4 bg-white/15" />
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
                              ? '2px solid #38bdf8'
                              : '1.5px solid rgba(255,255,255,0.45)',
                          transform: color === hex ? 'scale(1.18)' : 'scale(1)',
                        }}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Error Toast */}
      {errorToast && (
        <div
          data-screenshot-ui
          className="fixed top-5 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-rose-600 text-white text-xs font-medium shadow-2xl"
        >
          {errorToast}
        </div>
      )}
    </div>
  );
};
