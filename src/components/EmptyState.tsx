import { useId, type ReactNode } from 'react';

interface EmptyStateProps {
  /** 可选自定义图标（不传时展示内置等深线锚标微插画） */
  icon?: ReactNode;
  title: string;
  action?: ReactNode;
}

/**
 * 统一空状态占位组件：
 * 去除模板式灰色图标方块，改用静态等深线波纹环绕微插画，配合清晰的一句话提示与下一步动作。
 */
export function EmptyState({ icon, title, action }: EmptyStateProps) {
  const maskSeed = useId().replace(/:/g, '');
  const leftMaskId = `ap-empty-left-${maskSeed}`;
  const arcMaskId = `ap-empty-arc-${maskSeed}`;
  return (
    <div className="py-14 px-6 flex flex-col items-center justify-center text-center gap-3.5">
      <div className="relative w-[76px] h-[76px] inline-flex items-center justify-center">
        <svg
          viewBox="0 0 76 76"
          className="absolute inset-0 w-full h-full pointer-events-none"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M38 7C55 7 68 20 69 37C70 55 56 69 38 69C21 69 8 56 7 38C6 21 20 7 38 7Z"
            stroke="var(--line)"
            strokeWidth="1"
            strokeDasharray="3 3"
          />
          <path
            d="M38 17C50 17 59 26 59 38C59 50 49 59 38 59C26 59 17 50 17 38C17 26 26 17 38 17Z"
            stroke="var(--line)"
            strokeWidth="1"
          />
        </svg>
        <div
          className="relative z-[1] inline-flex items-center justify-center"
          style={{ color: 'var(--text-3)' }}
        >
          {icon ?? (
            <svg
              viewBox="0 0 48 48"
              className="w-6 h-6"
              fill="none"
              style={{ color: 'var(--accent)' }}
              aria-hidden="true"
            >
              <defs>
                <mask id={leftMaskId}>
                  <rect width="48" height="48" fill="white" />
                  <path d="M7.22 24.12 A19 19 0 0 0 40.78 24.12" stroke="black" strokeWidth={8.6} strokeLinecap="round" />
                  <line x1="24" y1="6.8" x2="38.5" y2="40.2" stroke="black" strokeWidth={9} strokeLinecap="round" />
                </mask>
                <mask id={arcMaskId}>
                  <rect width="48" height="48" fill="white" />
                  <line x1="24" y1="6.8" x2="38.5" y2="40.2" stroke="black" strokeWidth={9} strokeLinecap="round" />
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
              <circle cx="24" cy="24.2" r="2.8" fill="currentColor" />
            </svg>
          )}
        </div>
      </div>
      <div className="text-[13.5px] font-medium max-w-[340px]" style={{ color: 'var(--text-2)' }}>
        {title}
      </div>
      {action && <div className="mt-0.5">{action}</div>}
    </div>
  );
}
