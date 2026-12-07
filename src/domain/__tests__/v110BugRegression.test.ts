import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '../../..');

function readRepoFile(rel: string): string {
  return readFileSync(resolve(ROOT, rel), 'utf8');
}

describe('v1.1.0 bug regression guards (Bugs #1–#4)', () => {
  it('Bug #1: ScreenshotOverlayWindow supports hit-testing & re-editing existing text annotations', () => {
    const src = readRepoFile('src/components/ScreenshotOverlayWindow.tsx');
    expect(src).toContain('hitTestTextAnnotation');
    expect(src).toContain('commitTextAnnotationEdit');
    expect(src).toContain('editingIndex');
  });

  it('Bug #2: ScreenshotOverlayWindow uses reactive state (not dragRef.current) for toolbar & magnifier visibility', () => {
    const src = readRepoFile('src/components/ScreenshotOverlayWindow.tsx');
    expect(src).not.toContain("dragRef.current.kind === 'create'");
    expect(src).toContain('isCreatingSelection');
  });

  it('Bug #3: Screenshot overlay pre-warms, applies transparent root synchronously, and reveals only after canvas paints', () => {
    const mainTsx = readRepoFile('src/main.tsx');
    const libRs = readRepoFile('src-tauri/src/lib.rs');
    const ssRs = readRepoFile('src-tauri/src/screenshot.rs');
    const overlayTsx = readRepoFile('src/components/ScreenshotOverlayWindow.tsx');

    // Transparent root must be applied synchronously before React mounts to prevent #root canvas flash
    expect(mainTsx).toContain('ap-transparent-root');
    // Overlay window must be pre-warmed at app startup
    expect(libRs).toContain('ensure_screenshot_overlay_window');
    // Overlay window must reveal via explicit IPC after frontend canvas finishes painting
    expect(ssRs).toContain('reveal_screenshot_overlay');
    expect(overlayTsx).toContain('revealOverlay');
  });

  it('Bug #4: ClipboardClotheslineWindow has true transparent background and never detaches ResizeObserver via key={dropEpoch}', () => {
    const css = readRepoFile('src/styles/global.css');
    const clothesline = readRepoFile('src/components/ClipboardClotheslineWindow.tsx');

    // #root must be explicitly transparent for auxiliary overlay windows
    expect(css).toContain('html.ap-transparent-root #root');
    // Must not remount stageRef via key={dropEpoch}, which detached ResizeObserver and froze rope width at 480px
    expect(clothesline).not.toContain('key={dropEpoch}');
    // Must not paint an opaque dark/light full-window wall over the transparent desktop
    expect(clothesline).not.toContain('rgba(10, 14, 24, 0.86)');
    expect(clothesline).not.toContain('rgba(240, 246, 255, 0.86)');
  });

  it('Bug #5 (Perf): Screenshot capture transfers raw RGBA (0ms encode) and reveals without stalling on hidden rAF', () => {
    const ssRs = readRepoFile('src-tauri/src/screenshot.rs');
    const cargoToml = readRepoFile('src-tauri/Cargo.toml');
    const overlayTsx = readRepoFile('src/components/ScreenshotOverlayWindow.tsx');

    // start_screenshot_blocking must store raw RGBA (not 1.8s PNG encoding!)
    const startIdx = ssRs.indexOf('pub fn start_screenshot_blocking(');
    const endIdx = ssRs.indexOf('pub fn hide_screenshot_overlay(', startIdx);
    const startSlice = ssRs.slice(startIdx, endIdx > startIdx ? endIdx : startIdx + 4500);
    expect(startSlice).not.toContain('encode_rgba_to_png');
    expect(startSlice).toContain('into_raw()');

    // Frontend must render raw RGBA via ImageData + putImageData and reveal without hidden double-rAF stall
    expect(overlayTsx).toContain('putImageData');
    expect(overlayTsx).not.toContain('requestAnimationFrame(() => {\n            requestAnimationFrame(');

    // Dev profile must optimize heavy pixel crates (xcap, image) so `tauri dev` stays snappy
    expect(cargoToml).toContain('[profile.dev.package.xcap]');
    expect(cargoToml).toContain('[profile.dev.package.image]');
  });

  it('Bug #6: Screenshot overlay disables macOS open zoom animation and synchronizes hidden frame before reveal', () => {
    const ssRs = readRepoFile('src-tauri/src/screenshot.rs');
    const overlayTsx = readRepoFile('src/components/ScreenshotOverlayWindow.tsx');

    // Must disable AppKit automatic orderFront zoom/pop animation on NSPanel
    expect(ssRs).toContain('NSWindowAnimationBehavior::None');
    expect(ssRs).toContain('setAnimationBehavior');

    // start_screenshot_blocking must wait for hidden panel frame positioning before emitting ready
    const startIdx = ssRs.indexOf('pub fn start_screenshot_blocking(');
    const endIdx = ssRs.indexOf('pub fn hide_screenshot_overlay(', startIdx);
    const startSlice = ssRs.slice(startIdx, endIdx > startIdx ? endIdx : startIdx + 4500);
    expect(startSlice).toContain('sync_channel');

    // Canvas must bind explicit logical session width/height to prevent intermediate viewport stretch
    expect(overlayTsx).toContain('session.logicalWidth');
    expect(overlayTsx).toContain('session.logicalHeight');
  });

  it('Bug #7: Screen Pin window enforces strict proportional aspect-ratio scaling and never stretches content', () => {
    const ssRs = readRepoFile('src-tauri/src/screenshot.rs');
    const pinTsx = readRepoFile('src/components/ScreenshotPinWindow.tsx');

    // macOS ScreenPinPanel must lock native window content aspect ratio
    expect(ssRs).toContain('setContentAspectRatio');

    // Frontend must NEVER stretch the pin image with object-fill; must use object-contain + proportional helpers
    expect(pinTsx).not.toContain('object-fill');
    expect(pinTsx).toContain('object-contain');
    expect(pinTsx).toContain('computeProportionalPinSize');
    expect(pinTsx).toContain('lockAspectRatioResize');
  });

  it('Bug #8: Screenshot text editor aligns exactly with canvas-rendered text (no vertical/horizontal jump)', () => {
    const overlayTsx = readRepoFile('src/components/ScreenshotOverlayWindow.tsx');

    // Editor wrapper must be offset by padding+border via computeTextEditorBoxOrigin,
    // and drag handle must float above (`bottom: '100%'` or `bottom-full`) instead of pushing textarea down
    expect(overlayTsx).toContain('computeTextEditorBoxOrigin');
    expect(overlayTsx).toContain('ANNOTATION_FONT_FAMILY');
    expect(overlayTsx).toContain('computeTextLineHeight');
    expect(overlayTsx).toContain('computeCanvasTextBaselineOffset');
    // Must not place textarea below an in-flow h-4 bar at raw textDraft.y
    expect(overlayTsx).not.toContain('style={{ left: textDraft.x, top: textDraft.y }}');
  });

  it('Bug #9: Clipboard inline rename provides explicit Save/Cancel buttons and never flaps blur suppression per keystroke', () => {
    const clothesline = readRepoFile('src/components/ClipboardClotheslineWindow.tsx');

    // Must depend on a primitive boolean (`isBlurSuppressed`), never the `editingTitle` object reference
    expect(clothesline).toContain('const isBlurSuppressed = Boolean(');
    expect(clothesline).not.toContain('[contextMenu, clearConfirmOpen, editingTitle]');

    // Must provide explicit Save/Cancel controls inside [data-rename-editor] and never commit/close via input onBlur
    expect(clothesline).toContain('data-rename-editor');
    expect(clothesline).not.toContain('skipRenameBlurCommitRef');
  });

  it('Bug #10 (Perf): Screenshot overlay avoids CPU willReadFrequently/getImageData readbacks, uses dual-layer canvas, and rAF-coalesces drags', () => {
    const overlayTsx = readRepoFile('src/components/ScreenshotOverlayWindow.tsx');

    // Never demote full-screen source canvas to CPU software surface or stall GPU via getImageData
    expect(overlayTsx).not.toContain('willReadFrequently');
    expect(overlayTsx).not.toContain('getImageData');
    expect(overlayTsx).toContain('readRgbaPixel');
    expect(overlayTsx).toContain('sourceRgbaRef');

    // Dual-layer architecture: static background canvas + transparent overlay canvas using evenodd cutout
    expect(overlayTsx).toContain('bgCanvasRef');
    expect(overlayTsx).toContain("fill('evenodd')");

    // Coalesce high-frequency pointermove updates to 1 per rAF and flush synchronously on pointerup
    expect(overlayTsx).toContain('pointerRafRef');
    expect(overlayTsx).toContain('flushPendingPointerMove');
    expect(overlayTsx).toContain('translate3d(');
  });
});
