import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  danger?: boolean;
  /** 是否在标签右侧展示轻量强调色提示圆点（如提示有可用更新） */
  dot?: boolean;
}

interface SegmentedControlProps<T extends string> {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** 控件尺寸：default 适配悬浮页头（38px），sm 适配表单与设置项（32px） */
  size?: 'default' | 'sm';
  /** 搜索过滤态下可临时隐藏激活滑块，点击任一选项立即恢复 */
  inactive?: boolean;
}

/**
 * 液态玻璃镜头式分段控件：
 * 外槽采用 G2 field 玻璃，选中态由 G2 lens 镜头沿弹簧曲线平滑滑动跟随，计数采用 DIN 字体。
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  size = 'default',
  inactive = false,
}: SegmentedControlProps<T>) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const hasMeasuredRef = useRef(false);
  const [thumb, setThumb] = useState<{ left: number; width: number; ready: boolean; animate: boolean }>({
    left: 0,
    width: 0,
    ready: false,
    animate: false,
  });

  /** 测量当前激活选项按钮坐标，更新玻璃镜头位置与宽度 */
  const measureActiveThumb = useCallback(
    (allowAnimate: boolean) => {
      const btn = btnRefs.current.get(value);
      if (!btn) return;
      const nextLeft = btn.offsetLeft;
      const nextWidth = btn.offsetWidth;
      setThumb((prev) => {
        if (prev.ready && prev.left === nextLeft && prev.width === nextWidth) {
          return prev;
        }
        return {
          left: nextLeft,
          width: nextWidth,
          ready: true,
          animate: allowAnimate && hasMeasuredRef.current,
        };
      });
      hasMeasuredRef.current = true;
    },
    [value],
  );

  useLayoutEffect(() => {
    measureActiveThumb(true);
  }, [measureActiveThumb, options]);

  useEffect(() => {
    const el = trackRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      measureActiveThumb(false);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [measureActiveThumb]);

  const isSmall = size === 'sm';

  return (
    <div
      ref={trackRef}
      className={`ap-lg ap-lg-field relative inline-flex items-center rounded-full ${
        isSmall ? 'p-[3px]' : 'p-[4px]'
      }`}
    >
      {thumb.ready && !inactive && (
        <span
          aria-hidden="true"
          className={`ap-lg ap-lg-lens pointer-events-none absolute left-0 rounded-full ${
            isSmall ? 'top-[3px] bottom-[3px]' : 'top-[4px] bottom-[4px]'
          }`}
          style={{
            width: thumb.width,
            transform: `translateX(${thumb.left}px)`,
            transition: thumb.animate
              ? 'transform 460ms var(--spring), width 460ms var(--spring)'
              : 'none',
          }}
        />
      )}
      {options.map((opt) => {
        const active = !inactive && opt.value === value;
        let labelColor = 'var(--text-2)';
        if (active) {
          labelColor = 'var(--text-1)';
        } else if (opt.danger && opt.count) {
          labelColor = 'var(--status-red)';
        }

        let countColor = 'var(--text-3)';
        if (opt.danger) {
          countColor = 'var(--status-red)';
        } else if (active) {
          countColor = 'var(--accent)';
        }

        return (
          <button
            key={opt.value}
            ref={(node) => {
              if (node) {
                btnRefs.current.set(opt.value, node);
              } else {
                btnRefs.current.delete(opt.value);
              }
            }}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`relative z-[1] inline-flex items-center gap-1 xl:gap-1.5 rounded-full whitespace-nowrap transition-colors duration-200 ${
              isSmall ? 'h-[26px] px-2.5 text-[12px]' : 'h-[30px] px-2.5 xl:px-3 text-[12.5px] xl:text-[13px]'
            }`}
            style={{
              color: labelColor,
              fontWeight: active ? 600 : 500,
            }}
          >
            <span>{opt.label}</span>
            {opt.dot && (
              <span
                aria-hidden="true"
                className="w-1.5 h-1.5 rounded-full shrink-0"
                style={{ background: 'var(--accent)' }}
              />
            )}
            {opt.count !== undefined && opt.count > 0 && (
              <span
                className="ap-din text-[12px] font-semibold"
                style={{ color: countColor }}
              >
                {opt.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
