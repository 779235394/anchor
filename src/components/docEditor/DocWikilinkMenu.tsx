import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Hash } from 'lucide-react';
import {
  buildDocMarkdownLink,
  buildHeadingAnchorLink,
  computeRelativeDocPath,
  extractToc,
  getParentRelPath,
  isPdfDocPath,
  stripDocExtension,
  type DocEntry,
} from '@/domain/docs';
import { isSameDocRoot, parseVirtualDocPath } from '@/domain/docRoots';
import { storageApi } from '@/services/storage';

export interface DocWikilinkCandidate {
  id: string;
  kind: 'doc' | 'heading';
  title: string;
  subtitle: string;
  /** 插入至所见即所得的链接显示文字 */
  label: string;
  /** 插入至所见即所得的安全相对链接地址或页内锚点 */
  href: string;
  /** 插入至源码态的标准通用 Markdown 链接 */
  markdown: string;
}

/** 简单内存缓存已读取的目标文档章节列表，避免键入 `[[文档#` 期间重复读盘 */
const wikilinkTocCache = new Map<string, Array<{ level: number; text: string }>>();

/** 判断输入是否为外部协议或协议相对地址（此类地址不触发站内文档模糊检索） */
export function isExternalHrefQuery(raw: string): boolean {
  const trimmed = raw.trim();
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//');
}

/** 规范化文档检索词：剥离相对路径前缀（`./`、`../`）并解码空格，兼容直接手打相对路径检索 */
function normalizeDocLookupToken(raw: string): string {
  const stripped = raw
    .trim()
    .replace(/^(?:\.\.?\/)+/, '')
    .replace(/%20/gi, ' ');
  return stripped.toLowerCase();
}

/** 按字符顺序执行轻量模糊子序列匹配（如 `jgsj` 或跳字关键词匹配文件名） */
function isFuzzySubsequence(haystack: string, needle: string): boolean {
  if (!needle) return true;
  if (needle.length > haystack.length) return false;
  let pos = 0;
  for (let i = 0; i < haystack.length && pos < needle.length; i += 1) {
    if (haystack[i] === needle[pos]) {
      pos += 1;
    }
  }
  return pos === needle.length;
}

