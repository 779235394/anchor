import { EditorSelection, type ChangeSpec, type SelectionRange } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isPlainSingleHttpUrl } from '@/domain/htmlToMarkdown';
import type { DocEditorShortcutAction } from './docShortcuts';

/** 在 CodeMirror 6 中为全部选区切换对称或非对称行内标记包裹（已包裹则剥离，支持多光标并发） */
export function toggleCmInlineWrap(
  view: EditorView,
  openMarker: string,
  closeMarker = openMarker,
): boolean {
  const { state } = view;
  const openLen = openMarker.length;
  const closeLen = closeMarker.length;
  const docLen = state.doc.length;

  const trSpec = state.changeByRange((range) => {
    if (!range.empty) {
      const beforeOk =
        range.from >= openLen && state.sliceDoc(range.from - openLen, range.from) === openMarker;
      const afterOk =
        range.to + closeLen <= docLen &&
        state.sliceDoc(range.to, range.to + closeLen) === closeMarker;
      if (beforeOk && afterOk) {
        return {
          changes: [
            { from: range.from - openLen, to: range.from, insert: '' },
            { from: range.to, to: range.to + closeLen, insert: '' },
          ],
          range: EditorSelection.range(range.from - openLen, range.to - openLen),
        };
      }
      const selected = state.sliceDoc(range.from, range.to);
      if (
        selected.length >= openLen + closeLen &&
        selected.startsWith(openMarker) &&
        selected.endsWith(closeMarker)
      ) {
        const inner = selected.slice(openLen, selected.length - closeLen);
        return {
          changes: { from: range.from, to: range.to, insert: inner },
          range: EditorSelection.range(range.from, range.from + inner.length),
        };
      }
      return {
        changes: { from: range.from, to: range.to, insert: `${openMarker}${selected}${closeMarker}` },
        range: EditorSelection.range(range.from + openLen, range.to + openLen),
      };
    }

    // 空选区：若光标恰好位于空包裹对中间，再次触发则撤销该空对
    const beforeEmpty =
      range.from >= openLen && state.sliceDoc(range.from - openLen, range.from) === openMarker;
    const afterEmpty =
      range.from + closeLen <= docLen &&
      state.sliceDoc(range.from, range.from + closeLen) === closeMarker;
    if (beforeEmpty && afterEmpty) {
      return {
        changes: { from: range.from - openLen, to: range.from + closeLen, insert: '' },
        range: EditorSelection.cursor(range.from - openLen),
      };
    }
    return {
      changes: { from: range.from, to: range.to, insert: `${openMarker}${closeMarker}` },
      range: EditorSelection.cursor(range.from + openLen),
    };
  });

  view.dispatch(state.update(trSpec, { scrollIntoView: true, userEvent: 'input.format' }));
  return true;
}

/** 收集所有选区覆盖到的唯一行号（升序），供整行块级命令复用 */
function collectSelectedLineNumbers(view: EditorView): number[] {
  const { doc, selection } = view.state;
  const lineNums = new Set<number>();
  for (const range of selection.ranges) {
    const startLine = doc.lineAt(range.from).number;
    const endPos = range.to > range.from && range.to === doc.lineAt(range.to).from ? range.to - 1 : range.to;
    const endLine = doc.lineAt(Math.max(range.from, endPos)).number;
    for (let ln = startLine; ln <= endLine; ln += 1) {
      lineNums.add(ln);
    }
  }
  return Array.from(lineNums).sort((a, b) => a - b);
}

