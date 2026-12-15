import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Keyboard, Search, X } from 'lucide-react';
import { useDialogA11y } from '@/hooks/useDialogA11y';
import {
  DOC_SHORTCUT_CATALOG,
  DOC_SHORTCUT_GROUPS,
  formatShortcutLabel,
  getPlatformShortcutCombo,
  isMacShortcutPlatform,
  type DocShortcutGroupId,
  type DocShortcutItem,
} from './docShortcuts';

interface DocShortcutsModalProps {
  open: boolean;
  lang: 'zh' | 'en';
  onClose: () => void;
}

/** 知识库 Markdown 编辑器分组快捷键速查浮窗（支持中英文与键位模糊过滤） */
export function DocShortcutsModal({ open, lang, onClose }: DocShortcutsModalProps) {
  const zh = lang !== 'en';
  const [query, setQuery] = useState('');
  const isMac = useMemo(() => isMacShortcutPlatform(), []);

  useDialogA11y(open, () => {
    setQuery('');
    onClose();
  });

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const byGroup = new Map<DocShortcutGroupId, DocShortcutItem[]>();
    for (const item of DOC_SHORTCUT_CATALOG) {
      if (q) {
        const label = (zh ? item.labelZh : item.labelEn).toLowerCase();
        const rawCombo = getPlatformShortcutCombo(item, isMac);
        const formattedStr = formatShortcutLabel(rawCombo, isMac).toLowerCase();
        const matched =
          label.includes(q) ||
          rawCombo.toLowerCase().includes(q) ||
          formattedStr.includes(q) ||
          item.keywords.some((k) => k.toLowerCase().includes(q));
        if (!matched) continue;
      }
      const list = byGroup.get(item.group) ?? [];
      list.push(item);
      byGroup.set(item.group, list);
    }
    return DOC_SHORTCUT_GROUPS.map((g) => ({
      group: g,
      items: byGroup.get(g.id) ?? [],
    })).filter((entry) => entry.items.length > 0);
  }, [isMac, query, zh]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[72] flex items-center justify-center p-4"
      style={{ background: 'var(--bg-scrim)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setQuery('');
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={zh ? '快捷键速查' : 'Keyboard Shortcuts'}
        className="w-[680px] max-w-[calc(100vw-32px)] max-h-[82vh] rounded-[14px] ap-glass-float flex flex-col overflow-hidden select-none"
      >
        <div
          className="px-4 py-3 flex items-center justify-between gap-3 shrink-0"
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Keyboard className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <h2 className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-1)' }}>
              {zh ? 'Markdown 编辑器快捷键（Typora 原生）' : 'Markdown Shortcuts (Typora Native)'}
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              setQuery('');
              onClose();
            }}
            className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
            style={{ color: 'var(--text-3)' }}
            aria-label={zh ? '关闭' : 'Close'}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          className="px-4 py-2.5 shrink-0"
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              style={{ color: 'var(--text-4)' }}
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                zh
                  ? '搜索快捷键（如 加粗、列表、标题、源码、引用）…'
                  : 'Filter shortcuts (e.g. bold, list, heading, source)…'
              }
              autoFocus
              className="ap-input w-full pl-8 pr-3 py-1.5 text-[12.5px]"
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
          {grouped.length === 0 ? (
            <div className="py-10 text-center text-[12.5px]" style={{ color: 'var(--text-4)' }}>
              {zh ? '未找到匹配的快捷键' : 'No matching shortcuts'}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {grouped.map(({ group, items }) => (
                <section key={group.id} className="space-y-1">
                  <h3
                    className="px-1.5 pb-1 text-[11px] font-semibold uppercase tracking-[0.04em]"
                    style={{ color: 'var(--text-4)' }}
                  >
                    {zh ? group.labelZh : group.labelEn}
                  </h3>
                  <div className="space-y-0.5">
                    {items.map((item) => (
                      <div
                        key={item.id}
                        className="px-2 py-1.5 rounded-[7px] flex items-center justify-between gap-2 hover:bg-[var(--bg-subtle)]"
                      >
                        <span
                          className="text-[12px] truncate"
                          style={{ color: 'var(--text-1)' }}
                        >
                          {zh ? item.labelZh : item.labelEn}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <kbd className="ap-kbd px-1.5 py-0.5 text-[11px] font-mono">
                            {formatShortcutLabel(getPlatformShortcutCombo(item, isMac), isMac)}
                          </kbd>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>

        <div
          className="px-4 py-2 text-[11px] flex items-center justify-between gap-2 shrink-0"
          style={{
            borderTop: '1px solid var(--hairline-soft)',
            color: 'var(--text-4)',
            background: 'color-mix(in srgb, var(--bg-subtle) 55%, transparent)',
          }}
        >
          <span>
            {zh
              ? '所见即所得与 Markdown 源码模式共享上述全部编辑快捷键；中文句中直接键入 **加粗**、*斜体*、~~删除~~、==高亮== 即刻生效'
              : 'Visual and Markdown source modes share the same editing shortcuts; inline Markdown syntax works seamlessly as you type'}
          </span>
          <kbd className="ap-kbd px-1.5 py-0.5 text-[10px] font-mono shrink-0">Esc</kbd>
        </div>
      </div>
    </div>,
    document.body,
  );
}
