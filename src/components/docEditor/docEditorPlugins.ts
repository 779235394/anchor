import { Extension } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { Editor } from '@tiptap/react';
import type { Node as PmNode } from '@tiptap/pm/model';
import { tiptapJsonToMarkdown } from '@/domain/markdown';

export interface PmFindQuery {
  query: string;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
  activeIndex?: number;
}

export interface PmMatchRange {
  from: number;
  to: number;
}

interface DocFindState {
  query: PmFindQuery | null;
  matches: PmMatchRange[];
  activeIdx: number;
  decorations: DecorationSet;
}

export const docFindPluginKey = new PluginKey<DocFindState>('anchorDocFind');

/** 根据查找选项构造安全的全局正则（整词匹配兼容中文与英文词边界，屏蔽空串死循环） */
function buildPmFindRegex(cfg: PmFindQuery | null): RegExp | null {
  if (!cfg || !cfg.query) return null;
  try {
    let pattern = cfg.regex ? cfg.query : cfg.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const flags = cfg.caseSensitive ? 'gu' : 'giu';
    if (cfg.wholeWord) {
      const hasAsciiWord = /[A-Za-z0-9_]/.test(cfg.query);
      if (hasAsciiWord) {
        pattern = `(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`;
      } else {
        pattern = `(?<![A-Za-z0-9_])(?:${pattern})(?![A-Za-z0-9_])`;
      }
    }
    const re = new RegExp(pattern, flags);
    if (re.test('')) return null;
    re.lastIndex = 0;
    return re;
  } catch {
    return null;
  }
}

/** 在完整节点文本上下文中以粘滞正则计算所见即所得单处替换文本（完整支持前瞻/后瞻断言与捕获组展开） */
function resolvePmReplacement(
  doc: PmNode,
  from: number,
  to: number,
  replacement: string,
  cfg: PmFindQuery | null,
): string {
  if (!cfg || !cfg.regex) return replacement;
  const re = buildPmFindRegex(cfg);
  if (!re) return replacement;
  const $from = doc.resolve(from);
  const parent = $from.parent;
  const parentStart = $from.start();
  const blockText = parent.textContent;
  const offset = Math.max(0, from - parentStart);
  const matchedSlice = doc.textBetween(from, to, '');
  const stickyFlags = `${re.flags.replace(/[gy]/g, '')}y`;
  try {
    const stickyRe = new RegExp(re.source, stickyFlags);
    stickyRe.lastIndex = offset;
    const match = stickyRe.exec(blockText);
    if (!match) return replacement;
    return replacement.replace(/\$(?:\$|&|`|'|\d{1,2})/g, (token) => {
      if (token === '$$') return '$';
      if (token === '$&') return match[0];
      if (token === '$`') return blockText.slice(0, offset);
      if (token === "$'") return blockText.slice(offset + matchedSlice.length);
      const groupIdx = Number(token.slice(1));
      if (groupIdx >= 1 && groupIdx < match.length) {
        return match[groupIdx] ?? '';
      }
      return token;
    });
  } catch {
    return replacement;
  }
}

/** 扫描 ProseMirror 文档全部文本节点，计算精确文档位置区间 */
function scanPmMatches(doc: PmNode, cfg: PmFindQuery | null): PmMatchRange[] {
  const re = buildPmFindRegex(cfg);
  if (!re) return [];
  const matches: PmMatchRange[] = [];
  doc.descendants((node, pos) => {
    if (matches.length >= 4000) return false;
    if (!node.isText || !node.text) return;
    re.lastIndex = 0;
    let m = re.exec(node.text);
    while (m && matches.length < 4000) {
      matches.push({ from: pos + m.index, to: pos + m.index + m[0].length });
      m = re.exec(node.text);
    }
  });
  return matches;
}

/** 为全部文内查找命中区间构建 ProseMirror 内联高亮装饰集合 */
function buildDecos(doc: PmNode, matches: PmMatchRange[], activeIdx: number): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const decos = matches.map((m, idx) =>
    Decoration.inline(m.from, m.to, {
      class: idx === activeIdx ? 'ap-find-mark ap-find-mark-active' : 'ap-find-mark',
    }),
  );
  return DecorationSet.create(doc, decos);
}

