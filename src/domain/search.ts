import {
  isActive,
  type Attachment,
  type ViewKey,
  type WorkspaceData,
} from './types';
import { markdownToPlainText } from './markdown';
import { isStickyEmpty } from './stickies';
import { getTaskDisplayTitle } from './taskContent';

export interface SearchHit {
  id: string;
  kind: 'task' | 'project' | 'note' | 'sticky';
  view: ViewKey;
  entityId: string;
  title: string;
  subtitle: string;
  matchedAttachment?: string;
}

const MARKDOWN_SYNTAX_HINT_RE = /[*_`#[\]()>~!-]/;

/** 在附件列表中检索命中关键字的附件名或链接 */
function findMatchingAttachment(atts: Attachment[] | undefined, q: string): string | undefined {
  if (!atts || !atts.length) return undefined;
  const hit = atts.find(
    (a) =>
      a.name.toLowerCase().includes(q) ||
      (a.url && a.url.toLowerCase().includes(q)),
  );
  return hit ? hit.name : undefined;
}

/** 跨模块即时搜索：单遍遍历任务统计并惰性解析 Markdown 纯文本，降低长列表检索开销 */
export function searchWorkspace(data: WorkspaceData, rawQuery: string, limit = 30): SearchHit[] {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];

  const hits: SearchHit[] = [];
  const projects = data.projects.filter(isActive);
  const projMap = new Map(projects.map((p) => [p.id, p.name]));
  const taskCountByProj = new Map<string, number>();

  for (const t of data.tasks) {
    if (!isActive(t)) continue;
    if (t.projectId) {
      taskCountByProj.set(t.projectId, (taskCountByProj.get(t.projectId) || 0) + 1);
    }
    const attHit = findMatchingAttachment(t.attachments, q);
    const projName = t.projectId ? projMap.get(t.projectId) || '' : '';
    if (
      t.title.toLowerCase().includes(q) ||
      t.note.toLowerCase().includes(q) ||
      projName.toLowerCase().includes(q) ||
      attHit
    ) {
      let scheduleLabel = t.due || t.startDate || '';
      if (t.startDate && t.due && t.startDate !== t.due) {
        scheduleLabel = `${t.startDate} → ${t.due}`;
      }
      hits.push({
        id: `task:${t.id}`,
        kind: 'task',
        view: 'tasks',
        entityId: t.id,
        title: getTaskDisplayTitle(t),
        subtitle: [scheduleLabel, projName].filter(Boolean).join(' · '),
        matchedAttachment: attHit,
      });
    }
  }

  for (const p of projects) {
    if (p.name.toLowerCase().includes(q)) {
      const cnt = taskCountByProj.get(p.id) || 0;
      hits.push({
        id: `project:${p.id}`,
        kind: 'project',
        view: 'projects',
        entityId: p.id,
        title: p.name,
        subtitle: cnt > 0 ? `${cnt} tasks` : '',
      });
    }
  }

  for (const n of data.notes) {
    if (!isActive(n)) continue;
    const attHit = findMatchingAttachment(n.attachments, q);
    const tagStr = n.tags.join(' ');
    const rawMatched =
      n.text.toLowerCase().includes(q) || tagStr.toLowerCase().includes(q) || Boolean(attHit);
    let plain: string | null = null;
    let matched = rawMatched;
    if (!matched && MARKDOWN_SYNTAX_HINT_RE.test(n.text)) {
      plain = markdownToPlainText(n.text);
      matched = plain.toLowerCase().includes(q);
    }
    if (matched) {
      const resolvedPlain = plain ?? markdownToPlainText(n.text);
      const firstLine = resolvedPlain.split(/\r?\n/)[0] || resolvedPlain || n.text;
      hits.push({
        id: `note:${n.id}`,
        kind: 'note',
        view: 'notes',
        entityId: n.id,
        title: firstLine.slice(0, 80),
        subtitle: n.tags.map((x) => `#${x}`).join(' '),
        matchedAttachment: attHit,
      });
    }
  }

  for (const s of data.stickies || []) {
    if (!isActive(s) || isStickyEmpty(s)) continue;
    const content = s.content || '';
    const rawMatched =
      s.title.toLowerCase().includes(q) || content.toLowerCase().includes(q);
    let plain: string | null = null;
    let matched = rawMatched;
    if (!matched && MARKDOWN_SYNTAX_HINT_RE.test(content)) {
      plain = markdownToPlainText(content);
      matched = plain.toLowerCase().includes(q);
    }
    if (matched) {
      const resolvedPlain = plain ?? markdownToPlainText(content);
      const lines = resolvedPlain
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const displayTitle = s.title.trim() || lines[0] || 'Sticky Note';
      const subtitle = s.title.trim()
        ? lines.join(' · ').slice(0, 80)
        : lines.slice(1).join(' · ').slice(0, 80);
      hits.push({
        id: `sticky:${s.id}`,
        kind: 'sticky',
        view: 'stickies',
        entityId: s.id,
        title: displayTitle.slice(0, 80),
        subtitle,
      });
    }
  }

  return hits.slice(0, limit);
}