/** 切换选中各行的标题级别（`level === 0` 还原为普通段落；若全部已为同级则取消标题） */
export function toggleCmHeading(view: EditorView, level: 0 | 1 | 2 | 3 | 4 | 5 | 6): boolean {
  const { state } = view;
  const lineNums = collectSelectedLineNumbers(view);
  if (lineNums.length === 0) return false;

  const targetPrefix = level === 0 ? '' : `${'#'.repeat(level)} `;
  const allSameTarget =
    level > 0 &&
    lineNums.every((ln) => {
      const text = state.doc.line(ln).text;
      const m = text.match(/^(#{1,6})\s+/);
      return Boolean(m && m[1].length === level);
    });

  const changes: ChangeSpec[] = [];
  for (const ln of lineNums) {
    const line = state.doc.line(ln);
    const stripped = line.text.replace(/^#{1,6}\s+/, '');
    const nextText = allSameTarget || level === 0 ? stripped : `${targetPrefix}${stripped}`;
    if (nextText !== line.text) {
      changes.push({ from: line.from, to: line.to, insert: nextText });
    }
  }

  if (changes.length > 0) {
    view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  }
  return true;
}

/** 快速提升或降低当前行标题级别（`delta === -1` 升级如 H3→H2/正文→H3；`delta === 1` 降级如 H1→H2/H6→正文） */
export function stepCmHeading(view: EditorView, delta: -1 | 1): boolean {
  const { state } = view;
  const lineNums = collectSelectedLineNumbers(view);
  if (lineNums.length === 0) return false;

  const changes: ChangeSpec[] = [];
  for (const ln of lineNums) {
    const line = state.doc.line(ln);
    const m = line.text.match(/^(#{1,6})\s+(.*)$/);
    const curLevel = m ? m[1].length : 0;
    const body = m ? m[2] : line.text;
    let nextLevel = curLevel;
    if (delta === -1) {
      if (curLevel === 0) nextLevel = 3;
      else if (curLevel > 1) nextLevel = curLevel - 1;
    } else {
      if (curLevel === 0) nextLevel = 0;
      else if (curLevel < 6) nextLevel = curLevel + 1;
      else nextLevel = 0;
    }
    const nextText = nextLevel === 0 ? body : `${'#'.repeat(nextLevel)} ${body}`;
    if (nextText !== line.text) {
      changes.push({ from: line.from, to: line.to, insert: nextText });
    }
  }
  if (changes.length > 0) {
    view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  }
  return true;
}

/** 切换选中各行的列表或引用前缀（自动剥除冲突前缀，多行有序列表按 `1. 2. 3.` 连续编号） */
export function toggleCmLinePrefix(
  view: EditorView,
  kind: 'bullet' | 'ordered' | 'task' | 'quote',
): boolean {
  const { state } = view;
  const lineNums = collectSelectedLineNumbers(view);
  if (lineNums.length === 0) return false;

  const matchOfKind = (text: string): boolean => {
    if (kind === 'task') return /^\s*[-*+]\s+\[[ xX]\]\s+/.test(text);
    if (kind === 'bullet') return /^\s*[-*+]\s+(?!\[[ xX]\]\s)/.test(text);
    if (kind === 'ordered') return /^\s*\d+[.)]\s+/.test(text);
    return /^\s*>\s?/.test(text);
  };

  const nonEmptyLines = lineNums.filter((ln) => state.doc.line(ln).text.trim().length > 0);
  const targets = nonEmptyLines.length > 0 ? nonEmptyLines : lineNums;
  const allMatched = targets.every((ln) => matchOfKind(state.doc.line(ln).text));

  const changes: ChangeSpec[] = [];
  let orderIndex = 1;

  for (const ln of lineNums) {
    const line = state.doc.line(ln);
    const indentMatch = line.text.match(/^(\s*)/);
    const indent = indentMatch ? indentMatch[1] : '';
    const rest = line.text.slice(indent.length);

    if (allMatched) {
      let stripped = rest;
      if (kind === 'task') stripped = rest.replace(/^[-*+]\s+\[[ xX]\]\s+/, '');
      else if (kind === 'bullet') stripped = rest.replace(/^[-*+]\s+/, '');
      else if (kind === 'ordered') stripped = rest.replace(/^\d+[.)]\s+/, '');
      else stripped = rest.replace(/^>\s?/, '');
      changes.push({ from: line.from, to: line.to, insert: `${indent}${stripped}` });
      continue;
    }

    if (nonEmptyLines.length > 0 && rest.trim().length === 0) {
      continue;
    }

    let cleaned = rest;
    if (kind !== 'quote') {
      // 列表类型之间互转时剥离旧列表标记
      cleaned = rest
        .replace(/^[-*+]\s+\[[ xX]\]\s+/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/^\d+[.)]\s+/, '');
    }

    let prefix = '- ';
    if (kind === 'ordered') {
      prefix = `${orderIndex}. `;
      orderIndex += 1;
    } else if (kind === 'task') {
      prefix = '- [ ] ';
    } else if (kind === 'quote') {
      prefix = '> ';
    }
    changes.push({ from: line.from, to: line.to, insert: `${indent}${prefix}${cleaned}` });
  }

  if (changes.length > 0) {
    view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
  }
  return true;
}

/** 在源码态切换光标所在任务清单行的勾选状态（`- [ ]` ⇄ `- [x]`）；非任务行返回 false 放行 */
export function toggleCmTaskCheckbox(view: EditorView): boolean {
  const { state } = view;
  const lineNums = collectSelectedLineNumbers(view);
  const taskChanges: ChangeSpec[] = [];

  for (const ln of lineNums) {
    const line = state.doc.line(ln);
    const m = line.text.match(/^(\s*[-*+]\s+\[)([ xX])(\]\s*.*)$/);
    if (!m) continue;
    const nextMark = m[2] === ' ' ? 'x' : ' ';
    taskChanges.push({
      from: line.from + m[1].length,
      to: line.from + m[1].length + 1,
      insert: nextMark,
    });
  }
  if (taskChanges.length === 0) return false;
  view.dispatch({ changes: taskChanges, scrollIntoView: true, userEvent: 'input.format' });
  return true;
}

/** 在源码态包裹或插入围栏代码块（空选区自动将光标置于语言标记处） */
export function toggleCmCodeBlock(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty) {
    const selected = state.sliceDoc(sel.from, sel.to);
    const wrapped = `\`\`\`\n${selected}\n\`\`\``;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert: wrapped },
      selection: { anchor: sel.from + 3 },
      scrollIntoView: true,
    });
    return true;
  }
  const line = state.doc.lineAt(sel.from);
  const needLeadBreak = line.text.trim().length > 0;
  const insertAt = needLeadBreak ? line.to : line.from;
  const snippet = needLeadBreak ? '\n```\n\n```' : '```\n\n```';
  const cursorOffset = needLeadBreak ? 4 : 3;
  view.dispatch({
    changes: { from: insertAt, to: insertAt, insert: snippet },
    selection: { anchor: insertAt + cursorOffset },
    scrollIntoView: true,
  });
  return true;
}

