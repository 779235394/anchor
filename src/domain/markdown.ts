export interface RichTextNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  content?: RichTextNode[];
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeHref(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') {
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function sanitizeImageSrc(raw: string): string | null {
  const s = (raw || '').trim();
  if (!s) return null;
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml|bmp);base64,/i.test(s)) {
    return s;
  }
  if (/^https?:\/\//i.test(s)) {
    try {
      return new URL(s).toString();
    } catch {
      return null;
    }
  }
  // Safe relative workspace image path (e.g. ../attachments/img.png or ./pic.png)
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s) && !s.startsWith('//')) {
    return s;
  }
  return null;
}

export interface MarkdownRenderOptions {
  resolveImageSrc?: (src: string) => string;
  addHeadingIds?: boolean;
}

export interface CodeFenceState {
  char: '`' | '~';
  length: number;
  lang: string;
}

/** 解析 CommonMark 围栏代码块起始行（支持 3 个及以上反引号或波浪线，允许最多 3 空格缩进） */
export function matchCodeFenceStart(line: string): CodeFenceState | null {
  const m = line.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const marker = m[1];
  const char = marker[0] as '`' | '~';
  const info = m[2] ?? '';
  // CommonMark 规范：反引号围栏的 info 字符串中不能再出现反引号
  if (char === '`' && info.includes('`')) return null;
  const lang = info.trim().split(/\s+/)[0]?.replace(/[^a-zA-Z0-9_+#.-]/g, '') ?? '';
  return { char, length: marker.length, lang };
}

/** 判断指定行是否为当前围栏代码块的合法关闭行（同类字符且长度不小于开围栏） */
export function isCodeFenceClose(line: string, fence: CodeFenceState): boolean {
  const trimmed = line.match(/^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/);
  if (!trimmed) return false;
  const marker = trimmed[1];
  return marker[0] === fence.char && marker.length >= fence.length;
}

/** 解析 Markdown 图片或链接括号内的目标路径：支持 `<含空格路径>` 以及尾部可选 `"标题"` */
export function parseMarkdownImageTarget(rawTarget: string): string {
  let cleaned = (rawTarget || '').trim();
  if (!cleaned) return '';
  if (cleaned.startsWith('<')) {
    const closeIdx = cleaned.indexOf('>');
    if (closeIdx > 0) {
      return cleaned.slice(1, closeIdx).trim();
    }
  }
  const titleIdx = cleaned.search(/\s+["']/);
  if (titleIdx > 0) {
    cleaned = cleaned.slice(0, titleIdx).trim();
  }
  return cleaned;
}

/** 解析 CommonMark 行内代码片段（支持多反引号定界与首尾对称单空格剥离），返回占位替换后的字符串 */
function extractInlineCodeSpans(
  raw: string,
  onCode: (code: string) => string,
): string {
  let out = '';
  let i = 0;
  const len = raw.length;
  while (i < len) {
    if (raw[i] !== '`') {
      out += raw[i];
      i += 1;
      continue;
    }
    let ticks = 0;
    while (i + ticks < len && raw[i + ticks] === '`') {
      ticks += 1;
    }
    const contentStart = i + ticks;
    let search = contentStart;
    let closeStart = -1;
    while (search < len) {
      if (raw[search] === '\n') break;
      if (raw[search] === '`') {
        let closeTicks = 0;
        while (search + closeTicks < len && raw[search + closeTicks] === '`') {
          closeTicks += 1;
        }
        if (closeTicks === ticks) {
          closeStart = search;
          break;
        }
        search += closeTicks;
        continue;
      }
      search += 1;
    }
    if (closeStart < 0) {
      out += raw.slice(i, contentStart);
      i = contentStart;
      continue;
    }
    let code = raw.slice(contentStart, closeStart);
    if (
      code.length >= 2 &&
      code.startsWith(' ') &&
      code.endsWith(' ') &&
      /[^ ]/.test(code)
    ) {
      code = code.slice(1, -1);
    }
    out += onCode(code);
    i = closeStart + ticks;
  }
  return out;
}

/** 计算字符串中某字符的最长连续出现长度 */
function maxConsecutiveCharRun(text: string, ch: string): number {
  let maxRun = 0;
  let cur = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ch) {
      cur += 1;
      if (cur > maxRun) maxRun = cur;
    } else {
      cur = 0;
    }
  }
  return maxRun;
}

/** 按 CommonMark 规范无损序列化行内代码（自动提升反引号数量并在边界填充单空格） */
function serializeInlineCode(code: string): string {
  const maxRun = maxConsecutiveCharRun(code, '`');
  const delim = '`'.repeat(maxRun + 1);
  const needsPad =
    code.startsWith('`') ||
    code.endsWith('`') ||
    (code.length > 0 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code));
  if (needsPad) {
    return `${delim} ${code} ${delim}`;
  }
  return `${delim}${code}${delim}`;
}

function renderInlineMarkdown(raw: string, opts?: MarkdownRenderOptions): string {
  // 1. Extract inline code spans first (CommonMark multi-backtick compliant)
  const codePlaceholders: string[] = [];
  let work = extractInlineCodeSpans(raw, (code) => {
    const idx = codePlaceholders.length;
    codePlaceholders.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // 1.5 Extract Markdown images ![alt](src) before links (supports <...> and spaces in path)
  const imgPlaceholders: string[] = [];
  work = work.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (_m, alt: string, rawTarget: string) => {
    const parsedTarget = parseMarkdownImageTarget(rawTarget);
    const safe = sanitizeImageSrc(parsedTarget);
    if (!safe) return escapeHtml(alt || parsedTarget);
    const resolved = opts?.resolveImageSrc ? opts.resolveImageSrc(safe) : safe;
    const idx = imgPlaceholders.length;
    imgPlaceholders.push(
      `<img src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}" data-md-src="${escapeHtml(safe)}" loading="lazy" decoding="async">`,
    );
    return `\u0000IMG${idx}\u0000`;
  });

  // 2. Extract Markdown links [label](url)
  const linkPlaceholders: string[] = [];
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    const safe = sanitizeHref(url);
    if (!safe) return escapeHtml(`${label} (${url})`);
    const idx = linkPlaceholders.length;
    const inner = renderTextEmphasis(escapeHtml(label));
    linkPlaceholders.push(
      `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${inner}</a>`,
    );
    return `\u0000LINK${idx}\u0000`;
  });

  // 3. Escape remaining HTML
  work = escapeHtml(work);

  // 4. Autolink bare http(s) URLs (trimming trailing punctuation cleanly)
  work = work.replace(/(https?:\/\/[^\s<>"'\u0000]+)/g, (match) => {
    let url = match;
    let suffix = '';
    while (/[.,;:!?)]$/.test(url)) {
      suffix = url.slice(-1) + suffix;
      url = url.slice(0, -1);
    }
    const safe = sanitizeHref(url.replace(/&amp;/g, '&'));
    if (!safe) return match;
    const idx = linkPlaceholders.length;
    linkPlaceholders.push(
      `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(safe)}</a>`,
    );
    return `\u0000LINK${idx}\u0000${suffix}`;
  });

  // 5. Inline emphasis marks
  work = renderTextEmphasis(work);

  // 6. Restore links, images & inline code
  work = work.replace(/\u0000LINK(\d+)\u0000/g, (_m, idx) => linkPlaceholders[Number(idx)] ?? '');
  work = work.replace(/\u0000IMG(\d+)\u0000/g, (_m, idx) => imgPlaceholders[Number(idx)] ?? '');
  work = work.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codePlaceholders[Number(idx)] ?? '');

  return work;
}

