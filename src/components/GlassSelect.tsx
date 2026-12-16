import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface GlassSelectOption {
  /** 选项值 */
  value: string;
  /** 显示文本 */
  label: string;
  /** 可选前置色点（项目色、状态色或优先级色） */
  dotColor?: string;
  /** 色点形状：square 适用于项目，circle 适用于状态或优先级 */
  dotShape?: 'square' | 'circle';
}

export interface GlassSelectProps {
  value: string;
  onChange: (nextValue: string) => void;
  options: GlassSelectOption[];
  ariaLabel?: string;
  placeholder?: string;
  disabled?: boolean;
  /** 外观形态：field 表单字段 / pill 悬浮页头玻璃胶囊 */
  variant?: 'field' | 'pill';
  /** 高度尺寸：xs(26px) / sm(30px) / md(36px) */
  size?: 'xs' | 'sm' | 'md';
  /** 触发按钮前置图标 */
  leadingIcon?: ReactNode;
  /** 激活强调态（如筛选生效时文字以主题强调色展示） */
  active?: boolean;
  /** 附加触发按钮类名 */
  className?: string;
  /** 弹层最小宽度 */
  menuMinWidth?: number;
  /** 弹层与触发器的水平对齐方式 */
  align?: 'left' | 'right';
}

/** 计算不同尺寸档位对应的按钮高度、字号与内边距样式 */
function resolveTriggerSizeClass(size: 'xs' | 'sm' | 'md', variant: 'field' | 'pill'): string {
  if (size === 'xs') {
    return variant === 'pill'
      ? 'h-[26px] px-2.5 text-[12px] rounded-full gap-1.5'
      : 'h-[26px] px-2.5 text-[12px] rounded-[7px] gap-1.5';
  }
  if (size === 'md') {
    return variant === 'pill'
      ? 'h-[36px] px-3 text-[12.5px] rounded-full gap-1.5'
      : 'h-[34px] px-3 text-[13px] rounded-[9px] gap-2';
  }
  return variant === 'pill'
    ? 'h-[32px] px-3 text-[12.5px] rounded-full gap-1.5'
    : 'h-[30px] px-2.5 text-[12.5px] rounded-[8px] gap-1.5';
}

/**
 * 全站统一「深海 · 液态玻璃」下拉选择器：
 * - 触发器采用 G2 控件玻璃或统一字段外观，彻底消除原生 `<select>` 割裂边框；
 * - 下拉弹层经 Portal 挂至顶层并采用 G3 厚玻璃表面，既防层叠裁切，又完全避免
 *   macOS 原生 `<select>` 触发模态 `NSMenu`（`NSEventTrackingRunLoopMode`）阻塞全局截图快捷键。
 */
