import type { ClipboardEventHandler, ReactNode } from 'react';
import { X } from 'lucide-react';

interface InspectorDrawerProps {
  title: string;
  badge?: ReactNode;
  onClose: () => void;
  onPaste?: ClipboardEventHandler<HTMLElement>;
  children: ReactNode;
  footer?: ReactNode;
  /** 为 true 时以右侧悬浮玻璃抽屉浮于内容之上，不挤压左侧布局 */
  overlay?: boolean;
}

/**
 * 统一详情面板（G3 厚玻璃）：
 * 右侧四周内缩 8px、圆角 18px、宽 392px，常驻态与悬浮态保持一致的液态玻璃外观。
 */
export function InspectorDrawer({
  title,
  badge,
  onClose,
  onPaste,
  children,
  footer,
  overlay = false,
}: InspectorDrawerProps) {
  const asideClass = overlay
    ? 'absolute top-2 right-2 bottom-2 z-30 w-[392px] max-w-[calc(100%-16px)] rounded-[18px] flex flex-col overflow-hidden ap-inspector-enter ap-lg ap-lg-thick select-none'
    : 'w-[392px] shrink-0 m-2 rounded-[18px] flex flex-col overflow-hidden ap-inspector-enter ap-lg ap-lg-thick select-none';

  return (
    <aside onPaste={onPaste} className={asideClass}>
      <div
        data-tauri-drag-region="deep"
        className="flex items-center justify-between gap-2 px-5 pt-4 pb-3 shrink-0"
        style={{ borderBottom: '0.5px solid var(--line)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="text-[12.5px] font-medium truncate"
            style={{ color: 'var(--text-3)' }}
          >
            {title}
          </span>
          {badge}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="w-7 h-7 rounded-[8px] inline-flex items-center justify-center ap-ease hover:bg-[var(--hover)]"
          style={{ color: 'var(--text-3)' }}
          aria-label="Close Inspector"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 min-h-0 flex flex-col overflow-y-auto px-5 py-4 gap-3 select-text">
        {children}
      </div>

      {footer && (
        <div className="px-4 py-3.5 shrink-0 flex items-center gap-2">
          {footer}
        </div>
      )}
    </aside>
  );
}