/** 在源码态插入块级数学公式（有选区时直接包裹选区内容） */
export function insertCmMathBlock(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const body = sel.empty ? 'E = mc^2' : state.sliceDoc(sel.from, sel.to).trim();
  const snippet = `$$\n${body}\n$$`;
  const bodyStart = sel.from + 3;
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: snippet },
    selection: { anchor: bodyStart, head: bodyStart + body.length },
    scrollIntoView: true,
  });
  return true;
}

/** 在源码态插入水平分割线 */
export function insertCmHorizontalRule(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.from);
  const prefix = line.text.trim().length > 0 ? '\n\n' : '';
  const snippet = `${prefix}---\n\n`;
  view.dispatch({
    changes: { from: line.to, to: line.to, insert: snippet },
    selection: { anchor: line.to + snippet.length },
    scrollIntoView: true,
  });
  return true;
}

/** 在源码态插入指定行列数的对齐 Markdown 表格 */
export function insertCmTable(view: EditorView, rows = 3, cols = 3): boolean {
  const safeCols = Math.max(1, Math.min(12, cols));
  const safeRows = Math.max(2, Math.min(20, rows));
  const header = `| ${Array.from({ length: safeCols }, (_, i) => `列 ${i + 1}`).join(' | ')} |`;
  const sep = `| ${Array.from({ length: safeCols }, () => '---').join(' | ')} |`;
  const bodyRows = Array.from(
    { length: safeRows - 1 },
    () => `| ${Array.from({ length: safeCols }, () => '   ').join(' | ')} |`,
  );
  const tableMd = [header, sep, ...bodyRows].join('\n');
  const { state } = view;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.from);
  const prefix = line.text.trim().length > 0 ? '\n\n' : '';
  const snippet = `${prefix}${tableMd}\n`;
  view.dispatch({
    changes: { from: line.to, to: line.to, insert: snippet },
    selection: { anchor: line.to + prefix.length + 2 },
    scrollIntoView: true,
  });
  return true;
}