function renderTextEmphasis(escaped: string): string {
  let s = escaped;
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/==([^=\n]+?)==/g, '<mark>$1</mark>');
  s = s.replace(/~~([^~\n]+?)~~/g, '<s>$1</s>');
  s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  return s;
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  const cells: string[] = [];
  let cur = '';
  for (let idx = 0; idx < trimmed.length; idx += 1) {
    if (trimmed[idx] === '\\' && trimmed[idx + 1] === '|') {
      cur += '|';
      idx += 1;
    } else if (trimmed[idx] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[idx];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = parseTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?\s*-+\s*:?$/.test(c));
}

function isHorizontalRuleLine(line: string): boolean {
  return /^\s*(?:---|___|\*\*\*)\s*$/.test(line);
}

interface ParsedListLine {
  kind: 'task' | 'bullet' | 'ordered';
  indent: number;
  body: string;
  checked?: boolean;
  start?: number;
}

function measureIndent(ws: string): number {
  let cols = 0;
  for (let idx = 0; idx < ws.length; idx += 1) {
    cols += ws[idx] === '\t' ? 2 : 1;
  }
  return cols;
}

function matchListLine(line: string): ParsedListLine | null {
  if (isHorizontalRuleLine(line)) return null;

  const taskMatch = line.match(/^(\s*)[-*]\s+\[([ xX])\](?:\s+(.*)|\s*)$/);
  if (taskMatch) {
    return {
      kind: 'task',
      indent: measureIndent(taskMatch[1]),
      checked: taskMatch[2].toLowerCase() === 'x',
      body: taskMatch[3] ?? '',
    };
  }

  const bulletMatch = line.match(/^(\s*)[-*](?:\s+(.*)|\s*)$/);
  if (bulletMatch) {
    return {
      kind: 'bullet',
      indent: measureIndent(bulletMatch[1]),
      body: bulletMatch[2] ?? '',
    };
  }

  const orderedMatch = line.match(/^(\s*)(\d+)\.(?:\s+(.*)|\s*)$/);
  if (orderedMatch) {
    return {
      kind: 'ordered',
      indent: measureIndent(orderedMatch[1]),
      start: Number(orderedMatch[2]) || 1,
      body: orderedMatch[3] ?? '',
    };
  }

  return null;
}

