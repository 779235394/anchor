import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  BookOpen,
  CheckCircle2,
  FolderKanban,
  Lightbulb,
  Palette,
  Paperclip,
  Search,
  StickyNote,
} from 'lucide-react';
import { stripDocExtension, type DocSearchHit } from '@/domain/docs';
import { buildRootDisplayNameMap, parseVirtualDocPath } from '@/domain/docRoots';
import { normalizePoeticSkinId, type PoeticSkinId } from '@/domain/types';
import { getPoeticThemeName, POETIC_THEMES } from '@/domain/poeticThemes';
import { searchWorkspace, type SearchHit } from '@/domain/search';
import { getDict } from '@/i18n';
import { isTauriRuntime, storageApi } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { isImeComposing, useDialogA11y } from '@/hooks/useDialogA11y';

type PaletteHit =
  | SearchHit
  | {
      id: string;
      kind: 'doc';
      view: 'knowledge';
      entityId: string;
      title: string;
      subtitle: string;
      matchedAttachment?: string;
      /** 外部挂载根文档展示的所属根名称徽标 */
      rootBadge?: string;
    }
  | {
      id: string;
      kind: 'theme';
      skinId: PoeticSkinId;
      title: string;
      subtitle: string;
      swatch: string;
      isCurrent: boolean;
      matchedAttachment?: undefined;
    };

/** 按输入词过滤匹配的全局诗境切换指令（输入「主题 / 诗境 / 换肤 / theme / skin」或诗境名即可快速检索） */
function matchPoeticThemeHits(
  rawQuery: string,
  lang: 'zh' | 'en',
  currentSkin: PoeticSkinId,
  formatTitle: (name: string) => string,
): Extract<PaletteHit, { kind: 'theme' }>[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const showAll =
    q === '主题' ||
    q === '诗境' ||
    q === '换肤' ||
    q === '皮肤' ||
    q === '配色' ||
    q === 'theme' ||
    q === 'skin';
  const list: Extract<PaletteHit, { kind: 'theme' }>[] = [];
  for (const preset of POETIC_THEMES) {
    const haystack = [
      preset.id,
      preset.nameZh,
      preset.nameEn,
      preset.groupZh,
      preset.groupEn,
      preset.taglineZh,
      preset.taglineEn,
      '主题',
      '诗境',
      '换肤',
      'theme',
      'skin',
    ]
      .join(' ')
      .toLowerCase();
    if (!showAll && !haystack.includes(q)) continue;
    const displayName = lang === 'en' ? preset.nameEn : preset.nameZh;
    const subtitle = lang === 'en' ? preset.taglineEn : `${preset.groupZh} · ${preset.taglineZh}`;
    list.push({
      id: `theme:${preset.id}`,
      kind: 'theme',
      skinId: preset.id,
      title: formatTitle(displayName),
      subtitle,
      swatch: preset.accent,
      isCurrent: preset.id === currentSkin,
    });
  }
  return list;
}