/** 所见即所得编辑器文内查找高亮 ProseMirror 插件扩展 */
export const DocFindHighlightExtension = Extension.create({
  name: 'anchorDocFindHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin<DocFindState>({
        key: docFindPluginKey,
        state: {
          init(): DocFindState {
            return {
              query: null,
              matches: [],
              activeIdx: 0,
              decorations: DecorationSet.empty,
            };
          },
          apply(tr, prev) {
            const meta = tr.getMeta(docFindPluginKey) as { query: PmFindQuery | null } | undefined;
            if (meta === undefined && !tr.docChanged) {
              return prev;
            }
            const nextQuery = meta !== undefined ? meta.query : prev.query;
            const matches = scanPmMatches(tr.doc, nextQuery);
            let activeIdx = 0;
            if (matches.length > 0 && typeof nextQuery?.activeIndex === 'number') {
              activeIdx =
                ((nextQuery.activeIndex % matches.length) + matches.length) % matches.length;
            }
            return {
              query: nextQuery,
              matches,
              activeIdx,
              decorations: buildDecos(tr.doc, matches, activeIdx),
            };
          },
        },
        props: {
          decorations(state) {
            return docFindPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

/** 更新所见即所得编辑器的查找高亮，返回命中总数；仅在用户主动切换关键词或导航项时滚动视口 */
export function syncEditorFindHighlight(
  editor: Editor,
  query: PmFindQuery | null,
  scrollToActive = true,
): number {
  const tr = editor.state.tr
    .setMeta(docFindPluginKey, { query })
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
  const pluginState = docFindPluginKey.getState(editor.state);
  const count = pluginState?.matches.length ?? 0;
  if (scrollToActive && count > 0 && pluginState) {
    const active = pluginState.matches[pluginState.activeIdx];
    if (active) {
      // 若命中词处于已折叠章节内部，先自动展开其父级标题再平滑滚动，防止视口定位到隐藏节点
      unfoldEditorHeadingsCoveringPos(editor, active.from);
      try {
        const domInfo = editor.view.domAtPos(active.from);
        const node = domInfo.node as HTMLElement;
        const el = node.nodeType === 3 ? node.parentElement : node;
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch {
        // 忽略边界 DOM 不可见异常
      }
    }
  }
  return count;
}

/** 替换当前高亮的单个匹配项，返回是否成功及替换后的剩余匹配数 */
export function replaceEditorCurrentMatch(
  editor: Editor,
  replacement: string,
): { replaced: boolean; remaining: number } {
  const pluginState = docFindPluginKey.getState(editor.state);
  if (!pluginState || pluginState.matches.length === 0) {
    return { replaced: false, remaining: 0 };
  }
  const target = pluginState.matches[pluginState.activeIdx];
  if (!target) {
    return { replaced: false, remaining: pluginState.matches.length };
  }
  const resolved = resolvePmReplacement(
    editor.state.doc,
    target.from,
    target.to,
    replacement,
    pluginState.query,
  );
  const tr = editor.state.tr.insertText(resolved, target.from, target.to);
  editor.view.dispatch(tr);
  const nextState = docFindPluginKey.getState(editor.state);
  return { replaced: true, remaining: nextState?.matches.length ?? 0 };
}

/** 倒序一次性替换文档内所有查找匹配项（单步原子撤销，正则支持捕获组），返回替换条数与最新剩余匹配数 */
export function replaceEditorAllMatches(
  editor: Editor,
  replacement: string,
): { replaced: number; remaining: number } {
  const pluginState = docFindPluginKey.getState(editor.state);
  if (!pluginState || pluginState.matches.length === 0) {
    return { replaced: 0, remaining: 0 };
  }
  const matches = pluginState.matches;
  const baseDoc = editor.state.doc;
  let tr = editor.state.tr;
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const resolved = resolvePmReplacement(
      baseDoc,
      matches[i].from,
      matches[i].to,
      replacement,
      pluginState.query,
    );
    tr = tr.insertText(resolved, matches[i].from, matches[i].to);
  }
  editor.view.dispatch(tr);
  const nextState = docFindPluginKey.getState(editor.state);
  return { replaced: matches.length, remaining: nextState?.matches.length ?? 0 };
}

/** 读取当前光标所在表格列的对齐方式（供浮动工具栏展示激活高亮态） */
export function getCurrentTableColumnAlign(
  editor: Editor,
): 'left' | 'center' | 'right' | null {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d >= 0; d -= 1) {
    const node = $from.node(d);
    if (node.type.name === 'tableCell' || node.type.name === 'tableHeader') {
      const a = node.attrs?.textAlign;
      if (a === 'left' || a === 'center' || a === 'right') return a;
      return null;
    }
  }
  return null;
}

/** 计算表格内第 (targetRowIdx, targetColIdx) 单元格在新文档中的安全光标落点 */
function computeTableCellCaretPos(
  tablePos: number,
  tableNode: PmNode,
  targetRowIdx: number,
  targetColIdx: number,
): number {
  let rowPos = tablePos + 1;
  const clampedRow = Math.max(0, Math.min(tableNode.childCount - 1, targetRowIdx));
  for (let r = 0; r < clampedRow; r += 1) {
    rowPos += tableNode.child(r).nodeSize;
  }
  const rowNode = tableNode.child(clampedRow);
  const clampedCol = Math.max(0, Math.min(rowNode.childCount - 1, targetColIdx));
  let cellPos = rowPos + 1;
  for (let c = 0; c < clampedCol; c += 1) {
    cellPos += rowNode.child(c).nodeSize;
  }
  return cellPos + 1;
}

/** 将当前光标所在表格行向上或向下移动一行（保留表头位于首行，重算单元格选区支持连续点击调序） */
export function moveCurrentTableRow(editor: Editor, delta: -1 | 1): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  let tableDepth = -1;
  let rowDepth = -1;
  let cellDepth = -1;
  for (let d = $from.depth; d >= 0; d -= 1) {
    const name = $from.node(d).type.name;
    if (cellDepth < 0 && (name === 'tableCell' || name === 'tableHeader')) cellDepth = d;
    if (rowDepth < 0 && name === 'tableRow') rowDepth = d;
    if (name === 'table') {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth < 0 || rowDepth < 0) return false;

  const tableNode = $from.node(tableDepth);
  const rowIndex = $from.index(tableDepth);
  const colIndex = cellDepth >= 0 ? $from.index(rowDepth) : 0;
  const targetIndex = rowIndex + delta;
  if (rowIndex === 0 || targetIndex < 1 || targetIndex >= tableNode.childCount) {
    return false;
  }

  const rows: PmNode[] = [];
  for (let r = 0; r < tableNode.childCount; r += 1) {
    rows.push(tableNode.child(r));
  }
  const tmp = rows[rowIndex];
  rows[rowIndex] = rows[targetIndex];
  rows[targetIndex] = tmp;

  const tablePos = $from.before(tableDepth);
  const nextTable = tableNode.type.create(tableNode.attrs, rows);
  let tr = state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, nextTable);
  const nextCaretPos = computeTableCellCaretPos(tablePos, nextTable, targetIndex, colIndex);
  tr = tr
    .setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, nextCaretPos)), 1))
    .scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

