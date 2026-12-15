import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Command, Search, X } from 'lucide-react';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import { formatShortcutLabel } from './docShortcuts';

export type DocCommandCategory = 'edit' | 'view' | 'fold' | 'export' | 'template';

export interface DocCommandItem {
  id: string;
  category: DocCommandCategory;
  label: string;
  description?: string;
  /** 抽象快捷键描述符（如 `Mod+Shift+P`），自动按平台格式化 */
  shortcut?: string;
  /** 搜索别名（中英文与拼音首字母） */
  keywords: string[];
  icon?: ReactNode;
  /** 布尔类开关命令的当前状态 */
  active?: boolean;
  /** 当前状态下不可用（例如未打开任何文档） */
  disabled?: boolean;
  run: () => void;
}

interface DocCommandPaletteProps {
  open: boolean;
  lang: 'zh' | 'en';
  commands: DocCommandItem[];
  onClose: () => void;
}

const CATEGORY_ORDER: DocCommandCategory[] = ['edit', 'view', 'fold', 'export', 'template'];

/** 获取命令分组的本地化标题 */
function getCategoryLabel(category: DocCommandCategory, zh: boolean): string {
  if (category === 'edit') return zh ? '文档编辑与排版' : 'Edit & Format';
  if (category === 'view') return zh ? '视图与专注模式' : 'View & Focus';
  if (category === 'fold') return zh ? '章节折叠与导航' : 'Folding & Navigation';
  if (category === 'export') return zh ? '复制与导出' : 'Copy & Export';
  return zh ? '从模板新建文档' : 'New from Template';
}

