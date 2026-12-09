import type { ClipboardRetention, Lang } from './types';

export type ClipboardItemKind = 'text' | 'image';
export type ClipboardTextSubKind = 'plain' | 'url' | 'color';
export type ClipboardFilter = 'all' | 'text' | 'image' | 'favorite';

export interface ClipboardItem {
  id: string;
  kind: ClipboardItemKind;
  subKind?: ClipboardTextSubKind;
  contentHash: string;
  text?: string;
  /** 超过 16 KB 的大文本外置相对路径（`texts/<id>.txt`），预览弹窗按需读取完整原文 */
  textRelPath?: string;
  charCount?: number;
  imageRelPath?: string;
  thumbRelPath?: string;
  imageWidth?: number;
  imageHeight?: number;
  byteSize: number;
  sourceAppName: string;
  sourceAppId: string;
  sourceAppIconRelPath?: string;
  sourceAppColor: string;
  title?: string;
  favorite: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ClipboardRecentApp {
  appId: string;
  appName: string;
  iconRelPath?: string;
}

export interface ClipboardStats {
  totalCount: number;
  favoriteCount: number;
  totalBytes: number;
  favoriteBytes: number;
  paused: boolean;
  cacheDir: string;
  recentApps: ClipboardRecentApp[];
}

export interface PasteClipboardResult {
  copied: boolean;
  autoPasted: boolean;
  needsAccessibilityPermission: boolean;
  promptedPermission: boolean;
}

export const CLIPBOARD_RETENTION_OPTIONS: readonly ClipboardRetention[] = [
  '24h',
  '3d',
  '7d',
  '14d',
  '30d',
  'session',
] as const;

export const CLIPBOARD_MAX_SIZE_OPTIONS: readonly number[] = [200, 500, 1024] as const;
export const MAX_CLIPBOARD_TITLE_CHARS = 80;

export function normalizeClipboardTitle(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const singleLine = raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!singleLine) return undefined;
  return Array.from(singleLine).slice(0, MAX_CLIPBOARD_TITLE_CHARS).join('');
}

export function getClipboardCardHeading(
  item: Pick<ClipboardItem, 'title'>,
  fallbackTypeLabel: string,
): string {
  return normalizeClipboardTitle(item.title) ?? fallbackTypeLabel;
}

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGB_COLOR_RE =
  /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i;
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;

export function normalizeColorSwatch(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('\n')) return null;
  if (HEX_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  const m = trimmed.match(RGB_COLOR_RE);
  if (!m) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  if (r > 255 || g > 255 || b > 255) return null;
  if (m[4] !== undefined) {
    const a = Number(m[4]);
    if (!Number.isFinite(a) || a < 0 || a > 1) return null;
  }
  return trimmed;
}

export function classifyTextSubKind(text: string): ClipboardTextSubKind {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('\n')) return 'plain';
  if (normalizeColorSwatch(trimmed)) return 'color';
  if (URL_RE.test(trimmed)) return 'url';
  return 'plain';
}

export function sortClipboardItems(items: readonly ClipboardItem[]): ClipboardItem[] {
  return [...items].sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return b.createdAt - a.createdAt;
  });
}

export function filterClipboardItems(
  items: readonly ClipboardItem[],
  filter: ClipboardFilter,
  query: string,
): ClipboardItem[] {
  const q = query.trim().toLowerCase();
  return items.filter((item) => {
    if (filter === 'favorite' && !item.favorite) return false;
    if (filter === 'text' && item.kind !== 'text') return false;
    if (filter === 'image' && item.kind !== 'image') return false;
    if (!q) return true;
    const dim =
      item.kind === 'image' && item.imageWidth && item.imageHeight
        ? `${item.imageWidth}x${item.imageHeight} ${item.imageWidth} × ${item.imageHeight}`
        : '';
    const hay = [item.title ?? '', item.text ?? '', item.sourceAppName, item.sourceAppId, dim]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

export interface CatenaryPoint {
  y: number;
  angleDeg: number;
  tiltDeg: number;
  yEdge: number;
  yCtrl: number;
}

/**
 * Scheme A ("Natural Catenary & Wooden Clothespin") rope curve evaluation.
 * Symmetric quadratic Bezier with linear horizontal parameterization t = x / width.
 */
export function evaluateCatenaryPoint(centerX: number, stageWidth: number): CatenaryPoint {
  const safeW = Math.max(stageWidth, 320);
  const yEdge = 54;
  const yMid = 96;
  const tiltFactor = 0.56;
  const t = Math.max(-0.25, Math.min(1.25, centerX / safeW));
  const yCtrl = 2 * yMid - yEdge;
  const omt = 1 - t;
  const y = omt * omt * yEdge + 2 * omt * t * yCtrl + t * t * yEdge;
  const dydt = 2 * (1 - 2 * t) * (yCtrl - yEdge);
  const dydx = dydt / safeW;
  const angleDeg = (Math.atan(dydx) * 180) / Math.PI;
  return {
    y,
    angleDeg,
    tiltDeg: angleDeg * tiltFactor,
    yEdge,
    yCtrl,
  };
}

export function formatClipboardRelativeTime(
  timestampMs: number,
  nowMs: number,
  lang: Lang,
): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 45) return lang === 'en' ? 'Just now' : '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return lang === 'en' ? `${diffMin}m ago` : `${diffMin} 分钟前`;
  }
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) {
    return lang === 'en' ? `${diffHour}h ago` : `${diffHour} 小时前`;
  }
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return lang === 'en' ? 'Yesterday' : '昨天';
  return lang === 'en' ? `${diffDay}d ago` : `${diffDay} 天前`;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}
