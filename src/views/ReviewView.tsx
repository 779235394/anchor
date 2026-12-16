import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  FileDown,
  FileText,
  Lightbulb,
  ListPlus,
} from 'lucide-react';
import { isActive, type Priority, type TaskStatus } from '@/domain/types';
import { formatClock, quarterStart, shiftDate } from '@/domain/date';
import {
  getBaseName,
  getParentRelPath,
  resolveUniqueDocRelPath,
  stripMdExtension,
  type DocEntry,
} from '@/domain/docs';
import { markdownToPlainText } from '@/domain/markdown';
import { getTaskDisplayTitle, getTaskSecondaryPreview } from '@/domain/taskContent';
import { getProjectColorMeta } from '@/domain/projectColor';
import {
  computeReview,
  generateReviewMarkdown,
  resolveReviewDocTarget,
  resolveReviewPeriod,
  type ReviewGranularity,
} from '@/domain/review';
import { getDict, taskStatusLabel } from '@/i18n';
import { storageApi } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { PRIO_COLORS } from '@/components/CircularCheck';
import { PageHeader } from '@/components/PageHeader';
import { SegmentedControl } from '@/components/SegmentedControl';
import { STATUS_COLORS, TaskInspector } from '@/components/TaskInspector';

const DONE_PREVIEW_LIMIT = 15;
const CREATED_PREVIEW_LIMIT = 12;
const DOCS_PREVIEW_LIMIT = 12;
const NOTES_PREVIEW_LIMIT = 10;

