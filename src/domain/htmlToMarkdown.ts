import {
  formatAlignedMarkdownTable,
  sanitizeImageSrc,
  sanitizeMarkdownHref,
  type TableColumnAlign,
} from './markdown';

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'META',
  'LINK',
  'TITLE',
  'HEAD',
  'IFRAME',
  'SVG',
  'TEMPLATE',
]);

/** 判断单行纯文本是否为合法公开 http(s) 网址（用于双态「选字贴链」） */
export function isPlainSingleHttpUrl(raw: string): string | null {
  const trimmed = (raw || '').trim();
  if (!trimmed || /[\r\n\s]/.test(trimmed)) return null;
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return null;
  const sanitized = sanitizeMarkdownHref(trimmed);
  if (!sanitized || sanitized.kind !== 'external') return null;
  return sanitized.href;
}

/** 用足够长度的反引号安全包裹行内代码片段 */
function wrapInlineCode(text: string): string {
  const cleaned = text.replace(/\r\n?/g, '\n').replace(/\n+/g, ' ');
  if (!cleaned) return '';
  let maxRun = 0;
  const matches = cleaned.match(/`+/g);
  if (matches) {
    for (const run of matches) {
      if (run.length > maxRun) maxRun = run.length;
    }
  }
  const fence = '`'.repeat(maxRun + 1);
  const pad = cleaned.startsWith('`') || cleaned.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${cleaned}${pad}${fence}`;
}

/** 提取代码块 DOM 节点上声明的编程语言标识 */
function detectCodeElementLanguage(codeEl: Element | null): string {
  if (!codeEl) return '';
  const dataLang = codeEl.getAttribute('data-language') || codeEl.getAttribute('data-lang') || '';
  if (dataLang.trim()) {
    return dataLang.trim().replace(/[^a-zA-Z0-9_+#.-]/g, '');
  }
  const cls = codeEl.getAttribute('class') || '';
  const m = cls.match(/(?:language-|lang-)([a-zA-Z0-9_+#.-]+)/i);
  return m ? m[1] : '';
}

/** 解析单元格的文本对齐属性 */
function parseCellAlignment(el: Element): TableColumnAlign {
  const attr = (el.getAttribute('align') || el.getAttribute('data-text-align') || '').toLowerCase();
  if (attr === 'left' || attr === 'center' || attr === 'right') return attr;
  const style = (el.getAttribute('style') || '').toLowerCase();
  const m = style.match(/text-align\s*:\s*(left|center|right)/);
  if (m) return m[1] as TableColumnAlign;
  return null;
}

/** 折叠行内连续空白但保留必要单空格 */
function normalizeInlineWhitespace(raw: string): string {
  return raw.replace(/\u00a0/g, ' ').replace(/[\t\r\n ]+/g, ' ');
}

/** 递归将 DOM 节点转换为干净标准 Markdown（零三方依赖，自动剥离噪音样式与危险协议） */
function convertNode(node: Node, listDepth: number): string {
  if (node.nodeType === 3) {
    return normalizeInlineWhitespace(node.textContent || '');
  }
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const tag = el.tagName.toUpperCase();
  if (SKIP_TAGS.has(tag)) return '';

  const renderChildren = (nextDepth = listDepth): string => {
    let acc = '';
    for (const child of Array.from(el.childNodes)) {
      acc += convertNode(child, nextDepth);
    }
    return acc;
  };

  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const text = renderChildren().trim().replace(/\n+/g, ' ');
    if (!text) return '';
    return `\n\n${'#'.repeat(level)} ${text}\n\n`;
  }

  if (tag === 'BR') return '  \n';
  if (tag === 'HR') return '\n\n---\n\n';

  if (tag === 'STRONG' || tag === 'B') {
    const inner = renderChildren().trim();
    return inner ? `**${inner}**` : '';
  }
  if (tag === 'EM' || tag === 'I') {
    const inner = renderChildren().trim();
    return inner ? `*${inner}*` : '';
  }
  if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') {
    const inner = renderChildren().trim();
    return inner ? `~~${inner}~~` : '';
  }
  if (tag === 'U') {
    const inner = renderChildren().trim();
    return inner ? `<u>${inner}</u>` : '';
  }
  if (tag === 'MARK') {
    const inner = renderChildren().trim();
    return inner ? `==${inner}==` : '';
  }
  if (tag === 'SUP') {
    const inner = renderChildren().trim();
    return inner ? `^${inner}^` : '';
  }
  if (tag === 'SUB') {
    const inner = renderChildren().trim();
    return inner ? `~${inner}~` : '';
  }
  if (tag === 'KBD') {
    const inner = renderChildren().trim();
    return inner ? `<kbd>${inner}</kbd>` : '';
  }
  if (tag === 'CODE') {
    if (el.parentElement && el.parentElement.tagName.toUpperCase() === 'PRE') {
      return el.textContent || '';
    }
    return wrapInlineCode(el.textContent || '');
  }
  if (tag === 'PRE') {
    const codeChild = el.querySelector('code');
    const lang = detectCodeElementLanguage(codeChild || el);
    const rawCode = (codeChild ? codeChild.textContent : el.textContent) || '';
    const trimmedCode = rawCode.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
    const fence = trimmedCode.includes('```') ? '~~~~' : '```';
    return `\n\n${fence}${lang}\n${trimmedCode}\n${fence}\n\n`;
  }
  if (tag === 'A') {
    const rawHref = (el.getAttribute('href') || '').trim();
    const label = renderChildren().trim();
    const sanitized = rawHref ? sanitizeMarkdownHref(rawHref) : null;
    if (!sanitized) return label;
    const text = label || sanitized.href;
    return `[${text}](${sanitized.href})`;
  }
  if (tag === 'IMG') {
    const rawSrc = (el.getAttribute('src') || '').trim();
    const safeSrc = sanitizeImageSrc(rawSrc);
    if (!safeSrc) return '';
    const alt = (el.getAttribute('alt') || '').replace(/[\r\n\[\]]/g, ' ').trim();
    const formattedSrc = /\s/.test(safeSrc) ? `<${safeSrc}>` : safeSrc;
    return `![${alt}](${formattedSrc})`;
  }
  if (tag === 'BLOCKQUOTE') {
    const inner = renderChildren().trim();
    if (!inner) return '';
    const quoted = inner
      .split('\n')
      .map((line) => (line.trim() ? `> ${line}` : '>'))
      .join('\n');
    return `\n\n${quoted}\n\n`;
  }
  if (tag === 'UL' || tag === 'OL') {
    const isOrdered = tag === 'OL';
    const startAttr = Number.parseInt(el.getAttribute('start') || '1', 10);
    let idx = Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1;
    const indent = '  '.repeat(listDepth);
    const lines: string[] = [];

    for (const child of Array.from(el.children)) {
      if (child.tagName.toUpperCase() !== 'LI') continue;
      const checkbox = child.querySelector(':scope > input[type="checkbox"], :scope > label > input[type="checkbox"]') as HTMLInputElement | null;
      let marker = isOrdered ? `${idx}. ` : '- ';
      if (checkbox) {
        marker = checkbox.checked ? '- [x] ' : '- [ ] ';
      } else if (isOrdered) {
        idx += 1;
      }

      const inlineParts: string[] = [];
      const nestedBlocks: string[] = [];
      for (const liChild of Array.from(child.childNodes)) {
        if (liChild.nodeType === 1) {
          const childEl = liChild as Element;
          const childTag = childEl.tagName.toUpperCase();
          if (childTag === 'INPUT' && childEl.getAttribute('type') === 'checkbox') continue;
          if (childTag === 'UL' || childTag === 'OL') {
            const nested = convertNode(childEl, listDepth + 1).trimEnd();
            if (nested.trim()) nestedBlocks.push(nested.replace(/^\n+/, ''));
            continue;
          }
        }
        inlineParts.push(convertNode(liChild, listDepth + 1));
      }
      const itemBody = inlineParts
        .join('')
        .replace(/\n{2,}/g, '\n')
        .trim();
      const firstLine = `${indent}${marker}${itemBody}`;
      if (nestedBlocks.length > 0) {
        lines.push(`${firstLine}\n${nestedBlocks.join('\n')}`);
      } else if (itemBody) {
        lines.push(firstLine);
      }
    }
    if (lines.length === 0) return '';
    return listDepth === 0 ? `\n\n${lines.join('\n')}\n\n` : `\n${lines.join('\n')}`;
  }
  if (tag === 'TABLE') {
    const trList = Array.from(el.querySelectorAll('tr'));
    if (trList.length === 0) return '';
    const matrix: string[][] = [];
    const aligns: TableColumnAlign[] = [];
    for (let r = 0; r < trList.length; r += 1) {
      const cells = Array.from(trList[r].querySelectorAll(':scope > th, :scope > td'));
      if (cells.length === 0) continue;
      const rowTexts = cells.map((cell, cIdx) => {
        if (r === 0) {
          aligns[cIdx] = parseCellAlignment(cell);
        }
        return convertNode(cell, 0).trim().replace(/\n+/g, ' ').replace(/\|/g, '\\|');
      });
      matrix.push(rowTexts);
    }
    if (matrix.length === 0) return '';
    const colCount = Math.max(...matrix.map((row) => row.length));
    const padRow = (row: string[]) =>
      Array.from({ length: colCount }, (_, i) => row[i] ?? '');
    const header = padRow(matrix[0]);
    const body = matrix.slice(1).map(padRow);
    const paddedAligns = Array.from({ length: colCount }, (_, i) => aligns[i] ?? null);
    const tableLines = formatAlignedMarkdownTable(header, paddedAligns, body);
    return `\n\n${tableLines.join('\n')}\n\n`;
  }
  if (tag === 'TD' || tag === 'TH') {
    return renderChildren().trim();
  }
  if (tag === 'P' || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'FIGURE') {
    const inner = renderChildren().trim();
    if (!inner) return '';
    return `\n\n${inner}\n\n`;
  }
  return renderChildren();
}

/**
 * 判断外部剪贴板 HTML 是否包含值得转换为 Markdown 的结构化富文本标签
 * （排除无语义的纯 span/div 文本包装，避免破坏用户原样复制的代码或纯文本）。
 */
export function hasRichHtmlFormatting(html: string): boolean {
  if (!html || !html.trim()) return false;
  return /<(?:h[1-6]|strong|b|em|i|del|s|u|mark|code|pre|blockquote|ul|ol|li|table|a\s+href|img\s+src|hr)\b/i.test(
    html,
  );
}

/** 将外部网页或文档工具复制的 HTML 富文本清洗并转换为标准干净 Markdown */
export function htmlToMarkdown(rawHtml: string): string {
  if (!rawHtml || !rawHtml.trim()) return '';
  if (typeof DOMParser === 'undefined') return '';
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawHtml, 'text/html');
    const converted = convertNode(doc.body, 0);
    return converted
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return '';
  }
}