/** 清除当前选区或当前行的常用行内与块级 Markdown 格式符号 */
export function clearCmFormatting(view: EditorView): boolean {
  const { state } = view;
  const trSpec = state.changeByRange((range) => {
    const targetFrom = range.empty ? state.doc.lineAt(range.from).from : range.from;
    const targetTo = range.empty ? state.doc.lineAt(range.from).to : range.to;
    const raw = state.sliceDoc(targetFrom, targetTo);
    const cleaned = raw
      .replace(/^(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm, '')
      .replace(/(\*\*|__|~~|==)(.+?)\1/g, '$2')
      .replace(/(\*|_)(?!\s)(.+?)(?<!\s)\1/g, '$2')
      .replace(/`([^`\n]+)`/g, '$1')
      .replace(/<\/?u>/gi, '')
      .replace(/\[([^\]]+)\]\([^)\n]+\)/g, '$1');
    return {
      changes: { from: targetFrom, to: targetTo, insert: cleaned },
      range: range.empty
        ? EditorSelection.cursor(targetFrom + cleaned.length)
        : EditorSelection.range(targetFrom, targetFrom + cleaned.length),
    };
  });
  view.dispatch(state.update(trSpec, { scrollIntoView: true, userEvent: 'input.format' }));
  return true;
}

/** 将当前选区覆盖的行向下完整复制一份 */
export function duplicateCmLines(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const startLine = state.doc.lineAt(sel.from);
  const endLine = state.doc.lineAt(sel.to);
  const blockText = state.sliceDoc(startLine.from, endLine.to);
  const insertPos = endLine.to;
  const inserted = `\n${blockText}`;
  const shift = blockText.length + 1;
  view.dispatch({
    changes: { from: insertPos, to: insertPos, insert: inserted },
    selection: { anchor: sel.from + shift, head: sel.to + shift },
    scrollIntoView: true,
  });
  return true;
}

/** 删除当前选区覆盖的整行（保持文档合法边界与光标位置） */
export function deleteCmLines(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const startLine = state.doc.lineAt(sel.from);
  const endLine = state.doc.lineAt(sel.to);
  let from = startLine.from;
  let to = endLine.to;
  if (to < state.doc.length) {
    to += 1;
  } else if (from > 0) {
    from -= 1;
  }
  const nextAnchor = Math.min(from, Math.max(0, state.doc.length - (to - from)));
  view.dispatch({
    changes: { from, to, insert: '' },
    selection: { anchor: nextAnchor },
    scrollIntoView: true,
  });
  return true;
}

/** 在源码态向上或向下跳转到相邻 ATX 标题行（自动跳过围栏代码块内部） */
export function jumpCmHeading(view: EditorView, delta: -1 | 1): boolean {
  const { doc, selection } = view.state;
  const curLineNum = doc.lineAt(selection.main.head).number;
  const headingLines: number[] = [];
  let inFence = false;
  for (let ln = 1; ln <= doc.lines; ln += 1) {
    const text = doc.line(ln).text;
    if (/^\s*(?:`{3,}|~{3,})/.test(text)) {
      inFence = !inFence;
      continue;
    }
    if (!inFence && /^#{1,6}\s+\S/.test(text)) {
      headingLines.push(ln);
    }
  }
  if (headingLines.length === 0) return false;

  let targetLine: number | undefined;
  if (delta < 0) {
    for (let i = headingLines.length - 1; i >= 0; i -= 1) {
      if (headingLines[i] < curLineNum) {
        targetLine = headingLines[i];
        break;
      }
    }
  } else {
    for (let i = 0; i < headingLines.length; i += 1) {
      if (headingLines[i] > curLineNum) {
        targetLine = headingLines[i];
        break;
      }
    }
  }
  if (targetLine === undefined) return false;
  const line = doc.line(targetLine);
  view.dispatch({
    selection: { anchor: line.from },
    effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
  });
  return true;
}

/** 在源码态插入 `[文本](url)` 链接模板并智能选中待填占位段（支持多选区） */
export function insertCmLinkTemplate(view: EditorView, zh: boolean): boolean {
  const { state } = view;
  const defaultLabel = zh ? '链接文字' : 'link text';
  const trSpec = state.changeByRange((range: SelectionRange) => {
    const selectedText = range.empty ? '' : state.sliceDoc(range.from, range.to);
    const isUrlSelected = /^https?:\/\/\S+$/i.test(selectedText.trim());
    const label = isUrlSelected ? defaultLabel : selectedText || defaultLabel;
    const url = isUrlSelected ? selectedText.trim() : 'url';
    const inserted = `[${label}](${url})`;
    const urlStart = range.from + label.length + 3;
    const nextRange = isUrlSelected
      ? EditorSelection.range(range.from + 1, range.from + 1 + label.length)
      : EditorSelection.range(urlStart, urlStart + url.length);
    return {
      changes: { from: range.from, to: range.to, insert: inserted },
      range: nextRange,
    };
  });
  view.dispatch(state.update(trSpec, { scrollIntoView: true, userEvent: 'input.format' }));
  return true;
}