/** 将当前光标所在整列表格列向左或向右移动一列（含表头与对齐属性整体迁移，重算单元格选区支持连续调序） */
export function moveCurrentTableColumn(editor: Editor, delta: -1 | 1): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  let tableDepth = -1;
  let cellDepth = -1;
  for (let d = $from.depth; d >= 0; d -= 1) {
    const name = $from.node(d).type.name;
    if (cellDepth < 0 && (name === 'tableCell' || name === 'tableHeader')) cellDepth = d;
    if (name === 'table') {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth < 0 || cellDepth < 0) return false;

  const rowDepth = cellDepth - 1;
  const rowIndex = $from.index(tableDepth);
  const colIndex = $from.index(rowDepth);
  const targetCol = colIndex + delta;
  const tableNode = $from.node(tableDepth);
  const firstRow = tableNode.child(0);
  if (!firstRow || targetCol < 0 || targetCol >= firstRow.childCount) return false;

  const nextRows: PmNode[] = [];
  for (let r = 0; r < tableNode.childCount; r += 1) {
    const row = tableNode.child(r);
    if (row.childCount !== firstRow.childCount) return false;
    const cells: PmNode[] = [];
    for (let c = 0; c < row.childCount; c += 1) {
      cells.push(row.child(c));
    }
    const tmp = cells[colIndex];
    cells[colIndex] = cells[targetCol];
    cells[targetCol] = tmp;
    nextRows.push(row.type.create(row.attrs, cells));
  }

  const tablePos = $from.before(tableDepth);
  const nextTable = tableNode.type.create(tableNode.attrs, nextRows);
  let tr = state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, nextTable);
  const nextCaretPos = computeTableCellCaretPos(tablePos, nextTable, rowIndex, targetCol);
  tr = tr
    .setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, nextCaretPos)), 1))
    .scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

const ATOMIC_TOP_BLOCK_NAMES = new Set([
  'image',
  'horizontalRule',
  'mathBlock',
  'frontmatter',
  'inlineToc',
  'footnotes',
]);

/** 将当前光标所属顶层块与上/下相邻顶层块原子互换并保持相对光标偏移（供 Alt+↑/↓ 快捷键与块菜单复用） */
export function moveCurrentTopBlockByDelta(editor: Editor, delta: -1 | 1): boolean {
  const { state } = editor;
  const { doc, selection } = state;
  if (doc.childCount <= 1) return false;

  const $from = selection.$from;
  const curIdx = $from.index(0);
  const targetIdx = curIdx + delta;
  if (curIdx < 0 || targetIdx < 0 || targetIdx >= doc.childCount) return false;

  const children: Array<{ pos: number; size: number }> = [];
  let offset = 0;
  for (let i = 0; i < doc.childCount; i += 1) {
    const child = doc.child(i);
    children.push({ pos: offset, size: child.nodeSize });
    offset += child.nodeSize;
  }

  const curMeta = children[curIdx];
  const relOffsetInBlock = Math.max(1, selection.from - curMeta.pos);

  const firstIdx = Math.min(curIdx, targetIdx);
  const secondIdx = Math.max(curIdx, targetIdx);
  const first = children[firstIdx];
  const second = children[secondIdx];
  const firstNode = doc.child(firstIdx);
  const secondNode = doc.child(secondIdx);

  const movingNode = doc.child(curIdx);
  const preserveNodeSelection =
    selection instanceof NodeSelection ||
    movingNode.isAtom ||
    ATOMIC_TOP_BLOCK_NAMES.has(movingNode.type.name);

  let tr = state.tr.replaceWith(first.pos, second.pos + second.size, [secondNode, firstNode]);
  let movedBlockStart = first.pos;
  if (delta === 1) {
    movedBlockStart = first.pos + secondNode.nodeSize;
  }
  if (preserveNodeSelection) {
    try {
      tr = tr.setSelection(NodeSelection.create(tr.doc, movedBlockStart)).scrollIntoView();
    } catch {
      const fallbackPos = Math.min(tr.doc.content.size, movedBlockStart);
      tr = tr.setSelection(TextSelection.near(tr.doc.resolve(fallbackPos), 1)).scrollIntoView();
    }
  } else {
    const desiredPos = Math.min(
      tr.doc.content.size,
      movedBlockStart + Math.min(relOffsetInBlock, movingNode.nodeSize - 1),
    );
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(desiredPos), 1)).scrollIntoView();
  }
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