/** 根据 `[[query` 或内联链接地址构造文档与章节候选列表（支持模糊文件名、`./文档#章节`、`#本篇章节`，并优先置顶最近打开与同目录文档） */
export function buildWikilinkDocCandidates(
  query: string,
  currentDocRelPath: string,
  docEntries: DocEntry[],
  currentDocMarkdown: string,
  remoteHeadings?: { doc: DocEntry; headings: Array<{ level: number; text: string }> } | null,
  recentDocPaths?: string[],
): DocWikilinkCandidate[] {
  if (isExternalHrefQuery(query)) {
    return [];
  }
  const hashIdx = query.indexOf('#');
  const currentDir = getParentRelPath(currentDocRelPath);

  if (hashIdx >= 0) {
    const docPart = normalizeDocLookupToken(query.slice(0, hashIdx)).replace(
      /\.(?:md|markdown)$/i,
      '',
    );
    const headingPart = query.slice(hashIdx + 1).trim().toLowerCase();

    if (!docPart) {
      const toc = extractToc(currentDocMarkdown);
      return toc
        .filter(
          (item) =>
            !headingPart ||
            item.text.toLowerCase().includes(headingPart) ||
            isFuzzySubsequence(item.text.toLowerCase(), headingPart),
        )
        .slice(0, 10)
        .map((item, idx) => ({
          id: `self-h-${idx}-${item.id}`,
          kind: 'heading',
          title: item.text,
          subtitle: `H${item.level}`,
          label: item.text,
          href: `#${item.text}`,
          markdown: buildHeadingAnchorLink(item.text),
        }));
    }

    if (remoteHeadings) {
      const targetDoc = remoteHeadings.doc;
      const docTitle = stripDocExtension(targetDoc.name);
      const relPath = computeRelativeDocPath(currentDocRelPath, targetDoc.relPath);
      return remoteHeadings.headings
        .filter(
          (h) =>
            !headingPart ||
            h.text.toLowerCase().includes(headingPart) ||
            isFuzzySubsequence(h.text.toLowerCase(), headingPart),
        )
        .slice(0, 10)
        .map((h, idx) => {
          const encodedHref = `${relPath.replace(/ /g, '%20')}#${encodeURIComponent(h.text)}`;
          return {
            id: `doc-h-${idx}-${targetDoc.relPath}-${h.text}`,
            kind: 'heading',
            title: h.text,
            subtitle: `${docTitle} · H${h.level}`,
            label: `${docTitle} § ${h.text}`,
            href: encodedHref,
            markdown: `[${docTitle} § ${h.text}](${encodedHref})`,
          };
        });
    }
    return [];
  }

  const q = normalizeDocLookupToken(query);
  const qNoExt = q.replace(/\.(?:md|markdown|pdf)$/i, '');
  const qTokens = qNoExt.split(/\s+/).filter(Boolean);
  // 双链补全严格限定在同一知识库根内，防止生成跨根失效相对链接
  const docs = docEntries.filter(
    (e) =>
      !e.isDir &&
      e.relPath !== currentDocRelPath &&
      isSameDocRoot(e.relPath, currentDocRelPath),
  );
  const recentRankMap = new Map<string, number>();
  if (recentDocPaths && recentDocPaths.length > 0) {
    recentDocPaths.forEach((p, idx) => {
      recentRankMap.set(p, recentDocPaths.length - idx);
    });
  }
  const scored: Array<{ entry: DocEntry; score: number }> = [];

  for (const entry of docs) {
    const base = stripDocExtension(entry.name);
    const lowerBase = base.toLowerCase();
    const lowerRel = parseVirtualDocPath(entry.relPath).relPath.toLowerCase();
    let score = 0;
    if (!q) {
      score = getParentRelPath(entry.relPath) === currentDir ? 30 : 10;
    } else if (lowerBase === qNoExt) {
      score = 100;
    } else if (lowerBase.startsWith(qNoExt)) {
      score = 80;
    } else if (lowerBase.includes(qNoExt)) {
      score = 60;
    } else if (lowerRel.includes(q)) {
      score = 45;
    } else if (
      qTokens.length > 1 &&
      qTokens.every((tok) => lowerBase.includes(tok) || lowerRel.includes(tok))
    ) {
      score = 40;
    } else if (isFuzzySubsequence(lowerBase, qNoExt)) {
      score = 32;
    } else if (isFuzzySubsequence(lowerRel, q)) {
      score = 20;
    } else {
      continue;
    }
    if (getParentRelPath(entry.relPath) === currentDir) {
      score += 5;
    }
    const recentRank = recentRankMap.get(entry.relPath);
    if (recentRank !== undefined) {
      score += 20 + Math.min(10, recentRank);
    }
    scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score || b.entry.updatedAt - a.entry.updatedAt);

  return scored.slice(0, 10).map(({ entry }) => {
    const isPdf = isPdfDocPath(entry.relPath);
    const title = stripDocExtension(entry.name);
    const relPath = computeRelativeDocPath(currentDocRelPath, entry.relPath);
    const innerRel = parseVirtualDocPath(entry.relPath).relPath;
    const parent = getParentRelPath(innerRel);
    const subtitle = isPdf ? `PDF · ${parent || '/'}` : parent || '/';
    return {
      id: `doc-${entry.relPath}`,
      kind: 'doc',
      title,
      subtitle,
      label: title,
      href: relPath,
      markdown: buildDocMarkdownLink(currentDocRelPath, entry.relPath),
    };
  });
}

/** 异步按需拉取 `[[文档#` 目标文档的章节目录列表 */
export function useWikilinkRemoteHeadings(
  query: string | null,
  currentDocRelPath: string,
  docEntries: DocEntry[],
): { doc: DocEntry; headings: Array<{ level: number; text: string }> } | null {
  const [resolved, setResolved] = useState<{
    doc: DocEntry;
    headings: Array<{ level: number; text: string }>;
  } | null>(null);

  useEffect(() => {
    if (!query || !query.includes('#') || isExternalHrefQuery(query)) {
      setResolved(null);
      return;
    }
    const docPart = normalizeDocLookupToken(query.slice(0, query.indexOf('#'))).replace(
      /\.(?:md|markdown)$/i,
      '',
    );
    if (!docPart) {
      setResolved(null);
      return;
    }
    const matched = docEntries.find(
      (e) =>
        !e.isDir &&
        !isPdfDocPath(e.relPath) &&
        e.relPath !== currentDocRelPath &&
        isSameDocRoot(e.relPath, currentDocRelPath) &&
        (stripDocExtension(e.name).toLowerCase() === docPart ||
          stripDocExtension(e.name).toLowerCase().includes(docPart) ||
          parseVirtualDocPath(e.relPath).relPath.toLowerCase().includes(docPart)),
    );
    if (!matched) {
      setResolved(null);
      return;
    }
    const cacheKey = `${matched.relPath}:${matched.updatedAt}`;
    const cached = wikilinkTocCache.get(cacheKey);
    if (cached) {
      setResolved({ doc: matched, headings: cached });
      return;
    }
    let cancelled = false;
    void storageApi
      .readDocFile(matched.relPath)
      .then((file) => {
        if (cancelled) return;
        const toc = extractToc(file.content).map((it) => ({ level: it.level, text: it.text }));
        if (wikilinkTocCache.size > 40) {
          wikilinkTocCache.clear();
        }
        wikilinkTocCache.set(cacheKey, toc);
        setResolved({ doc: matched, headings: toc });
      })
      .catch(() => {
        if (!cancelled) setResolved(null);
      });
    return () => {
      cancelled = true;
    };
  }, [currentDocRelPath, docEntries, query]);

  return resolved;
}