/** 上下移动当前选区覆盖的整行（与所见即所得 `Alt+↑/↓` 保持一致手感） */
export function moveCmLinesByDelta(view: EditorView, delta: -1 | 1): boolean {
  const { state } = view;
  const sel = state.selection.main;
  const startLine = state.doc.lineAt(sel.from);
  const endLine = state.doc.lineAt(sel.to);
  if (delta < 0) {
    if (startLine.number <= 1) return false;
    const prevLine = state.doc.line(startLine.number - 1);
    const moving = state.sliceDoc(startLine.from, endLine.to);
    const replacement = `${moving}\n${prevLine.text}`;
    const shift = prevLine.text.length + 1;
    view.dispatch({
      changes: { from: prevLine.from, to: endLine.to, insert: replacement },
      selection: { anchor: sel.from - shift, head: sel.to - shift },
      scrollIntoView: true,
    });
    return true;
  }
  if (endLine.number >= state.doc.lines) return false;
  const nextLine = state.doc.line(endLine.number + 1);
  const moving = state.sliceDoc(startLine.from, endLine.to);
  const replacement = `${nextLine.text}\n${moving}`;
  const shift = nextLine.text.length + 1;
  view.dispatch({
    changes: { from: startLine.from, to: nextLine.to, insert: replacement },
    selection: { anchor: sel.from + shift, head: sel.to + shift },
    scrollIntoView: true,
  });
  return true;
}

/** 统一分发严格对齐 Typora 原生键位的编辑器快捷键动作至 CodeMirror 6 源码视图 */
export function executeCmShortcutAction(
  view: EditorView,
  action: DocEditorShortcutAction,
  zh: boolean,
): boolean {
  if (action === 'bold') return toggleCmInlineWrap(view, '**');
  if (action === 'italic') return toggleCmInlineWrap(view, '*');
  if (action === 'underline') return toggleCmInlineWrap(view, '<u>', '</u>');
  if (action === 'strike') return toggleCmInlineWrap(view, '~~');
  if (action === 'code') return toggleCmInlineWrap(view, '`');
  if (action === 'link') return insertCmLinkTemplate(view, zh);
  if (action === 'clearFormat') return clearCmFormatting(view);
  if (action === 'paragraph') return toggleCmHeading(view, 0);
  if (action === 'heading1') return toggleCmHeading(view, 1);
  if (action === 'heading2') return toggleCmHeading(view, 2);
  if (action === 'heading3') return toggleCmHeading(view, 3);
  if (action === 'heading4') return toggleCmHeading(view, 4);
  if (action === 'heading5') return toggleCmHeading(view, 5);
  if (action === 'heading6') return toggleCmHeading(view, 6);
  if (action === 'headingPromote') return stepCmHeading(view, -1);
  if (action === 'headingDemote') return stepCmHeading(view, 1);
  if (action === 'orderedList') return toggleCmLinePrefix(view, 'ordered');
  if (action === 'bulletList') return toggleCmLinePrefix(view, 'bullet');
  if (action === 'taskList') return toggleCmLinePrefix(view, 'task');
  if (action === 'toggleTaskCheck') return toggleCmTaskCheckbox(view);
  if (action === 'blockquote') return toggleCmLinePrefix(view, 'quote');
  if (action === 'codeBlock') return toggleCmCodeBlock(view);
  if (action === 'mathBlock') return insertCmMathBlock(view);
  if (action === 'table') return insertCmTable(view, 3, 3);
  if (action === 'moveBlockUp') return moveCmLinesByDelta(view, -1);
  if (action === 'moveBlockDown') return moveCmLinesByDelta(view, 1);
  if (action === 'duplicateBlock') return duplicateCmLines(view);
  if (action === 'deleteBlock') return deleteCmLines(view);
  if (action === 'prevHeading') return jumpCmHeading(view, -1);
  if (action === 'nextHeading') return jumpCmHeading(view, 1);
  return false;
}