/** 为当前光标所在的整列表格单元格统一应用左/中/右对齐属性 */
export function setCurrentTableColumnAlign(
  editor: Editor,
  align: 'left' | 'center' | 'right' | null,
): void {
  const { state } = editor;
  const { $from } = state.selection;
  let tableDepth = -1;
  let cellDepth = -1;
  for (let d = $from.depth; d >= 0; d -= 1) {
    const name = $from.node(d).type.name;
    if (cellDepth < 0 && (name === 'tableCell' || name === 'tableHeader')) {
      cellDepth = d;
    }
    if (name === 'table') {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth < 0 || cellDepth < 0) return;

  const rowDepth = cellDepth - 1;
  const targetColIndex = $from.index(rowDepth);
  const tableNode = $from.node(tableDepth);
  const tableStartPos = $from.start(tableDepth);

  let tr = state.tr;
  let rowOffset = tableStartPos;
  for (let r = 0; r < tableNode.childCount; r += 1) {
    const rowNode = tableNode.child(r);
    let cellOffset = rowOffset + 1;
    for (let c = 0; c < rowNode.childCount; c += 1) {
      const cellNode = rowNode.child(c);
      if (c === targetColIndex) {
        tr = tr.setNodeMarkup(cellOffset, undefined, {
          ...cellNode.attrs,
          textAlign: align,
        });
      }
      cellOffset += cellNode.nodeSize;
    }
    rowOffset += rowNode.nodeSize;
  }
  editor.view.dispatch(tr);
}

/** 识别从电子表格（制表符分隔 TSV）粘贴的多行多列数据并转为标准 Markdown 表格（严保首尾空单元格不被截断） */
export function convertTsvClipboardToMarkdownTable(rawPlain: string): string | null {
  // 仅剥离首尾空行，绝不使用 .trim() 避免截断首格或末格为空的制表符列
  const normalized = (rawPlain || '').replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
  if (!normalized || !normalized.includes('\t')) return null;
  const lines = normalized.split('\n').filter((l) => l.length > 0 && (l.includes('\t') || l.trim().length > 0));
  if (lines.length < 2) return null;

  const rows = lines.map((line) => line.split('\t').map((cell) => cell.trim().replace(/\|/g, '\\|')));
  const colCount = rows[0].length;
  if (colCount < 2) return null;
  // 至少 80% 行具备相同的多列制表符结构，避免误伤含缩进制表符的代码片段
  const consistentRows = rows.filter((r) => r.length === colCount).length;
  if (consistentRows / rows.length < 0.8) return null;

  const header = `| ${rows[0].join(' | ')} |`;
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const body = rows.slice(1).map((r) => {
    const padded = Array.from({ length: colCount }, (_, idx) => r[idx] ?? '');
    return `| ${padded.join(' | ')} |`;
  });
  return [header, sep, ...body].join('\n');
}

/** 提升或降低当前段落的标题级别（`delta === -1` 升级如 H3→H2/正文→H3；`delta === 1` 降级如 H1→H2/H6→正文） */
export function stepCurrentHeadingLevel(editor: Editor, delta: -1 | 1): boolean {
  let curLevel = 0;
  for (let lv = 1; lv <= 6; lv += 1) {
    if (editor.isActive('heading', { level: lv })) {
      curLevel = lv;
      break;
    }
  }
  if (delta < 0) {
    if (curLevel === 0) {
      return editor.chain().focus().setHeading({ level: 3 }).run();
    }
    if (curLevel > 1) {
      return editor.chain().focus().setHeading({ level: (curLevel - 1) as 1 | 2 | 3 | 4 | 5 | 6 }).run();
    }
    return true;
  }
  if (curLevel === 0) return true;
  if (curLevel < 6) {
    return editor.chain().focus().setHeading({ level: (curLevel + 1) as 1 | 2 | 3 | 4 | 5 | 6 }).run();
  }
  return editor.chain().focus().setParagraph().run();
}

/** 向下复制当前光标所属顶层块，并将光标落入新复制块对应位置 */
export function duplicateCurrentTopBlock(editor: Editor): boolean {
  const { state } = editor;
  const { doc, selection } = state;
  if (doc.childCount === 0) return false;
  const curIdx = selection.$from.index(0);
  if (curIdx < 0 || curIdx >= doc.childCount) return false;

  let blockStart = 0;
  for (let i = 0; i < curIdx; i += 1) {
    blockStart += doc.child(i).nodeSize;
  }
  const targetNode = doc.child(curIdx);
  const insertPos = blockStart + targetNode.nodeSize;
  const relOffset = Math.max(1, selection.from - blockStart);
  let tr = state.tr.insert(insertPos, targetNode.copy(targetNode.content));
  const nextPos = Math.min(tr.doc.content.size, insertPos + Math.min(relOffset, targetNode.nodeSize - 1));
  tr = tr.setSelection(TextSelection.near(tr.doc.resolve(nextPos), 1)).scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

/** 删除当前光标所属顶层块（若全文仅余最后一块则安全替换为空段落防文档结构非法） */
export function deleteCurrentTopBlock(editor: Editor): boolean {
  const { state } = editor;
  const { doc, selection } = state;
  if (doc.childCount === 0) return false;
  const curIdx = selection.$from.index(0);
  if (curIdx < 0 || curIdx >= doc.childCount) return false;

  if (doc.childCount <= 1) {
    const emptyPara = state.schema.nodes.paragraph?.create();
    if (!emptyPara) return false;
    let tr = state.tr.replaceWith(0, doc.content.size, emptyPara);
    tr = tr.setSelection(TextSelection.near(tr.doc.resolve(1), 1)).scrollIntoView();
    editor.view.dispatch(tr);
    editor.view.focus();
    return true;
  }

  let blockStart = 0;
  for (let i = 0; i < curIdx; i += 1) {
    blockStart += doc.child(i).nodeSize;
  }
  const targetNode = doc.child(curIdx);
  let tr = state.tr.delete(blockStart, blockStart + targetNode.nodeSize);
  const safePos = Math.min(tr.doc.content.size, Math.max(1, blockStart));
  tr = tr.setSelection(TextSelection.near(tr.doc.resolve(safePos), 1)).scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

/** 在所见即所得编辑器内向上或向下跳转到相邻章节标题节点并聚焦 */
export function jumpToAdjacentHeading(editor: Editor, delta: -1 | 1): boolean {
  const { state } = editor;
  const { doc, selection } = state;
  const curPos = selection.head;
  const headingPositions: number[] = [];

  doc.forEach((node, offset) => {
    if (node.type.name === 'heading' && node.textContent.trim().length > 0) {
      headingPositions.push(offset);
    }
  });
  if (headingPositions.length === 0) return false;

  let targetOffset: number | undefined;
  if (delta < 0) {
    for (let i = headingPositions.length - 1; i >= 0; i -= 1) {
      if (headingPositions[i] + 1 < curPos) {
        targetOffset = headingPositions[i];
        break;
      }
    }
  } else {
    for (let i = 0; i < headingPositions.length; i += 1) {
      if (headingPositions[i] > curPos) {
        targetOffset = headingPositions[i];
        break;
      }
    }
  }
  if (targetOffset === undefined) return false;

  // 若目标标题藏在已折叠的祖先章节内部，先自动展开再移入光标，防止光标落入隐藏节点
  unfoldEditorHeadingsCoveringPos(editor, targetOffset);

  const latestDoc = editor.state.doc;
  const caretPos = Math.min(latestDoc.content.size, targetOffset + 1);
  const tr = editor.state.tr
    .setSelection(TextSelection.near(latestDoc.resolve(caretPos), 1))
    .scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

/** 切换当前光标所在任务清单项的勾选状态（不在任务项内时返回 false 放行给容器逃逸） */
export function toggleCurrentTaskItemChecked(editor: Editor): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  for (let d = $from.depth; d >= 1; d -= 1) {
    const node = $from.node(d);
    if (node.type.name === 'taskItem') {
      const pos = $from.before(d);
      const nextChecked = !Boolean(node.attrs.checked);
      const tr = state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        checked: nextChecked,
      });
      editor.view.dispatch(tr);
      return true;
    }
  }
  return false;
}

/** 清除当前选区或光标所在段落的全部行内标记与块格式 */
export function clearCurrentFormatting(editor: Editor): boolean {
  const { state } = editor;
  if (state.selection.empty) {
    const tr = state.tr.setStoredMarks([]);
    editor.view.dispatch(tr);
    editor.chain().focus().clearNodes().run();
    return true;
  }
  return editor.chain().focus().unsetAllMarks().clearNodes().run();
}

const ESCAPABLE_INLINE_MARKS = new Set([
  'bold',
  'italic',
  'underline',
  'strike',
  'highlight',
  'code',
  'link',
  'superscript',
  'subscript',
  'kbd',
]);

/**
 * 行内格式末尾逃逸：当光标停在加粗/斜体/代码/高亮/链接等行内标记的右边界时，
 * 按右方向键清除当前 `storedMarks` 恢复普通正文输入，彻底解决打字被格式粘住的问题。
 */
export function escapeInlineMarkAtCaret(editor: Editor): boolean {
  const { state } = editor;
  const { selection } = state;
  if (!selection.empty) return false;
  const { $from } = selection;
  if ($from.parent.type.name === 'codeBlock') return false;

  const activeMarks = state.storedMarks ?? $from.marks();
  const hasEscapable = activeMarks.some((m) => ESCAPABLE_INLINE_MARKS.has(m.type.name));
  if (!hasEscapable) return false;

  const atParentEnd = $from.parentOffset >= $from.parent.content.size;
  if (atParentEnd) {
    editor.view.dispatch(state.tr.setStoredMarks([]));
    return true;
  }

  const nextNode = $from.nodeAfter;
  if (!nextNode) return false;
  const nextHasSame = activeMarks.some(
    (m) => ESCAPABLE_INLINE_MARKS.has(m.type.name) && nextNode.marks.some((nm) => nm.type === m.type),
  );
  if (!nextHasSame) {
    editor.view.dispatch(state.tr.setStoredMarks([]));
    return true;
  }
  return false;
}

/** 尝试将表格单元格文本解析为可比较数值（支持千分位逗号与百分号） */
function parseSortableNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '').replace(/%$/, '');
  if (!cleaned) return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** 按当前光标所在表格列对数据行进行升序或降序稳定排序（保留表头与单元格富文本格式，支持单步撤销） */
