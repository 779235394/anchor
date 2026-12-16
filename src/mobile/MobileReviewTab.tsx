import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  Lightbulb,
  Loader2,
} from 'lucide-react';
import { isActive, type Lang, type WorkspaceData } from '@/domain/types';
import {
  computeReview,
  generateReviewMarkdown,
  resolveReviewDocTarget,
  resolveReviewPeriod,
  type ReviewGranularity,
} from '@/domain/review';
import {
  getBaseName,
  resolveUniqueDocRelPath,
  stripMdExtension,
  type DocEntry,
} from '@/domain/docs';
import { parseLocalDate, shiftDate } from '@/domain/date';
import { markdownToPlainText } from '@/domain/markdown';
import { getTaskDisplayTitle } from '@/domain/taskContent';
import { formatMobileApiError, mobileApi } from './api';

interface HeatmapDayCell {
  ymd: string;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
}

/** 构造移动端复盘热力日历格子（近 28 天或当期月日格，按每日完成待办数划分 5 级水深） */
function buildMobileHeatmapDays(
  workspace: WorkspaceData,
  granularity: ReviewGranularity,
  startDate: string,
  endDate: string,
): HeatmapDayCell[] {
  const counts = new Map<string, number>();
  for (const t of workspace.tasks) {
    if (!isActive(t)) continue;
    if (!(t.done || t.status === 'done')) continue;
    const ts = t.doneAt || t.updatedAt;
    if (!ts) continue;
    const d = new Date(ts);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const day = `${y}-${m}-${dd}`;
    counts.set(day, (counts.get(day) || 0) + 1);
  }

  let rangeStart = startDate;
  let rangeEnd = endDate;
  const spanDays =
    Math.round(
      (parseLocalDate(endDate).getTime() - parseLocalDate(startDate).getTime()) / 86_400_000,
    ) + 1;
  if (granularity === 'day' || spanDays < 14) {
    rangeStart = shiftDate(endDate, -27);
    rangeEnd = endDate;
  } else if (spanDays > 42) {
    rangeStart = shiftDate(endDate, -34);
    rangeEnd = endDate;
  }

  const raw: Array<{ ymd: string; count: number }> = [];
  let cur = rangeStart;
  let maxCount = 0;
  while (cur <= rangeEnd && raw.length < 42) {
    const c = counts.get(cur) || 0;
    if (c > maxCount) maxCount = c;
    raw.push({ ymd: cur, count: c });
    cur = shiftDate(cur, 1);
  }

  return raw.map((item) => {
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (item.count > 0 && maxCount > 0) {
      const ratio = item.count / maxCount;
      if (ratio >= 0.75) {
        level = 4;
      } else if (ratio >= 0.5) {
        level = 3;
      } else if (ratio >= 0.25) {
        level = 2;
      } else {
        level = 1;
      }
    }
    return { ymd: item.ymd, count: item.count, level };
  });
}

/** 按 5 级水深返回热力格填充颜色 */
function heatmapFill(level: 0 | 1 | 2 | 3 | 4): string {
  if (level === 0) return 'var(--bg-subtle)';
  if (level === 1) return 'color-mix(in srgb, var(--accent) 22%, transparent)';
  if (level === 2) return 'color-mix(in srgb, var(--accent) 44%, transparent)';
  if (level === 3) return 'color-mix(in srgb, var(--accent) 70%, transparent)';
  return 'var(--accent)';
}

interface MobileReviewTabProps {
  lang: Lang;
  today: string;
  workspace: WorkspaceData;
  docsTree: DocEntry[];
  onRefreshDocsTree: () => Promise<void>;
  onOpenDocInKnowledge: (relPath: string) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const GRANULARITIES: Array<{ key: ReviewGranularity; zh: string; en: string }> = [
  { key: 'day', zh: '日', en: 'Day' },
  { key: 'week', zh: '周', en: 'Week' },
  { key: 'month', zh: '月', en: 'Month' },
  { key: 'year', zh: '年', en: 'Year' },
  { key: 'custom', zh: '自定义', en: 'Custom' },
];

export function MobileReviewTab({
  lang,
  today,
  workspace,
  docsTree,
  onRefreshDocsTree,
  onOpenDocInKnowledge,
  onToast,
}: MobileReviewTabProps) {
  const zh = lang !== 'en';

  const [granularity, setGranularity] = useState<ReviewGranularity>('week');
  const [offset, setOffset] = useState(0);
  const [customStart, setCustomStart] = useState(() => shiftDate(today, -6));
  const [customEnd, setCustomEnd] = useState(today);
  const [copied, setCopied] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);
  const prevTodayRef = useRef(today);

