import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface DocTableGridPickerProps {
  anchor: { top: number; left: number } | null;
  lang: 'zh' | 'en';
  onSelect: (rows: number, cols: number) => void;
  onClose: () => void;
}

const MAX_GRID_ROWS = 6;
const MAX_GRID_COLS = 6;

/** 可视化 `6×6` 悬停表格尺寸选择器（所见即所得与源码工具栏共用，Portal 防裁切） */
export function DocTableGridPicker({ anchor, lang, onSelect, onClose }: DocTableGridPickerProps) {
  const zh = lang !== 'en';
  const popRef = useRef<HTMLDivElement | null>(null);
  const [hoverSize, setHoverSize] = useState<{ rows: number; cols: number }>({ rows: 3, cols: 3 });
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (anchor) {
      setHoverSize({ rows: 3, cols: 3 });
    }
  }, [anchor]);

  useLayoutEffect(() => {
    if (!anchor) {
      setCoords(null);
      return;
    }
    const menuW = 166;
    const menuH = 192;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;
    let left = anchor.left;
    if (left + menuW > vw - margin) {
      left = Math.max(margin, vw - menuW - margin);
    }
    let top = anchor.top;
    if (top + menuH > vh - margin) {
      top = Math.max(margin, vh - menuH - margin);
    }
    setCoords({ top, left });
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    const onPointerDown = (ev: PointerEvent) => {
      const target = ev.target as HTMLElement | null;
      if (popRef.current && target && popRef.current.contains(target)) return;
      if (target?.closest('[data-toolbar-trigger="table"]')) return;
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      } else if (ev.key === 'ArrowRight') {
        ev.preventDefault();
        setHoverSize((s) => ({ ...s, cols: Math.min(MAX_GRID_COLS, s.cols + 1) }));
      } else if (ev.key === 'ArrowLeft') {
        ev.preventDefault();
        setHoverSize((s) => ({ ...s, cols: Math.max(1, s.cols - 1) }));
      } else if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        setHoverSize((s) => ({ ...s, rows: Math.min(MAX_GRID_ROWS, s.rows + 1) }));
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        setHoverSize((s) => ({ ...s, rows: Math.max(2, s.rows - 1) }));
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        onSelect(hoverSize.rows, hoverSize.cols);
        onClose();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [anchor, hoverSize.cols, hoverSize.rows, onClose, onSelect]);

  if (!anchor) return null;

  const cells: Array<{ r: number; c: number }> = [];
  for (let r = 1; r <= MAX_GRID_ROWS; r += 1) {
    for (let c = 1; c <= MAX_GRID_COLS; c += 1) {
      cells.push({ r, c });
    }
  }

  return createPortal(
    <div
      ref={popRef}
      style={{
        position: 'fixed',
        top: coords ? coords.top : -9999,
        left: coords ? coords.left : -9999,
        visibility: coords ? 'visible' : 'hidden',
        zIndex: 47,
      }}
      onMouseDown={(e) => e.preventDefault()}
      className="w-[166px] p-2.5 rounded-[11px] ap-glass-float select-none"
    >
      <div className="grid grid-cols-6 gap-1">
        {cells.map(({ r, c }) => {
          const active = r <= hoverSize.rows && c <= hoverSize.cols;
          return (
            <button
              key={`${r}-${c}`}
              type="button"
              onMouseEnter={() => setHoverSize({ rows: Math.max(2, r), cols: c })}
              onClick={() => {
                onSelect(Math.max(2, r), c);
                onClose();
              }}
              className="w-5 h-5 rounded-[4px] border ap-ease"
              style={{
                background: active ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                borderColor: active ? 'var(--accent)' : 'var(--hairline)',
              }}
              aria-label={`${Math.max(2, r)} × ${c}`}
            />
          );
        })}
      </div>
      <div
        className="mt-2 text-center text-[11px] font-medium tabular-nums"
        style={{ color: 'var(--text-2)' }}
      >
        {zh
          ? `${hoverSize.rows} 行 × ${hoverSize.cols} 列`
          : `${hoverSize.rows} rows × ${hoverSize.cols} cols`}
      </div>
    </div>,
    document.body,
  );
}