function parseListBlock(
  lines: string[],
  startIdx: number,
  opts?: MarkdownRenderOptions,
): { html: string; nextIdx: number } {
  const first = matchListLine(lines[startIdx])!;
  const baseIndent = first.indent;
  const listKind = first.kind;
  const items: string[] = [];
  let i = startIdx;

  while (i < lines.length) {
    const parsed = matchListLine(lines[i]);
    if (!parsed || parsed.indent !== baseIndent || parsed.kind !== listKind) {
      break;
    }
    i += 1;

    // Recursively collect any indented nested sublists belonging to this item
    const nestedParts: string[] = [];
    while (i < lines.length) {
      const nextParsed = matchListLine(lines[i]);
      if (!nextParsed || nextParsed.indent <= baseIndent) break;
      const nested = parseListBlock(lines, i, opts);
      nestedParts.push(nested.html);
      i = nested.nextIdx;
    }

    const nestedHtml = nestedParts.join('');
    const pHtml = `<p>${renderInlineMarkdown(parsed.body, opts)}</p>`;
    if (listKind === 'task') {
      const checked = !!parsed.checked;
      items.push(
        `<li data-type="taskItem" data-checked="${checked ? 'true' : 'false'}"><label><input type="checkbox"${checked ? ' checked="checked"' : ''}><span></span></label><div>${pHtml}${nestedHtml}</div></li>`,
      );
    } else {
      items.push(`<li>${pHtml}${nestedHtml}</li>`);
    }
  }

  if (listKind === 'task') {
    return { html: `<ul data-type="taskList">${items.join('')}</ul>`, nextIdx: i };
  }
  if (listKind === 'bullet') {
    return { html: `<ul>${items.join('')}</ul>`, nextIdx: i };
  }
  const startAttr = first.start && first.start !== 1 ? ` start="${first.start}"` : '';
  return { html: `<ol${startAttr}>${items.join('')}</ol>`, nextIdx: i };
}

/**
 * Heuristic to detect whether pasted plain text contains Markdown block/table/inline
 * structure worth converting into rich TipTap nodes on WYSIWYG paste.
 */