  // 跨午夜时若自定义区间结束日紧跟旧今天，自动前移至新的今天
  useEffect(() => {
    if (prevTodayRef.current !== today) {
      const oldToday = prevTodayRef.current;
      prevTodayRef.current = today;
      setCustomEnd((cur) => (cur === oldToday ? today : cur));
    }
  }, [today]);

  const period = useMemo(
    () =>
      resolveReviewPeriod({
        granularity,
        today,
        offset,
        customStart,
        customEnd,
        lang,
      }),
    [granularity, today, offset, customStart, customEnd, lang],
  );

  const review = useMemo(
    () => computeReview(workspace, period, today, docsTree),
    [workspace, period, today, docsTree],
  );

  const heatmapDays = useMemo(
    () => buildMobileHeatmapDays(workspace, granularity, period.startDate, period.endDate),
    [workspace, granularity, period.startDate, period.endDate],
  );

  const handleCopyMarkdown = async () => {
    const md = generateReviewMarkdown(review, workspace, today, lang);
    try {
      await navigator.clipboard.writeText(md);
      setCopied(true);
      onToast(zh ? '已复制复盘 Markdown 报告' : 'Review Markdown copied', 'ok');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onToast(zh ? '复制失败' : 'Copy failed', 'err');
    }
  };

  const handleSaveToKnowledge = async () => {
    setSavingDoc(true);
    try {
      const md = generateReviewMarkdown(review, workspace, today, lang);
      const { folderRelPath, baseTitle } = resolveReviewDocTarget(period, lang);
      const { relPath } = resolveUniqueDocRelPath(
        docsTree.filter((e) => !e.isDir).map((e) => e.relPath),
        folderRelPath,
        baseTitle,
      );
      await mobileApi.writeDocFile({ relPath, content: md });
      await onRefreshDocsTree();
      onToast(zh ? `已存为文档：${relPath}` : `Saved as doc: ${relPath}`, 'ok');
      onOpenDocInKnowledge(relPath);
    } catch (err) {
      onToast(formatMobileApiError(err, lang), 'err');
    } finally {
      setSavingDoc(false);
    }
  };

