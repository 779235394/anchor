import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Copy,
  History,
  RotateCcw,
  X,
} from 'lucide-react';
import { storageApi } from '@/services/storage';
import { useWorkbenchStore } from '@/store/workbenchStore';
import { isImeComposing, useDialogA11y } from '@/hooks/useDialogA11y';

export interface DocHistoryItem {
  id: string;
  savedAt: number;
  byteLen: number;
  preview: string;
}

interface DiffLine {
  kind: 'same' | 'add' | 'del';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

type DiffDisplayRow =
  | { type: 'line'; line: DiffLine; lineIdx: number; hunkIndex: number | null }
  | { type: 'fold'; hiddenCount: number; startIdx: number };

const DIFF_CONTEXT_LINES = 3;

/** 计算两份文本之间的轻量行级差异（携带双边行号；超 600 行自动切换线性比对防卡顿） */
function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = (oldText || '').replace(/\r\n?/g, '\n').split('\n');
  const b = (newText || '').replace(/\r\n?/g, '\n').split('\n');

  if (a.length * b.length > 360_000 || Math.max(a.length, b.length) > 65535) {
    const maxLen = Math.max(a.length, b.length);
    const out: DiffLine[] = [];
    for (let i = 0; i < maxLen; i += 1) {
      if (i < a.length && i < b.length && a[i] === b[i]) {
        out.push({ kind: 'same', text: a[i], oldLine: i + 1, newLine: i + 1 });
      } else {
        if (i < a.length) out.push({ kind: 'del', text: a[i], oldLine: i + 1, newLine: null });
        if (i < b.length) out.push({ kind: 'add', text: b[i], oldLine: null, newLine: i + 1 });
      }
    }
    return out;
  }

  const m = a.length;
  const n = b.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i], oldLine: i + 1, newLine: j + 1 });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'del', text: a[i], oldLine: i + 1, newLine: null });
      i += 1;
    } else {
      out.push({ kind: 'add', text: b[j], oldLine: null, newLine: j + 1 });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: 'del', text: a[i], oldLine: i + 1, newLine: null });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: 'add', text: b[j], oldLine: null, newLine: j + 1 });
    j += 1;
  }
  return out;
}

/** 按「仅看变更（保留上下 3 行上下文）」或全文模式整理差异展示行并标注各变更块起点 */
function buildDiffDisplayRows(
  lines: DiffLine[],
  onlyChanges: boolean,
): { rows: DiffDisplayRow[]; hunkCount: number; addedCount: number; removedCount: number } {
  const lineHunkStart = new Map<number, number>();
  let hunkCount = 0;
  let inChange = false;
  let addedCount = 0;
  let removedCount = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const kind = lines[idx].kind;
    if (kind === 'add') addedCount += 1;
    if (kind === 'del') removedCount += 1;
    if (kind !== 'same') {
      if (!inChange) {
        lineHunkStart.set(idx, hunkCount);
        hunkCount += 1;
        inChange = true;
      }
    } else {
      inChange = false;
    }
  }

  if (!onlyChanges || hunkCount === 0) {
    const rows: DiffDisplayRow[] = lines.map((line, lineIdx) => ({
      type: 'line',
      line,
      lineIdx,
      hunkIndex: lineHunkStart.has(lineIdx) ? (lineHunkStart.get(lineIdx) ?? null) : null,
    }));
    return { rows, hunkCount, addedCount, removedCount };
  }

  const visible = new Uint8Array(lines.length);
  for (let idx = 0; idx < lines.length; idx += 1) {
    if (lines[idx].kind !== 'same') {
      const from = Math.max(0, idx - DIFF_CONTEXT_LINES);
      const to = Math.min(lines.length - 1, idx + DIFF_CONTEXT_LINES);
      for (let k = from; k <= to; k += 1) {
        visible[k] = 1;
      }
    }
  }

  const rows: DiffDisplayRow[] = [];
  let idx = 0;
  while (idx < lines.length) {
    if (visible[idx]) {
      rows.push({
        type: 'line',
        line: lines[idx],
        lineIdx: idx,
        hunkIndex: lineHunkStart.has(idx) ? (lineHunkStart.get(idx) ?? null) : null,
      });
      idx += 1;
    } else {
      const startIdx = idx;
      while (idx < lines.length && !visible[idx]) {
        idx += 1;
      }
      rows.push({
        type: 'fold',
        hiddenCount: idx - startIdx,
        startIdx,
      });
    }
  }

  return { rows, hunkCount, addedCount, removedCount };
}

