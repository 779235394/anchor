export interface Point2D {
  x: number;
  y: number;
}

export interface LogicalBounds {
  width: number;
  height: number;
}

export interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export type ScreenshotTool =
  | 'select'
  | 'rect'
  | 'arrow'
  | 'mosaic'
  | 'text'
  | 'ocr'
  | 'translate';
export type StrokeSize = 'sm' | 'md' | 'lg';

export interface RectAnnotation {
  kind: 'rect';
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  strokeWidth: number;
}

export interface ArrowAnnotation {
  kind: 'arrow';
  from: Point2D;
  to: Point2D;
  color: string;
  strokeWidth: number;
}

export interface MosaicAnnotation {
  kind: 'mosaic';
  points: Point2D[];
  brushRadius: number;
  blockSize: number;
}

export interface TextAnnotation {
  kind: 'text';
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export type AnnotationOp =
  | RectAnnotation
  | ArrowAnnotation
  | MosaicAnnotation
  | TextAnnotation;

export interface DetectedWindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
  title?: string;
}

export interface ScreenshotMonitorSession {
  sessionId: string;
  monitorX: number;
  monitorY: number;
  logicalWidth: number;
  logicalHeight: number;
  physicalWidth: number;
  physicalHeight: number;
  scaleFactor: number;
  initialCursorX?: number;
  initialCursorY?: number;
  windowRects?: DetectedWindowRect[];
}

export interface ScreenPinMeta {
  pinId: string;
  imageWidth: number;
  imageHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  scale: number;
  opacity: number;
}

export interface MacosPermissionsStatus {
  platform: 'macos' | 'windows' | 'other';
  screenRecording: boolean;
  accessibility: boolean;
}

export const ANNOTATION_COLORS: readonly string[] = [
  '#FF3B30',
  '#FF9500',
  '#FFCC00',
  '#34C759',
  '#007AFF',
  '#FFFFFF',
  '#1C1C1E',
] as const;

export const STROKE_WIDTH_MAP: Record<StrokeSize, number> = {
  sm: 2,
  md: 4,
  lg: 6,
};

export const MOSAIC_BRUSH_RADIUS_MAP: Record<StrokeSize, number> = {
  sm: 10,
  md: 18,
  lg: 28,
};

export const MOSAIC_BLOCK_SIZE_MAP: Record<StrokeSize, number> = {
  sm: 8,
  md: 12,
  lg: 18,
};

export const TEXT_FONT_SIZE_MAP: Record<StrokeSize, number> = {
  sm: 15,
  md: 20,
  lg: 28,
};

export const ANNOTATION_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
export const ANNOTATION_LINE_HEIGHT_RATIO = 1.32;
export const TEXT_EDITOR_PADDING_X = 6;
export const TEXT_EDITOR_PADDING_Y = 4;
export const TEXT_EDITOR_BORDER = 1;

export function computeTextLineHeight(fontSize: number): number {
  return Math.round(fontSize * ANNOTATION_LINE_HEIGHT_RATIO);
}

/**
 * Computes the outer CSS top-left of the `<textarea>` border-box so its inner
 * text content starts at the exact logical `anchor` point rendered by Canvas.
 */
export function computeTextEditorBoxOrigin(anchor: Point2D): Point2D {
  return {
    x: anchor.x - TEXT_EDITOR_PADDING_X - TEXT_EDITOR_BORDER,
    y: anchor.y - TEXT_EDITOR_PADDING_Y - TEXT_EDITOR_BORDER,
  };
}

/**
 * Computes the vertical offset from a CSS line box top to the alphabetic baseline,
 * matching W3C CSS Inline Layout (`halfLeading + fontAscent = (lineH + ascent - descent) / 2`)
 * so Canvas `fillText` (`textBaseline = 'alphabetic'`) aligns with `<textarea>` without jump.
 */
export function computeCanvasTextBaselineOffset(
  fontSize: number,
  lineHeight: number,
  metrics?: { fontBoundingBoxAscent?: number; fontBoundingBoxDescent?: number },
): number {
  const ascent = metrics?.fontBoundingBoxAscent;
  const descent = metrics?.fontBoundingBoxDescent;
  if (
    typeof ascent === 'number' &&
    typeof descent === 'number' &&
    Number.isFinite(ascent) &&
    Number.isFinite(descent) &&
    ascent + descent > 0
  ) {
    return (lineHeight + ascent - descent) / 2;
  }
  const fallbackAscent = fontSize * 0.82;
  const fallbackDescent = fontSize * 0.18;
  return (lineHeight + fallbackAscent - fallbackDescent) / 2;
}

