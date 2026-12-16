import { useEffect } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { Lang } from '@/domain/types';

export interface MobileConfirmOptions {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface MobileConfirmDialogProps {
  open: boolean;
  lang: Lang;
  options: MobileConfirmOptions | null;
  onResolve: (confirmed: boolean) => void;
}

/** 移动端统一自绘确认弹窗，替代原生 `window.confirm` 并支持高对比度危险动作与键盘 Esc 取消 */
export function MobileConfirmDialog({
  open,
  lang,
  options,
  onResolve,
}: MobileConfirmDialogProps) {
  const zh = lang !== 'en';

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onResolve(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onResolve]);

  if (!open || !options) return null;

  const confirmText = options.confirmLabel || (zh ? '确定' : 'Confirm');
  const cancelText = options.cancelLabel || (zh ? '取消' : 'Cancel');

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-5"
      style={{ background: 'var(--backdrop-mask)' }}
      onClick={() => onResolve(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-[340px] rounded-[18px] p-5 space-y-4 ap-lg ap-lg-thick"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-2.5">
          {options.danger && (
            <span
              className="w-8 h-8 rounded-[10px] inline-flex items-center justify-center shrink-0 mt-0.5"
              style={{
                background: 'var(--status-red-soft)',
                color: 'var(--status-red)',
              }}
            >
              <AlertTriangle className="w-4 h-4" />
            </span>
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-[15.5px] font-semibold leading-snug" style={{ color: 'var(--text-1)' }}>
              {options.title}
            </h3>
            {options.body && (
              <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
                {options.body}
              </p>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5 pt-0.5">
          <button
            type="button"
            onClick={() => onResolve(false)}
            className="py-2.5 px-3 rounded-[11px] text-[13.5px] font-medium"
            style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
          >
            {cancelText}
          </button>
          <button
            type="button"
            onClick={() => onResolve(true)}
            className={
              options.danger
                ? 'py-2.5 px-3 rounded-[11px] text-[13.5px] font-semibold text-white'
                : 'ap-btn-primary py-2.5 px-3 rounded-[11px] text-[13.5px] font-semibold'
            }
            style={options.danger ? { background: 'var(--status-red)' } : undefined}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
