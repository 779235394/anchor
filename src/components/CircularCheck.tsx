import { useEffect, useRef, useState } from 'react';
import type { Priority } from '@/domain/types';

export const PRIO_COLORS: Record<Priority, { color: string; soft: string }> = {
  1: { color: 'var(--status-red)', soft: 'var(--status-red-soft)' },
  2: { color: 'var(--status-orange)', soft: 'var(--status-orange-soft)' },
  3: { color: 'var(--status-sky)', soft: 'var(--status-sky-soft)' },
  4: { color: 'var(--status-gray)', soft: 'var(--bg-subtle)' },
};

interface CircularCheckProps {
  checked: boolean;
  onChange: () => void;
  prio?: Priority;
  color?: string;
  size?: number;
  ariaLabel?: string;
}

/**
 * 圆形任务勾选框：
 * 点击由未完成转为完成时，围绕圆心触发 3 圈黄铜声呐波纹（900ms，遵循 prefers-reduced-motion）。
 */
export function CircularCheck({
  checked,
  onChange,
  prio,
  color,
  size = 18,
  ariaLabel,
}: CircularCheckProps) {
  const [sonarSeq, setSonarSeq] = useState(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  let ringColor = 'var(--text-3)';
  if (checked) {
    ringColor = 'var(--status-green)';
  } else if (color) {
    ringColor = color;
  } else if (prio) {
    ringColor = PRIO_COLORS[prio].color;
  }

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (!checked) {
      setSonarSeq((n) => n + 1);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setSonarSeq(0);
        timerRef.current = null;
      }, 950);
    }
    onChange();
  };

  return (
    <button
      type="button"
      aria-label={ariaLabel}
      aria-pressed={checked}
      onClick={handleClick}
      className="relative inline-flex items-center justify-center rounded-full shrink-0 transition-transform duration-200 hover:scale-105 active:scale-95"
      style={{
        width: size,
        height: size,
        borderWidth: '1.6px',
        borderStyle: 'solid',
        borderColor: ringColor,
        backgroundColor: checked
          ? 'var(--status-green)'
          : `color-mix(in srgb, ${ringColor} 10%, transparent)`,
      }}
    >
      {sonarSeq > 0 && (
        <span key={sonarSeq} aria-hidden="true" className="pointer-events-none">
          <span className="ap-sonar-ring" />
          <span className="ap-sonar-ring ap-sonar-ring-2" />
          <span className="ap-sonar-ring ap-sonar-ring-3" />
        </span>
      )}
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="#ffffff"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{
          width: Math.round(size * 0.56),
          height: Math.round(size * 0.56),
          opacity: checked ? 1 : 0,
          transform: checked ? 'scale(1)' : 'scale(0.55)',
          transition: 'all 180ms var(--spring)',
        }}
      >
        <path d="M20 6 9 17l-5-5" />
      </svg>
    </button>
  );
}