export const PIN_OPACITY_PRESETS: readonly number[] = [1.0, 0.8, 0.6, 0.4] as const;
export const MIN_PIN_SCALE = 0.25;
export const MAX_PIN_SCALE = 4.0;
export const MAX_SCREEN_PINS = 10;

function clamp(v: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, v));
}

export function normalizeSelectionRect(
  start: Point2D,
  end: Point2D,
  bounds: LogicalBounds,
): LogicalRect {
  const x1 = clamp(start.x, 0, bounds.width);
  const y1 = clamp(start.y, 0, bounds.height);
  const x2 = clamp(end.x, 0, bounds.width);
  const y2 = clamp(end.y, 0, bounds.height);
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  return {
    x: left,
    y: top,
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

export function clampRectToBounds(
  rect: LogicalRect,
  bounds: LogicalBounds,
  minSize = 12,
): LogicalRect {
  const safeMinW = Math.min(minSize, bounds.width);
  const safeMinH = Math.min(minSize, bounds.height);
  const width = clamp(rect.width, safeMinW, bounds.width);
  const height = clamp(rect.height, safeMinH, bounds.height);
  const x = clamp(rect.x, 0, Math.max(0, bounds.width - width));
  const y = clamp(rect.y, 0, Math.max(0, bounds.height - height));
  return { x, y, width, height };
}

export function moveRectWithinBounds(
  rect: LogicalRect,
  dx: number,
  dy: number,
  bounds: LogicalBounds,
): LogicalRect {
  const width = Math.min(rect.width, bounds.width);
  const height = Math.min(rect.height, bounds.height);
  return {
    x: clamp(rect.x + dx, 0, Math.max(0, bounds.width - width)),
    y: clamp(rect.y + dy, 0, Math.max(0, bounds.height - height)),
    width,
    height,
  };
}

export function resizeRectByHandle(
  rect: LogicalRect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  bounds: LogicalBounds,
  minSize = 16,
): LogicalRect {
  let left = rect.x;
  let right = rect.x + rect.width;
  let top = rect.y;
  let bottom = rect.y + rect.height;

  const safeMinW = Math.min(minSize, bounds.width);
  const safeMinH = Math.min(minSize, bounds.height);

  if (handle.includes('w')) {
    left = clamp(left + dx, 0, right - safeMinW);
  }
  if (handle.includes('e')) {
    right = clamp(right + dx, left + safeMinW, bounds.width);
  }
  if (handle.includes('n')) {
    top = clamp(top + dy, 0, bottom - safeMinH);
  }
  if (handle.includes('s')) {
    bottom = clamp(bottom + dy, top + safeMinH, bounds.height);
  }

  return {
    x: left,
    y: top,
    width: Math.max(safeMinW, right - left),
    height: Math.max(safeMinH, bottom - top),
  };
}

export interface ToolbarPlacement {
  x: number;
  y: number;
  side: 'bottom' | 'top' | 'inside';
}

export function computeFloatingToolbarPos(
  selection: LogicalRect,
  viewport: LogicalBounds,
  toolbarSize: LogicalBounds,
  gap = 10,
  edgePad = 12,
): ToolbarPlacement {
  const desiredX = selection.x + selection.width - toolbarSize.width;
  const x = clamp(desiredX, edgePad, Math.max(edgePad, viewport.width - toolbarSize.width - edgePad));

  const belowY = selection.y + selection.height + gap;
  if (belowY + toolbarSize.height + edgePad <= viewport.height) {
    return { x, y: belowY, side: 'bottom' };
  }

  const aboveY = selection.y - toolbarSize.height - gap;
  if (aboveY >= edgePad) {
    return { x, y: aboveY, side: 'top' };
  }

  const insideY = clamp(
    selection.y + selection.height - toolbarSize.height - gap,
    edgePad,
    Math.max(edgePad, viewport.height - toolbarSize.height - edgePad),
  );
  return { x, y: insideY, side: 'inside' };
}

export function computeClampedPinSize(
  imageWidth: number,
  imageHeight: number,
  screenWidth: number,
  screenHeight: number,
  maxRatio = 0.7,
): LogicalBounds {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  const maxW = Math.max(120, screenWidth * maxRatio);
  const maxH = Math.max(120, screenHeight * maxRatio);
  let ratio = Math.min(1, maxW / safeW, maxH / safeH);
  const longEdge = Math.max(safeW, safeH) * ratio;
  if (longEdge < 48) {
    ratio = 48 / Math.max(safeW, safeH);
  }
  return {
    width: Math.max(1, Math.round(safeW * ratio)),
    height: Math.max(1, Math.round(safeH * ratio)),
  };
}

export function clampPinScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1.0;
  return Math.round(clamp(scale, MIN_PIN_SCALE, MAX_PIN_SCALE) * 100) / 100;
}

export interface ProportionalPinSize {
  width: number;
  height: number;
  scale: number;
}

/**
 * Scales a Screen Pin strictly proportionally using a single uniform scale factor so
 * narrow/tall screenshots are NEVER stretched when zooming down near minimum dimensions.
 */
export function computeProportionalPinSize(
  baseWidth: number,
  baseHeight: number,
  requestedScale: number,
  minLongEdge = 64,
  minShortEdge = 24,
): ProportionalPinSize {
  const safeW = Math.max(1, baseWidth);
  const safeH = Math.max(1, baseHeight);
  const longEdge = Math.max(safeW, safeH);
  const shortEdge = Math.min(safeW, safeH);
  const minScaleFromLong = minLongEdge / longEdge;
  const minScaleFromShort = Math.min(1, minShortEdge / shortEdge);
  const effectiveMinScale = Math.min(
    MAX_PIN_SCALE,
    Math.max(MIN_PIN_SCALE, minScaleFromLong, minScaleFromShort),
  );
  const raw = Number.isFinite(requestedScale) ? requestedScale : 1.0;
  const clampedScale = clampPinScale(Math.max(effectiveMinScale, Math.min(MAX_PIN_SCALE, raw)));
  return {
    width: Math.max(1, Math.round(safeW * clampedScale)),
    height: Math.max(1, Math.round(safeH * clampedScale)),
    scale: clampedScale,
  };
}

/**
 * Projects an arbitrary window resize `(nextWidth, nextHeight)` back onto strict `aspectRatio`
 * along the axis the user moved more (cross-platform complement to macOS `setContentAspectRatio`).
 */
export function lockAspectRatioResize(
  nextWidth: number,
  nextHeight: number,
  prevWidth: number,
  prevHeight: number,
  aspectRatio: number,
  minLongEdge = 64,
): LogicalBounds {
  const ratio = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const safePrevW = Math.max(1, prevWidth);
  const safePrevH = Math.max(1, prevHeight);
  const safeNextW = Math.max(1, nextWidth);
  const safeNextH = Math.max(1, nextHeight);

  const relDw = Math.abs(safeNextW - safePrevW) / safePrevW;
  const relDh = Math.abs(safeNextH - safePrevH) / safePrevH;

  let width: number;
  let height: number;
  if (relDw >= relDh) {
    width = safeNextW;
    height = width / ratio;
  } else {
    height = safeNextH;
    width = height * ratio;
  }

  const longEdge = Math.max(width, height);
  if (longEdge < minLongEdge) {
    const factor = minLongEdge / longEdge;
    width *= factor;
    height *= factor;
  }

  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

export function pushAnnotation(
  stack: readonly AnnotationOp[],
  op: AnnotationOp,
): AnnotationOp[] {
  return [...stack, op];
}

export function undoAnnotation(stack: readonly AnnotationOp[]): AnnotationOp[] {
  if (stack.length === 0) return [];
  return stack.slice(0, -1);
}

/** 按给定逻辑像素偏移量平移单条截图标注（移动选区时保持标注与画面同步） */
export function translateAnnotationOp(op: AnnotationOp, dx: number, dy: number): AnnotationOp {
  if (dx === 0 && dy === 0) return op;
  if (op.kind === 'rect') {
    return { ...op, x: op.x + dx, y: op.y + dy };
  }
  if (op.kind === 'arrow') {
    return {
      ...op,
      from: { x: op.from.x + dx, y: op.from.y + dy },
      to: { x: op.to.x + dx, y: op.to.y + dy },
    };
  }
  if (op.kind === 'mosaic') {
    return {
      ...op,
      points: op.points.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })),
    };
  }
  return { ...op, x: op.x + dx, y: op.y + dy };
}