export function sortCurrentTableByColumn(editor: Editor, direction: 'asc' | 'desc'): boolean {
  const { state } = editor;
  const { $from } = state.selection;
  let tableDepth = -1;
  let cellDepth = -1;
  for (let d = $from.depth; d >= 0; d -= 1) {
    const name = $from.node(d).type.name;
    if (cellDepth < 0 && (name === 'tableCell' || name === 'tableHeader')) cellDepth = d;
    if (name === 'table') {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth < 0 || cellDepth < 0) return false;

  const tableNode = $from.node(tableDepth);
  if (tableNode.childCount <= 2) return false;
  const rowDepth = cellDepth - 1;
  const colIndex = $from.index(rowDepth);
  const rowIndex = $from.index(tableDepth);

  const headerRow = tableNode.child(0);
  const bodyItems: Array<{ row: PmNode; text: string; num: number | null; origIdx: number }> = [];
  for (let r = 1; r < tableNode.childCount; r += 1) {
    const row = tableNode.child(r);
    const cellText = colIndex < row.childCount ? row.child(colIndex).textContent.trim() : '';
    bodyItems.push({
      row,
      text: cellText,
      num: parseSortableNumber(cellText),
      origIdx: r,
    });
  }

  const nonEmptyItems = bodyItems.filter((it) => it.text.length > 0);
  const useNumeric = nonEmptyItems.length > 0 && nonEmptyItems.every((it) => it.num !== null);
  const factor = direction === 'asc' ? 1 : -1;

  bodyItems.sort((a, b) => {
    const aEmpty = a.text.length === 0;
    const bEmpty = b.text.length === 0;
    if (aEmpty && bEmpty) return a.origIdx - b.origIdx;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    let cmp = 0;
    if (useNumeric && a.num !== null && b.num !== null) {
      cmp = a.num - b.num;
    } else {
      cmp = a.text.localeCompare(b.text, 'zh-CN', { numeric: true, sensitivity: 'base' });
    }
    if (cmp !== 0) return cmp * factor;
    return a.origIdx - b.origIdx;
  });

  const tablePos = $from.before(tableDepth);
  const nextTable = tableNode.type.create(tableNode.attrs, [
    headerRow,
    ...bodyItems.map((it) => it.row),
  ]);
  let tr = state.tr.replaceWith(tablePos, tablePos + tableNode.nodeSize, nextTable);
  const nextCaretPos = computeTableCellCaretPos(tablePos, nextTable, rowIndex, colIndex);
  tr = tr
    .setSelection(TextSelection.near(tr.doc.resolve(Math.min(tr.doc.content.size, nextCaretPos)), 1))
    .scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

/** 将当前光标所在整张表格序列化为标准对齐 Markdown 源码 */
export function serializeCurrentTableMarkdown(editor: Editor): string | null {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d >= 0; d -= 1) {
    const node = $from.node(d);
    if (node.type.name === 'table') {
      return tiptapJsonToMarkdown(
        { type: 'doc', content: [node.toJSON() as Record<string, unknown>] },
        { alignTables: true, trailingNewline: false },
      );
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 所见即所得编辑器原生章节折叠（纯 ProseMirror 装饰视图状态，零改动 .md 内容）
// ---------------------------------------------------------------------------

interface DocHeadingFoldState {
  foldedPositions: Set<number>;
  decorations: DecorationSet;
}

type DocHeadingFoldAction =
  | { type: 'toggle'; pos: number }
  | { type: 'unfoldAll' }
  | { type: 'foldToLevel'; maxLevel: number }
  | { type: 'unfoldCovering'; pos: number }
  | { type: 'restoreIndices'; indices: number[] };

interface TopLevelDocBlock {
  node: PmNode;
  pos: number;
  endPos: number;
  headingLevel: number;
}

export const docHeadingFoldPluginKey = new PluginKey<DocHeadingFoldState>('anchorDocHeadingFold');

/** 收集文档全部顶层块及其位置与标题级别（非标题记为 0） */
function collectTopLevelBlocks(doc: PmNode): TopLevelDocBlock[] {
  const blocks: TopLevelDocBlock[] = [];
  doc.forEach((node, offset) => {
    let headingLevel = 0;
    if (node.type.name === 'heading') {
      const parsed = Number(node.attrs?.level);
      headingLevel = parsed >= 1 && parsed <= 6 ? parsed : 1;
    }
    blocks.push({
      node,
      pos: offset,
      endPos: offset + node.nodeSize,
      headingLevel,
    });
  });
  return blocks;
}

/** 计算指定顶层标题块下属内容块的索引区间（不含下一个同级或更高级标题） */
function findHeadingSectionEndIdx(blocks: TopLevelDocBlock[], startIdx: number): number {
  const level = blocks[startIdx]?.headingLevel ?? 0;
  if (level <= 0) return startIdx;
  let endIdx = startIdx;
  for (let i = startIdx + 1; i < blocks.length; i += 1) {
    const nextLevel = blocks[i].headingLevel;
    if (nextLevel > 0 && nextLevel <= level) {
      break;
    }
    endIdx = i;
  }
  return endIdx;
}

/** 解析 widget 所在顶层标题节点的文档起始偏移 */
function resolveHeadingPosFromWidget(view: EditorView, getPos: () => number | undefined): number {
  const widgetPos = getPos();
  if (typeof widgetPos !== 'number') return -1;
  const clamped = Math.max(0, Math.min(view.state.doc.content.size, widgetPos));
  const $pos = view.state.doc.resolve(clamped);
  if ($pos.depth >= 1 && $pos.node(1).type.name === 'heading') {
    return $pos.before(1);
  }
  return -1;
}

/** 根据当前折叠标题集合构建 ProseMirror 按钮/徽章与隐藏节点装饰集合 */
function buildHeadingFoldDecorations(doc: PmNode, foldedPositions: Set<number>): DecorationSet {
  const blocks = collectTopLevelBlocks(doc);
  if (blocks.length === 0) return DecorationSet.empty;

  const hiddenIndices = new Set<number>();
  const hiddenCountByHeading = new Map<number, number>();

  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i];
    if (blk.headingLevel <= 0 || !foldedPositions.has(blk.pos)) continue;
    const endIdx = findHeadingSectionEndIdx(blocks, i);
    const count = endIdx - i;
    if (count <= 0) continue;
    hiddenCountByHeading.set(blk.pos, count);
    for (let j = i + 1; j <= endIdx; j += 1) {
      hiddenIndices.add(j);
    }
  }

  const decorations: Decoration[] = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i];
    if (hiddenIndices.has(i)) {
      decorations.push(
        Decoration.node(blk.pos, blk.endPos, {
          class: 'ap-section-folded',
        }),
      );
      continue;
    }

    if (blk.headingLevel <= 0) continue;
    const endIdx = findHeadingSectionEndIdx(blocks, i);
    const sectionBlockCount = endIdx - i;
    if (sectionBlockCount <= 0) continue;

    const isFolded = foldedPositions.has(blk.pos);
    decorations.push(
      Decoration.widget(
        blk.pos + 1,
        (view, getPos) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ap-heading-fold-btn';
          btn.contentEditable = 'false';
          btn.dataset.folded = isFolded ? '1' : '0';
          btn.textContent = isFolded ? '▸' : '▾';
          btn.title = isFolded ? '展开章节' : '折叠章节';
          btn.setAttribute('aria-label', isFolded ? '展开章节' : '折叠章节');
          btn.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
          });
          btn.addEventListener('click', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            const headingPos = resolveHeadingPosFromWidget(view, getPos);
            if (headingPos < 0) return;
            const tr = view.state.tr
              .setMeta(docHeadingFoldPluginKey, {
                type: 'toggle',
                pos: headingPos,
              } satisfies DocHeadingFoldAction)
              .setMeta('addToHistory', false);
            view.dispatch(tr);
          });
          return btn;
        },
        {
          side: -1,
          ignoreSelection: true,
          key: `fold-btn-${blk.pos}-${isFolded ? '1' : '0'}`,
        },
      ),
    );

    const foldedCount = hiddenCountByHeading.get(blk.pos) ?? 0;
    if (isFolded && foldedCount > 0) {
      decorations.push(
        Decoration.widget(
          blk.endPos - 1,
          (view, getPos) => {
            const badge = document.createElement('button');
            badge.type = 'button';
            badge.className = 'ap-heading-fold-badge';
            badge.contentEditable = 'false';
            badge.textContent = `已折叠 ${foldedCount} 块`;
            badge.title = '点击展开此章节';
            badge.addEventListener('mousedown', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
            });
            badge.addEventListener('click', (ev) => {
              ev.preventDefault();
              ev.stopPropagation();
              const headingPos = resolveHeadingPosFromWidget(view, getPos);
              if (headingPos < 0) return;
              const tr = view.state.tr
                .setMeta(docHeadingFoldPluginKey, {
                  type: 'toggle',
                  pos: headingPos,
                } satisfies DocHeadingFoldAction)
                .setMeta('addToHistory', false);
              view.dispatch(tr);
            });
            return badge;
          },
          {
            side: 1,
            ignoreSelection: true,
            key: `fold-badge-${blk.pos}-${foldedCount}`,
          },
        ),
      );
    }
  }

  return DecorationSet.create(doc, decorations);
}