  return (
    <div className="h-full flex flex-col">
      {/* Granularity & Period Switcher */}
      <div
        className="px-4 pt-2.5 pb-3 space-y-2.5 shrink-0 m-glass-bar"
        style={{
          borderBottom: '1px solid var(--hairline-soft)',
        }}
      >
        <div className="grid grid-cols-5 p-[3px] rounded-[11px] ap-lg ap-lg-field">
          {GRANULARITIES.map((g) => {
            const active = granularity === g.key;
            return (
              <button
                key={g.key}
                type="button"
                onClick={() => {
                  setGranularity(g.key);
                  setOffset(0);
                }}
                className={`py-1.5 rounded-[8px] text-[12.5px] font-semibold transition-colors ${active ? 'ap-lg ap-lg-lens' : ''}`}
                style={{
                  color: active ? 'var(--text-1)' : 'var(--text-3)',
                }}
              >
                {zh ? g.zh : g.en}
              </button>
            );
          })}
        </div>

        {granularity === 'custom' ? (
          <div className="grid grid-cols-2 gap-2">
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="ap-input text-[12.5px]"
            />
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="ap-input text-[12.5px]"
            />
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setOffset((o) => o - 1)}
              className="p-1.5 rounded-[8px]"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
              aria-label={zh ? '上一周期' : 'Previous period'}
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="text-center min-w-0 flex-1">
              <div className="text-[14px] font-semibold truncate" style={{ color: 'var(--text-1)' }}>
                {period.label}
              </div>
              <div className="text-[11px] ap-din" style={{ color: 'var(--text-3)' }}>
                {period.startDate} ~ {period.endDate}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOffset((o) => o + 1)}
              className="p-1.5 rounded-[8px]"
              style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
              aria-label={zh ? '下一周期' : 'Next period'}
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            className="py-2 px-3 rounded-[10px] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {zh ? '复制 Markdown' : 'Copy Markdown'}
          </button>
          <button
            type="button"
            disabled={savingDoc}
            onClick={() => void handleSaveToKnowledge()}
            className="ap-btn-primary py-2 px-3 rounded-[10px] text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5"
          >
            {savingDoc ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookOpen className="w-3.5 h-3.5" />}
            {zh ? '存为文档' : 'Save as Doc'}
          </button>
        </div>
      </div>

      {/* Scrollable Review Details（航海日志：仪表读数条 + 月热力日历 + 明细） */}
      <div className="flex-1 overflow-y-auto m-scroll px-4 py-3 pb-28 space-y-3.5">
        {/* Horizontal Instrument Gauge Strip */}
        <div
          className="rounded-[14px] grid grid-cols-4 overflow-hidden"
          style={{
            background: 'var(--surface)',
            border: '0.5px solid var(--line)',
          }}
        >
          {[
            {
              label: zh ? '完成' : 'Done',
              val: review.personal.doneCount,
              barPct: Math.min(100, Math.max(8, review.personal.completionRate)),
              color: 'var(--accent)',
            },
            {
              label: zh ? '文档' : 'Docs',
              val: review.personal.docsCount,
              barPct: Math.min(100, review.personal.docsCount > 0 ? 60 : 8),
              color: 'var(--status-green)',
            },
            {
              label: zh ? '灵感' : 'Notes',
              val: review.personal.notesCount,
              barPct: Math.min(100, review.personal.notesCount > 0 ? 55 : 8),
              color: 'var(--status-orange)',
            },
            {
              label: zh ? '阻滞' : 'Blockers',
              val: review.blockers.totalCount,
              barPct: Math.min(100, review.blockers.totalCount > 0 ? 75 : 8),
              color: review.blockers.totalCount > 0 ? 'var(--status-red)' : 'var(--text-3)',
            },
          ].map((gauge, idx) => (
            <div
              key={gauge.label}
              className="px-2.5 py-3 flex flex-col justify-between"
              style={{
                borderLeft: idx > 0 ? '0.5px solid var(--hairline-soft)' : 'none',
              }}
            >
              <div className="ap-din text-[24px] font-bold leading-none" style={{ color: gauge.color }}>
                {gauge.val}
              </div>
              <div className="mt-1.5 text-[11px] font-medium truncate" style={{ color: 'var(--text-3)' }}>
                {gauge.label}
              </div>
              <div className="mt-2 h-[3px] w-full rounded-full overflow-hidden" style={{ background: 'var(--bg-subtle)' }}>
                <div
                  className="h-full rounded-full"
                  style={{ width: `${gauge.barPct}%`, background: gauge.color }}
                />
              </div>
            </div>
          ))}
        </div>

        {/* SVG Heatmap Calendar（基于完成记录的 5 级水深热力日历） */}
        <div
          className="rounded-[14px] p-3.5 space-y-2.5"
          style={{
            background: 'var(--surface)',
            border: '0.5px solid var(--line)',
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
              {zh ? '完成热力日历' : 'Completion Heatmap'}
            </span>
            <span className="text-[11.5px] ap-din" style={{ color: 'var(--text-3)' }}>
              {zh
                ? `完成率 ${review.personal.completionRate}% · 新建 ${review.personal.createdCount}`
                : `${review.personal.completionRate}% · ${review.personal.createdCount} new`}
            </span>
          </div>
          {(() => {
            const cols = 7;
            const cellSize = 36;
            const gap = 5;
            const rowCount = Math.ceil(heatmapDays.length / cols);
            const width = cols * cellSize + (cols - 1) * gap;
            const height = rowCount * cellSize + Math.max(0, rowCount - 1) * gap;
            return (
              <svg
                viewBox={`0 0 ${width} ${height}`}
                className="w-full h-auto block"
                role="img"
                aria-label={zh ? '周期完成热力日历' : 'Completion heatmap'}
              >
                {heatmapDays.map((cell, idx) => {
                  const col = idx % cols;
                  const row = Math.floor(idx / cols);
                  const x = col * (cellSize + gap);
                  const y = row * (cellSize + gap);
                  const dayNum = cell.ymd.slice(8);
                  const textFill = cell.level >= 3 ? 'var(--accent-ink)' : 'var(--text-3)';
                  return (
                    <g key={cell.ymd}>
                      <rect
                        x={x}
                        y={y}
                        width={cellSize}
                        height={cellSize}
                        rx={7}
                        fill={heatmapFill(cell.level)}
                      />
                      <text
                        x={x + cellSize / 2}
                        y={y + cellSize / 2 + 4}
                        textAnchor="middle"
                        className="ap-din"
                        fontSize="11"
                        fontWeight={cell.count > 0 ? '700' : '500'}
                        fill={textFill}
                      >
                        {dayNum}
                      </text>
                      <title>
                        {cell.ymd}: {cell.count}
                      </title>
                    </g>
                  );
                })}
              </svg>
            );
          })()}
        </div>

        {/* Project Effort Bars */}
        {review.personal.effortByProject.length > 0 && (
          <div className="ap-card p-3.5 space-y-2.5">
            <div className="text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
              {zh ? '项目精力分布' : 'Effort by Project'}
            </div>
            <div className="space-y-2">
              {review.personal.effortByProject.map((item) => (
                <div key={item.projectId} className="space-y-1">
                  <div className="flex items-center justify-between text-[12px]">
                    <span style={{ color: 'var(--text-2)' }}>
                      {item.name || (zh ? '未归类' : 'Uncategorized')}
                    </span>
                    <span className="ap-din" style={{ color: 'var(--text-3)' }}>
                      {item.count} ({item.share}%)
                    </span>
                  </div>
                  <div
                    className="h-1 rounded-full overflow-hidden"
                    style={{ background: 'var(--bg-subtle)' }}
                  >
                    <div
                      className="h-full rounded-full ap-progress-bar"
                      style={{ width: `${item.share}%`, background: 'var(--accent)' }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Completed Tasks */}
        <div className="ap-card p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
            <CheckCircle2 className="w-4 h-4" style={{ color: 'var(--status-green)' }} />
            {zh
              ? `已完成待办（${review.personal.doneTasks.length}）`
              : `Completed Tasks (${review.personal.doneTasks.length})`}
          </div>
          {review.personal.doneTasks.length === 0 ? (
            <div className="text-[12.5px]" style={{ color: 'var(--text-3)' }}>
              {zh ? '该周期暂无已完成待办' : 'No completed tasks in this period'}
            </div>
          ) : (
            <div className="space-y-1.5">
              {review.personal.doneTasks.map((t) => (
                <div
                  key={t.id}
                  className="text-[13px] flex items-start gap-1.5"
                  style={{ color: 'var(--text-2)' }}
                >
                  <span className="font-semibold shrink-0 ap-din" style={{ color: 'var(--text-3)' }}>
                    P{t.prio}
                  </span>
                  <span className="flex-1 break-words">{getTaskDisplayTitle(t, lang)}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Docs Updated */}
        {review.personal.docs.length > 0 && (
          <div className="ap-card p-3.5 space-y-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
              <FileText className="w-4 h-4" style={{ color: 'var(--accent)' }} />
              {zh
                ? `知识库更新（${review.personal.docs.length}）`
                : `Docs Updated (${review.personal.docs.length})`}
            </div>
            <div className="space-y-1.5">
              {review.personal.docs.map((d) => (
                <button
                  key={d.relPath}
                  type="button"
                  onClick={() => onOpenDocInKnowledge(d.relPath)}
                  className="w-full text-left text-[13px] truncate block"
                  style={{ color: 'var(--accent)' }}
                >
                  {stripMdExtension(getBaseName(d.relPath))}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Notes Captured */}
        {review.personal.notes.length > 0 && (
          <div className="ap-card p-3.5 space-y-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--text-1)' }}>
              <Lightbulb className="w-4 h-4" style={{ color: 'var(--status-orange)' }} />
              {zh
                ? `周期灵感（${review.personal.notes.length}）`
                : `Notes Captured (${review.personal.notes.length})`}
            </div>
            <div className="space-y-1.5">
              {review.personal.notes.map((n) => (
                <div key={n.id} className="text-[13px] line-clamp-2" style={{ color: 'var(--text-2)' }}>
                  • {markdownToPlainText(n.text).trim()}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Blockers */}
        {review.blockers.totalCount > 0 && (
          <div
            className="rounded-[14px] p-3.5 space-y-2"
            style={{
              background: 'var(--status-red-soft)',
              border: '1px solid var(--status-red-line)',
            }}
          >
            <div className="flex items-center gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--status-red)' }}>
              <AlertCircle className="w-4 h-4" />
              {zh
                ? `当前待确认与逾期（${review.blockers.totalCount}）`
                : `Follow-ups & Overdue (${review.blockers.totalCount})`}
            </div>
            <div className="space-y-1">
              {review.blockers.items.map((item) => {
                const t = item.task;
                const tags: string[] = [];
                if (item.isConfirm) tags.push(zh ? '待确认' : 'Confirm');
                if (item.overdueDays > 0) tags.push(zh ? `逾期 ${t.due}` : `Overdue ${t.due}`);
                return (
                  <div key={t.id} className="text-[12.5px]" style={{ color: 'var(--text-1)' }}>
                    [{tags.join(' · ')}] {getTaskDisplayTitle(t, lang)}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