export function CommandPalette() {
  const {
    lang,
    uiSkin,
    data,
    docRoots,
    commandPaletteOpen,
    setCommandPaletteOpen,
    setView,
    openDoc,
    focusNote,
    openStickyWindow,
    updateConfig,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      lang: s.config.lang,
      uiSkin: s.config.uiSkin,
      data: s.data,
      docRoots: s.docRoots,
      commandPaletteOpen: s.commandPaletteOpen,
      setCommandPaletteOpen: s.setCommandPaletteOpen,
      setView: s.setView,
      openDoc: s.openDoc,
      focusNote: s.focusNote,
      openStickyWindow: s.openStickyWindow,
      updateConfig: s.updateConfig,
      pushToast: s.pushToast,
    })),
  );
  const t = getDict(lang);
  const activeSkin = normalizePoeticSkinId(uiSkin);
  const rootDisplayNames = useMemo(() => buildRootDisplayNameMap(docRoots), [docRoots]);

  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [docHitsState, setDocHitsState] = useState<{ query: string; items: DocSearchHit[] }>({
    query: '',
    items: [],
  });
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const composingRef = useRef(false);
  const navModeRef = useRef<'keyboard' | 'pointer'>('keyboard');

  useDialogA11y(commandPaletteOpen, () => setCommandPaletteOpen(false));

  useEffect(() => {
    const trimmed = query.trim();
    if (!commandPaletteOpen || !trimmed) {
      setDocHitsState({ query: '', items: [] });
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      const availableRoots = docRoots.filter((r) => r.available);
      const tasks: Array<Promise<DocSearchHit[]>> = [
        storageApi.searchDocs(trimmed).catch(() => []),
        ...availableRoots.map((root) => storageApi.searchDocs(trimmed, root.id).catch(() => [])),
      ];
      void Promise.all(tasks)
        .then((groups) => {
          if (cancelled) return;
          const seen = new Set<string>();
          const merged: DocSearchHit[] = [];
          for (const list of groups) {
            for (const item of list) {
              if (seen.has(item.relPath)) continue;
              seen.add(item.relPath);
              merged.push(item);
            }
          }
          merged.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.updatedAt - a.updatedAt);
          setDocHitsState({ query: trimmed, items: merged });
        })
        .catch(() => {
          if (!cancelled) setDocHitsState({ query: trimmed, items: [] });
        });
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [commandPaletteOpen, docRoots, query]);

  const hits = useMemo<PaletteHit[]>(() => {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const themeHits = matchPoeticThemeHits(trimmed, lang, activeSkin, t.poeticSkinSwitchAction);
    const wsHits: PaletteHit[] = searchWorkspace(data, trimmed, 20, lang);
    const activeDocHits = docHitsState.query === trimmed ? docHitsState.items : [];
    const kbHits: PaletteHit[] = activeDocHits.slice(0, 12).map((d) => {
      const parsed = parseVirtualDocPath(d.relPath);
      const rootBadge = parsed.rootId ? (rootDisplayNames[parsed.rootId] ?? parsed.rootId) : undefined;
      const displayRel = parsed.rootId ? parsed.relPath : d.relPath;
      return {
        id: `doc:${d.relPath}`,
        kind: 'doc',
        view: 'knowledge',
        entityId: d.relPath,
        title: stripDocExtension(d.name),
        subtitle: [displayRel, d.snippet].filter(Boolean).join(' · '),
        rootBadge,
      };
    });
    return [...themeHits, ...wsHits, ...kbHits].slice(0, 32);
  }, [data, query, lang, activeSkin, t.poeticSkinSwitchAction, docHitsState, rootDisplayNames]);

  useEffect(() => {
    if (commandPaletteOpen) {
      setQuery('');
      setCursor(0);
      setDocHitsState({ query: '', items: [] });
      composingRef.current = false;
      setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [commandPaletteOpen]);

  useEffect(() => {
    setCursor(0);
  }, [query]);

  // 列表长度变化时钳位 cursor 防止越界
  useEffect(() => {
    setCursor((prev) => {
      if (hits.length === 0) return 0;
      return prev >= hits.length ? hits.length - 1 : prev;
    });
  }, [hits.length]);

  // 键盘上下导航时保持激活结果项滚入可视区域
  useEffect(() => {
    if (!commandPaletteOpen || navModeRef.current !== 'keyboard') return;
    const el = itemRefs.current[cursor];
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [commandPaletteOpen, cursor, hits.length]);

  if (!commandPaletteOpen) return null;

  const safeCursor = hits.length > 0 ? Math.min(cursor, hits.length - 1) : 0;

  const activate = (hit: PaletteHit) => {
    if (hit.kind === 'theme') {
      void updateConfig({ uiSkin: hit.skinId });
      pushToast(t.poeticSkinSwitched(getPoeticThemeName(hit.skinId, lang)));
    } else if (hit.kind === 'doc') {
      openDoc(hit.entityId);
    } else if (hit.kind === 'note') {
      focusNote(hit.entityId);
    } else if (hit.kind === 'sticky') {
      if (isTauriRuntime()) {
        void openStickyWindow(hit.entityId);
      } else {
        setView('stickies');
      }
    } else {
      let targetInspector: { kind: 'task' | 'project'; id: string } | null = null;
      if (hit.kind === 'task' || hit.kind === 'project') {
        targetInspector = { kind: hit.kind, id: hit.entityId };
      }
      setView(hit.view, targetInspector);
    }
    setCommandPaletteOpen(false);
  };

  const kindIcon = (hit: PaletteHit) => {
    switch (hit.kind) {
      case 'theme':
        return (
          <span className="relative inline-flex items-center justify-center w-4 h-4 shrink-0">
            <Palette className="w-4 h-4" style={{ color: hit.swatch }} />
          </span>
        );
      case 'task':
        return <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />;
      case 'project':
        return <FolderKanban className="w-4 h-4 shrink-0" style={{ color: 'var(--status-orange)' }} />;
      case 'note':
        return <Lightbulb className="w-4 h-4 shrink-0" style={{ color: 'var(--status-sky)' }} />;
      case 'sticky':
        return <StickyNote className="w-4 h-4 shrink-0" style={{ color: 'var(--sticky-yellow-dot)' }} />;
      case 'doc':
        return <BookOpen className="w-4 h-4 shrink-0" style={{ color: 'var(--status-green)' }} />;
    }
  };

  const kindLabel = (hit: PaletteHit) => {
    switch (hit.kind) {
      case 'theme':
        return hit.isCurrent ? t.poeticSkinCurrentTag : t.poeticSkinBadge;
      case 'task':
        return t.navTasks;
      case 'project':
        return t.navProjects;
      case 'note':
        return t.navNotes;
      case 'sticky':
        return t.navStickies;
      case 'doc':
        return t.navKnowledge;
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4"
      style={{ background: 'var(--backdrop-mask)' }}
      onClick={() => setCommandPaletteOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-[620px] rounded-[20px] overflow-hidden ap-lg ap-lg-thick ap-palette-enter"
        style={{ boxShadow: 'var(--shadow-modal)' }}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (composingRef.current || isImeComposing(e)) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            setCommandPaletteOpen(false);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            navModeRef.current = 'keyboard';
            setCursor((c) => (hits.length ? (c + 1) % hits.length : 0));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            navModeRef.current = 'keyboard';
            setCursor((c) => (hits.length ? (c - 1 + hits.length) % hits.length : 0));
          } else if (e.key === 'Enter' && hits[safeCursor]) {
            e.preventDefault();
            activate(hits[safeCursor]);
          }
        }}
      >
        {/* Spotlight Input（60px 高输入框，19px 字号，DIN 键帽） */}
        <div
          className="h-[60px] flex items-center gap-3 px-5"
          style={{ borderBottom: '0.5px solid var(--hairline)' }}
        >
          <Search className="w-[18px] h-[18px] shrink-0" style={{ color: 'var(--text-3)' }} />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            placeholder={t.searchPlaceholder}
            className="flex-1 bg-transparent border-0 outline-none text-[19px]"
            style={{ color: 'var(--text-1)' }}
          />
          <kbd className="ap-kbd ap-din text-[11px] px-1.5 py-0.5 font-medium">
            ESC
          </kbd>
        </div>

        {/* Results */}
        <div className="max-h-[420px] overflow-y-auto p-2.5">
          {!query.trim() ? (
            <div className="py-10 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
              {t.searchHint}
            </div>
          ) : hits.length === 0 ? (
            <div className="py-10 text-center text-[13px]" style={{ color: 'var(--text-3)' }}>
              {t.searchEmpty}
            </div>
          ) : (
            <div className="space-y-0.5">
              {hits.map((hit, idx) => {
                const active = idx === safeCursor;
                const isActiveTheme = hit.kind === 'theme' && hit.isCurrent;
                let badgeBg = 'var(--bg-subtle)';
                if (isActiveTheme) {
                  badgeBg = 'var(--accent-soft)';
                } else if (active) {
                  badgeBg = 'var(--bg-card)';
                }
                const badgeColor = isActiveTheme ? 'var(--accent)' : 'var(--text-3)';
                const badgeLabel =
                  hit.kind === 'doc' && hit.rootBadge ? hit.rootBadge : kindLabel(hit);
                return (
                  <button
                    key={hit.id}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    onMouseMove={() => {
                      navModeRef.current = 'pointer';
                      if (cursor !== idx) setCursor(idx);
                    }}
                    onClick={() => activate(hit)}
                    className="w-full px-3 py-2.5 rounded-[12px] flex items-center gap-3 text-left ap-ease"
                    style={{
                      background: active ? 'var(--sel)' : 'transparent',
                    }}
                  >
                    {kindIcon(hit)}
                    <div className="flex-1 min-w-0">
                      <div
                        className="text-[13.5px] font-medium truncate"
                        style={{ color: active ? 'var(--accent)' : 'var(--text-1)' }}
                      >
                        {hit.title}
                      </div>
                      {(hit.subtitle || hit.matchedAttachment) && (
                        <div
                          className="text-[11.5px] mt-0.5 flex items-center gap-1.5 truncate"
                          style={{ color: 'var(--text-3)' }}
                        >
                          {hit.matchedAttachment && (
                            <span
                              className="inline-flex items-center gap-1 px-1.5 py-0 rounded-full text-[11px]"
                              style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
                            >
                              <Paperclip className="w-2.5 h-2.5" />
                              {hit.matchedAttachment}
                            </span>
                          )}
                          <span className="truncate">{hit.subtitle}</span>
                        </div>
                      )}
                    </div>
                    <span
                      className="text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0 max-w-[140px] truncate ap-din"
                      style={{
                        background: badgeBg,
                        color: badgeColor,
                      }}
                      title={badgeLabel}
                    >
                      {badgeLabel}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