/** 按多词分词大小写不敏感过滤命令列表（同时匹配标题、说明与别名） */
function filterDocCommands(commands: DocCommandItem[], rawQuery: string): DocCommandItem[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return commands;
  return commands.filter((cmd) => {
    const haystack = [
      cmd.label,
      cmd.description ?? '',
      cmd.shortcut ?? '',
      ...cmd.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

/** 知识库专属命令面板（Cmd/Ctrl+Shift+P），支持模糊搜索、分组展示、平台快捷键提示与全键盘导航 */
export function DocCommandPalette({ open, lang, commands, onClose }: DocCommandPaletteProps) {
  const zh = lang !== 'en';
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const pointerLockRef = useRef(false);

  useDialogA11y(open, onClose);

  const filtered = useMemo(() => filterDocCommands(commands, query), [commands, query]);

  const grouped = useMemo(() => {
    const map = new Map<DocCommandCategory, Array<{ item: DocCommandItem; flatIdx: number }>>();
    for (const cat of CATEGORY_ORDER) {
      map.set(cat, []);
    }
    filtered.forEach((item, flatIdx) => {
      const bucket = map.get(item.category);
      if (bucket) {
        bucket.push({ item, flatIdx });
      }
    });
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      entries: map.get(cat) ?? [],
    })).filter((g) => g.entries.length > 0);
  }, [filtered]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActiveIndex(0);
      pointerLockRef.current = false;
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>(`[data-cmd-idx="${activeIndex}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  if (!open || typeof document === 'undefined') return null;

  /** 执行指定命令并关闭命令面板 */
  const executeCommand = (item: DocCommandItem | undefined) => {
    if (!item || item.disabled) return;
    onClose();
    requestAnimationFrame(() => {
      item.run();
    });
  };

  /** 将高亮索引按步进移动到下一个可用项 */
  const stepActiveIndex = (delta: 1 | -1) => {
    if (filtered.length === 0) return;
    pointerLockRef.current = true;
    setActiveIndex((prev) => {
      for (let step = 1; step <= filtered.length; step += 1) {
        const next = (prev + delta * step + filtered.length) % filtered.length;
        if (!filtered[next]?.disabled) {
          return next;
        }
      }
      return (prev + delta + filtered.length) % filtered.length;
    });
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[10050] flex items-start justify-center pt-[11vh] px-4"
      style={{ background: 'rgba(15, 23, 42, 0.34)', backdropFilter: 'blur(3px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={zh ? '知识库命令面板' : 'Knowledge Command Palette'}
        className="w-full max-w-[560px] rounded-[14px] overflow-hidden ap-glass-float flex flex-col"
        style={{ maxHeight: '72vh' }}
        onMouseMove={() => {
          pointerLockRef.current = false;
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            stepActiveIndex(1);
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            stepActiveIndex(-1);
            return;
          }
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            executeCommand(filtered[activeIndex]);
          }
        }}
      >
        {/* 顶部搜索输入栏 */}
        <div
          className="px-3.5 py-2.5 flex items-center gap-2.5 shrink-0"
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          <Command className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              zh
                ? '输入命令、模板或拼音搜索（如 排版 / 导出 / 折叠 / 模板）…'
                : 'Search commands, views, exports, or templates…'
            }
            className="flex-1 bg-transparent outline-none text-[13px]"
            style={{ color: 'var(--text-1)' }}
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label={zh ? '清空搜索' : 'Clear search'}
              className="w-5 h-5 rounded-full inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
              style={{ color: 'var(--text-4)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd
            className="px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-mono shrink-0"
            style={{
              background: 'var(--bg-subtle)',
              color: 'var(--text-4)',
              border: '1px solid var(--hairline-soft)',
            }}
          >
            Esc
          </kbd>
        </div>

        {/* 命令结果列表 */}
        <div ref={listRef} className="overflow-y-auto py-1.5 px-2 flex-1">
          {grouped.length === 0 ? (
            <div
              className="py-10 text-center flex flex-col items-center gap-2 text-[12.5px]"
              style={{ color: 'var(--text-4)' }}
            >
              <Search className="w-5 h-5 opacity-50" />
              <span>{zh ? '没有匹配的知识库命令' : 'No matching commands found'}</span>
            </div>
          ) : (
            grouped.map((group) => (
              <div key={group.category} className="mb-1.5 last:mb-0">
                <div
                  className="px-2.5 pt-1.5 pb-1 text-[10.5px] font-semibold uppercase tracking-[0.05em]"
                  style={{ color: 'var(--text-4)' }}
                >
                  {getCategoryLabel(group.category, zh)}
                </div>
                {group.entries.map(({ item, flatIdx }) => {
                  const isActive = flatIdx === activeIndex;
                  let rowBg = 'transparent';
                  if (isActive && !item.disabled) {
                    rowBg = 'var(--accent-soft)';
                  }
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-cmd-idx={flatIdx}
                      disabled={item.disabled}
                      onMouseEnter={() => {
                        if (!pointerLockRef.current && !item.disabled) {
                          setActiveIndex(flatIdx);
                        }
                      }}
                      onClick={() => executeCommand(item)}
                      className="w-full px-2.5 py-1.5 rounded-[8px] flex items-center justify-between gap-2 text-left transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      style={{
                        background: rowBg,
                        color: isActive && !item.disabled ? 'var(--accent)' : 'var(--text-1)',
                      }}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span className="w-4 h-4 shrink-0 inline-flex items-center justify-center opacity-80">
                          {item.icon}
                        </span>
                        <span className="truncate text-[12.5px] font-medium">{item.label}</span>
                        {item.description && (
                          <span
                            className="truncate text-[11px]"
                            style={{ color: 'var(--text-4)' }}
                          >
                            {item.description}
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-2 shrink-0">
                        {item.active && (
                          <span
                            className="inline-flex items-center gap-0.5 text-[10.5px] px-1.5 py-0.5 rounded-full"
                            style={{
                              background: 'var(--accent-soft)',
                              color: 'var(--accent)',
                            }}
                          >
                            <Check className="w-3 h-3" />
                            {zh ? '已开启' : 'On'}
                          </span>
                        )}
                        {item.shortcut && (
                          <kbd
                            className="px-1.5 py-0.5 rounded-[5px] text-[10.5px] font-mono"
                            style={{
                              background: 'var(--bg-subtle)',
                              color: 'var(--text-3)',
                              border: '1px solid var(--hairline-soft)',
                            }}
                          >
                            {formatShortcutLabel(item.shortcut)}
                          </kbd>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        {/* 底部快捷键提示栏 */}
        <div
          className="px-3.5 py-1.5 flex items-center justify-between text-[11px] shrink-0"
          style={{
            borderTop: '1px solid var(--hairline-soft)',
            color: 'var(--text-4)',
            background: 'var(--bg-subtle)',
          }}
        >
          <span>
            {zh ? '↑↓ 选择 · Enter 执行 · Esc 关闭' : '↑↓ Navigate · Enter Run · Esc Close'}
          </span>
          <span>
            {zh ? `共 ${filtered.length} 条可用命令` : `${filtered.length} command(s)`}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