/** 扫描并修正包含 `pivotLineNum` 所在连续列表块内同缩进层级的有序列表序号（1. 2. 3.） */
function buildOrderedListRenumberChanges(
  doc: EditorView['state']['doc'],
  pivotLineNum: number,
  targetIndent: string,
): ChangeSpec[] {
  const isListOrIndented = (text: string): boolean =>
    /^\s*(?:[-*+]|\d+\.)\s+/.test(text) || /^\s{2,}\S/.test(text);

  let startLn = pivotLineNum;
  while (startLn > 1 && isListOrIndented(doc.line(startLn - 1).text)) {
    startLn -= 1;
  }
  let endLn = pivotLineNum;
  while (endLn < doc.lines && isListOrIndented(doc.line(endLn + 1).text)) {
    endLn += 1;
  }

  const changes: ChangeSpec[] = [];
  let seq = 1;
  for (let ln = startLn; ln <= endLn; ln += 1) {
    const line = doc.line(ln);
    const m = line.text.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (!m) {
      // 遇到更浅缩进的非有序行则重置本层序号计数
      const leadIndentMatch = line.text.match(/^(\s*)/);
      const leadIndent = leadIndentMatch ? leadIndentMatch[1] : '';
      if (leadIndent.length <= targetIndent.length && line.text.trim().length > 0) {
        seq = 1;
      }
      continue;
    }
    if (m[1] === targetIndent) {
      const expected = String(seq);
      if (m[2] !== expected) {
        changes.push({
          from: line.from + m[1].length,
          to: line.from + m[1].length + m[2].length,
          insert: expected,
        });
      }
      seq += 1;
    } else if (m[1].length < targetIndent.length) {
      seq = 1;
    }
  }
  return changes;
}

/**
 * CodeMirror 6 智能列表回车处理（对标 MarkEdit-smart-list）：
 * - 列表项末尾/中间回车自动延续同缩进前缀（有序列表自动递增并重算后续编号，待办续接 `- [ ] `）；
 * - 空列表项直接回车自动剥离列表标记退回普通空行。
 */