/** 批量平移截图标注列表 */
export function translateAnnotations(
  ops: readonly AnnotationOp[],
  dx: number,
  dy: number,
): AnnotationOp[] {
  if (dx === 0 && dy === 0 || ops.length === 0) return [...ops];
  return ops.map((op) => translateAnnotationOp(op, dx, dy));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`.toUpperCase();
}

export interface RgbaFrameBuffer {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Reads a single RGB pixel directly from an in-memory RGBA capture buffer in O(1) time,
 * avoiding `CanvasRenderingContext2D.getImageData()` GPU readbacks and `{ willReadFrequently: true }`.
 */
export function readRgbaPixel(
  frame: RgbaFrameBuffer,
  x: number,
  y: number,
): [number, number, number] {
  if (frame.width <= 0 || frame.height <= 0 || frame.data.length < 4) {
    return [0, 0, 0];
  }
  const cx = clamp(Math.round(x), 0, frame.width - 1);
  const cy = clamp(Math.round(y), 0, frame.height - 1);
  const idx = (cy * frame.width + cx) * 4;
  if (idx + 2 >= frame.data.length) return [0, 0, 0];
  return [frame.data[idx], frame.data[idx + 1], frame.data[idx + 2]];
}

/**
 * Returns the topmost visible App window containing `pt` (windows are ordered front-to-back by Z-order).
 */
export function hitTestDetectedWindow(
  pt: Point2D,
  windows: readonly DetectedWindowRect[],
): DetectedWindowRect | null {
  if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y) || pt.x < 0 || pt.y < 0) {
    return null;
  }
  for (const w of windows) {
    if (
      w.width >= 24 &&
      w.height >= 24 &&
      pt.x >= w.x &&
      pt.x <= w.x + w.width &&
      pt.y >= w.y &&
      pt.y <= w.y + w.height
    ) {
      return w;
    }
  }
  return null;
}

/**
 * Distinguishes a quick click (locks hovered App window) from a drag gesture (starts freeform crop).
 */
export function isWindowSelectClick(
  start: Point2D,
  end: Point2D,
  thresholdPx = 4,
): boolean {
  return Math.hypot(end.x - start.x, end.y - start.y) < thresholdPx;
}

export interface TextEditDraft {
  editingIndex: number | null;
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}

export function fontSizeToStrokeSize(fontSize: number): StrokeSize {
  if (fontSize <= 17) return 'sm';
  if (fontSize >= 24) return 'lg';
  return 'md';
}

/**
 * Estimates a generous clickable bounding box for a committed TextAnnotation
 * (accounting for wide CJK glyphs vs narrow ASCII glyphs and multi-line wrapping).
 */
export function measureTextAnnotationBox(op: TextAnnotation, padding = 6): LogicalRect {
  const lines = op.text.split('\n');
  const lineH = computeTextLineHeight(op.fontSize);
  let maxWidth = 0;
  for (const line of lines) {
    let lineW = 0;
    for (const ch of line) {
      const code = ch.codePointAt(0) ?? 0;
      lineW += code > 0xff ? op.fontSize * 1.02 : op.fontSize * 0.62;
    }
    if (lineW > maxWidth) maxWidth = lineW;
  }
  const width = Math.max(op.fontSize * 1.6, Math.ceil(maxWidth));
  const height = Math.max(lineH, lines.length * lineH);
  return {
    x: op.x - padding,
    y: op.y - padding,
    width: width + padding * 2,
    height: height + padding * 2,
  };
}

/**
 * Returns the index of the topmost TextAnnotation whose bounding box contains `pt`,
 * or -1 if none is hit.
 */
export function hitTestTextAnnotation(
  pt: Point2D,
  annotations: readonly AnnotationOp[],
  padding = 6,
): number {
  for (let i = annotations.length - 1; i >= 0; i--) {
    const op = annotations[i];
    if (op.kind !== 'text') continue;
    const box = measureTextAnnotationBox(op, padding);
    if (
      pt.x >= box.x &&
      pt.x <= box.x + box.width &&
      pt.y >= box.y &&
      pt.y <= box.y + box.height
    ) {
      return i;
    }
  }
  return -1;
}

/**
 * Commits a new or re-edited TextAnnotation into the linear stack.
 * - If editingIndex is null: appends when non-empty.
 * - If editingIndex is valid: updates in-place when non-empty, or removes if cleared.
 */
export function commitTextAnnotationEdit(
  annotations: readonly AnnotationOp[],
  draft: TextEditDraft,
): AnnotationOp[] {
  const isBlank = draft.text.trim().length === 0;
  const normalized = draft.text.replace(/\s+$/, '');
  const next = [...annotations];

  if (
    draft.editingIndex !== null &&
    draft.editingIndex >= 0 &&
    draft.editingIndex < next.length &&
    next[draft.editingIndex].kind === 'text'
  ) {
    if (isBlank) {
      next.splice(draft.editingIndex, 1);
      return next;
    }
    next[draft.editingIndex] = {
      kind: 'text',
      x: draft.x,
      y: draft.y,
      text: normalized,
      color: draft.color,
      fontSize: draft.fontSize,
    };
    return next;
  }

  if (isBlank) return next;
  next.push({
    kind: 'text',
    x: draft.x,
    y: draft.y,
    text: normalized,
    color: draft.color,
    fontSize: draft.fontSize,
  });
  return next;
}
