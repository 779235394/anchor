import type { ReactNode } from 'react';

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
            <svg viewBox="0 0 24 24" className="w-6 h-6" fill="none" stroke="var(--accent)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="5" r="2.2" />
              <line x1="12" y1="7.2" x2="12" y2="19.5" />
              <line x1="8.5" y1="10.5" x2="15.5" y2="10.5" />
              <path d="M5.5 14.5C5.5 18 8.4 20 12 20C15.6 20 18.5 18 18.5 14.5" />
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