export function handleCmSmartListEnter(view: EditorView): boolean {
  const { state } = view;
  if (state.selection.ranges.length !== 1 || !state.selection.main.empty) return false;
  const pos = state.selection.main.from;
  const line = state.doc.lineAt(pos);
  const beforeCursor = line.text.slice(0, pos - line.from);
  const afterCursor = line.text.slice(pos - line.from);

  // 1. 任务清单行
  const taskMatch = line.text.match(/^(\s*)([-*+])\s+\[([ xX])\]\s(.*)$/);
  if (taskMatch) {
    const [, indent, bullet, , body] = taskMatch;
    const prefixLen = indent.length + bullet.length + 6;
    if (pos - line.from < prefixLen) return false;
    if (body.trim() === '' && afterCursor.trim() === '') {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
      return true;
    }
    const nextPrefix = `\n${indent}${bullet} [ ] `;
    view.dispatch({
      changes: { from: pos, to: pos, insert: nextPrefix },
      selection: { anchor: pos + nextPrefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 2. 无序列表行
  const bulletMatch = line.text.match(/^(\s*)([-*+])\s(.*)$/);
  if (bulletMatch) {
    const [, indent, bullet, body] = bulletMatch;
    const prefixLen = indent.length + bullet.length + 1;
    if (pos - line.from < prefixLen) return false;
    if (body.trim() === '' && afterCursor.trim() === '') {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
      return true;
    }
    const nextPrefix = `\n${indent}${bullet} `;
    view.dispatch({
      changes: { from: pos, to: pos, insert: nextPrefix },
      selection: { anchor: pos + nextPrefix.length },
      scrollIntoView: true,
    });
    return true;
  }

  // 3. 有序列表行（自动递增并重算同级后续编号）
  const orderedMatch = line.text.match(/^(\s*)(\d+)\.\s(.*)$/);
  if (orderedMatch) {
    const [, indent, numStr, body] = orderedMatch;
    const prefixLen = indent.length + numStr.length + 2;
    if (pos - line.from < prefixLen) return false;
    if (body.trim() === '' && afterCursor.trim() === '' && beforeCursor.length === prefixLen) {
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: '' },
        selection: { anchor: line.from },
        scrollIntoView: true,
      });
      return true;
    }
    const nextNum = Number.parseInt(numStr, 10) + 1;
    const nextPrefix = `\n${indent}${nextNum}. `;
    view.dispatch({
      changes: { from: pos, to: pos, insert: nextPrefix },
      selection: { anchor: pos + nextPrefix.length },
      scrollIntoView: true,
    });
    const renumChanges = buildOrderedListRenumberChanges(
      view.state.doc,
      view.state.doc.lineAt(view.state.selection.main.from).number,
      indent,
    );
    if (renumChanges.length > 0) {
      view.dispatch({ changes: renumChanges });
    }
    return true;
  }

  return false;
}

/** CodeMirror 6 列表行智能缩进与反缩进（增减 2 空格并自动重排同层级有序列表序号） */
export function handleCmSmartListIndent(view: EditorView, outdent: boolean): boolean {
  const { state } = view;
  const lineNums = collectSelectedLineNumbers(view);
  if (lineNums.length === 0) return false;
  const allListLines = lineNums.every((ln) =>
    /^\s*(?:[-*+]|\d+\.)\s+/.test(state.doc.line(ln).text),
  );
  if (!allListLines) return false;

  const changes: ChangeSpec[] = [];
  const touchedIndents = new Set<string>();
  for (const ln of lineNums) {
    const line = state.doc.line(ln);
    const oldIndentMatch = line.text.match(/^(\s*)/);
    const oldIndent = oldIndentMatch ? oldIndentMatch[1] : '';
    touchedIndents.add(oldIndent);
    if (!outdent) {
      changes.push({ from: line.from, to: line.from, insert: '  ' });
      touchedIndents.add(`${oldIndent}  `);
    } else if (line.text.startsWith('  ')) {
      changes.push({ from: line.from, to: line.from + 2, insert: '' });
      touchedIndents.add(oldIndent.slice(2));
    } else if (line.text.startsWith('\t')) {
      changes.push({ from: line.from, to: line.from + 1, insert: '' });
      touchedIndents.add(oldIndent.slice(1));
    }
  }
  if (changes.length === 0) return true;
  view.dispatch({ changes, scrollIntoView: true });

  // 缩进变更后重排涉及层级的有序列表序号
  const pivotLn = lineNums[0];
  for (const ind of touchedIndents) {
    const renum = buildOrderedListRenumberChanges(view.state.doc, pivotLn, ind);
    if (renum.length > 0) {
      view.dispatch({ changes: renum });
    }
  }
  return true;
}

/**
 * 原生轻量多光标命令（`Mod+D` 逐个选中下一个相同词，零新增第三方包）：
 * - 光标无选区时先选中当前光标所在词；
 * - 已有选区时向后循环搜索下一处尚未选中的完全匹配并追加为新光标选区。
 */
export function selectNextCmOccurrence(view: EditorView): boolean {
  const { state } = view;
  const ranges = state.selection.ranges;
  const main = state.selection.main;

  if (main.empty) {
    const wordRange = state.wordAt(main.from);
    if (!wordRange) return false;
    view.dispatch({
      selection: EditorSelection.single(wordRange.from, wordRange.to),
      scrollIntoView: true,
    });
    return true;
  }

  const needle = state.sliceDoc(main.from, main.to);
  if (!needle) return false;
  const fullText = state.doc.toString();
  const lastRange = ranges[ranges.length - 1];

  const isAlreadySelected = (from: number, to: number): boolean =>
    ranges.some((r) => r.from === from && r.to === to);

  // 先从最后一个选区之后搜索，未命中则回绕从文档头部搜索
  let foundAt = fullText.indexOf(needle, lastRange.to);
  while (foundAt !== -1 && isAlreadySelected(foundAt, foundAt + needle.length)) {
    foundAt = fullText.indexOf(needle, foundAt + 1);
  }
  if (foundAt === -1) {
    foundAt = fullText.indexOf(needle, 0);
    while (foundAt !== -1 && foundAt < lastRange.to && isAlreadySelected(foundAt, foundAt + needle.length)) {
      foundAt = fullText.indexOf(needle, foundAt + 1);
    }
    if (foundAt !== -1 && isAlreadySelected(foundAt, foundAt + needle.length)) {
      foundAt = -1;
    }
  }
  if (foundAt === -1) return true;

  const nextRange = EditorSelection.range(foundAt, foundAt + needle.length);
  view.dispatch({
    selection: EditorSelection.create([...ranges, nextRange], ranges.length),
    effects: EditorView.scrollIntoView(nextRange.from, { y: 'nearest' }),
  });
  return true;
}

/** 多光标状态下按 `Escape` 收拢回单个主光标 */
export function collapseCmMultipleCursors(view: EditorView): boolean {
  const { selection } = view.state;
  if (selection.ranges.length <= 1) return false;
  const main = selection.main;
  view.dispatch({
    selection: EditorSelection.single(main.anchor, main.head),
  });
  return true;
}

/**
 * 判断 CodeMirror 6 指定偏移是否处于围栏代码块（```/~~~）或反引号行内代码内部，
 * 供选字贴链与 `[[` 双链补全避开代码正文，避免误触。
 */
export function isCmPosInCodeContext(
  doc: EditorView['state']['doc'],
  pos: number,
  options?: { includeInlineCode?: boolean },
): boolean {
  const safePos = Math.max(0, Math.min(doc.length, pos));
  const targetLine = doc.lineAt(safePos);
  let activeFenceChar: '`' | '~' | null = null;
  let activeFenceLen = 0;

  for (let ln = 1; ln <= targetLine.number; ln += 1) {
    const text = doc.line(ln).text;
    const fenceMatch = text.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0] as '`' | '~';
      if (!activeFenceChar) {
        activeFenceChar = ch;
        activeFenceLen = marker.length;
        if (ln === targetLine.number) return true;
        continue;
      }
      if (ch === activeFenceChar && marker.length >= activeFenceLen && text.trim() === marker) {
        if (ln === targetLine.number) return true;
        activeFenceChar = null;
        activeFenceLen = 0;
        continue;
      }
    }
  }
  if (activeFenceChar !== null) return true;

  if (options?.includeInlineCode) {
    const before = targetLine.text.slice(0, safePos - targetLine.from);
    let i = 0;
    let openTickLen = 0;
    while (i < before.length) {
      if (before[i] === '\\') {
        i += 2;
        continue;
      }
      if (before[i] === '`') {
        let j = i;
        while (j < before.length && before[j] === '`') j += 1;
        const runLen = j - i;
        if (openTickLen === 0) {
          openTickLen = runLen;
        } else if (runLen === openTickLen) {
          openTickLen = 0;
        }
        i = j;
        continue;
      }
      i += 1;
    }
    if (openTickLen > 0) return true;
  }
  return false;
}

