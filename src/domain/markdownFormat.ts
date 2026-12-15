import {
  extractFrontmatter,
  formatAlignedMarkdownTable,
  parseTableAlignments,
  type CodeFenceState,
} from './markdown';

export interface FormatMarkdownOptions {
  /** 是否自动在中英文及中文与数字之间补充单空格（默认开启） */
  spaceCjkLatin?: boolean;
}

/** 匹配顶格或缩进/引用内的代码围栏起始行（兼容列表内 4 空格缩进与引用内代码块） */
function matchAnyCodeFenceStart(line: string): CodeFenceState | null {
  const m = line.match(/^[ \t>]*(?:`{3,}|~{3,})(.*)$/);
  if (!m) return null;
  const markerMatch = line.match(/^[ \t>]*(`{3,}|~{3,})(.*)$/);
  if (!markerMatch) return null;
  const marker = markerMatch[1];
  const char = marker[0] as '`' | '~';
  const info = markerMatch[2] ?? '';
  if (char === '`' && info.includes('`')) return null;
  const lang = info.trim().split(/\s+/)[0]?.replace(/[^a-zA-Z0-9_+#.-]/g, '') ?? '';
  return { char, length: marker.length, lang };
}

/** 判断指定行是否为顶格或缩进/引用内代码围栏的关闭行 */
function isAnyCodeFenceClose(line: string, fence: CodeFenceState): boolean {
  const m = line.match(/^[ \t>]*(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  return m[1][0] === fence.char && m[1].length >= fence.length;
}

/** 拆分表格单元格（保留转义竖线） */
function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '\\|';
      i += 1;
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

/** 判断指定行是否为表格分隔行 */
function isSeparatorRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableCells(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?\s*-+\s*:?$/.test(c));
}

/** 对齐整张 GFM 表格的各列竖线与对齐分隔符（复用 markdown.ts 共享算法，确保源码排版与所见即所得序列化 100% 一致） */
function formatTableBlock(tableLines: string[], spaceCjkLatin: boolean): string[] {
  if (tableLines.length < 2) return tableLines;
  const normalizeCell = (cell: string) => (spaceCjkLatin ? applyCjkLatinSpacing(cell) : cell);
  const header = splitTableCells(tableLines[0]).map(normalizeCell);
  const aligns = parseTableAlignments(tableLines[1]);
  const body = tableLines.slice(2).map((row) => splitTableCells(row).map(normalizeCell));
  return formatAlignedMarkdownTable(header, aligns, body);
}

/** 对普通正文行执行安全的中英文间距规范化（严格跳过行内代码、链接、图片与行内公式） */
function applyCjkLatinSpacing(line: string): string {
  const placeholders: string[] = [];
  const protect = (re: RegExp, input: string): string =>
    input.replace(re, (m) => {
      const idx = placeholders.length;
      placeholders.push(m);
      return `\u0000P${idx}\u0000`;
    });

  let work = line;
  // 优先保护多反引号与单反引号行内代码
  work = protect(/(``+)[^\n]*?\1|`[^`\n]+`/g, work);
  work = protect(/!\[[^\]]*\]\([^)\n]+\)(?:\{[^}\n]+\})?/g, work);
  work = protect(/\[[^\]]+\]\([^)\n]+\)/g, work);
  work = protect(/https?:\/\/[^\s)]+/g, work);
  // 保护行内数学公式（避开紧邻空白或数字的货币价格如 "$10 到 $20"）
  work = protect(/(?<!\\)\$(?!\s)[^$\n]*?(?<!\s)\$(?!\d)/g, work);
  work = protect(/<\/?[a-zA-Z][^>]*>/g, work);

  // 中文字符与拉丁字母/数字之间补充单空格
  work = work.replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2');
  work = work.replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2');

  return work.replace(/\u0000P(\d+)\u0000/g, (_m, idx) => placeholders[Number(idx)] ?? '');
}

/**
 * 本地零依赖 Markdown 一键排版规范化引擎：
 * - 完整保护前置元数据、围栏代码块与块级数学公式原文不变；
 * - 自动对齐 GFM 表格竖线与列对齐标记；
 * - 规范标题空格、清理行尾多余空白并压缩连续多余空行；
 * - 可选中英文及数字之间自动规范单空格。
 */
export function formatMarkdownDocument(
  raw: string,
  options: FormatMarkdownOptions = {},
): string {
  const spaceCjkLatin = options.spaceCjkLatin !== false;
  const normalized = (raw || '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return '';

  let frontmatterPrefix = '';
  let body = normalized;
  const fm = extractFrontmatter(normalized);
  if (fm) {
    frontmatterPrefix = `---\n${fm.raw}\n---\n\n`;
    body = fm.body.replace(/^\n+/, '');
  }

  const lines = body.split('\n');
  const out: string[] = [];
  let fence: CodeFenceState | null = null;
  let inMathBlock = false;
  let inListContext = false;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. 围栏代码块内部原样保留（含 diff 空上下文行尾空格，严禁裁切破坏代码语义）
    if (fence) {
      out.push(line);
      if (isAnyCodeFenceClose(line, fence)) fence = null;
      i += 1;
      continue;
    }
    const fStart = matchAnyCodeFenceStart(line);
    if (fStart) {
      fence = fStart;
      const isIndentedOrQuotedFence = /^[ \t>]+/.test(line);
      if (!isIndentedOrQuotedFence && out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      if (!isIndentedOrQuotedFence) {
        inListContext = false;
      }
      out.push(line.trimEnd());
      i += 1;
      continue;
    }

    // 2. 块级数学公式内部原样保留，并保留列表/引用内的前导缩进
    if (inMathBlock) {
      out.push(line.trimEnd());
      if (line.trim() === '$$') inMathBlock = false;
      i += 1;
      continue;
    }
    const trimmedMath = line.trim();
    const isIndentedMath = /^[ \t]+/.test(line);
    if (/^\$\$(.+)\$\$$/.test(trimmedMath)) {
      if (!isIndentedMath && out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      if (!isIndentedMath) inListContext = false;
      out.push(line.trimEnd());
      i += 1;
      continue;
    }
    if (trimmedMath === '$$') {
      inMathBlock = true;
      if (!isIndentedMath && out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      if (!isIndentedMath) inListContext = false;
      out.push(line.trimEnd());
      i += 1;
      continue;
    }

    // 2.5 非列表语境下的 CommonMark 4 空格缩进代码块原样保护（防将 # 注释拆成标题）
    const prevOutLine = out.length > 0 ? out[out.length - 1] : '';
    const isFourSpaceIndented = /^(?: {4}|\t)\S/.test(line);
    if (isFourSpaceIndented && !inListContext && (out.length === 0 || prevOutLine === '' || /^(?: {4}|\t)/.test(prevOutLine))) {
      out.push(line);
      i += 1;
      continue;
    }

    // 3. 连续表格整体对齐列宽
    if (line.includes('|') && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
      inListContext = false;
      const tableLines: string[] = [line, lines[i + 1]];
      i += 2;
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        tableLines.push(lines[i]);
        i += 1;
      }
      if (out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      const formattedTable = formatTableBlock(tableLines, spaceCjkLatin);
      for (const row of formattedTable) {
        out.push(row);
      }
      if (i < lines.length && lines[i].trim() !== '') {
        out.push('');
      }
      continue;
    }

    // 4. 空行压缩（最多连续 1 个空行）
    const trimmedEnd = line.replace(/[ \t]+$/, '');
    if (trimmedEnd === '') {
      if (out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      // 空行后若紧跟顶格非列表正文，则退出列表上下文
      let peek = i + 1;
      while (peek < lines.length && !lines[peek].trim()) peek += 1;
      if (
        peek >= lines.length ||
        (!/^[ \t]*(?:[-*+]|\d+[.)])\s+/.test(lines[peek]) && !/^[ \t]{2,}\S/.test(lines[peek]))
      ) {
        inListContext = false;
      }
      i += 1;
      continue;
    }

    // 5. 标题前后规范空行与单空格（仅匹配顶格标准 ATX 标题，避免误改正文 `#标签` 或缩进代码注释）
    const headingMatch = trimmedEnd.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch && !trimmedEnd.startsWith('#!')) {
      inListContext = false;
      if (out.length > 0 && out[out.length - 1] !== '') {
        out.push('');
      }
      const cleanTitle = spaceCjkLatin
        ? applyCjkLatinSpacing(headingMatch[2].trim())
        : headingMatch[2].trim();
      out.push(`${headingMatch[1]} ${cleanTitle}`);
      if (i + 1 < lines.length && lines[i + 1].trim() !== '') {
        out.push('');
      }
      i += 1;
      continue;
    }

    // 6. 列表块前后与普通段落之间保持清晰空行分隔（完整保护列表项的缩进续行，不强行插空行打断）
    const isListLine = /^[ \t]*(?:[-*+]|\d+[.)])\s+/.test(trimmedEnd);
    const isListContinuation = inListContext && /^[ \t]{2,}\S/.test(trimmedEnd);
    const prevOut = out.length > 0 ? out[out.length - 1] : '';
    const prevWasList = prevOut !== '' && inListContext;
    if (isListLine && prevOut !== '' && !prevWasList) {
      out.push('');
    }
    if (!isListLine && !isListContinuation && prevWasList && prevOut !== '') {
      out.push('');
    }
    if (isListLine) {
      inListContext = true;
    } else if (!isListContinuation) {
      inListContext = false;
    }

    // 7. 统一常规正文与列表行
    let nextLine = trimmedEnd;
    if (spaceCjkLatin) {
      nextLine = applyCjkLatinSpacing(nextLine);
    }
    out.push(nextLine);
    i += 1;
  }

  const joined = `${frontmatterPrefix}${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}`;
  return `${joined}\n`;
}