export function looksLikeMarkdown(raw: string): boolean {
  const s = (raw || '').replace(/\r\n?/g, '\n');
  if (!s.trim()) return false;
  const lines = s.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^#{1,6}\s+\S/.test(line)) return true;
    if (matchCodeFenceStart(line)) return true;
    if (/^\s*[-*]\s+\[[ xX]\]\s+/.test(line)) return true;
    if (/^\s*[-*]\s+\S/.test(line) && lines.length > 1) return true;
    if (/^\s*\d+\.\s+\S/.test(line) && lines.length > 1) return true;
    if (/^>\s+\S/.test(line)) return true;
    if (/^\s*(?:---|___|\*\*\*)\s*$/.test(line)) return true;
    if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      return true;
    }
  }
  if (/!\[[^\]]*\]\([^)\n]+\)/.test(s)) return true;
  if (/\[[^\]]+\]\(https?:\/\/[^)\s]+\)/.test(s)) return true;
  if (/\*\*[^*\n]+?\*\*/.test(s)) return true;
  return false;
}

/**
 * Converts a plain-text or Markdown string into TipTap-compatible, XSS-safe HTML.
 */
export function markdownToHtml(md: string, opts?: MarkdownRenderOptions): string {
  const normalized = (md || '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';

  const lines = normalized.split('\n');
  const out: string[] = [];
  let i = 0;
  let headingIdx = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line separator
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Fenced code block (``` or ~~~ per CommonMark)
    const fenceStart = matchCodeFenceStart(line);
    if (fenceStart) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !isCodeFenceClose(lines[i], fenceStart)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // skip closing fence
      const cls = fenceStart.lang ? ` class="language-${escapeHtml(fenceStart.lang)}"` : '';
      out.push(`<pre><code${cls}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (isHorizontalRuleLine(line)) {
      out.push('<hr>');
      i += 1;
      continue;
    }

    // GFM Table (header row + separator row)
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparatorLine(lines[i + 1])
    ) {
      const headers = parseTableRow(line);
      i += 2; // skip header + separator
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        bodyRows.push(parseTableRow(lines[i]));
        i += 1;
      }
      const thHtml = headers
        .map((cell) => `<th><p>${renderInlineMarkdown(cell, opts)}</p></th>`)
        .join('');
      const trsHtml = bodyRows
        .map((row) => {
          const cells = headers.map((_, colIdx) => {
            const val = row[colIdx] ?? '';
            return `<td><p>${renderInlineMarkdown(val, opts)}</p></td>`;
          });
          return `<tr>${cells.join('')}</tr>`;
        })
        .join('');
      out.push(
        `<div class="tableWrapper"><table><thead><tr>${thHtml}</tr></thead><tbody>${trsHtml}</tbody></table></div>`,
      );
      continue;
    }

    // Standalone image line ![alt](src) (supports <...> and spaces in path)
    const imgOnlyMatch = line.trim().match(/^!\[([^\]]*)\]\(([^)\n]+)\)$/);
    if (imgOnlyMatch) {
      const parsedTarget = parseMarkdownImageTarget(imgOnlyMatch[2]);
      const safe = sanitizeImageSrc(parsedTarget);
      if (safe) {
        const resolved = opts?.resolveImageSrc ? opts.resolveImageSrc(safe) : safe;
        out.push(
          `<img src="${escapeHtml(resolved)}" alt="${escapeHtml(imgOnlyMatch[1])}" data-md-src="${escapeHtml(safe)}" loading="lazy" decoding="async">`,
        );
        i += 1;
        continue;
      }
    }

    // Heading (# ~ ######；仅非空标题分配并递增 doc-heading-N，与 extractToc 严格 1:1 对齐)
    const headingMatch = line.match(/^(#{1,6})(?:\s+(.*))?$/);
    if (headingMatch && (headingMatch[2] !== undefined || line.trim() === headingMatch[1])) {
      const level = headingMatch[1].length;
      const headingRaw = (headingMatch[2] ?? '').replace(/\s+#+\s*$/, '').trim();
      const headingPlain = headingRaw
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .trim();
      let idAttr = '';
      if (opts?.addHeadingIds && headingPlain.length > 0) {
        idAttr = ` id="doc-heading-${headingIdx}"`;
        headingIdx += 1;
      }
      out.push(`<h${level}${idAttr}>${renderInlineMarkdown(headingRaw, opts)}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote (> ...)
    if (/^>\s?/.test(line)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      out.push(
        `<blockquote><p>${qLines.map((l) => renderInlineMarkdown(l, opts)).join('<br>')}</p></blockquote>`,
      );
      continue;
    }

    // Task / Bullet / Ordered lists (supports empty items, ordered start numbers, and nested sublists)
    if (matchListLine(line)) {
      const parsedList = parseListBlock(lines, i, opts);
      out.push(parsedList.html);
      i = parsedList.nextIdx;
      continue;
    }

    // Paragraph (group consecutive plain text lines until blank line or block syntax)
    const startIdx = i;
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !matchCodeFenceStart(lines[i]) &&
      !/^(#{1,6})(?:\s+|$)/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !matchListLine(lines[i]) &&
      !isHorizontalRuleLine(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1]))
    ) {
      paraLines.push(renderInlineMarkdown(lines[i], opts));
      i += 1;
    }
    // 严格进展守卫：若未匹配任何块级规则且段落未消费任何行，强制按普通文本消费当前行防止死循环
    if (i === startIdx) {
      paraLines.push(renderInlineMarkdown(lines[i], opts));
      i += 1;
    }
    out.push(`<p>${paraLines.join('<br>')}</p>`);
  }

  return out.join('');
}

function serializeImageNode(node: RichTextNode): string {
  const mdSrc = typeof node.attrs?.mdSrc === 'string' ? node.attrs.mdSrc.trim() : '';
  const src = mdSrc || (typeof node.attrs?.src === 'string' ? node.attrs.src.trim() : '');
  const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
  if (!src) return '';
  // 含空白字符的路径按 CommonMark 尖括号语法包裹，确保往返解析无损
  const formattedSrc = /\s/.test(src) ? `<${src}>` : src;
  return `![${alt}](${formattedSrc})`;
}

function serializeInlineNodes(nodes: RichTextNode[] | undefined): string {
  if (!nodes || nodes.length === 0) return '';
  return nodes
    .map((node) => {
      if (node.type === 'hardBreak') return '\n';
      if (node.type === 'image') return serializeImageNode(node);
      if (node.type !== 'text') return serializeInlineNodes(node.content);
      let text = node.text ?? '';
      const marks = node.marks ?? [];
      const hasCode = marks.some((m) => m.type === 'code');

      if (hasCode) {
        text = serializeInlineCode(text);
      } else {
        for (const m of marks) {
          if (m.type === 'bold') text = `**${text}**`;
          else if (m.type === 'italic') text = `*${text}*`;
          else if (m.type === 'strike') text = `~~${text}~~`;
          else if (m.type === 'highlight') text = `==${text}==`;
        }
      }

      const linkMark = marks.find((m) => m.type === 'link');
      const href = typeof linkMark?.attrs?.href === 'string' ? linkMark.attrs.href.trim() : '';
      if (href) {
        if (text === href) return href;
        return `[${text}](${href})`;
      }
      return text;
    })
    .join('');
}

function serializeBlocks(nodes: RichTextNode[] | undefined, indent = ''): string[] {
  if (!nodes || nodes.length === 0) return [];
  const blocks: string[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case 'paragraph': {
        const line = serializeInlineNodes(node.content);
        blocks.push(`${indent}${line}`);
        break;
      }
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2));
        const hashes = '#'.repeat(level);
        blocks.push(`${indent}${hashes} ${serializeInlineNodes(node.content)}`);
        break;
      }
      case 'blockquote': {
        const inner = serializeBlocks(node.content).join('\n');
        const quoted = inner
          .split('\n')
          .map((l) => `${indent}> ${l}`)
          .join('\n');
        blocks.push(quoted);
        break;
      }
      case 'codeBlock': {
        const lang =
          typeof node.attrs?.language === 'string' ? node.attrs.language.trim() : '';
        const code = (node.content ?? []).map((c) => c.text ?? '').join('');
        const fenceLen = Math.max(3, maxConsecutiveCharRun(code, '`') + 1);
        const fence = '`'.repeat(fenceLen);
        blocks.push(`${indent}${fence}${lang}\n${code}\n${indent}${fence}`);
        break;
      }
      case 'image': {
        const imgMd = serializeImageNode(node);
        if (imgMd) blocks.push(`${indent}${imgMd}`);
        break;
      }
      case 'table': {
        const rows = (node.content ?? []).filter((r) => r.type === 'tableRow');
        if (rows.length > 0) {
          const mdRows = rows.map((row) =>
            (row.content ?? []).map((cell) =>
              serializeBlocks(cell.content).join(' ').replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim(),
            ),
          );
          const colCount = Math.max(1, ...mdRows.map((r) => r.length));
          const pad = (r: string[]) =>
            Array.from({ length: colCount }, (_, idx) => r[idx] ?? '');
          const header = `| ${pad(mdRows[0]).join(' | ')} |`;
          const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
          const body = mdRows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`);
          blocks.push([header, sep, ...body].map((l) => `${indent}${l}`).join('\n'));
        }
        break;
      }
      case 'horizontalRule': {
        blocks.push(`${indent}---`);
        break;
      }
      case 'bulletList': {
        const lines: string[] = [];
        for (const item of node.content ?? []) {
          const parts = serializeListItem(item, '- ', indent);
          lines.push(...parts);
        }
        blocks.push(lines.join('\n'));
        break;
      }
      case 'orderedList': {
        const lines: string[] = [];
        const start = Number(node.attrs?.start) || 1;
        (node.content ?? []).forEach((item, idx) => {
          const parts = serializeListItem(item, `${start + idx}. `, indent);
          lines.push(...parts);
        });
        blocks.push(lines.join('\n'));
        break;
      }
      case 'taskList': {
        const lines: string[] = [];
        for (const item of node.content ?? []) {
          const checked = !!item.attrs?.checked;
          const prefix = checked ? '- [x] ' : '- [ ] ';
          const parts = serializeListItem(item, prefix, indent);
          lines.push(...parts);
        }
        blocks.push(lines.join('\n'));
        break;
      }
      default: {
        if (node.content) {
          blocks.push(...serializeBlocks(node.content, indent));
        }
      }
    }
  }

  return blocks;
}

function serializeListItem(item: RichTextNode, prefix: string, indent: string): string[] {
  const children = item.content ?? [];
  if (children.length === 0) return [`${indent}${prefix}`];

  const lines: string[] = [];
  children.forEach((child, idx) => {
    if (child.type === 'paragraph') {
      const text = serializeInlineNodes(child.content)
        .replace(/^\n+/, '')
        .replace(/\n+/g, ' ');
      if (idx === 0) {
        lines.push(`${indent}${prefix}${text}`);
      } else {
        lines.push(`${indent}  ${text}`);
      }
    } else if (
      child.type === 'bulletList' ||
      child.type === 'orderedList' ||
      child.type === 'taskList'
    ) {
      lines.push(...serializeBlocks([child], `${indent}  `));
    } else {
      const nested = serializeBlocks([child], idx === 0 ? '' : `${indent}  `);
      if (idx === 0 && nested.length > 0) {
        lines.push(`${indent}${prefix}${nested[0]}`);
        lines.push(...nested.slice(1));
      } else {
        lines.push(...nested);
      }
    }
  });
  return lines;
}

/**
 * Deterministic serializer from TipTap JSONContent AST to clean readable Markdown.
 */
export function tiptapJsonToMarkdown(doc: RichTextNode | null | undefined): string {
  if (!doc || !doc.content) return '';
  const blocks = serializeBlocks(doc.content);
  const joined = blocks.join('\n\n').replace(/\n{3,}/g, '\n\n');
  return joined.trim() ? joined.trimEnd() : '';
}

function normalizeCopiedWhitespace(text: string): string {
  // WebKit / ProseMirror frequently inserts U+00A0 (NBSP) during editing; normalize to plain ASCII space.
  return text.replace(/\u00a0/g, ' ');
}

function extractInlinePlainText(nodes: RichTextNode[] | undefined): string {
  if (!nodes || nodes.length === 0) return '';
  return nodes
    .map((node) => {
      if (node.type === 'hardBreak') return '\n';
      if (node.type === 'text') return normalizeCopiedWhitespace(node.text ?? '');
      if (node.content) return extractInlinePlainText(node.content);
      return '';
    })
    .join('');
}

function serializePlainListItem(item: RichTextNode, prefix: string, indent: string): string[] {
  const children = item.content ?? [];
  if (children.length === 0) return [`${indent}${prefix}`.trimEnd()];

  const lines: string[] = [];
  children.forEach((child, idx) => {
    if (child.type === 'paragraph') {
      const text = extractInlinePlainText(child.content);
      if (idx === 0) {
        lines.push(`${indent}${prefix}${text}`);
      } else {
        lines.push(`${indent}  ${text}`);
      }
    } else if (
      child.type === 'bulletList' ||
      child.type === 'orderedList' ||
      child.type === 'taskList'
    ) {
      lines.push(...serializePlainBlocks([child], `${indent}  `));
    } else {
      const nested = serializePlainBlocks([child], idx === 0 ? '' : `${indent}  `);
      if (idx === 0 && nested.length > 0) {
        lines.push(`${indent}${prefix}${nested[0]}`);
        lines.push(...nested.slice(1));
      } else {
        lines.push(...nested);
      }
    }
  });
  return lines;
}

function serializePlainBlocks(nodes: RichTextNode[] | undefined, indent = ''): string[] {
  if (!nodes || nodes.length === 0) return [];
  const lines: string[] = [];

  for (const node of nodes) {
    switch (node.type) {
      case 'paragraph':
      case 'heading': {
        lines.push(`${indent}${extractInlinePlainText(node.content)}`);
        break;
      }
      case 'codeBlock': {
        const code = normalizeCopiedWhitespace(
          (node.content ?? []).map((c) => c.text ?? '').join(''),
        );
        lines.push(
          code
            .split('\n')
            .map((l) => `${indent}${l}`)
            .join('\n'),
        );
        break;
      }
      case 'blockquote': {
        lines.push(...serializePlainBlocks(node.content, indent));
        break;
      }
      case 'bulletList': {
        for (const item of node.content ?? []) {
          lines.push(...serializePlainListItem(item, '- ', indent));
        }
        break;
      }
      case 'orderedList': {
        const start = Number(node.attrs?.start) || 1;
        (node.content ?? []).forEach((item, idx) => {
          lines.push(...serializePlainListItem(item, `${start + idx}. `, indent));
        });
        break;
      }
      case 'taskList': {
        for (const item of node.content ?? []) {
          const prefix = item.attrs?.checked ? '- [x] ' : '- [ ] ';
          lines.push(...serializePlainListItem(item, prefix, indent));
        }
        break;
      }
      case 'horizontalRule': {
        lines.push(`${indent}---`);
        break;
      }
      case 'text': {
        lines.push(normalizeCopiedWhitespace(node.text ?? ''));
        break;
      }
      default: {
        if (node.content) {
          lines.push(...serializePlainBlocks(node.content, indent));
        }
      }
    }
  }
  return lines;
}

const UNWRAPPABLE_SLICE_CONTAINERS = new Set([
  'bulletList',
  'orderedList',
  'taskList',
  'listItem',
  'taskItem',
  'blockquote',
]);

/**
 * Serializes a ProseMirror/TipTap selection slice into exact, verbatim single-newline plain text:
 * - Joins adjacent paragraphs/lines with a single `\n` (eliminating ProseMirror's default `\n\n` inflation);
 * - Preserves intentional blank lines (`<p></p>` -> empty line) and code indentation;
 * - Unwraps partial single-item list selections so copying a phrase inside a bullet never prepends `- `;
 * - Normalizes WebKit U+00A0 (NBSP) into standard ASCII spaces.
 */
export function tiptapSliceToPlainText(
  nodes: RichTextNode[] | null | undefined,
  openStart = 0,
): string {
  if (!nodes || nodes.length === 0) return '';

  let current = nodes;
  let remainingOpen = Math.max(0, openStart);
  while (
    remainingOpen > 0 &&
    current.length === 1 &&
    current[0].type &&
    UNWRAPPABLE_SLICE_CONTAINERS.has(current[0].type) &&
    current[0].content &&
    current[0].content.length === 1
  ) {
    current = current[0].content;
    remainingOpen -= 1;
  }

  return serializePlainBlocks(current).join('\n');
}

/**
 * Strips Markdown formatting to produce clean plain text for search summaries & task titles.
 */
export function markdownToPlainText(md: string): string {
  if (!md) return '';
  const stripped = extractInlineCodeSpans(
    md
      .replace(/\r\n?/g, '\n')
      .replace(/```[^\n]*\n?([\s\S]*?)```/g, (_m, inner: string) => inner.trim())
      .replace(/~~~[^\n]*\n?([\s\S]*?)~~~/g, (_m, inner: string) => inner.trim()),
    (code) => code,
  );
  return stripped
    // 先剥离图片语法再剥离链接，避免残留孤立叹号 `!`
    .replace(/!\[([^\]]*)\]\([^)\n]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/==([^=\n]+?)==/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, '$1$2')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*]\s+\[[ xX]\]\s*/gm, '')
    .replace(/^\s*[-*]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 统计 Markdown 正文中的复选框总数与已完成数（严格跳过围栏代码块，供看板卡片与桌面便签复用）
 */
export function countMarkdownChecklist(md: string): { done: number; total: number } {
  if (!md) return { done: 0, total: 0 };
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  let fence: CodeFenceState | null = null;
  let total = 0;
  let done = 0;
  for (const line of lines) {
    if (fence) {
      if (isCodeFenceClose(line, fence)) fence = null;
      continue;
    }
    const start = matchCodeFenceStart(line);
    if (start) {
      fence = start;
      continue;
    }
    const m = line.match(/^\s*[-*]\s+\[([ xX])\](?:\s+.*|\s*)$/);
    if (m) {
      total += 1;
      if (m[1].toLowerCase() === 'x') done += 1;
    }
  }
  return { done, total };
}

/**
 * Toggles the N-th (0-based) Markdown task list checkbox (`- [ ]` <-> `- [x]`) in place,
 * skipping lines inside fenced code blocks to stay aligned with `markdownToHtml`.
 */
export function toggleMarkdownTaskItem(md: string, targetIndex: number): string {
  if (targetIndex < 0 || !md) return md;
  let seen = 0;
  let fence: CodeFenceState | null = null;
  return md
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      if (fence) {
        if (isCodeFenceClose(line, fence)) fence = null;
        return line;
      }
      const start = matchCodeFenceStart(line);
      if (start) {
        fence = start;
        return line;
      }
      const m = line.match(/^(\s*[-*]\s+\[)([ xX])(\](?:\s+.*|\s*))$/);
      if (!m) return line;
      if (seen === targetIndex) {
        seen += 1;
        const nextMark = m[2].toLowerCase() === 'x' ? ' ' : 'x';
        return `${m[1]}${nextMark}${m[3]}`;
      }
      seen += 1;
      return line;
    })
    .join('\n');
}

function stripWrappingQuotes(s: string): string {
  const t = s.trim();
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
  ) {
    return t.slice(1, -1).trim();
  }
  return t;
}

function looksLikeSingleLocalPath(line: string): boolean {
  const s = stripWrappingQuotes(line);
  if (!s || /^https?:\/\//i.test(s)) return false;
  if (/^file:\/\//i.test(s)) return true;
  if (/^~\/.+/.test(s)) return true;
  // Windows absolute path: C:\... or D:/...
  if (/^[a-zA-Z]:[\\/].+/.test(s)) return true;
  // macOS / Linux common absolute roots (avoid false positives on `/foo` slash commands)
  if (
    /^\/(Users|Volumes|Library|Applications|System|private|var|tmp|home|mnt|opt|srv|data|root)\/.+/.test(
      s,
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Detects whether pasted plain text consists entirely of one or more local file paths
 * (such as macOS Finder / Paste.app / WeChat file copies or file:// URIs).
 */
export function extractLocalFilePaths(raw: string): string[] {
  const lines = (raw || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0 || lines.length > 20) return [];
  if (lines.every(looksLikeSingleLocalPath)) {
    return lines;
  }
  return [];
}
