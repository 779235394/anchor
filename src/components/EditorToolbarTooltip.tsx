import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { getShortcutHint } from '@/components/docEditor/docShortcuts';

type ShortcutHintKey = Parameters<typeof getShortcutHint>[0];

export interface ToolbarTooltipState {
  label: string;
  shortcut?: string;
  x: number;
  y: number;
  placement: 'top' | 'bottom';
}

export interface ToolbarTooltipController {
  /** 当前展示的提示信息，空值时隐藏 */
  tip: ToolbarTooltipState | null;
  /** 鼠标移入按钮时展示提示（连续划过相邻按钮零延迟瞬切） */
  show: (el: HTMLElement, label: string, shortcut?: string) => void;
  /** 鼠标移出按钮时延迟收起 */
  hide: () => void;
  /** 点击按钮时立即隐藏提示避免遮挡弹出菜单 */
  hideNow: () => void;
}

/**
 * 编辑器工具栏统一悬浮提示控制器：
 * 取代系统原生 `title` 灰白气泡，首次悬停 220ms 后展示，在工具栏按钮间连续移动时零延迟瞬切；
 * 支持指定首选弹出方向（顶部工具栏默认向下、划词悬浮气泡默认向上避开选区）并在视口边缘自动翻转。
 */
export function useToolbarTooltip(
  defaultPlacement: 'bottom' | 'top' = 'bottom',
): ToolbarTooltipController {
  const [tip, setTip] = useState<ToolbarTooltipState | null>(null);
  const openTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const lastClosedAtRef = useRef(0);

  /** 清理所有挂起计时器 */
  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const show = useCallback(
    (el: HTMLElement, label: string, shortcut?: string) => {
      clearTimers();
      const rect = el.getBoundingClientRect();
      let placement: 'top' | 'bottom' = defaultPlacement;
      if (defaultPlacement === 'top' && rect.top < 44) {
        placement = 'bottom';
      } else if (defaultPlacement === 'bottom' && rect.bottom + 40 > window.innerHeight) {
        placement = 'top';
      }
      const next: ToolbarTooltipState = {
        label,
        shortcut,
        x: rect.left + rect.width / 2,
        y: placement === 'top' ? rect.top - 7 : rect.bottom + 7,
        placement,
      };
      const isWarm = tip !== null || Date.now() - lastClosedAtRef.current < 180;
      if (isWarm) {
        setTip(next);
        return;
      }
      openTimerRef.current = window.setTimeout(() => {
        openTimerRef.current = null;
        setTip(next);
      }, 220);
    },
    [clearTimers, defaultPlacement, tip],
  );

  const hide = useCallback(() => {
    clearTimers();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      lastClosedAtRef.current = Date.now();
      setTip(null);
    }, 90);
  }, [clearTimers]);

  const hideNow = useCallback(() => {
    clearTimers();
    lastClosedAtRef.current = 0;
    setTip(null);
  }, [clearTimers]);

  return { tip, show, hide, hideNow };
}

/** 渲染编辑器工具栏统一高对比悬浮提示胶囊（文案 + 等宽快捷键分离排版，视口防溢出） */
export function ToolbarTooltipPortal({ tip }: { tip: ToolbarTooltipState | null }) {
  if (!tip || typeof document === 'undefined') return null;
  const maxX = Math.max(80, window.innerWidth - 80);
  const clampedX = Math.max(80, Math.min(maxX, tip.x));

  const posTransform = tip.placement === 'top' ? '-translate-x-1/2 -translate-y-full' : '-translate-x-1/2';

  return createPortal(
    <div
      role="tooltip"
      className={`pointer-events-none fixed z-[90] ${posTransform} px-2.5 py-1.5 rounded-[8px] inline-flex items-center gap-2 whitespace-nowrap text-[12px] font-medium`}
      style={{
        left: clampedX,
        top: tip.y,
        background: 'var(--toast-bg)',
        color: 'var(--toast-fg)',
        boxShadow: 'var(--shadow-float)',
      }}
    >
      <span>{tip.label}</span>
      {tip.shortcut && (
        <span
          className="ap-din text-[11px] font-semibold px-1.5 py-[1px] rounded-[4px]"
          style={{
            background: 'color-mix(in srgb, var(--toast-fg) 16%, transparent)',
            color: 'var(--toast-fg)',
          }}
        >
          {tip.shortcut}
        </span>
      )}
    </div>,
    document.body,
  );
}

interface EditorToolbarBtnProps {
  label: string;
  shortcutAction?: ShortcutHintKey;
  tooltip: ToolbarTooltipController;
  className: string;
  style?: React.CSSProperties;
  dataTrigger?: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
}

/** 统一封装的编辑器工具栏图标按钮：移除丑陋系统原生 title，接管轻盈悬浮提示 */
export function EditorToolbarBtn({
  label,
  shortcutAction,
  tooltip,
  className,
  style,
  dataTrigger,
  onClick,
  children,
}: EditorToolbarBtnProps) {
  const shortcut = shortcutAction ? getShortcutHint(shortcutAction) : undefined;
  return (
    <button
      type="button"
      aria-label={shortcut ? `${label} (${shortcut})` : label}
      data-toolbar-trigger={dataTrigger}
      onMouseDown={(e) => {
        e.preventDefault();
        tooltip.hideNow();
      }}
      onMouseEnter={(e) => tooltip.show(e.currentTarget, label, shortcut)}
      onMouseLeave={tooltip.hide}
      onClick={(e) => {
        tooltip.hideNow();
        onClick(e);
      }}
      className={className}
      style={style}
    >
      {children}
    </button>
  );
}