interface DocWikilinkMenuProps {
  pos: { top: number; left: number };
  items: DocWikilinkCandidate[];
  selectedIndex: number;
  keyboardNavLocked: boolean;
  lang: 'zh' | 'en';
  triggerBadge?: string;
  onSelect: (item: DocWikilinkCandidate) => void;
  onHoverIndex: (idx: number) => void;
  onUnlockKeyboardNav: () => void;
}

/** 双态 `[[` 与内联链接 `](` 共用的站内文档与 `#章节` 模糊联想浮层（输出 100% 标准明文相对路径链接） */
export function DocWikilinkMenu({
  pos,
  items,
  selectedIndex,
  keyboardNavLocked,
  lang,
  triggerBadge = '[[',
  onSelect,
  onHoverIndex,
  onUnlockKeyboardNav,
}: DocWikilinkMenuProps) {
  const zh = lang !== 'en';
  const menuRef = useRef<HTMLDivElement | null>(null);
  const pointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: pos.top + 6,
    left: pos.left,
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    const menuW = el?.offsetWidth || 292;
    const menuH = el?.offsetHeight || 240;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 10;

    let left = pos.left;
    if (left + menuW > vw - margin) {
      left = Math.max(margin, vw - menuW - margin);
    }
    let top = pos.top + 6;
    if (top + menuH > vh - margin) {
      const flipped = pos.top - menuH - 22;
      top = flipped >= margin ? flipped : Math.max(margin, vh - menuH - margin);
    }
    setCoords({ top, left });
  }, [pos.left, pos.top, items.length]);

  return createPortal(
    <div
      ref={menuRef}
      style={{
        position: 'fixed',
        top: coords.top,
        left: coords.left,
        zIndex: 46,
      }}
      onMouseDown={(e) => e.preventDefault()}
      onPointerMove={(e) => {
        if (!keyboardNavLocked) return;
        const prev = pointerPosRef.current;
        if (!prev) {
          pointerPosRef.current = { x: e.clientX, y: e.clientY };
          return;
        }
        if (Math.hypot(e.clientX - prev.x, e.clientY - prev.y) >= 4) {
          pointerPosRef.current = null;
          onUnlockKeyboardNav();
        }
      }}
      className="w-[292px] rounded-[11px] p-1.5 ap-glass-float select-none"
    >
      <div
        className="px-2 py-1 text-[10.5px] font-medium flex items-center justify-between"
        style={{ color: 'var(--text-4)' }}
      >
        <span>{zh ? '插入站内文档 / #章节引用' : 'Link workspace doc / #heading'}</span>
        <span className="font-mono text-[10px]">{triggerBadge}</span>
      </div>
      {items.length === 0 ? (
        <div className="px-2.5 py-3 text-[12px] text-center" style={{ color: 'var(--text-4)' }}>
          {zh ? '未找到匹配文档或章节' : 'No matching documents or headings'}
        </div>
      ) : (
        <div className="max-h-[228px] overflow-y-auto space-y-0.5">
          {items.map((item, idx) => {
            const active = idx === selectedIndex;
            return (
              <button
                key={item.id}
                type="button"
                onMouseEnter={() => {
                  if (!keyboardNavLocked) onHoverIndex(idx);
                }}
                onClick={() => onSelect(item)}
                className="w-full px-2 py-1.5 rounded-[7px] text-left flex items-center gap-2 ap-ease"
                style={{
                  background: active ? 'var(--accent-soft)' : 'transparent',
                  color: active ? 'var(--accent)' : 'var(--text-1)',
                }}
              >
                {item.kind === 'heading' ? (
                  <Hash className="w-3.5 h-3.5 shrink-0 opacity-70" />
                ) : (
                  <FileText className="w-3.5 h-3.5 shrink-0 opacity-70" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-[12px] font-medium truncate">{item.title}</div>
                  <div className="text-[10.5px] truncate opacity-65">{item.subtitle}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>,
    document.body,
  );
}
