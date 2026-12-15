import { lazy, StrictMode, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { isStickyColor } from './domain/stickies';
import type { StickyColor } from './domain/types';
import {
  shouldAutoPlayStartupSplash,
  subscribeStartupSplashReplay,
} from './services/startupSplash';
import { isTauriRuntime } from './services/storage';
import './styles/base-shared.css';

// 按窗口路由按需懒加载，确保轻量贴图/晾衣绳/截图/便签浮窗零开场动画与零主包代码混入
const loadApp = () => import('./App').then((m) => ({ default: m.App }));
const loadStartupSplash = () =>
  import('./components/StartupSplashOverlay').then((m) => ({ default: m.StartupSplashOverlay }));

const App = lazy(loadApp);
const StartupSplashOverlay = lazy(loadStartupSplash);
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
 * 主工作台启动宿主：在主窗口冷启动首帧即并行挂载「星盘引力融合」开场动画，
 * 同时响应设置页「预览开场」一键重播，且严格隔离于所有轻量悬浮副窗之外。
 */
function MainWindowBootHost() {
  const [splashState, setSplashState] = useState<{
    open: boolean;
    isReplay: boolean;
    runKey: number;
  }>(() => ({
    open: shouldAutoPlayStartupSplash(),
    isReplay: false,
    runKey: 0,
  }));

  useEffect(() => {
    return subscribeStartupSplashReplay(() => {
      setSplashState((prev) => ({
        open: true,
        isReplay: true,
        runKey: prev.runKey + 1,
      }));
    });
  }, []);

  const handleSplashDone = useCallback(() => {
    setSplashState((prev) => (prev.open ? { ...prev, open: false } : prev));
  }, []);

  return (
    <>
      <Suspense
        fallback={
          <div
            data-tauri-drag-region="deep"
            className="h-full w-full"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              backgroundImage: 'var(--bg-canvas-glow)',
            }}
          />
        }
      >
        <App />
      </Suspense>
      {splashState.open && (
        <Suspense
          fallback={
            <div className="ap-splash-root" aria-hidden="true">
              <div className="ap-splash-backdrop" />
            </div>
          }
        >
          <StartupSplashOverlay
            key={splashState.runKey}
            isReplay={splashState.isReplay}
            onDone={handleSplashDone}
          />
        </Suspense>
      )}
    </>
  );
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
      return <MainWindowBootHost />;
  }
}

const route = resolveWindowRoute();

// 主窗口在模块顶层并行预拉 App 与开场分包，兼顾零延迟首帧与轻量副窗 0 字节混入
if (route.kind === 'main') {
  void loadApp();
  if (shouldAutoPlayStartupSplash()) {
    void loadStartupSplash();
  }
}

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

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {route.kind === 'main' ? (
      <MainWindowBootHost />
    ) : (
      <Suspense fallback={null}>{renderWindowRoot(route)}</Suspense>
    )}
  </StrictMode>,
);