/** 将毫秒级历史快照时间戳格式化为本地 YYYY-MM-DD HH:mm:ss 字符串 */
function formatHistoryTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

interface DocHistoryModalProps {
  open: boolean;
  docRelPath: string;
  /** 可选脱敏展示路径（外部根文档用于隐藏 `.ext/<rootId>/` 虚拟前缀） */
  displayPath?: string;
  currentContent: string;
  lang: 'zh' | 'en';
  onRestore: (snapshotContent: string) => void | Promise<void>;
  onClose: () => void;
}

/** 单篇知识库文档本地历史时间轴与行级 Diff 差异比对弹窗 */
export function DocHistoryModal({
  open,
  docRelPath,
  displayPath,
  currentContent,
  lang,
  onRestore,
  onClose,
}: DocHistoryModalProps) {
  const zh = lang !== 'en';
  const pushToast = useWorkbenchStore((s) => s.pushToast);
  const [items, setItems] = useState<DocHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [snapshotText, setSnapshotText] = useState('');
  const [viewMode, setViewMode] = useState<'diff' | 'raw'>('diff');
  const [onlyChanges, setOnlyChanges] = useState(true);
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const [confirmingRestore, setConfirmingRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const snapshotReqSeqRef = useRef(0);
  const listAsideRef = useRef<HTMLElement | null>(null);
  const diffContainerRef = useRef<HTMLDivElement | null>(null);

  useDialogA11y(open, onClose, { disableEscape: restoring });

  useEffect(() => {
    if (!open || !docRelPath) return;
    let cancelled = false;
    setLoading(true);
    setListError(null);
    setSnapshotError(null);
    setSelectedId(null);
    setSnapshotText('');
    setLoadingSnapshot(false);
    setConfirmingRestore(false);
    setRestoring(false);
    setActiveHunkIndex(0);
    void storageApi
      .listDocHistory(docRelPath)
      .then((list) => {
        if (cancelled) return;
        setItems(list);
        if (list.length > 0) {
          setSelectedId(list[0].id);
        } else {
          setSelectedId(null);
          setSnapshotText('');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setItems([]);
        setSelectedId(null);
        setListError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, docRelPath]);

  useEffect(() => {
    setConfirmingRestore(false);
    setActiveHunkIndex(0);
    if (!open || !docRelPath || !selectedId) {
      setLoadingSnapshot(false);
      setSnapshotError(null);
      return;
    }
    let cancelled = false;
    const seq = snapshotReqSeqRef.current + 1;
    snapshotReqSeqRef.current = seq;
    setLoadingSnapshot(true);
    setSnapshotError(null);
    void storageApi
      .readDocHistory(docRelPath, selectedId)
      .then((txt) => {
        if (!cancelled && seq === snapshotReqSeqRef.current) {
          setSnapshotText(txt);
          setSnapshotError(null);
        }
      })
      .catch((err) => {
        if (!cancelled && seq === snapshotReqSeqRef.current) {
          setSnapshotText('');
          setSnapshotError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled && seq === snapshotReqSeqRef.current) {
          setLoadingSnapshot(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, docRelPath, selectedId]);

  // 支持 ↑ / ↓ 方向键在左侧历史快照列表间快速浏览（恢复期间或焦点位于右侧差异滚动区时不劫持）
  useEffect(() => {
    if (!open || items.length === 0 || restoring) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeComposing(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      const activeEl = document.activeElement;
      if (activeEl && diffContainerRef.current?.contains(activeEl)) {
        return;
      }
      e.preventDefault();
      const curIdx = selectedId ? items.findIndex((it) => it.id === selectedId) : -1;
      let nextIdx = 0;
      if (e.key === 'ArrowDown') {
        nextIdx = curIdx < 0 ? 0 : Math.min(items.length - 1, curIdx + 1);
      } else {
        nextIdx = curIdx <= 0 ? 0 : curIdx - 1;
      }
      const nextItem = items[nextIdx];
      if (!nextItem) return;
      setSelectedId(nextItem.id);
      requestAnimationFrame(() => {
        const el = listAsideRef.current?.querySelector<HTMLElement>(
          `[data-history-id="${CSS.escape(nextItem.id)}"]`,
        );
        el?.scrollIntoView({ block: 'nearest' });
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, items, restoring, selectedId]);

  // 以「当前文档 → 目标历史快照」方向对比：红行表示恢复后将从当前移除，绿行表示将从快照恢复
  const diffLines = useMemo(
    () => (viewMode === 'diff' ? computeLineDiff(currentContent, snapshotText) : []),
    [viewMode, currentContent, snapshotText],
  );

  const diffSummary = useMemo(
    () => buildDiffDisplayRows(diffLines, onlyChanges),
    [diffLines, onlyChanges],
  );

  /** 平滑滚动至指定索引的差异变更块 */
  const jumpToHunk = (nextIdx: number) => {
    if (diffSummary.hunkCount <= 0) return;
    const normalized = ((nextIdx % diffSummary.hunkCount) + diffSummary.hunkCount) % diffSummary.hunkCount;
    setActiveHunkIndex(normalized);
    requestAnimationFrame(() => {
      const el = diffContainerRef.current?.querySelector<HTMLElement>(
        `[data-diff-hunk="${normalized}"]`,
      );
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  /** 执行二次确认后的版本恢复（父级先自动备份当前快照，编辑态走可撤销事务） */
  const handleConfirmRestore = async () => {
    if (loadingSnapshot || snapshotError || restoring) return;
    setRestoring(true);
    try {
      await onRestore(snapshotText);
      onClose();
    } finally {
      setRestoring(false);
    }
  };

  const safeActiveHunkIndex =
    diffSummary.hunkCount > 0 ? Math.min(activeHunkIndex, diffSummary.hunkCount - 1) : 0;

  if (!open) return null;

  const canActOnSnapshot = Boolean(selectedId) && !loading && !loadingSnapshot && !snapshotError;
  let confirmBtnText = zh ? '确认恢复' : 'Confirm';
  if (restoring) {
    confirmBtnText = zh ? '恢复中…' : 'Restoring…';
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-5"
      style={{ background: 'var(--backdrop-mask)' }}
      onClick={() => {
        if (!restoring) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-[960px] h-[80vh] rounded-[16px] flex flex-col overflow-hidden ap-glass-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-3.5 flex items-center justify-between shrink-0"
          style={{ borderBottom: '1px solid var(--hairline-soft)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <History className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="text-[14.5px] font-semibold shrink-0" style={{ color: 'var(--text-1)' }}>
              {zh ? '单篇文档本地历史版本' : 'Document Local History'}
            </span>
            <span className="text-[12px] font-mono truncate max-w-[300px]" style={{ color: 'var(--text-4)' }}>
              {displayPath || docRelPath}
            </span>
            {items.length > 0 && (
              <span className="text-[11px] hidden sm:inline shrink-0" style={{ color: 'var(--text-4)' }}>
                {zh ? '（↑ / ↓ 切换版本）' : '(↑ / ↓ to browse)'}
              </span>
            )}
          </div>
          <button
            type="button"
            disabled={restoring}
            onClick={() => {
              if (!restoring) onClose();
            }}
            className="w-7 h-7 rounded-[7px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)] disabled:opacity-40"
            style={{ color: 'var(--text-3)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* 左侧历史版本列表 */}
          <aside
            ref={listAsideRef}
            className="w-[248px] shrink-0 overflow-y-auto p-2.5 space-y-1"
            style={{ borderRight: '1px solid var(--hairline-soft)' }}
          >
            {(() => {
              if (loading) {
                return (
                  <div className="py-10 text-center text-[12px]" style={{ color: 'var(--text-4)' }}>
                    …
                  </div>
                );
              }
              if (listError) {
                return (
                  <div className="py-10 px-3 text-center text-[12px]" style={{ color: 'var(--status-red)' }}>
                    {zh ? `加载历史列表失败：${listError}` : `Failed to load history: ${listError}`}
                  </div>
                );
              }
              if (items.length === 0) {
                return (
                  <div className="py-10 px-3 text-center text-[12px]" style={{ color: 'var(--text-4)' }}>
                    {zh ? '暂无本地历史版本（保存修改后将自动记录）' : 'No local snapshots yet'}
                  </div>
                );
              }
              return items.map((item) => {
                const active = item.id === selectedId;
                return (
                  <button
                    key={item.id}
                    data-history-id={item.id}
                    type="button"
                    onClick={() => setSelectedId(item.id)}
                    className="w-full px-2.5 py-2 rounded-[9px] text-left space-y-0.5 ap-ease"
                    style={{
                      background: active ? 'var(--accent-soft)' : 'transparent',
                      color: active ? 'var(--accent)' : 'var(--text-1)',
                    }}
                  >
                    <div className="text-[12px] font-medium tabular-nums">
                      {formatHistoryTime(item.savedAt)}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--text-3)' }}>
                      {item.preview || `${item.byteLen} B`}
                    </div>
                  </button>
                );
              });
            })()}
          </aside>

          {/* 右侧差异比对或原文预览 */}
          <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
            <div
              className="px-4 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0"
              style={{ borderBottom: '1px solid var(--hairline-soft)' }}
            >
              <div className="inline-flex items-center gap-1 flex-wrap">
                <button
                  type="button"
                  onClick={() => setViewMode('diff')}
                  className="px-2.5 py-1 rounded-[6px] text-[11.5px] font-medium"
                  style={{
                    background: viewMode === 'diff' ? 'var(--accent-soft)' : 'transparent',
                    color: viewMode === 'diff' ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  {zh ? '当前 → 目标快照' : 'Current → Snapshot'}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('raw')}
                  className="px-2.5 py-1 rounded-[6px] text-[11.5px] font-medium"
                  style={{
                    background: viewMode === 'raw' ? 'var(--accent-soft)' : 'transparent',
                    color: viewMode === 'raw' ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  {zh ? '历史原文' : 'Snapshot Text'}
                </button>

                {viewMode === 'diff' && canActOnSnapshot && (
                  <>
                    <span className="w-px h-3.5 mx-1" style={{ background: 'var(--hairline)' }} />
                    <button
                      type="button"
                      onClick={() => setOnlyChanges((v) => !v)}
                      className="px-2 py-1 rounded-[6px] text-[11px] font-medium ap-ease"
                      style={{
                        background: onlyChanges ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                        color: onlyChanges ? 'var(--accent)' : 'var(--text-3)',
                      }}
                    >
                      {zh ? '仅看变更' : 'Changes only'}
                    </button>
                    {diffSummary.hunkCount > 0 && (
                      <div className="inline-flex items-center gap-0.5 ml-1">
                        <button
                          type="button"
                          onClick={() => jumpToHunk(safeActiveHunkIndex - 1)}
                          title={zh ? '上一处差异' : 'Previous change'}
                          className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                          style={{ color: 'var(--text-2)' }}
                        >
                          <ChevronUp className="w-3.5 h-3.5" />
                        </button>
                        <span
                          className="text-[11px] tabular-nums px-1"
                          style={{ color: 'var(--text-3)' }}
                        >
                          {safeActiveHunkIndex + 1}/{diffSummary.hunkCount}
                        </span>
                        <button
                          type="button"
                          onClick={() => jumpToHunk(safeActiveHunkIndex + 1)}
                          title={zh ? '下一处差异' : 'Next change'}
                          className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center hover:bg-[var(--bg-subtle-hover)]"
                          style={{ color: 'var(--text-2)' }}
                        >
                          <ChevronDown className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>

              {selectedId && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!canActOnSnapshot}
                    onClick={() => {
                      if (!canActOnSnapshot) return;
                      void navigator.clipboard?.writeText(snapshotText).then(() => {
                        pushToast(zh ? '历史版本原文已复制' : 'Snapshot copied', 'ok');
                      });
                    }}
                    className="ap-btn ap-btn-sm disabled:opacity-45 disabled:pointer-events-none"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>{zh ? '复制原文' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canActOnSnapshot || restoring}
                    onClick={() => setConfirmingRestore(true)}
                    className="ap-btn ap-btn-primary ap-btn-sm disabled:opacity-45 disabled:pointer-events-none"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{zh ? '恢复此版本' : 'Restore'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* 恢复前内联二次确认护栏 */}
            {confirmingRestore && canActOnSnapshot && (
              <div
                className="px-4 py-2 flex items-center justify-between gap-3 shrink-0 text-[12px]"
                style={{
                  background: 'var(--status-orange-soft)',
                  borderBottom: '1px solid var(--hairline-soft)',
                }}
              >
                <div className="flex items-center gap-2 min-w-0" style={{ color: 'var(--text-1)' }}>
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--status-orange)' }} />
                  <span className="truncate">
                    {zh
                      ? '确认将当前正文恢复为此快照？恢复前会自动备份当前版本，编辑态支持 ⌘/Ctrl+Z 撤销。'
                      : 'Restore this snapshot? Current version will be backed up first and edit mode supports Undo.'}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={() => setConfirmingRestore(false)}
                    className="ap-btn ap-btn-sm"
                  >
                    {zh ? '取消' : 'Cancel'}
                  </button>
                  <button
                    type="button"
                    disabled={restoring}
                    onClick={() => void handleConfirmRestore()}
                    className="ap-btn ap-btn-primary ap-btn-sm"
                  >
                    {confirmBtnText}
                  </button>
                </div>
              </div>
            )}

            {/* 差异红绿方向图例与统计条 */}
            {viewMode === 'diff' && canActOnSnapshot && (
              <div
                className="px-4 py-1.5 flex items-center justify-between gap-2 text-[11px] shrink-0"
                style={{
                  background: 'var(--bg-subtle)',
                  borderBottom: '1px solid var(--hairline-soft)',
                  color: 'var(--text-3)',
                }}
              >
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="px-1 rounded-[3px] font-mono"
                      style={{ background: 'var(--status-red-soft)', color: 'var(--status-red)' }}
                    >
                      -
                    </span>
                    <span>{zh ? '从当前移除' : 'Removed from current'}</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span
                      className="px-1 rounded-[3px] font-mono"
                      style={{ background: 'var(--status-green-soft)', color: 'var(--status-green)' }}
                    >
                      +
                    </span>
                    <span>{zh ? '恢复自历史快照' : 'Restored from snapshot'}</span>
                  </span>
                </div>
                <div className="ap-din shrink-0">
                  {diffSummary.hunkCount === 0 ? (
                    <span>{zh ? '与当前内容完全一致' : 'Identical to current'}</span>
                  ) : (
                    <span>
                      <span style={{ color: 'var(--status-green)' }}>+{diffSummary.addedCount}</span>
                      {' / '}
                      <span style={{ color: 'var(--status-red)' }}>-{diffSummary.removedCount}</span>
                    </span>
                  )}
                </div>
              </div>
            )}

            <div
              ref={diffContainerRef}
              tabIndex={-1}
              className="flex-1 min-h-0 overflow-auto p-3 font-mono text-[12px] leading-relaxed outline-none"
            >
              {(() => {
                if (!selectedId) {
                  return (
                    <div className="py-12 text-center" style={{ color: 'var(--text-4)' }}>
                      {zh ? '选择左侧任意历史节点查看差异' : 'Select a snapshot on the left'}
                    </div>
                  );
                }
                if (loadingSnapshot) {
                  return (
                    <div className="py-12 text-center" style={{ color: 'var(--text-4)' }}>
                      {zh ? '正在加载历史快照…' : 'Loading snapshot…'}
                    </div>
                  );
                }
                if (snapshotError) {
                  return (
                    <div className="py-12 text-center" style={{ color: 'var(--status-red)' }}>
                      {zh
                        ? `读取该历史快照失败，已禁止恢复以保护当前文档：${snapshotError}`
                        : `Failed to read snapshot (restore disabled): ${snapshotError}`}
                    </div>
                  );
                }
                if (viewMode === 'raw') {
                  return (
                    <pre className="whitespace-pre-wrap break-words m-0 p-1" style={{ color: 'var(--text-1)' }}>
                      {snapshotText}
                    </pre>
                  );
                }
                return (
                  <div className="space-y-0.5">
                    {diffSummary.rows.map((row) => {
                      if (row.type === 'fold') {
                        return (
                          <button
                            key={`fold-${row.startIdx}`}
                            type="button"
                            onClick={() => setOnlyChanges(false)}
                            className="w-full py-1 px-2 my-1 rounded-[5px] text-center text-[11px] hover:bg-[var(--bg-subtle-hover)] ap-ease"
                            style={{
                              background: 'var(--bg-subtle)',
                              color: 'var(--text-4)',
                            }}
                          >
                            {zh
                              ? `··· 已折叠 ${row.hiddenCount} 行未变更内容（点击展开全文）···`
                              : `··· ${row.hiddenCount} unchanged lines collapsed (click to expand) ···`}
                          </button>
                        );
                      }

                      const { line, lineIdx, hunkIndex } = row;
                      let bg = 'transparent';
                      let fg = 'var(--text-2)';
                      let prefix = ' ';
                      if (line.kind === 'del') {
                        bg = 'var(--status-red-soft)';
                        fg = 'var(--status-red)';
                        prefix = '-';
                      } else if (line.kind === 'add') {
                        bg = 'var(--status-green-soft)';
                        fg = 'var(--status-green)';
                        prefix = '+';
                      }
                      const isActiveHunk = hunkIndex !== null && hunkIndex === safeActiveHunkIndex;
                      return (
                        <div
                          key={`line-${lineIdx}`}
                          data-diff-hunk={hunkIndex !== null ? hunkIndex : undefined}
                          className="flex items-start gap-2 px-1.5 py-0.5 rounded-[4px]"
                          style={{
                            background: bg,
                            color: fg,
                            outline: isActiveHunk ? '1px solid var(--accent)' : 'none',
                          }}
                        >
                          <span
                            className="w-8 shrink-0 text-right select-none ap-din opacity-55 text-[11px]"
                          >
                            {line.oldLine ?? ''}
                          </span>
                          <span
                            className="w-8 shrink-0 text-right select-none ap-din opacity-55 text-[11px]"
                          >
                            {line.newLine ?? ''}
                          </span>
                          <span className="w-3 shrink-0 select-none opacity-75 text-center">
                            {prefix}
                          </span>
                          <span className="flex-1 min-w-0 whitespace-pre-wrap break-words">
                            {line.text}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
