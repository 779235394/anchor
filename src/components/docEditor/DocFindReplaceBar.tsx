import { useEffect, useRef } from 'react';
import {
  CaseSensitive,
  ChevronDown,
  ChevronUp,
  Regex,
  Replace,
  ReplaceAll,
  WholeWord,
  X,
} from 'lucide-react';
import { hasOpenDialog, isImeComposing } from '@/hooks/useDialogA11y';

export interface DocFindReplaceState {
  open: boolean;
  showReplace: boolean;
  query: string;
  replacement: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  activeIndex: number;
}

interface DocFindReplaceBarProps {
  state: DocFindReplaceState;
  matchCount: number;
  canReplace: boolean;
  /** 每次通过快捷键再次唤起查找/替换时递增，用于已打开状态下重新聚焦并全选查找框 */
  focusSeq?: number;
  /** 指定重新聚焦时的目标输入框（Cmd/Ctrl+H 且已有查询词时直焦替换框） */
  focusTarget?: 'find' | 'replace';
  lang: 'zh' | 'en';
  onChange: (patch: Partial<DocFindReplaceState>) => void;
  onNext: () => void;
  onPrev: () => void;
  onReplaceOne: () => void;
  onReplaceAll: () => void;
  onClose: () => void;
}

/** 全模式（查看 / 所见即所得 / 源码 / 分屏）统一的文内查找与替换 L3 悬浮条 */
export function DocFindReplaceBar({
  state,
  matchCount,
  canReplace,
  focusSeq = 0,
  focusTarget = 'find',
  lang,
  onChange,
  onNext,
  onPrev,
  onReplaceOne,
  onReplaceAll,
  onClose,
}: DocFindReplaceBarProps) {
  const zh = lang !== 'en';
  const inputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const expandFocusRafRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  const focusTargetRef = useRef(focusTarget);
  const canReplaceRef = useRef(canReplace);
  const showReplaceRef = useRef(state.showReplace);
  onCloseRef.current = onClose;
  focusTargetRef.current = focusTarget;
  canReplaceRef.current = canReplace;
  showReplaceRef.current = state.showReplace;

  useEffect(() => {
    return () => {
      if (expandFocusRafRef.current !== null) {
        cancelAnimationFrame(expandFocusRafRef.current);
        expandFocusRafRef.current = null;
      }
    };
  }, []);

  // 非阻塞轻浮层：不压入全屏模态栈（不阻断 Cmd/Ctrl+K 与 1..9），仅在无上层模态框且未被更内层浮层消费时响应 Esc 收起
  useEffect(() => {
    if (!state.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape' || isImeComposing(e)) return;
      if (hasOpenDialog()) return;
      e.preventDefault();
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.open]);

  // 仅在首次打开或快捷键显式唤起（focusSeq 递增）时聚焦目标框，避免切换模式或展开替换时误抢焦点
  useEffect(() => {
    if (!state.open) return;
    const rafId = requestAnimationFrame(() => {
      if (
        focusTargetRef.current === 'replace' &&
        canReplaceRef.current &&
        showReplaceRef.current &&
        replaceInputRef.current
      ) {
        replaceInputRef.current.focus();
        replaceInputRef.current.select();
      } else {
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [state.open, focusSeq]);

  if (!state.open) return null;

  const displayIdx =
    matchCount > 0 ? (((state.activeIndex % matchCount) + matchCount) % matchCount) + 1 : 0;

  const optCls = (active: boolean) =>
    `w-6 h-6 rounded-[5px] inline-flex items-center justify-center ap-ease ${
      active
        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
        : 'text-[var(--text-3)] hover:bg-[var(--bg-subtle-hover)] hover:text-[var(--text-1)]'
    }`;

  return (
    <div
      className="absolute right-3 top-2.5 z-40 w-[348px] max-w-[calc(100%-24px)] rounded-[11px] p-2 space-y-1.5 ap-glass-float select-none"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1">
        <input
          ref={inputRef}
          type="text"
          value={state.query}
          onChange={(e) => onChange({ query: e.target.value, activeIndex: 0 })}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
          placeholder={zh ? '在当前文档中查找…' : 'Find in document…'}
          className="ap-input flex-1 py-1 px-2 text-[12px] min-w-0"
        />

        <span
          className="text-[11px] tabular-nums px-1 shrink-0 min-w-[42px] text-center"
          style={{ color: matchCount > 0 ? 'var(--text-2)' : 'var(--text-4)' }}
        >
          {state.query ? `${displayIdx}/${matchCount}` : ''}
        </span>

        <button
          type="button"
          title={zh ? '区分大小写' : 'Case sensitive'}
          onClick={() => onChange({ caseSensitive: !state.caseSensitive, activeIndex: 0 })}
          className={optCls(state.caseSensitive)}
        >
          <CaseSensitive className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={zh ? '全词匹配' : 'Whole word'}
          onClick={() => onChange({ wholeWord: !state.wholeWord, activeIndex: 0 })}
          className={optCls(state.wholeWord)}
        >
          <WholeWord className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={zh ? '正则表达式' : 'Regular expression'}
          onClick={() => onChange({ regex: !state.regex, activeIndex: 0 })}
          className={optCls(state.regex)}
        >
          <Regex className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          disabled={matchCount === 0}
          title={zh ? '上一处 (Shift+Enter)' : 'Previous (Shift+Enter)'}
          onClick={onPrev}
          className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-35"
          style={{ color: 'var(--text-2)' }}
        >
          <ChevronUp className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          disabled={matchCount === 0}
          title={zh ? '下一处 (Enter)' : 'Next (Enter)'}
          onClick={onNext}
          className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-35"
          style={{ color: 'var(--text-2)' }}
        >
          <ChevronDown className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          title={zh ? '关闭 (Esc)' : 'Close (Esc)'}
          onClick={onClose}
          className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
          style={{ color: 'var(--text-3)' }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {canReplace && (
        <div className="flex items-center gap-1">
          {!state.showReplace ? (
            <button
              type="button"
              onClick={() => {
                onChange({ showReplace: true });
                if (expandFocusRafRef.current !== null) {
                  cancelAnimationFrame(expandFocusRafRef.current);
                }
                expandFocusRafRef.current = requestAnimationFrame(() => {
                  expandFocusRafRef.current = null;
                  replaceInputRef.current?.focus();
                  replaceInputRef.current?.select();
                });
              }}
              className="text-[11px] px-1.5 py-0.5 rounded-[5px] hover:bg-[var(--bg-subtle)]"
              style={{ color: 'var(--text-3)' }}
            >
              {zh ? '+ 展开替换' : '+ Replace'}
            </button>
          ) : (
            <>
              <input
                ref={replaceInputRef}
                type="text"
                value={state.replacement}
                onChange={(e) => onChange({ replacement: e.target.value })}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (e.metaKey || e.ctrlKey) {
                      onReplaceAll();
                    } else {
                      onReplaceOne();
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    onClose();
                  }
                }}
                placeholder={zh ? '替换为…' : 'Replace with…'}
                className="ap-input flex-1 py-1 px-2 text-[12px] min-w-0"
              />
              <button
                type="button"
                disabled={matchCount === 0}
                onClick={onReplaceOne}
                title={zh ? '替换当前匹配项 (Enter)' : 'Replace current (Enter)'}
                className="h-6 px-2 rounded-[6px] inline-flex items-center gap-1 text-[11px] font-medium hover:bg-[var(--bg-subtle-hover)] disabled:opacity-35"
                style={{ color: 'var(--text-2)' }}
              >
                <Replace className="w-3 h-3" />
                <span>{zh ? '替换' : 'Replace'}</span>
              </button>
              <button
                type="button"
                disabled={matchCount === 0}
                onClick={onReplaceAll}
                title={zh ? '替换全部匹配项 (⌘/Ctrl+Enter)' : 'Replace all (⌘/Ctrl+Enter)'}
                className="h-6 px-2 rounded-[6px] inline-flex items-center gap-1 text-[11px] font-medium hover:bg-[var(--accent-soft)] disabled:opacity-35"
                style={{ color: 'var(--accent)' }}
              >
                <ReplaceAll className="w-3 h-3" />
                <span>{zh ? '全部' : 'All'}</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
