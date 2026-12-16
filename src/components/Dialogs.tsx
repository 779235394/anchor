import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { useDialogA11y } from '@/hooks/useDialogA11y';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  useDialogA11y(open, onCancel);
  if (!open) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--backdrop-mask)' }}
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-[420px] rounded-[18px] p-6 space-y-4 ap-lg ap-lg-thick"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-[16px] font-semibold" style={{ color: 'var(--text-1)' }}>
          {title}
        </h3>
        <p className="text-[13.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
          {body}
        </p>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onCancel} className="ap-btn">
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`ap-btn ${danger ? 'ap-btn-danger' : 'ap-btn-primary'}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  primary?: boolean;
  danger?: boolean;
}

interface ChoiceDialogProps<T extends string> {
  open: boolean;
  title: string;
  body: string;
  cancelLabel: string;
  options: ChoiceOption<T>[];
  onSelect: (value: T) => void;
  onCancel: () => void;
}

export function ChoiceDialog<T extends string>({
  open,
  title,
  body,
  cancelLabel,
  options,
  onSelect,
  onCancel,
}: ChoiceDialogProps<T>) {
  useDialogA11y(open, onCancel);
  if (!open) return null;
  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--backdrop-mask)' }}
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-[450px] rounded-[18px] p-6 space-y-4 ap-lg ap-lg-thick"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-[16px] font-semibold" style={{ color: 'var(--text-1)' }}>
          {title}
        </h3>
        <p className="text-[13.5px] leading-relaxed" style={{ color: 'var(--text-2)' }}>
          {body}
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <button type="button" onClick={onCancel} className="ap-btn">
            {cancelLabel}
          </button>
          {options.map((opt) => {
            let btnVariant = '';
            if (opt.danger) {
              btnVariant = 'ap-btn-danger';
            } else if (opt.primary) {
              btnVariant = 'ap-btn-primary';
            }
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => onSelect(opt.value)}
                className={`ap-btn ${btnVariant}`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function ToastHost() {
  const toasts = useWorkbenchStore((s) => s.toasts);
  const dismissToast = useWorkbenchStore((s) => s.dismissToast);
  if (!toasts.length) return null;

  return createPortal(
    <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] flex flex-col items-center gap-2 pointer-events-none">
      {toasts.map((item) => {
        let Icon = CheckCircle2;
        let iconColor = 'var(--status-green)';
        if (item.tone === 'err') {
          Icon = AlertTriangle;
          iconColor = 'var(--status-red)';
        } else if (item.tone === 'info') {
          Icon = Info;
          iconColor = 'var(--status-sky)';
        }
        return (
          <div
            key={item.id}
            className={`ap-toast-enter px-4 py-2.5 rounded-[12px] text-[13px] font-medium flex items-center gap-2 max-w-[460px] ${
              item.action ? 'pointer-events-auto' : ''
            }`}
            style={{
              background: 'var(--toast-bg)',
              color: 'var(--toast-fg)',
              boxShadow: 'var(--shadow-float)',
            }}
          >
            <Icon className="w-4 h-4 shrink-0" style={{ color: iconColor }} />
            <span className="truncate">{item.message}</span>
            {item.action && (
              <button
                type="button"
                onClick={() => {
                  item.action?.onClick();
                  dismissToast(item.id);
                }}
                className="ml-1 px-2.5 py-0.5 rounded-[8px] text-[12px] font-semibold shrink-0 ap-ease hover:opacity-85"
                style={{
                  background: 'var(--accent)',
                  color: 'var(--accent-ink)',
                }}
              >
                {item.action.label}
              </button>
            )}
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
