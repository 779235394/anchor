import { lazy, StrictMode, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isStickyColor } from './domain/stickies';
import type { StickyColor } from './domain/types';
import { isTauriRuntime } from './services/storage';
import './styles/base-shared.css';

// 按窗口路由按需懒加载，避免轻量贴图/晾衣绳/截图浮窗解析全量主包、TipTap 与 9 大视图
const App = lazy(() => import('./App').then((m) => ({ default: m.App })));
const QuickCaptureWindow = lazy(() =>
  import('./components/QuickCaptureWindow').then((m) => ({ default: m.QuickCaptureWindow })),
);
const ClipboardClotheslineWindow = lazy(() =>
  import('./components/ClipboardClotheslineWindow').then((m) => ({
    default: m.ClipboardClotheslineWindow,
  })),
);
const ScreenshotOverlayWindow = lazy(() =>
  import('./components/ScreenshotOverlayWindow').then((m) => ({
    default: m.ScreenshotOverlayWindow,
  })),
);
const ScreenshotPinWindow = lazy(() =>
  import('./components/ScreenshotPinWindow').then((m) => ({ default: m.ScreenshotPinWindow })),
);
const StickyNoteWindow = lazy(() =>
  import('./components/StickyNoteWindow').then((m) => ({ default: m.StickyNoteWindow })),
);

type WindowRoute =
  | { kind: 'main' }
  | { kind: 'quick-capture' }
  | { kind: 'clipboard-clothesline' }
  | { kind: 'screenshot-overlay' }
  | { kind: 'screenshot-pin'; pinId: string }
  | { kind: 'sticky'; stickyId: string; draft: boolean; initialColor: StickyColor };

/**
 * 解析当前 WebView 对应的窗口路由（优先识别 URL Hash，再按 Tauri 窗口标签兜底）。
 */
function resolveWindowRoute(): WindowRoute {
  if (typeof window !== 'undefined') {
    const hash = window.location.hash || '';
    if (hash === '#quick-capture') {
      return { kind: 'quick-capture' };
    }
    if (hash === '#clipboard-clothesline') {
      return { kind: 'clipboard-clothesline' };
    }
    if (hash === '#screenshot-overlay') {
      return { kind: 'screenshot-overlay' };
    }
    if (hash.startsWith('#screenshot-pin/')) {
      const pinId = decodeURIComponent(hash.slice('#screenshot-pin/'.length)).trim();
      if (pinId) return { kind: 'screenshot-pin', pinId };
    }
    if (hash.startsWith('#sticky/')) {
      const rest = hash.slice('#sticky/'.length);
      const [rawId, rawQuery] = rest.split('?');
      const id = decodeURIComponent(rawId || '').trim();
      const params = new URLSearchParams(rawQuery || '');
      const draft = params.get('draft') === '1';
      const rawColor = params.get('color');
      const initialColor: StickyColor = isStickyColor(rawColor) ? rawColor : 'yellow';
      if (id) return { kind: 'sticky', stickyId: id, draft, initialColor };
    }
  }
  if (isTauriRuntime()) {
    try {
      const label = getCurrentWebviewWindow().label;
      if (label === 'quick-capture') return { kind: 'quick-capture' };
      if (label === 'clipboard-clothesline') return { kind: 'clipboard-clothesline' };
      if (label === 'screenshot-overlay') return { kind: 'screenshot-overlay' };
      if (label.startsWith('screenshot-pin-')) {
        const pinId = label.slice('screenshot-pin-'.length).trim();
        if (pinId) return { kind: 'screenshot-pin', pinId };
      }
      if (label.startsWith('sticky-')) {
        const id = label.slice('sticky-'.length).trim();
        if (id) return { kind: 'sticky', stickyId: id, draft: false, initialColor: 'yellow' };
      }
    } catch {
      // 忽略窗口标签读取异常，按主窗口路由渲染
    }
  }
  return { kind: 'main' };
}

/**
 * 按窗口路由渲染对应的懒加载根组件，避免多层嵌套三元表达式。
 */
function renderWindowRoot(target: WindowRoute): ReactNode {
  switch (target.kind) {
    case 'quick-capture':
      return <QuickCaptureWindow standalone />;
    case 'clipboard-clothesline':
      return <ClipboardClotheslineWindow />;
    case 'screenshot-overlay':
      return <ScreenshotOverlayWindow />;
    case 'screenshot-pin':
      return <ScreenshotPinWindow pinId={target.pinId} />;
    case 'sticky':
      return (
        <StickyNoteWindow
          stickyId={target.stickyId}
          draft={target.draft}
          initialColor={target.initialColor}
        />
      );
    default:
      return <App />;
  }
}

const route = resolveWindowRoute();

// Synchronously mark transparent overlay/floating windows BEFORE React mounts so `#root` never
// paints an opaque Obsidian/Porcelain canvas frame behind transparent NSPanel / WebView2 windows.
if (
  typeof document !== 'undefined' &&
  (route.kind === 'clipboard-clothesline' ||
    route.kind === 'screenshot-overlay' ||
    route.kind === 'screenshot-pin' ||
    route.kind === 'sticky')
) {
  document.documentElement.classList.add('ap-transparent-root');
}

const rootFallback: ReactNode =
  route.kind === 'main' ? (
    <div
      data-tauri-drag-region="deep"
      className="h-full flex items-center justify-center text-[13px] select-none"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        backgroundImage: 'var(--bg-canvas-glow)',
        color: 'var(--text-3)',
      }}
    >
      Loading Anchor…
    </div>
  ) : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={rootFallback}>{renderWindowRoot(route)}</Suspense>
  </StrictMode>,
);