export function GlassSelect({
  value,
  onChange,
  options,
  ariaLabel,
  placeholder,
  disabled = false,
  variant = 'field',
  size = 'sm',
  leadingIcon,
  active = false,
  className = '',
  menuMinWidth = 152,
  align = 'left',
}: GlassSelectProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [focusedIdx, setFocusedIdx] = useState(0);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number } | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value],
  );

  /** 根据触发按钮视口坐标定位弹层，空间不足时自动向上翻转与左右防溢出 */
  const updateMenuPosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuEl = menuRef.current;
    const margin = 8;
    const width = Math.max(rect.width, menuMinWidth);
    const estimatedHeight = menuEl
      ? menuEl.offsetHeight
      : Math.min(280, options.length * 32 + 10);

    let left = align === 'right' ? rect.right - width : rect.left;
    if (left + width > window.innerWidth - margin) {
      left = Math.max(margin, window.innerWidth - width - margin);
    }
    if (left < margin) {
      left = margin;
    }

    let top = rect.bottom + 6;
    if (top + estimatedHeight > window.innerHeight - margin) {
      const flippedTop = rect.top - estimatedHeight - 6;
      top = flippedTop >= margin ? flippedTop : Math.max(margin, window.innerHeight - estimatedHeight - margin);
    }

    setMenuPos({ top, left, width });
  }, [align, menuMinWidth, options.length]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    updateMenuPosition();
    const rafId = window.requestAnimationFrame(updateMenuPosition);
    return () => window.cancelAnimationFrame(rafId);
  }, [open, updateMenuPosition]);

  // 展开时监听外部点击、窗口缩放与外层滚动，确保弹层及时收起不漂浮错位
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as Node | null;
      if (triggerRef.current && target && triggerRef.current.contains(target)) return;
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (ev: globalThis.KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onViewportChange = (ev: Event) => {
      if (ev.type === 'scroll' && menuRef.current && ev.target instanceof Node && menuRef.current.contains(ev.target)) {
        return;
      }
      setOpen(false);
    };

    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('scroll', onViewportChange, true);
    };
  }, [open]);

  /** 打开下拉弹层并定位键盘高亮到当前选中项 */
  const openMenu = useCallback(() => {
    if (disabled || options.length === 0) return;
    const curIdx = options.findIndex((opt) => opt.value === value);
    setFocusedIdx(curIdx >= 0 ? curIdx : 0);
    setOpen(true);
  }, [disabled, options, value]);

  /** 选中指定选项并关闭弹层归还焦点 */
  const selectOption = useCallback(
    (nextVal: string) => {
      onChange(nextVal);
      setOpen(false);
      triggerRef.current?.focus();
    },
    [onChange],
  );

  /** 触发按钮键盘导航（上下键、回车、空格、Esc） */
  const handleTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        openMenu();
      } else {
        setFocusedIdx((idx) => (idx + 1) % Math.max(1, options.length));
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openMenu();
      } else {
        setFocusedIdx((idx) => (idx - 1 + options.length) % Math.max(1, options.length));
      }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) {
        openMenu();
      } else {
        const picked = options[focusedIdx];
        if (picked) selectOption(picked.value);
      }
    }
  };

  const sizeClass = resolveTriggerSizeClass(size, variant);
  const displayLabel = selectedOption ? selectedOption.label : placeholder ?? '';

  let triggerSurfaceClass = 'hover:bg-[var(--bg-subtle-hover)]';
  let triggerStyle: React.CSSProperties = {
    background: open ? 'var(--surface)' : 'var(--bg-subtle)',
    border: open
      ? '1px solid color-mix(in srgb, var(--accent) 55%, var(--line))'
      : '1px solid var(--hairline-soft)',
    color: active ? 'var(--accent)' : 'var(--text-1)',
    boxShadow: open ? '0 0 0 2px color-mix(in srgb, var(--accent) 14%, transparent)' : 'none',
  };

  if (variant === 'pill') {
    triggerSurfaceClass = 'ap-lg ap-lg-field';
    triggerStyle = {
      color: active ? 'var(--accent)' : 'var(--text-1)',
      borderColor: open ? 'color-mix(in srgb, var(--accent) 50%, var(--line))' : undefined,
    };
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={disabled}
        onClick={() => {
          if (open) {
            setOpen(false);
          } else {
            openMenu();
          }
        }}
        onKeyDown={handleTriggerKeyDown}
        className={`inline-flex items-center justify-between font-medium outline-none ap-ease select-none cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${sizeClass} ${triggerSurfaceClass} ${className}`}
        style={triggerStyle}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          {leadingIcon && <span className="shrink-0 inline-flex items-center">{leadingIcon}</span>}
          {selectedOption?.dotColor && (
            <span
              aria-hidden="true"
              className={`w-[7px] h-[7px] shrink-0 ${
                selectedOption.dotShape === 'circle' ? 'rounded-full' : 'rounded-[2px]'
              }`}
              style={{ background: selectedOption.dotColor }}
            />
          )}
          <span className="truncate">{displayLabel}</span>
        </span>
        <ChevronDown
          className="w-3.5 h-3.5 shrink-0 transition-transform duration-150"
          style={{
            color: 'var(--text-3)',
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
          }}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            data-glass-select-portal="1"
            onMouseDown={(e) => e.preventDefault()}
            className="ap-lg ap-lg-thick fixed rounded-[12px] p-1 max-h-[280px] overflow-y-auto select-none"
            style={{
              top: menuPos ? menuPos.top : -9999,
              left: menuPos ? menuPos.left : -9999,
              minWidth: menuPos ? menuPos.width : menuMinWidth,
              maxWidth: Math.min(320, window.innerWidth - 16),
              zIndex: 80,
              visibility: menuPos ? 'visible' : 'hidden',
              boxShadow: 'var(--shadow-float)',
            }}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isHighlighted = idx === focusedIdx;
              let itemBg = 'transparent';
              if (isSelected || isHighlighted) {
                itemBg = 'var(--sel)';
              }
              return (
                <button
                  key={`${opt.value}-${idx}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setFocusedIdx(idx)}
                  onClick={() => selectOption(opt.value)}
                  className="w-full h-[32px] px-2.5 rounded-[8px] flex items-center justify-between gap-2 text-left text-[12.5px] ap-ease cursor-pointer"
                  style={{
                    background: itemBg,
                    color: isSelected ? 'var(--accent)' : 'var(--text-1)',
                    fontWeight: isSelected ? 600 : 400,
                  }}
                >
                  <span className="inline-flex items-center gap-2 min-w-0 truncate">
                    {opt.dotColor && (
                      <span
                        aria-hidden="true"
                        className={`w-[7px] h-[7px] shrink-0 ${
                          opt.dotShape === 'circle' ? 'rounded-full' : 'rounded-[2px]'
                        }`}
                        style={{ background: opt.dotColor }}
                      />
                    )}
                    <span className="truncate">{opt.label}</span>
                  </span>
                  {isSelected && (
                    <Check className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