/** 源码态选中文字粘贴合法 URL 时自动包裹为 `[选中文字](url)` 链接（自动跳过围栏代码块） */
export function tryCmSmartUrlPaste(view: EditorView, rawPlain: string): boolean {
  const safeUrl = isPlainSingleHttpUrl(rawPlain);
  if (!safeUrl) return false;
  const { state } = view;
  const hasNonEmpty = state.selection.ranges.some((r) => !r.empty);
  if (!hasNonEmpty) return false;
  if (isCmPosInCodeContext(state.doc, state.selection.main.from)) return false;

  const trSpec = state.changeByRange((range) => {
    if (range.empty) {
      return {
        changes: { from: range.from, to: range.to, insert: safeUrl },
        range: EditorSelection.cursor(range.from + safeUrl.length),
      };
    }
    const selected = state.sliceDoc(range.from, range.to);
    // 若选区本身已是网址则直接替换，避免套娃链接
    if (isPlainSingleHttpUrl(selected)) {
      return {
        changes: { from: range.from, to: range.to, insert: safeUrl },
        range: EditorSelection.cursor(range.from + safeUrl.length),
      };
    }
    const mdLink = `[${selected}](${safeUrl})`;
    return {
      changes: { from: range.from, to: range.to, insert: mdLink },
      range: EditorSelection.cursor(range.from + mdLink.length),
    };
  });
  view.dispatch(state.update(trSpec, { scrollIntoView: true, userEvent: 'input.paste' }));
  return true;
}
