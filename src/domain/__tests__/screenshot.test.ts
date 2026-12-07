import { describe, expect, it } from 'vitest';
import {
  TEXT_EDITOR_BORDER,
  TEXT_EDITOR_PADDING_X,
  TEXT_EDITOR_PADDING_Y,
  clampPinScale,
  commitTextAnnotationEdit,
  computeCanvasTextBaselineOffset,
  computeClampedPinSize,
  computeFloatingToolbarPos,
  computeProportionalPinSize,
  computeTextEditorBoxOrigin,
  computeTextLineHeight,
  fontSizeToStrokeSize,
  hitTestDetectedWindow,
  hitTestTextAnnotation,
  isWindowSelectClick,
  lockAspectRatioResize,
  measureTextAnnotationBox,
  moveRectWithinBounds,
  normalizeSelectionRect,
  pushAnnotation,
  readRgbaPixel,
  resizeRectByHandle,
  rgbToHex,
  undoAnnotation,
  type AnnotationOp,
  type RgbaFrameBuffer,
} from '../screenshot';

describe('screenshot domain helpers', () => {
  const bounds = { width: 1440, height: 900 };

  it('normalizes reverse drag selection rects and clamps to viewport', () => {
    const rect = normalizeSelectionRect({ x: 500, y: 400 }, { x: 100, y: 120 }, bounds);
    expect(rect).toEqual({ x: 100, y: 120, width: 400, height: 280 });

    const clamped = normalizeSelectionRect({ x: -50, y: 1000 }, { x: 1600, y: 800 }, bounds);
    expect(clamped).toEqual({ x: 0, y: 800, width: 1440, height: 100 });
  });

  it('resizes selection handles without inverting and clamps inside bounds', () => {
    const base = { x: 200, y: 200, width: 300, height: 200 };
    const resizedNw = resizeRectByHandle(base, 'nw', 400, 300, bounds, 20);
    expect(resizedNw.width).toBe(20);
    expect(resizedNw.height).toBe(20);
    expect(resizedNw.x).toBe(480);
    expect(resizedNw.y).toBe(380);

    const moved = moveRectWithinBounds(base, 2000, -500, bounds);
    expect(moved).toEqual({ x: 1140, y: 0, width: 300, height: 200 });
  });

  it('places floating toolbar below selection, flips above near bottom, or goes inside on full-height capture', () => {
    const tb = { width: 420, height: 44 };
    const below = computeFloatingToolbarPos({ x: 200, y: 200, width: 500, height: 300 }, bounds, tb);
    expect(below.side).toBe('bottom');
    expect(below.y).toBe(510);

    const above = computeFloatingToolbarPos({ x: 200, y: 550, width: 500, height: 330 }, bounds, tb);
    expect(above.side).toBe('top');
    expect(above.y).toBe(550 - 44 - 10);

    const inside = computeFloatingToolbarPos({ x: 0, y: 0, width: 1440, height: 900 }, bounds, tb);
    expect(inside.side).toBe('inside');
    expect(inside.y).toBeLessThanOrEqual(900 - 44 - 12);
  });

  it('clamps large re-pinned clipboard images to <= 70% of screen while keeping small images 1:1', () => {
    expect(computeClampedPinSize(400, 300, 1440, 900, 0.7)).toEqual({ width: 400, height: 300 });
    const big = computeClampedPinSize(2880, 1800, 1440, 900, 0.7);
    expect(big.width).toBeLessThanOrEqual(Math.round(1440 * 0.7));
    expect(big.height).toBeLessThanOrEqual(Math.round(900 * 0.7));
    expect(big.width / big.height).toBeCloseTo(2880 / 1800, 1);
  });

  it('supports linear annotation undo stack, scale clamping, and rgbToHex', () => {
    const op1: AnnotationOp = {
      kind: 'rect',
      x: 10,
      y: 10,
      width: 50,
      height: 40,
      color: '#FF3B30',
      strokeWidth: 4,
    };
    const op2: AnnotationOp = {
      kind: 'text',
      x: 20,
      y: 20,
      text: '重点',
      color: '#007AFF',
      fontSize: 20,
    };
    const s1 = pushAnnotation([], op1);
    const s2 = pushAnnotation(s1, op2);
    expect(s2).toHaveLength(2);
    expect(undoAnnotation(s2)).toEqual([op1]);
    expect(undoAnnotation([])).toEqual([]);

    expect(clampPinScale(0.1)).toBe(0.25);
    expect(clampPinScale(9.9)).toBe(4.0);
    expect(rgbToHex(37, 99, 235)).toBe('#2563EB');
  });

  it('hit-tests and re-edits existing text annotations in-place without duplicating', () => {
    const ops: AnnotationOp[] = [
      {
        kind: 'rect',
        x: 50,
        y: 50,
        width: 120,
        height: 80,
        color: '#FF3B30',
        strokeWidth: 4,
      },
      {
        kind: 'text',
        x: 100,
        y: 120,
        text: '重点说明\n第二行',
        color: '#FF3B30',
        fontSize: 20,
      },
    ];

    const box = measureTextAnnotationBox(ops[1] as Extract<AnnotationOp, { kind: 'text' }>);
    expect(box.width).toBeGreaterThan(80);
    expect(box.height).toBeGreaterThan(50);

    // Click inside text hits index 1; click outside misses (-1)
    expect(hitTestTextAnnotation({ x: 120, y: 135 }, ops)).toBe(1);
    expect(hitTestTextAnnotation({ x: 10, y: 10 }, ops)).toBe(-1);

    // Re-editing updates index 1 in-place (count remains 2, no duplicate created)
    const updated = commitTextAnnotationEdit(ops, {
      editingIndex: 1,
      x: 110,
      y: 125,
      text: '已修改文案',
      color: '#007AFF',
      fontSize: 28,
    });
    expect(updated).toHaveLength(2);
    expect(updated[1]).toEqual({
      kind: 'text',
      x: 110,
      y: 125,
      text: '已修改文案',
      color: '#007AFF',
      fontSize: 28,
    });
    expect(fontSizeToStrokeSize(28)).toBe('lg');

    // Clearing text while re-editing deletes that annotation cleanly
    const deleted = commitTextAnnotationEdit(updated, {
      editingIndex: 1,
      x: 110,
      y: 125,
      text: '   ',
      color: '#007AFF',
      fontSize: 28,
    });
    expect(deleted).toHaveLength(1);
    expect(deleted[0].kind).toBe('rect');
  });

  it('scales Screen Pin strictly proportionally without stretching narrow/tall screenshots (Bug #7)', () => {
    // Wide 5:1 banner (500x100) zoomed down to 0.25 must preserve exact 5:1 ratio instead of clamping h to 48
    const zoomed = computeProportionalPinSize(500, 100, 0.25);
    expect(zoomed.width / zoomed.height).toBeCloseTo(5.0, 1);

    // Dragging width on a 16:9 pin (400x225 -> 800x240) locks height to 16:9
    const byWidth = lockAspectRatioResize(800, 240, 400, 225, 16 / 9);
    expect(byWidth).toEqual({ width: 800, height: 450 });

    // Dragging height on a 16:9 pin locks width to 16:9
    const byHeight = lockAspectRatioResize(410, 450, 400, 225, 16 / 9);
    expect(byHeight).toEqual({ width: 800, height: 450 });
  });

  it('aligns text editor border-box origin and canvas baseline with CSS line-box layout (Bug #8)', () => {
    const anchor = { x: 200, y: 300 };
    const origin = computeTextEditorBoxOrigin(anchor);
    // Inner text content starts at origin + border + padding === exact anchor!
    expect(origin.x + TEXT_EDITOR_BORDER + TEXT_EDITOR_PADDING_X).toBe(anchor.x);
    expect(origin.y + TEXT_EDITOR_BORDER + TEXT_EDITOR_PADDING_Y).toBe(anchor.y);

    const lineH = computeTextLineHeight(20);
    expect(lineH).toBe(26);
    // W3C half-leading + ascent: (26 - (18 + 6)) / 2 + 18 = 19
    expect(
      computeCanvasTextBaselineOffset(20, lineH, {
        fontBoundingBoxAscent: 18,
        fontBoundingBoxDescent: 6,
      }),
    ).toBeCloseTo(19, 3);
  });

  it('hit-tests front-most Z-order App window under cursor and separates click vs drag gestures', () => {
    const windows = [
      { x: 200, y: 120, width: 500, height: 400, title: 'WeChat' },
      { x: 0, y: 0, width: 1440, height: 900, title: 'Chrome' },
    ];
    // Overlapping point hits front-most WeChat window first
    expect(hitTestDetectedWindow({ x: 300, y: 200 }, windows)?.title).toBe('WeChat');
    // Outside WeChat hits underlying Chrome window
    expect(hitTestDetectedWindow({ x: 50, y: 50 }, windows)?.title).toBe('Chrome');
    // Negative / invalid coordinates return null
    expect(hitTestDetectedWindow({ x: -10, y: 50 }, windows)).toBeNull();

    // Small click locks window; >= 4px drag transitions to freeform selection
    expect(isWindowSelectClick({ x: 100, y: 100 }, { x: 102, y: 101 })).toBe(true);
    expect(isWindowSelectClick({ x: 100, y: 100 }, { x: 105, y: 100 })).toBe(false);
  });

  it('reads pixels directly from raw RGBA frame buffer with clamping and bounds safety', () => {
    // 2x2 RGBA buffer:
    // (0,0)=[10,20,30,255], (1,0)=[40,50,60,255]
    // (0,1)=[70,80,90,255], (1,1)=[100,110,120,255]
    const frame: RgbaFrameBuffer = {
      width: 2,
      height: 2,
      data: new Uint8ClampedArray([
        10, 20, 30, 255, 40, 50, 60, 255,
        70, 80, 90, 255, 100, 110, 120, 255,
      ]),
    };
    expect(readRgbaPixel(frame, 0, 0)).toEqual([10, 20, 30]);
    expect(readRgbaPixel(frame, 1, 0)).toEqual([40, 50, 60]);
    expect(readRgbaPixel(frame, 0, 1)).toEqual([70, 80, 90]);
    expect(readRgbaPixel(frame, 1, 1)).toEqual([100, 110, 120]);
    // Clamps negative / overflow coordinates and rounds fractional coords
    expect(readRgbaPixel(frame, -5, -3)).toEqual([10, 20, 30]);
    expect(readRgbaPixel(frame, 99, 99)).toEqual([100, 110, 120]);
    expect(readRgbaPixel(frame, 0.6, 0.4)).toEqual([40, 50, 60]);
    // Empty or malformed buffer falls back safely
    expect(readRgbaPixel({ width: 0, height: 0, data: new Uint8ClampedArray() }, 0, 0)).toEqual([
      0, 0, 0,
    ]);
  });
});
