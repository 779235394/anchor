import { describe, expect, it } from 'vitest';
import {
  MAX_CLIPBOARD_TITLE_CHARS,
  classifyTextSubKind,
  evaluateCatenaryPoint,
  filterClipboardItems,
  formatByteSize,
  formatClipboardRelativeTime,
  getClipboardCardHeading,
  normalizeClipboardTitle,
  normalizeColorSwatch,
  sortClipboardItems,
  type ClipboardItem,
} from '../clipboard';

function makeItem(overrides: Partial<ClipboardItem>): ClipboardItem {
  return {
    id: 'cb_1',
    kind: 'text',
    subKind: 'plain',
    contentHash: 'hash_1',
    text: 'hello world',
    charCount: 11,
    byteSize: 11,
    sourceAppName: 'IntelliJ IDEA',
    sourceAppId: 'com.jetbrains.intellij',
    sourceAppColor: '#F3265A',
    favorite: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

describe('clipboard domain helpers', () => {
  it('classifies plain text, URLs, and color swatches accurately', () => {
    expect(classifyTextSubKind('https://779235394.github.io/anchor/')).toBe('url');
    expect(classifyTextSubKind('http://localhost:1420/test')).toBe('url');
    expect(classifyTextSubKind('#2563EB')).toBe('color');
    expect(classifyTextSubKind('#fff')).toBe('color');
    expect(classifyTextSubKind('rgb(37, 99, 235)')).toBe('color');
    expect(classifyTextSubKind('rgba(37, 99, 235, 0.5)')).toBe('color');
    expect(classifyTextSubKind('rgb(300, 0, 0)')).toBe('plain');
    expect(classifyTextSubKind('#2563EB\nsecond line')).toBe('plain');
    expect(classifyTextSubKind('bpmn/feign/todo/read')).toBe('plain');
    expect(normalizeColorSwatch(' #07C160 ')).toBe('#07C160');
    expect(normalizeColorSwatch('not-a-color')).toBeNull();
  });

  it('sorts by updatedAt descending and filters by kind, favorite, and query', () => {
    const items: ClipboardItem[] = [
      makeItem({ id: '1', text: 'processCode', updatedAt: 100, favorite: false }),
      makeItem({
        id: '2',
        kind: 'image',
        text: undefined,
        subKind: undefined,
        imageWidth: 1507,
        imageHeight: 1176,
        sourceAppName: 'Anchor 截图',
        updatedAt: 300,
        favorite: true,
      }),
      makeItem({
        id: '3',
        text: 'fbpm-bpm-pc-external',
        sourceAppName: '微信',
        updatedAt: 200,
        favorite: true,
      }),
    ];

    const sorted = sortClipboardItems(items);
    expect(sorted.map((x) => x.id)).toEqual(['2', '3', '1']);

    expect(filterClipboardItems(sorted, 'favorite', '').map((x) => x.id)).toEqual(['2', '3']);
    expect(filterClipboardItems(sorted, 'image', '').map((x) => x.id)).toEqual(['2']);
    expect(filterClipboardItems(sorted, 'text', '微信').map((x) => x.id)).toEqual(['3']);
    expect(filterClipboardItems(sorted, 'all', '1507').map((x) => x.id)).toEqual(['2']);
  });

  it('evaluates Scheme A natural catenary curve symmetrically with lowest center and zero center tilt', () => {
    const W = 1200;
    const left = evaluateCatenaryPoint(150, W);
    const mid = evaluateCatenaryPoint(600, W);
    const right = evaluateCatenaryPoint(1050, W);

    expect(mid.y).toBeCloseTo(96, 2);
    expect(mid.angleDeg).toBeCloseTo(0, 4);
    expect(left.y).toBeCloseTo(right.y, 4);
    expect(mid.y).toBeGreaterThan(left.y);
    expect(left.tiltDeg).toBeGreaterThan(0);
    expect(right.tiltDeg).toBeCloseTo(-left.tiltDeg, 4);
  });

  it('formats relative time and byte sizes in zh and en', () => {
    const now = 1_000_000_000;
    expect(formatClipboardRelativeTime(now - 10_000, now, 'zh')).toBe('刚刚');
    expect(formatClipboardRelativeTime(now - 10_000, now, 'en')).toBe('Just now');
    expect(formatClipboardRelativeTime(now - 17 * 60_000, now, 'zh')).toBe('17 分钟前');
    expect(formatClipboardRelativeTime(now - 2 * 3_600_000, now, 'en')).toBe('2h ago');
    expect(formatClipboardRelativeTime(now - 26 * 3_600_000, now, 'zh')).toBe('昨天');

    expect(formatByteSize(0)).toBe('0 B');
    expect(formatByteSize(800)).toBe('800 B');
    expect(formatByteSize(1536)).toBe('1.5 KB');
    expect(formatByteSize(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('normalizes custom card titles and matches renamed images and text in search', () => {
    expect(normalizeClipboardTitle('  报销收款码\n2026  ')).toBe('报销收款码 2026');
    expect(normalizeClipboardTitle('   ')).toBeUndefined();
    expect(normalizeClipboardTitle(null)).toBeUndefined();
    expect(Array.from(normalizeClipboardTitle('图'.repeat(120)) ?? '').length).toBe(
      MAX_CLIPBOARD_TITLE_CHARS,
    );

    expect(getClipboardCardHeading({ title: '线上架构图' }, '图片')).toBe('线上架构图');
    expect(getClipboardCardHeading({ title: '  ' }, '图片')).toBe('图片');

    const items: ClipboardItem[] = [
      makeItem({
        id: 'img_1',
        kind: 'image',
        text: undefined,
        subKind: undefined,
        imageWidth: 1920,
        imageHeight: 1080,
        sourceAppName: 'Anchor 截图',
        title: '报销发票二维码',
        favorite: true,
        updatedAt: 200,
      }),
      makeItem({
        id: 'img_2',
        kind: 'image',
        text: undefined,
        subKind: undefined,
        imageWidth: 1200,
        imageHeight: 800,
        sourceAppName: 'Anchor 截图',
        favorite: false,
        updatedAt: 300,
      }),
      makeItem({
        id: 'txt_1',
        kind: 'text',
        text: 'SELECT * FROM orders LIMIT 10;',
        title: '订单排查SQL',
        favorite: true,
        updatedAt: 100,
      }),
    ];

    // Searching by custom name finds the exact renamed image among unnamed screenshots
    expect(filterClipboardItems(items, 'all', '发票').map((x) => x.id)).toEqual(['img_1']);
    expect(filterClipboardItems(items, 'image', '二维码').map((x) => x.id)).toEqual(['img_1']);
    expect(filterClipboardItems(items, 'favorite', '发票').map((x) => x.id)).toEqual(['img_1']);
    // Case-insensitive match on renamed text card
    expect(filterClipboardItems(items, 'text', 'sql').map((x) => x.id)).toEqual(['txt_1']);
  });
});