function formatItemTime(ts: number | null | undefined, singleDay: boolean): string {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  if (singleDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${pad(d.getMonth() + 1)}/${pad(d.getDate())}`;
}

/** 将毫秒时间戳格式化为本地 YYYY-MM-DD，用于复盘热力日历按日聚合 */
function toLocalYmd(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 根据单日完成任务数映射 5 级深海水深填充色（强调色不同透明度阶梯） */
function getHeatCellFill(count: number): string {
  if (count <= 0) return 'var(--bg-subtle)';
  if (count === 1) return 'color-mix(in srgb, var(--accent) 24%, var(--bg-subtle))';
  if (count === 2) return 'color-mix(in srgb, var(--accent) 48%, var(--bg-subtle))';
  if (count <= 4) return 'color-mix(in srgb, var(--accent) 74%, var(--bg-subtle))';
  return 'var(--accent)';
}

/** 根据当前复盘周期构造热力日历日期序列（年度为 53 周网格，单日回看近 28 天，其余展示当期每一天） */
function buildHeatmapDays(
  granularity: ReviewGranularity,
  startDate: string,
  endDate: string,
  daySpan: number,
): string[] {
  if (granularity === 'year' || daySpan > 62) {
    const start = shiftDate(endDate, -370);
    const result: string[] = [];
    let cur = start;
    for (let i = 0; i < 371; i += 1) {
      result.push(cur);
      if (cur >= endDate) break;
      cur = shiftDate(cur, 1);
    }
    return result;
  }
  if (granularity === 'day') {
    const result: string[] = [];
    for (let i = 27; i >= 0; i -= 1) {
      result.push(shiftDate(endDate, -i));
    }
    return result;
  }
  const result: string[] = [];
  let cur = startDate;
  const limit = Math.min(62, Math.max(1, daySpan));
  for (let i = 0; i < limit; i += 1) {
    result.push(cur);
    if (cur >= endDate) break;
    cur = shiftDate(cur, 1);
  }
  return result;
}

export function ReviewView() {
  const {
    today,
    lang,
    dataDir,
    storageMode,
    data,
    inspector,
    reviewViewState,
    patchViewState,
    openInspector,
    openDoc,
    focusNote,
    pushToast,
  } = useWorkbenchStore(
    useShallow((s) => ({
      today: s.today,
      lang: s.config.lang,
      dataDir: s.config.dataDir,
      storageMode: s.config.storageMode,
      data: s.data,
      inspector: s.inspector,
      reviewViewState: s.viewState.review,
      patchViewState: s.patchViewState,
      openInspector: s.openInspector,
      openDoc: s.openDoc,
      focusNote: s.focusNote,
      pushToast: s.pushToast,
    })),
  );
  const t = getDict(lang);

  const granularity = reviewViewState.granularity;
  const offset = reviewViewState.offset;
  const customStart = reviewViewState.customStart;
  const customEnd = reviewViewState.customEnd;
  const setGranularity = (next: ReviewGranularity) => patchViewState('review', { granularity: next });
  const setOffset = (next: number | ((prev: number) => number)) => {
    const resolved =
      typeof next === 'function'
        ? next(useWorkbenchStore.getState().viewState.review.offset)
        : next;
    patchViewState('review', { offset: resolved });
  };
  const setCustomStart = (next: string) => patchViewState('review', { customStart: next });
  const setCustomEnd = (next: string) => patchViewState('review', { customEnd: next });

  const [docEntries, setDocEntries] = useState<DocEntry[]>([]);
  const [copiedFlag, setCopiedFlag] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);
  const [lastSavedDocPath, setLastSavedDocPath] = useState<string | null>(null);
  const [docsRefreshSeq, setDocsRefreshSeq] = useState(0);
  const [showAllDone, setShowAllDone] = useState(false);
  const [showAllCreated, setShowAllCreated] = useState(false);
  const [showAllDocs, setShowAllDocs] = useState(false);
  const [showAllNotes, setShowAllNotes] = useState(false);

  const selectedTask = useMemo(() => {
    if (inspector?.kind !== 'task') return null;
    return data.tasks.find((k) => k.id === inspector.id && isActive(k)) || null;
  }, [inspector, data.tasks]);

  // Load Knowledge Base entries so Review displays concrete docs updated in the period
  useEffect(() => {
    let cancelled = false;
    void storageApi
      .listDocsTree()
      .then((list) => {
        if (!cancelled) setDocEntries(list);
      })
      .catch(() => {
        if (!cancelled) setDocEntries([]);
      });
    return () => {
      cancelled = true;
    };
  }, [dataDir, storageMode, docsRefreshSeq]);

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

  // 切换回顾周期时重置「查看已存报告」快捷按钮，避免打开旧周期文档
  useEffect(() => {
    setLastSavedDocPath(null);
  }, [period.granularity, period.periodKey]);

  const review = useMemo(
    () => computeReview(data, period, today, docEntries),
    [data, period, today, docEntries],
  );

  const isSingleDay = period.daySpan === 1;

  const activeProjects = useMemo(() => data.projects.filter(isActive), [data.projects]);
  const projectMap = useMemo(
    () => new Map(activeProjects.map((p) => [p.id, p])),
    [activeProjects],
  );

  const prioMax = Math.max(1, ...Object.values(review.personal.prioDist));
  const effortMax = Math.max(1, ...review.personal.effortByProject.map((e) => e.count));

  /** 按本地日期统计全部已完成任务数量，供航海日志热力日历直接查表（零新增存储字段） */
  const dailyDoneCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const task of data.tasks) {
      if (!isActive(task) || !task.done || !task.doneAt) continue;
      const ymd = toLocalYmd(task.doneAt);
      map.set(ymd, (map.get(ymd) ?? 0) + 1);
    }
    return map;
  }, [data.tasks]);

  const heatmapDays = useMemo(
    () => buildHeatmapDays(period.granularity, period.startDate, period.endDate, period.daySpan),
    [period.granularity, period.startDate, period.endDate, period.daySpan],
  );
  const isYearlyHeatmap = period.granularity === 'year' || period.daySpan > 62;
  let heatmapHeading = lang === 'zh' ? '周期完成热力' : 'Period heatmap';
  if (isYearlyHeatmap) {
    heatmapHeading = lang === 'zh' ? '近一年完成节律' : '53-week completion rhythm';
  } else if (period.granularity === 'day') {
    heatmapHeading = lang === 'zh' ? '近 28 天完成节律' : 'Last 28 days rhythm';
  }
  const maxGaugeMetric = Math.max(
    1,
    review.personal.doneCount,
    review.personal.createdCount,
    review.personal.docsCount,
    review.personal.notesCount,
  );

  const prioNames: Record<Priority, string> = {
    1: t.prio1,
    2: t.prio2,
    3: t.prio3,
    4: t.prio4,
  };

  let currentPeriodBtnLabel: string = t.revCurrentWeek;
  if (granularity === 'day') {
    currentPeriodBtnLabel = t.revCurrentDay;
  } else if (granularity === 'month') {
    currentPeriodBtnLabel = t.revCurrentMonth;
  } else if (granularity === 'year') {
    currentPeriodBtnLabel = t.revCurrentYear;
  }

  const subtitleText = useMemo(() => {
    const startFmt = period.startDate.replace(/-/g, '/');
    const endFmt = period.endDate.replace(/-/g, '/');
    if (period.granularity === 'day') return period.label;
    if (period.granularity === 'week') return `${period.label} · ${startFmt} — ${endFmt}`;
    return `${period.label} · ${startFmt} — ${endFmt} · ${t.revDaysSpan(period.daySpan)}`;
  }, [period, t]);

  const handleGranularityChange = (next: ReviewGranularity) => {
    setGranularity(next);
    setOffset(0);
    setShowAllDone(false);
    setShowAllCreated(false);
    setShowAllDocs(false);
    setShowAllNotes(false);
  };

  const scrollToDetail = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleCopyMd = async () => {
    const md = generateReviewMarkdown(review, data, today, lang);
    const markCopied = () => {
      setCopiedFlag(true);
      setTimeout(() => setCopiedFlag(false), 1800);
      pushToast(t.revCopiedMd, 'ok');
    };
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(md);
        markCopied();
        return;
      }
    } catch {
      // Fallback below
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = md;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      markCopied();
    } catch {
      pushToast('Clipboard unavailable', 'err');
    }
  };

  const handleSaveMd = async () => {
    if (savingDoc) return;
    setSavingDoc(true);
    const md = generateReviewMarkdown(review, data, today, lang);
    try {
      const existing = await storageApi.listDocsTree();
      const existingFiles = existing.filter((e) => !e.isDir).map((e) => e.relPath);
      const { folderRelPath, baseTitle } = resolveReviewDocTarget(period, lang);
      const { relPath } = resolveUniqueDocRelPath(existingFiles, folderRelPath, baseTitle);
      await storageApi.writeDocFile(relPath, md);
      setLastSavedDocPath(relPath);
      setDocsRefreshSeq((n) => n + 1);
      pushToast(t.revSavedMd(relPath), 'ok', {
        label: t.noteOpenInKb,
        onClick: () => openDoc(relPath),
      });
    } catch (err) {
      pushToast(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setSavingDoc(false);
    }
  };

  const visibleDoneTasks = showAllDone
    ? review.personal.doneTasks
    : review.personal.doneTasks.slice(0, DONE_PREVIEW_LIMIT);
  const visibleCreatedTasks = showAllCreated
    ? review.personal.createdTasks
    : review.personal.createdTasks.slice(0, CREATED_PREVIEW_LIMIT);
  const visibleDocs = showAllDocs
    ? review.personal.docs
    : review.personal.docs.slice(0, DOCS_PREVIEW_LIMIT);
  const visibleNotes = showAllNotes
    ? review.personal.notes
    : review.personal.notes.slice(0, NOTES_PREVIEW_LIMIT);

  return (
    <div
      className="relative h-full flex flex-col overflow-hidden"
      onClick={(e) => {
        if (!selectedTask) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-review-task], button, input, select, textarea, a, [role="button"]')) {
          return;
        }
        openInspector(null);
      }}
    >
      <PageHeader
        floating
        title={t.reviewTitle}
        subtitle={subtitleText}
        actions={
          <>
            {lastSavedDocPath && (
              <button
                type="button"
                onClick={() => openDoc(lastSavedDocPath)}
                className="ap-lg h-[36px] px-3.5 rounded-full inline-flex items-center gap-1.5 text-[12.5px] font-medium ap-ease hover:opacity-90"
                style={{ color: 'var(--accent)' }}
              >
                <BookOpen className="w-3.5 h-3.5" />
                {t.revViewSavedBtn}
              </button>
            )}
            <button
              type="button"
              disabled={savingDoc}
              onClick={() => void handleSaveMd()}
              className="ap-lg h-[36px] px-3.5 rounded-full inline-flex items-center gap-1.5 text-[12.5px] font-medium ap-ease hover:opacity-90 disabled:opacity-50"
              style={{ color: 'var(--text-1)' }}
            >
              <FileDown className="w-3.5 h-3.5" />
              {t.exportMdBtn}
            </button>
            <button
              type="button"
              onClick={() => void handleCopyMd()}
              className="ap-btn ap-btn-primary h-[36px] px-4 rounded-full"
            >
              {copiedFlag ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedFlag ? t.revCopiedBtn : t.copyMdBtn}
            </button>
          </>
        }
      />

      <div className="flex-1 min-h-0 overflow-y-auto px-7 pt-[68px] pb-8">
        <div className="space-y-6">
          {/* Multi-Range Granularity Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <SegmentedControl<ReviewGranularity>
              value={granularity}
              onChange={handleGranularityChange}
              options={[
                { value: 'day', label: t.revRangeDay },
                { value: 'week', label: t.revRangeWeek },
                { value: 'month', label: t.revRangeMonth },
                { value: 'year', label: t.revRangeYear },
                { value: 'custom', label: t.revRangeCustom },
              ]}
            />

            {granularity !== 'custom' ? (
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setOffset((v) => v - 1)}
                  className="ap-btn ap-btn-sm px-2"
                  aria-label={t.weekPrev}
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setOffset(0)}
                  className="ap-btn ap-btn-sm min-w-[64px] justify-center"
                >
                  {currentPeriodBtnLabel}
                </button>
                <button
                  type="button"
                  disabled={offset >= 0}
                  onClick={() => setOffset((v) => Math.min(0, v + 1))}
                  className="ap-btn ap-btn-sm px-2 disabled:opacity-40"
                  aria-label={t.weekNext}
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center gap-1.5">
                  <input
                    type="date"
                    value={customStart}
                    max={today}
                    onChange={(e) => setCustomStart(e.target.value)}
                    className="ap-input py-1 px-2 text-[12px]"
                  />
                  <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                    —
                  </span>
                  <input
                    type="date"
                    value={customEnd}
                    max={today}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    className="ap-input py-1 px-2 text-[12px]"
                  />
                </div>
                <div className="inline-flex items-center gap-1">
                  {[
                    { label: t.revPreset7d, start: shiftDate(today, -6), end: today },
                    { label: t.revPreset30d, start: shiftDate(today, -29), end: today },
                    { label: t.revPresetQuarter, start: quarterStart(today), end: today },
                  ].map((preset) => {
                    const active =
                      period.startDate === preset.start && period.endDate === preset.end;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setCustomStart(preset.start);
                          setCustomEnd(preset.end);
                        }}
                        className="ap-pill ap-ease"
                        style={{
                          background: active ? 'var(--accent)' : 'var(--bg-subtle)',
                          color: active ? 'var(--accent-ink)' : 'var(--text-2)',
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

        {/* Section 1: 航海日志仪表读数条 + 竖向完成率水深计 + 手写 SVG 热力日历（宽屏并排） */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
              {t.reviewPersonalSec}
            </h2>
            {!isSingleDay && review.personal.bestDay && (
              <span className="text-[12.5px] ap-din" style={{ color: 'var(--text-3)' }}>
                {t.revBestDay(review.personal.bestDay.date, review.personal.bestDay.count)}
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
            {/* 左：横向仪表读数条 + 竖向完成率水深计 */}
            <div className="xl:col-span-7 ap-card flex flex-col sm:flex-row items-stretch overflow-hidden">
              <div className="flex-1 grid grid-cols-2 sm:grid-cols-4">
                {[
                  {
                    n: review.personal.doneCount,
                    l: t.revDoneTasks,
                    target: 'rev-sec-done',
                    tone: 'var(--accent)',
                  },
                  {
                    n: review.personal.createdCount,
                    l: t.revNewTasks,
                    target: 'rev-sec-created',
                    tone: 'var(--status-sky)',
                  },
                  {
                    n: review.personal.docsCount,
                    l: t.revDocs,
                    target: 'rev-sec-docs',
                    tone: 'var(--status-green)',
                  },
                  {
                    n: review.personal.notesCount,
                    l: t.revNotes,
                    target: 'rev-sec-notes',
                    tone: 'var(--status-orange)',
                  },
                ].map((k, idx) => {
                  const fillPct = k.n > 0 ? Math.max(12, Math.round((k.n / maxGaugeMetric) * 100)) : 0;
                  return (
                    <button
                      key={k.l}
                      type="button"
                      onClick={() => scrollToDetail(k.target)}
                      className="px-4 py-4 text-left flex flex-col justify-between gap-3 hover:bg-[var(--bg-subtle)] ap-ease cursor-pointer"
                      style={{
                        borderLeft: idx > 0 ? '0.5px solid var(--hairline-soft)' : 'none',
                      }}
                    >
                      <div>
                        <div
                          className="text-[30px] font-semibold leading-none ap-din"
                          style={{ color: 'var(--text-1)' }}
                        >
                          {k.n}
                        </div>
                        <div className="text-[12px] mt-1.5" style={{ color: 'var(--text-3)' }}>
                          {k.l}
                        </div>
                      </div>
                      <div
                        className="h-[2.5px] w-full rounded-full overflow-hidden"
                        style={{ background: 'var(--bg-subtle)' }}
                      >
                        <div
                          className="h-full rounded-full transition-[width] duration-300"
                          style={{ width: `${fillPct}%`, background: k.tone }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* 右缘竖向水深计：完成率 */}
              <div
                className="sm:w-[116px] shrink-0 px-4 py-4 flex sm:flex-col items-center justify-between gap-2.5"
                style={{ borderLeft: '0.5px solid var(--hairline-soft)' }}
              >
                <div className="flex items-center gap-2.5">
                  <div
                    className="relative w-3 h-[56px] rounded-full overflow-hidden"
                    style={{
                      background: 'var(--bg-subtle)',
                      border: '0.5px solid var(--hairline)',
                    }}
                  >
                    <div
                      className="absolute inset-x-0 bottom-0 rounded-full transition-[height] duration-300"
                      style={{
                        height: `${Math.min(100, Math.max(0, review.personal.completionRate))}%`,
                        background: 'var(--accent)',
                      }}
                    />
                  </div>
                  <div className="flex flex-col">
                    <span
                      className="text-[22px] font-semibold leading-none ap-din"
                      style={{ color: 'var(--accent)' }}
                    >
                      {review.personal.completionRate}%
                    </span>
                    <span className="text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>
                      {t.revRate}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* 右：手写 SVG 热力日历（基于完成记录按日聚合，强调色 5 级水深） */}
            <div className="xl:col-span-5 ap-card px-4 py-3.5 flex flex-col justify-between gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-2)' }}>
                  {heatmapHeading}
                </span>
                <div className="flex items-center gap-1 text-[10.5px]" style={{ color: 'var(--text-4)' }}>
                  <span>{lang === 'zh' ? '少' : 'Less'}</span>
                  {[0, 1, 2, 3, 5].map((lv) => (
                    <span
                      key={lv}
                      className="w-2.5 h-2.5 rounded-[2.5px]"
                      style={{ background: getHeatCellFill(lv) }}
                    />
                  ))}
                  <span>{lang === 'zh' ? '多' : 'More'}</span>
                </div>
              </div>

              {isYearlyHeatmap ? (
                <div className="w-full overflow-x-auto no-scrollbar">
                  <svg
                    viewBox={`0 0 ${Math.ceil(heatmapDays.length / 7) * 10} 70`}
                    className="w-full h-[74px] block"
                    role="img"
                    aria-label={lang === 'zh' ? '年度完成热力日历' : 'Yearly completion heatmap'}
                  >
                    {heatmapDays.map((ymd, idx) => {
                      const col = Math.floor(idx / 7);
                      const row = idx % 7;
                      const cnt = dailyDoneCountMap.get(ymd) ?? 0;
                      const isTodayCell = ymd === today;
                      return (
                        <rect
                          key={ymd}
                          x={col * 10 + 1}
                          y={row * 10 + 1}
                          width={7.5}
                          height={7.5}
                          rx={1.8}
                          style={{
                            fill: getHeatCellFill(cnt),
                            stroke: isTodayCell ? 'var(--text-1)' : 'none',
                            strokeWidth: isTodayCell ? 0.9 : 0,
                          }}
                        >
                          <title>{`${ymd}: ${cnt}`}</title>
                        </rect>
                      );
                    })}
                  </svg>
                </div>
              ) : (
                <div className="grid grid-cols-7 gap-1.5">
                  {heatmapDays.map((ymd) => {
                    const cnt = dailyDoneCountMap.get(ymd) ?? 0;
                    const isTodayCell = ymd === today;
                    const dayNum = ymd.slice(8, 10);
                    return (
                      <div
                        key={ymd}
                        title={`${ymd}: ${cnt}`}
                        className="h-7 rounded-[6px] flex items-center justify-center text-[10.5px] ap-din"
                        style={{
                          background: getHeatCellFill(cnt),
                          color: cnt >= 3 ? 'var(--accent-ink)' : 'var(--text-2)',
                          border: isTodayCell
                            ? '1.5px solid var(--accent)'
                            : '0.5px solid var(--hairline-soft)',
                        }}
                      >
                        {dayNum}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Section 2: Concrete Itemized Details (宽屏双栏) */}
        <section className="space-y-4">
          <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
            {t.reviewDetailsSec}
          </h2>

          {/* 2.1 Completed Tasks Detail (Full Width for Rich Visibility) */}
          <div id="rev-sec-done" className="ap-card p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14.5px] font-semibold inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" style={{ color: 'var(--status-green)' }} />
                {t.revDoneListTitle}
              </h3>
              <span
                className="ap-pill"
                style={{
                  background: review.personal.doneTasks.length
                    ? 'var(--status-green-soft)'
                    : 'var(--bg-subtle)',
                  color: review.personal.doneTasks.length
                    ? 'var(--status-green)'
                    : 'var(--text-3)',
                }}
              >
                {review.personal.doneTasks.length}
              </span>
            </div>
            {review.personal.doneTasks.length === 0 ? (
              <p className="text-[13px] py-2" style={{ color: 'var(--text-3)' }}>
                {t.revDoneListEmpty}
              </p>
            ) : (
              <>
                <div className="ap-divide">
                  {visibleDoneTasks.map((task) => {
                    const proj = task.projectId ? projectMap.get(task.projectId) : null;
                    const projColor = proj ? getProjectColorMeta(proj) : null;
                    const noteSummary = getTaskSecondaryPreview(task);
                    const timeStr = formatItemTime(task.doneAt, isSingleDay);
                    return (
                      <button
                        key={task.id}
                        type="button"
                        data-review-task="true"
                        onClick={() => openInspector({ kind: 'task', id: task.id })}
                        className="w-full py-2.5 px-1.5 -mx-1.5 rounded-[8px] first:pt-1 last:pb-1 flex items-start justify-between gap-3 text-[13px] text-left hover:bg-[var(--bg-subtle)] ap-ease cursor-pointer"
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <span
                            className="w-2 h-2 rounded-full shrink-0 mt-1.5"
                            style={{ background: PRIO_COLORS[task.prio].color }}
                          />
                          <div className="min-w-0 flex-1 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium" style={{ color: 'var(--text-1)' }}>
                                {getTaskDisplayTitle(task, lang)}
                              </span>
                              <span
                                className="text-[10.5px] font-medium px-1.5 py-[1px] rounded-[6px]"
                                style={{
                                  background: 'var(--bg-subtle)',
                                  color: PRIO_COLORS[task.prio].color,
                                }}
                              >
                                P{task.prio}
                              </span>
                              {proj && projColor && (
                                <span
                                  className="ap-pill shrink-0 text-[11px]"
                                  style={{ background: projColor.soft, color: projColor.dot }}
                                >
                                  {proj.name}
                                </span>
                              )}
                            </div>
                            {noteSummary && (
                              <p
                                className="text-[12px] truncate"
                                style={{ color: 'var(--text-3)' }}
                              >
                                {noteSummary}
                              </p>
                            )}
                          </div>
                        </div>
                        {timeStr && (
                          <span className="text-[11.5px] shrink-0 pt-0.5" style={{ color: 'var(--text-3)' }}>
                            {timeStr}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                {review.personal.doneTasks.length > DONE_PREVIEW_LIMIT && (
                  <button
                    type="button"
                    onClick={() => setShowAllDone((v) => !v)}
                    className="w-full py-1.5 rounded-[8px] text-[12px] font-medium hover:bg-[var(--bg-subtle)] ap-ease"
                    style={{ color: 'var(--accent)' }}
                  >
                    {showAllDone
                      ? t.revCollapseList
                      : t.revExpandAll(review.personal.doneTasks.length)}
                  </button>
                )}
              </>
            )}
          </div>

          {/* 2.2 Newly Created Tasks & Knowledge Base Docs */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Newly Created Tasks */}
            <div id="rev-sec-created" className="ap-card p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[14.5px] font-semibold inline-flex items-center gap-1.5">
                  <ListPlus className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                  {t.revCreatedListTitle}
                </h3>
                <span
                  className="ap-pill"
                  style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
                >
                  {review.personal.createdTasks.length}
                </span>
              </div>
              {review.personal.createdTasks.length === 0 ? (
                <p className="text-[13px] py-2" style={{ color: 'var(--text-3)' }}>
                  {t.revCreatedListEmpty}
                </p>
              ) : (
                <>
                  <div className="ap-divide">
                    {visibleCreatedTasks.map((task) => {
                      const st: TaskStatus = task.status || (task.done ? 'done' : 'todo');
                      const stStyle = STATUS_COLORS[st];
                      const proj = task.projectId ? projectMap.get(task.projectId) : null;
                      const projColor = proj ? getProjectColorMeta(proj) : null;
                      const timeStr = formatItemTime(task.createdAt, isSingleDay);
                      return (
                        <button
                          key={task.id}
                          type="button"
                          data-review-task="true"
                          onClick={() => openInspector({ kind: 'task', id: task.id })}
                          className="w-full py-2 px-1.5 -mx-1.5 rounded-[8px] first:pt-1 last:pb-1 flex items-center justify-between gap-2 text-[13px] text-left hover:bg-[var(--bg-subtle)] ap-ease cursor-pointer"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="ap-pill shrink-0 text-[10.5px]"
                              style={{ background: stStyle.soft, color: stStyle.color }}
                            >
                              {taskStatusLabel(st, lang)}
                            </span>
                            <span
                              className={`truncate font-medium ${st === 'done' ? 'line-through opacity-65' : ''}`}
                              style={{ color: 'var(--text-1)' }}
                            >
                              {getTaskDisplayTitle(task, lang)}
                            </span>
                            {proj && projColor && (
                              <span
                                className="ap-pill shrink-0 text-[10.5px]"
                                style={{ background: projColor.soft, color: projColor.dot }}
                              >
                                {proj.name}
                              </span>
                            )}
                          </div>
                          {timeStr && (
                            <span className="text-[11px] shrink-0" style={{ color: 'var(--text-3)' }}>
                              {timeStr}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {review.personal.createdTasks.length > CREATED_PREVIEW_LIMIT && (
                    <button
                      type="button"
                      onClick={() => setShowAllCreated((v) => !v)}
                      className="w-full py-1.5 rounded-[8px] text-[12px] font-medium hover:bg-[var(--bg-subtle)] ap-ease"
                      style={{ color: 'var(--accent)' }}
                    >
                      {showAllCreated
                        ? t.revCollapseList
                        : t.revExpandAll(review.personal.createdTasks.length)}
                    </button>
                  )}
                </>
              )}
            </div>

            {/* Knowledge Base Docs Updated / Created in Period */}
            <div id="rev-sec-docs" className="ap-card p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[14.5px] font-semibold inline-flex items-center gap-1.5">
                  <BookOpen className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                  {t.revDocsListTitle}
                </h3>
                <span
                  className="ap-pill"
                  style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
                >
                  {review.personal.docs.length}
                </span>
              </div>
              {review.personal.docs.length === 0 ? (
                <p className="text-[13px] py-2" style={{ color: 'var(--text-3)' }}>
                  {t.revDocsListEmpty}
                </p>
              ) : (
                <>
                  <div className="ap-divide">
                    {visibleDocs.map((doc) => {
                      const docTitle = stripMdExtension(getBaseName(doc.relPath));
                      const parentDir = getParentRelPath(doc.relPath);
                      const timeStr = formatItemTime(doc.updatedAt, isSingleDay);
                      return (
                        <button
                          key={doc.relPath}
                          type="button"
                          onClick={() => openDoc(doc.relPath)}
                          className="w-full py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-2 text-[13px] text-left group"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <FileText
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: 'var(--text-3)' }}
                            />
                            <span
                              className="truncate font-medium group-hover:text-[var(--accent)] ap-ease"
                              style={{ color: 'var(--text-1)' }}
                            >
                              {docTitle}
                            </span>
                            {parentDir && (
                              <span
                                className="ap-pill shrink-0 text-[10.5px]"
                                style={{
                                  background: 'var(--bg-subtle)',
                                  color: 'var(--text-3)',
                                }}
                              >
                                {parentDir}
                              </span>
                            )}
                          </div>
                          {timeStr && (
                            <span className="text-[11px] shrink-0" style={{ color: 'var(--text-3)' }}>
                              {timeStr}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {review.personal.docs.length > DOCS_PREVIEW_LIMIT && (
                    <button
                      type="button"
                      onClick={() => setShowAllDocs((v) => !v)}
                      className="w-full py-1.5 rounded-[8px] text-[12px] font-medium hover:bg-[var(--bg-subtle)] ap-ease"
                      style={{ color: 'var(--accent)' }}
                    >
                      {showAllDocs
                        ? t.revCollapseList
                        : t.revExpandAll(review.personal.docs.length)}
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {/* 2.3 Period Notes Detail */}
          <div id="rev-sec-notes" className="ap-card p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[14.5px] font-semibold inline-flex items-center gap-1.5">
                <Lightbulb className="w-4 h-4" style={{ color: 'var(--accent)' }} />
                {t.revNotesListTitle}
              </h3>
              <span
                className="ap-pill"
                style={{ background: 'var(--bg-subtle)', color: 'var(--text-2)' }}
              >
                {review.personal.notes.length}
              </span>
            </div>
            {review.personal.notes.length === 0 ? (
              <p className="text-[13px] py-2" style={{ color: 'var(--text-3)' }}>
                {t.revNotesListEmpty}
              </p>
            ) : (
              <>
                <div className="ap-divide">
                  {visibleNotes.map((note) => {
                    const plain = markdownToPlainText(note.text).replace(/\s+/g, ' ').trim();
                    return (
                      <button
                        key={note.id}
                        type="button"
                        onClick={() => focusNote(note.id)}
                        className="w-full py-2.5 px-1.5 -mx-1.5 rounded-[8px] first:pt-1 last:pb-1 space-y-1.5 text-left hover:bg-[var(--bg-subtle)] ap-ease cursor-pointer"
                      >
                        <p
                          className="text-[13px] leading-relaxed line-clamp-3"
                          style={{ color: 'var(--text-1)' }}
                        >
                          {plain || '—'}
                        </p>
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex flex-wrap items-center gap-1">
                            {note.tags.map((tg) => (
                              <span
                                key={tg}
                                className="ap-pill text-[10.5px]"
                                style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                              >
                                #{tg}
                              </span>
                            ))}
                          </div>
                          <span className="text-[11px]" style={{ color: 'var(--text-3)' }}>
                            {formatClock(note.createdAt, lang, today)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
                {review.personal.notes.length > NOTES_PREVIEW_LIMIT && (
                  <button
                    type="button"
                    onClick={() => setShowAllNotes((v) => !v)}
                    className="w-full py-1.5 rounded-[8px] text-[12px] font-medium hover:bg-[var(--bg-subtle)] ap-ease"
                    style={{ color: 'var(--accent)' }}
                  >
                    {showAllNotes
                      ? t.revCollapseList
                      : t.revExpandAll(review.personal.notes.length)}
                  </button>
                )}
              </>
            )}
          </div>
        </section>

        {/* Section 3: Pipeline & Distribution Analytics */}
        <section className="space-y-3.5">
          <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
            {t.reviewFlowSec}
          </h2>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { n: review.personal.flowCounts.todo, l: t.statusTodo, color: 'var(--text-2)' },
              { n: review.personal.flowCounts.doing, l: t.statusDoing, color: 'var(--accent)' },
              {
                n: review.personal.flowCounts.confirm,
                l: t.statusConfirm,
                color: 'var(--status-orange)',
              },
              {
                n: review.personal.flowCounts.done,
                l: t.revDoneLabel,
                color: 'var(--status-green)',
              },
            ].map((k) => (
              <div key={k.l} className="ap-card px-4 py-3.5 flex items-center justify-between">
                <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-2)' }}>
                  {k.l}
                </span>
                <span className="text-[22px] font-semibold ap-din" style={{ color: k.color }}>
                  {k.n}
                </span>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Priority Distribution（细条 + DIN 数值） */}
            <div className="ap-card p-5 space-y-3.5">
              <div>
                <h3 className="text-[14.5px] font-semibold">{t.revPrioDist}</h3>
                <p className="text-[12px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                  {t.revPrioWarn}
                </p>
              </div>
              <div className="space-y-2.5">
                {([1, 2, 3, 4] as Priority[]).map((p) => {
                  const cnt = review.personal.prioDist[p];
                  const pct = Math.round((cnt / prioMax) * 100);
                  return (
                    <div key={p} className="flex items-center gap-3 text-[12.5px]">
                      <span className="w-[96px] shrink-0 ap-din" style={{ color: 'var(--text-2)' }}>
                        P{p} · {prioNames[p].slice(0, 4)}
                      </span>
                      <div
                        className="flex-1 h-[4px] rounded-full overflow-hidden"
                        style={{ background: 'var(--bg-subtle)' }}
                      >
                        <div
                          className="h-full rounded-full ap-ease"
                          style={{
                            width: `${cnt ? Math.max(pct, 4) : 0}%`,
                            background: PRIO_COLORS[p].color,
                          }}
                        />
                      </div>
                      <span className="w-8 text-right font-semibold ap-din">{cnt}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Effort by Project（细条 + DIN 数值） */}
            <div className="ap-card p-5 space-y-3.5">
              <h3 className="text-[14.5px] font-semibold">{t.revEffortByProj}</h3>
              {review.personal.effortByProject.length === 0 ? (
                <p className="text-[13px] py-4" style={{ color: 'var(--text-3)' }}>
                  —
                </p>
              ) : (
                <div className="space-y-2.5">
                  {review.personal.effortByProject.map((e) => {
                    const pct = Math.round((e.count / effortMax) * 100);
                    const proj = e.projectId !== '__none' ? projectMap.get(e.projectId) : null;
                    const colorMeta = proj ? getProjectColorMeta(proj) : null;
                    return (
                      <div key={e.projectId} className="flex items-center gap-3 text-[12.5px]">
                        <span
                          className="w-[116px] shrink-0 inline-flex items-center gap-1.5 truncate"
                          style={{ color: 'var(--text-2)' }}
                        >
                          <span
                            className="w-2 h-2 rounded-[2px] shrink-0"
                            style={{ background: colorMeta ? colorMeta.dot : 'var(--text-4)' }}
                          />
                          <span className="truncate">{e.name || t.noProject}</span>
                        </span>
                        <div
                          className="flex-1 h-[4px] rounded-full overflow-hidden"
                          style={{ background: 'var(--bg-subtle)' }}
                        >
                          <div
                            className="h-full rounded-full ap-ease"
                            style={{
                              width: `${Math.max(pct, 6)}%`,
                              background: colorMeta ? colorMeta.dot : 'var(--text-4)',
                            }}
                          />
                        </div>
                        <span className="w-16 text-right font-semibold ap-din shrink-0">
                          {e.count}
                          <span
                            className="ml-1 font-normal text-[11px]"
                            style={{ color: 'var(--text-3)' }}
                          >
                            {e.share}%
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Section 4: Current Blockers & Pending Confirmations */}
        <section className="space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text-1)' }}>
              {t.reviewBlockersSec}
            </h2>
            <span
              className="ap-pill"
              style={{
                background: review.blockers.totalCount
                  ? 'var(--status-red-soft)'
                  : 'var(--status-green-soft)',
                color: review.blockers.totalCount
                  ? 'var(--status-red)'
                  : 'var(--status-green)',
              }}
            >
              {review.blockers.totalCount}
            </span>
          </div>

          <div className="ap-card p-5">
            {review.blockers.totalCount === 0 ? (
              <div
                className="flex items-center gap-2.5 text-[13.5px] font-medium"
                style={{ color: 'var(--status-green)' }}
              >
                <CheckCircle2 className="w-5 h-5" />
                <span>{t.revNoBlockers}</span>
              </div>
            ) : (
              <div className="ap-divide">
                {review.blockers.items.map((item) => {
                  const k = item.task;
                  const proj = k.projectId ? projectMap.get(k.projectId) : null;
                  const projColor = proj ? getProjectColorMeta(proj) : null;
                  const od = item.overdueDays;
                  return (
                    <button
                      key={k.id}
                      type="button"
                      data-review-task="true"
                      onClick={() => openInspector({ kind: 'task', id: k.id })}
                      className="w-full py-3 px-1.5 -mx-1.5 rounded-[8px] first:pt-1 last:pb-1 flex items-start gap-2.5 text-left hover:bg-[var(--bg-subtle)] ap-ease cursor-pointer"
                    >
                      {item.isConfirm ? (
                        <Clock
                          className="w-4 h-4 shrink-0 mt-0.5"
                          style={{ color: 'var(--status-orange)' }}
                        />
                      ) : (
                        <AlertTriangle
                          className="w-4 h-4 shrink-0 mt-0.5"
                          style={{ color: 'var(--status-orange)' }}
                        />
                      )}
                      <div className="text-[13.5px] flex flex-wrap items-center gap-1.5">
                        {item.isConfirm && (
                          <span
                            className="ap-pill"
                            style={{
                              background: 'var(--status-orange-soft)',
                              color: 'var(--status-orange)',
                            }}
                          >
                            {t.statusConfirm}
                          </span>
                        )}
                        <span className="font-medium">{getTaskDisplayTitle(k, lang)}</span>
                        {proj && projColor && (
                          <span
                            className="ap-pill"
                            style={{ background: projColor.soft, color: projColor.dot }}
                          >
                            {proj.name}
                          </span>
                        )}
                        {od > 0 && (
                          <span style={{ color: 'var(--status-red)' }}>
                            {lang === 'zh' ? `逾期 ${od} 天` : `${od}d overdue`}
                          </span>
                        )}
                        {k.rolls > 0 && (
                          <span style={{ color: 'var(--status-orange)' }}>
                            ({t.rollsBadge(k.rolls)})
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </section>
        </div>
      </div>

      {/* 悬浮任务详情抽屉：点击复盘内任意任务条同页打开查看或修改 */}
      <TaskInspector task={selectedTask} overlay />
    </div>
  );
}
