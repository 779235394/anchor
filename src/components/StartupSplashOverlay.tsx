import { useEffect, useId, useRef, useState } from 'react';
import {
  isWorkbenchReady,
  subscribeWorkbenchReady,
} from '@/services/startupSplash';

export interface StartupSplashOverlayProps {
  /** 是否由设置页触发的预览重播（重播态工作台已就绪，无需等待初始化） */
  isReplay?: boolean;
  /** 开场动画完整过渡结束后触发卸载 */
  onDone: () => void;
}

/** 抛锚开场节奏（锚线落下 520ms -> 锚标弹簧落定 360ms -> 三圈等深线波纹扩散与淡出，总长约 1.7s） */
const DROP_TOTAL_MS = 1420;
const FADE_OUT_MS = 280;

/**
 * 「抛锚」开场动画遮罩：
 * 黄铜锚线自顶落下 → 锚标弹簧落定 → 三圈等深线波纹扩散 → 平滑淡出。
 * 支持点击或按 Esc 立即跳过；在系统开启减弱动态效果时直接进入工作台。
 */
export function StartupSplashOverlay({ isReplay = false, onDone }: StartupSplashOverlayProps) {
  const [fadingOut, setFadingOut] = useState(false);
  const maskSeed = useId().replace(/:/g, '');
  const leftMaskId = `ap-splash-left-${maskSeed}`;
  const arcMaskId = `ap-splash-arc-${maskSeed}`;
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let ready = isReplay || isWorkbenchReady();
    let minElapsed = false;
    let fadeTimer: number | null = null;
    let endTimer: number | null = null;
    let unsubscribe: (() => void) | null = null;

    /** 触发淡出并在过渡结束后通知宿主卸载遮罩 */
    const beginFadeOut = () => {
      if (doneRef.current) return;
      doneRef.current = true;
      setFadingOut(true);
      endTimer = window.setTimeout(() => {
        onDoneRef.current();
      }, prefersReduced ? 40 : FADE_OUT_MS);
    };

    const tryFinish = () => {
      if (ready && minElapsed) {
        beginFadeOut();
      }
    };

    if (!ready) {
      unsubscribe = subscribeWorkbenchReady(() => {
        ready = true;
        tryFinish();
      });
    }

    if (prefersReduced) {
      minElapsed = true;
      if (ready) {
        onDoneRef.current();
      }
    } else {
      fadeTimer = window.setTimeout(() => {
        minElapsed = true;
        tryFinish();
      }, DROP_TOTAL_MS);
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        beginFadeOut();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (fadeTimer !== null) window.clearTimeout(fadeTimer);
      if (endTimer !== null) window.clearTimeout(endTimer);
      unsubscribe?.();
    };
  }, [isReplay]);

  const handleSkip = () => {
    if (doneRef.current) return;
    doneRef.current = true;
    setFadingOut(true);
    window.setTimeout(() => {
      onDoneRef.current();
    }, 180);
  };

  return (
    <div
      role="presentation"
      onClick={handleSkip}
      className={`ap-drop-splash ${fadingOut ? 'ap-drop-splash-out' : ''}`}
    >
      {/* 极淡静态等深线底纹，严格裁切在窗口圆角容器内 */}
      <div aria-hidden="true" className="ap-drop-splash-contour" />

      {/* 居中抛锚舞台：锚线自顶落下 + 锚标弹簧落定 + 3 圈波纹扩散 */}
      <div className="ap-drop-stage">
        <span aria-hidden="true" className="ap-drop-line" />

        <div className="ap-drop-center">
          <span aria-hidden="true" className="ap-drop-wave ap-drop-wave-1" />
          <span aria-hidden="true" className="ap-drop-wave ap-drop-wave-2" />
          <span aria-hidden="true" className="ap-drop-wave ap-drop-wave-3" />

          {/* 同源「折带 · 棱镜 A」三层空间穿插品牌矢量徽标（利用透明遮罩切缝适配任意古典诗境底色） */}
          <svg
            aria-hidden="true"
            viewBox="0 0 48 48"
            className="ap-drop-anchor-mark"
            fill="none"
          >
            <defs>
              <mask id={leftMaskId}>
                <rect width="48" height="48" fill="white" />
                <path d="M7.22 24.12 A19 19 0 0 0 40.78 24.12" stroke="black" strokeWidth={8.4} strokeLinecap="round" />
                <line x1="24" y1="6.8" x2="38.5" y2="40.2" stroke="black" strokeWidth={8.8} strokeLinecap="round" />
              </mask>
              <mask id={arcMaskId}>
                <rect width="48" height="48" fill="white" />
                <line x1="24" y1="6.8" x2="38.5" y2="40.2" stroke="black" strokeWidth={8.8} strokeLinecap="round" />
              </mask>
            </defs>
            <line
              x1="24"
              y1="6.8"
              x2="9.5"
              y2="40.2"
              stroke="currentColor"
              strokeWidth={4.8}
              strokeLinecap="round"
              opacity={0.62}
              mask={`url(#${leftMaskId})`}
            />
            <path
              d="M7.22 24.12 A19 19 0 0 0 40.78 24.12"
              stroke="currentColor"
              strokeWidth={4.4}
              strokeLinecap="round"
              opacity={0.82}
              mask={`url(#${arcMaskId})`}
            />
            <line
              x1="24"
              y1="6.8"
              x2="38.5"
              y2="40.2"
              stroke="currentColor"
              strokeWidth={4.8}
              strokeLinecap="round"
            />
            <circle cx="24" cy="24.2" r="2.7" fill="currentColor" />
          </svg>
        </div>

        <div className="ap-drop-wordmark">
          <span className="ap-drop-wordmark-main ap-din">ANCHOR</span>
        </div>
      </div>
    </div>
  );
}