/** 所见即所得编辑器原生章节折叠 ProseMirror 插件扩展 */
export const DocHeadingFoldExtension = Extension.create({
  name: 'anchorDocHeadingFold',
  addProseMirrorPlugins() {
    return [
      new Plugin<DocHeadingFoldState>({
        key: docHeadingFoldPluginKey,
        state: {
          init(_, state): DocHeadingFoldState {
            const empty = new Set<number>();
            return {
              foldedPositions: empty,
              decorations: buildHeadingFoldDecorations(state.doc, empty),
            };
          },
          apply(tr, prev): DocHeadingFoldState {
            const action = tr.getMeta(docHeadingFoldPluginKey) as DocHeadingFoldAction | undefined;
            if (!action && !tr.docChanged) {
              return prev;
            }

            let nextFolded = new Set<number>();
            if (tr.docChanged) {
              prev.foldedPositions.forEach((oldPos) => {
                const mapped = tr.mapping.mapResult(oldPos);
                if (mapped.deleted) return;
                const node = tr.doc.nodeAt(mapped.pos);
                if (node && node.type.name === 'heading') {
                  nextFolded.add(mapped.pos);
                }
              });
            } else {
              nextFolded = new Set(prev.foldedPositions);
            }

            if (action) {
              if (action.type === 'toggle') {
                if (nextFolded.has(action.pos)) {
                  nextFolded.delete(action.pos);
                } else {
                  const node = tr.doc.nodeAt(action.pos);
                  if (node && node.type.name === 'heading') {
                    nextFolded.add(action.pos);
                  }
                }
              } else if (action.type === 'unfoldAll') {
                nextFolded.clear();
              } else if (action.type === 'foldToLevel') {
                nextFolded.clear();
                const blocks = collectTopLevelBlocks(tr.doc);
                for (let i = 0; i < blocks.length; i += 1) {
                  const blk = blocks[i];
                  if (blk.headingLevel >= action.maxLevel && findHeadingSectionEndIdx(blocks, i) > i) {
                    nextFolded.add(blk.pos);
                  }
                }
              } else if (action.type === 'unfoldCovering') {
                const blocks = collectTopLevelBlocks(tr.doc);
                for (let i = 0; i < blocks.length; i += 1) {
                  const blk = blocks[i];
                  if (blk.headingLevel <= 0 || !nextFolded.has(blk.pos)) continue;
                  const endIdx = findHeadingSectionEndIdx(blocks, i);
                  const sectionStart = blk.endPos;
                  const sectionEnd = blocks[endIdx].endPos;
                  if (action.pos >= sectionStart && action.pos <= sectionEnd) {
                    nextFolded.delete(blk.pos);
                  }
                }
              } else if (action.type === 'restoreIndices') {
                nextFolded.clear();
                const targetSet = new Set(action.indices);
                const blocks = collectTopLevelBlocks(tr.doc);
                let headingIdx = 0;
                for (let i = 0; i < blocks.length; i += 1) {
                  const blk = blocks[i];
                  if (blk.headingLevel <= 0) continue;
                  if (targetSet.has(headingIdx) && findHeadingSectionEndIdx(blocks, i) > i) {
                    nextFolded.add(blk.pos);
                  }
                  headingIdx += 1;
                }
              }
            }

            return {
              foldedPositions: nextFolded,
              decorations: buildHeadingFoldDecorations(tr.doc, nextFolded),
            };
          },
        },
        props: {
          decorations(state) {
            return docHeadingFoldPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

/** 切换所见即所得编辑器中指定位置标题的折叠状态 */
export function toggleEditorHeadingFoldAtPos(editor: Editor, pos: number): void {
  const tr = editor.state.tr
    .setMeta(docHeadingFoldPluginKey, { type: 'toggle', pos } satisfies DocHeadingFoldAction)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

/** 一键展开所见即所得编辑器内的全部折叠章节 */
export function unfoldAllEditorHeadings(editor: Editor): void {
  const tr = editor.state.tr
    .setMeta(docHeadingFoldPluginKey, { type: 'unfoldAll' } satisfies DocHeadingFoldAction)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

/** 将所见即所得编辑器内所有级别 >= minLevel 的章节一键折叠（如传入 2 折叠所有 H2 及以下章节） */
export function foldEditorHeadingsToLevel(editor: Editor, minLevel: number): void {
  const tr = editor.state.tr
    .setMeta(docHeadingFoldPluginKey, {
      type: 'foldToLevel',
      maxLevel: Math.max(1, Math.min(6, minLevel)),
    } satisfies DocHeadingFoldAction)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

/** 若指定文档位置落入已折叠章节中，自动展开遮蔽它的全部祖先标题（供大纲跳转与文内查找调用） */
export function unfoldEditorHeadingsCoveringPos(editor: Editor, pos: number): boolean {
  const prev = docHeadingFoldPluginKey.getState(editor.state);
  if (!prev || prev.foldedPositions.size === 0) return false;
  const prevSize = prev.foldedPositions.size;
  const tr = editor.state.tr
    .setMeta(docHeadingFoldPluginKey, { type: 'unfoldCovering', pos } satisfies DocHeadingFoldAction)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
  const next = docHeadingFoldPluginKey.getState(editor.state);
  return (next?.foldedPositions.size ?? 0) < prevSize;
}

/** 本次应用会话内按文档键记忆已折叠标题序号（纯内存视图态，零写盘、上限 60 篇防泄漏） */
const sessionFoldedHeadingIndicesMap = new Map<string, number[]>();

/** 读取所见即所得编辑器当前已折叠标题的 0-based 出现序号列表并存入会话记忆 */
export function saveDocSessionFoldedHeadings(docKey: string, editor: Editor): void {
  if (!docKey || editor.isDestroyed) return;
  const pluginState = docHeadingFoldPluginKey.getState(editor.state);
  if (!pluginState || pluginState.foldedPositions.size === 0) {
    sessionFoldedHeadingIndicesMap.delete(docKey);
    return;
  }
  const indices: number[] = [];
  let headingIdx = 0;
  editor.state.doc.forEach((node, offset) => {
    if (node.type.name !== 'heading') return;
    if (pluginState.foldedPositions.has(offset)) {
      indices.push(headingIdx);
    }
    headingIdx += 1;
  });
  if (indices.length === 0) {
    sessionFoldedHeadingIndicesMap.delete(docKey);
    return;
  }
  if (sessionFoldedHeadingIndicesMap.size >= 60 && !sessionFoldedHeadingIndicesMap.has(docKey)) {
    const oldestKey = sessionFoldedHeadingIndicesMap.keys().next().value;
    if (oldestKey !== undefined) {
      sessionFoldedHeadingIndicesMap.delete(oldestKey);
    }
  }
  sessionFoldedHeadingIndicesMap.set(docKey, indices);
}

/** 切回文档后按会话记忆恢复先前折叠的标题章节 */
export function restoreDocSessionFoldedHeadings(docKey: string, editor: Editor): void {
  if (!docKey || editor.isDestroyed) return;
  const saved = sessionFoldedHeadingIndicesMap.get(docKey);
  if (!saved || saved.length === 0) return;
  const tr = editor.state.tr
    .setMeta(docHeadingFoldPluginKey, {
      type: 'restoreIndices',
      indices: saved,
    } satisfies DocHeadingFoldAction)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}
